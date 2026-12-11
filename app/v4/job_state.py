"""Persist job admission, leases, stage changes, and recovery."""

import hashlib
import time

from fastapi import HTTPException
from sqlalchemy import func, insert, or_, select, update

from .credentials import MissingCredential
from .db import books, job_events, jobs, new_id
from .reports import work_units
from .runners import TERMINAL, stages_for
from .storage import json_bytes


class JobState:
    def __init__(self, db, settings, vault):
        self.db = db
        self.settings = settings
        self.vault = vault

    def enqueue(self, conn, user, book_id, *, chapter=None, mode="cinematic", preset="standard", credential_id=None):
        kind = "index_book" if chapter is None else "build_chapter"
        version = self.settings.pipeline_version
        scope = [user.id, book_id, chapter, mode, preset, version]
        key = hashlib.sha256(json_bytes(scope)).hexdigest()
        experimental = mode == "experimental"
        chosen = None
        if credential_id is not None:
            chosen = self.vault.choose(conn, user, credential_id, experimental=experimental)
        previous = conn.execute(select(jobs).where(jobs.c.idempotency_key == key)).one_or_none()
        if previous is not None:
            return previous
        try:
            if credential_id is None:
                chosen = self.vault.choose(conn, user, None, experimental=experimental)
        except MissingCredential:
            raise HTTPException(409, "Add a credential before starting a job") from None
        self.check_quota(conn, user.id)
        job = conn.execute(insert(jobs).values(
            id=new_id(), owner_id=user.id, book_id=book_id, chapter=chapter, type=kind,
            mode=mode, preset=preset, pipeline_version=version, credential_id=chosen,
            idempotency_key=key, state="queued",
        ).returning(jobs)).one()
        add_event(conn, job, "queued")
        return job

    def check_quota(self, conn, owner_id):
        active = jobs.c.state.not_in(TERMINAL)
        midnight = time.time() // 86400 * 86400
        daily = jobs.c.created_at >= midnight
        active_count, total_today = conn.execute(select(
            func.count().filter(active), func.count().filter(daily),
        ).select_from(jobs).where(jobs.c.owner_id == owner_id, or_(active, daily))).one()
        if active_count >= self.settings.concurrent_jobs:
            raise HTTPException(429, "Too many active jobs")
        if total_today >= self.settings.daily_jobs:
            raise HTTPException(429, "Daily job quota reached")

    def claim(self, job_id):
        now = time.time()
        with self.db.engine.begin() as conn:
            return conn.execute(update(jobs).where(
                jobs.c.id == job_id, jobs.c.state == "queued", jobs.c.lease.is_(None),
                jobs.c.cancel_requested.is_(False), jobs.c.next_run_at <= now,
            ).values(lease=new_id(), heartbeat_at=now, attempt=jobs.c.attempt + 1,
                     updated_at=now).returning(jobs)).one_or_none()

    def update_heartbeat(self, job):
        with self.db.engine.begin() as conn:
            return conn.execute(lease_update(job).values(heartbeat_at=time.time())).rowcount == 1

    def cancelled(self, job):
        with self.db.engine.connect() as conn:
            return not conn.scalar(select(jobs.c.id).where(
                jobs.c.id == job.id, jobs.c.owner_id == job.owner_id, jobs.c.lease == job.lease,
                jobs.c.cancel_requested.is_(False),
            ))

    def track(self, job, stage, info):
        if stage not in stages_for(job) and stage != "publishing":
            raise ValueError("Unknown pipeline stage")
        total = work_units(info.get("total"))
        done = min(work_units(info.get("done")), total)
        with self.db.engine.begin() as conn:
            changed = conn.execute(lease_update(job).where(
                jobs.c.cancel_requested.is_(False),
            ).values(state=stage, updated_at=time.time())).rowcount
            if changed:
                add_event(conn, job, stage, done, total)
        return bool(changed)

    def cancel(self, conn, job):
        if job.state in TERMINAL:
            return job
        current = conn.execute(update(jobs).where(
            jobs.c.id == job.id, jobs.c.owner_id == job.owner_id, jobs.c.state.not_in(TERMINAL),
        ).values(cancel_requested=True, updated_at=time.time()).returning(jobs)).one_or_none()
        if current is None:
            return self.owned(conn, job.owner_id, job.id)
        if current.lease is None:
            return transition(conn, current, "cancelled")
        return current

    def recover_stale_jobs(self) -> int:
        cutoff = time.time() - self.settings.stale_seconds
        with self.db.engine.connect() as conn:
            stale = conn.execute(select(jobs.c.id, jobs.c.owner_id).where(
                jobs.c.lease.is_not(None), jobs.c.heartbeat_at < cutoff,
            )).all()
        recovered = 0
        for job_id, owner_id in stale:
            with self.db.owner_transaction(owner_id) as conn:
                job = conn.execute(update(jobs).where(
                    jobs.c.id == job_id, jobs.c.owner_id == owner_id, jobs.c.lease.is_not(None),
                    jobs.c.heartbeat_at < cutoff,
                ).values(updated_at=time.time()).returning(jobs)).one_or_none()
                if job is None:
                    continue
                self.retry_or_finish(conn, job, "stale_worker", transient=True)
                recovered += 1
        return recovered

    def retry_or_finish(self, conn, job, error, *, transient=False):
        if job.cancel_requested:
            return transition(conn, job, "cancelled")
        if transient and job.attempt <= self.settings.max_retries:
            delay = min(60, self.settings.retry_seconds * 2 ** min(job.attempt - 1, 10))
            return transition(conn, job, "queued", next_run_at=time.time() + delay, error=error)
        return transition(conn, job, "failed", error=error)

    @staticmethod
    def owned(conn, owner_id, job_id):
        row = conn.execute(select(jobs).join(books, books.c.id == jobs.c.book_id).where(
            jobs.c.id == job_id, jobs.c.owner_id == owner_id, books.c.owner_id == owner_id,
            books.c.deleted.is_(False),
        )).one_or_none()
        if row is None:
            raise HTTPException(404, "Job not found")
        return row


def add_event(conn, job, stage, done=0, total=0):
    sequence = conn.scalar(select(func.max(job_events.c.id)).where(job_events.c.job_id == job.id))
    conn.execute(insert(job_events).values(
        owner_id=job.owner_id, job_id=job.id, id=(sequence or 0) + 1,
        stage=stage, done=done, total=total, attempt=job.attempt,
    ))


def lease_update(job):
    return update(jobs).where(
        jobs.c.id == job.id, jobs.c.owner_id == job.owner_id, jobs.c.lease == job.lease,
    )


def transition(conn, job, state, *, error=None, next_run_at=None, report=None):
    changed = conn.execute(lease_update(job).values(
        state=state, lease=None, heartbeat_at=None, updated_at=time.time(), error=error,
        report=report, next_run_at=next_run_at or time.time(), dispatch_after=next_run_at or time.time(),
        idempotency_key=None if state in ("failed", "cancelled") else job.idempotency_key,
    ).returning(jobs)).one_or_none()
    if changed is not None:
        add_event(conn, changed, state)
    return changed
