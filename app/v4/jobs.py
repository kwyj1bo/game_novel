"""Claim and execute jobs, then expose only fully published results."""

import json
import logging
import sqlite3
import time
from contextlib import closing
from dataclasses import replace
from pathlib import Path
from shutil import copyfile, copytree
from threading import Event, Thread

import httpx
from botocore.exceptions import ConnectionError as S3ConnectionError
from sqlalchemy import func, insert, select, update

from .credentials import MissingCredential
from .db import artifacts, books, chapters, checkpoints, jobs, usage, users
from .experimental import ExperimentalRunner
from .job_state import JobState, add_event, lease_update, transition
from .reports import sanitized_report, usage_metrics
from .runners import (
    BudgetExceeded, BuildRequest, Cancelled, IndexRequest, PipelineUnavailable, RuleRunner,
    TransientError, budget_for, stages_for,
)
from .security import redact
from .storage import json_bytes, publish_bundle

log = logging.getLogger(__name__)


class JobExecutor:
    def __init__(self, service, runner):
        self.service = service
        self.db = service.db
        self.state: JobState = service.jobs
        self.settings = service.settings
        self.runner = runner

    def run(self, job_id: str):
        job = self.state.claim(job_id)
        if job is None:
            return
        stopped, lost = Event(), Event()
        heartbeat = Thread(target=self._heartbeat, args=(job, stopped, lost), daemon=True)
        heartbeat.start()
        access = None
        report = None
        try:
            book, access, spent = self._inputs(job)
            book_dir, checkpoint_dir = self._workspace(job, book)
            budget = budget_for(job.preset, access.max_usd)
            if job.mode != "deterministic":
                remaining = budget.max_usd - spent
                if remaining <= 0:
                    raise BudgetExceeded()
                budget = replace(budget, max_usd=remaining)
            deadline = time.monotonic() + budget.max_seconds

            def cancelled():
                if lost.is_set() or self.state.cancelled(job):
                    return True
                if time.monotonic() >= deadline:
                    raise BudgetExceeded()
                return False

            def progress(stage: str, info: dict):
                if cancelled() or not self.state.track(job, stage, info):
                    raise Cancelled()

            common = dict(book_dir=book_dir, tenant=job.owner_id, llm=access,
                          budget=budget, checkpoint_dir=checkpoint_dir)
            if job.type == "index_book":
                result = self.runner.index_book(IndexRequest(**common), progress, cancelled)
            else:
                runner = self._build_runner(job)
                result = runner.build_chapter(BuildRequest(**common, chapter=job.chapter, preset=job.preset, mode=job.mode),
                                              progress, cancelled)
            report = result.report
            if cancelled():
                raise Cancelled()
            if job.chapter is not None:
                progress("publishing", {"done": 0, "total": 1})
            self._finish(job, book_dir, result, None if job.mode == "deterministic" else access)
        except Cancelled as error:
            self._fail(job, "cancelled", access, report=getattr(error, "report", report))
        except MissingCredential:
            self._fail(job, "credential_unavailable", access)
        except BudgetExceeded as error:
            self._fail(job, "budget_exceeded", access, report=getattr(error, "report", report))
        except PipelineUnavailable as error:
            self._fail(job, "pipeline_unavailable", access, report=getattr(error, "report", report))
        except (TransientError, httpx.TransportError, TimeoutError, ConnectionError, S3ConnectionError) as error:
            self._fail(job, "transient_error", access, transient=True, report=getattr(error, "report", report))
        except StorageQuota:
            self._fail(job, "storage_quota", access, report=report)
        except Exception as error:
            log.error("V4 job %s failed (%s)", job.id, type(error).__name__)
            self._fail(job, "build_failed", access, report=getattr(error, "report", report))
        finally:
            stopped.set()
            heartbeat.join()

    def _inputs(self, job):
        with self.db.engine.connect() as conn:
            book = conn.execute(select(books).where(
                books.c.id == job.book_id, books.c.owner_id == job.owner_id, books.c.deleted.is_(False),
            )).one_or_none()
            if book is None:
                raise Cancelled()
            user = conn.execute(select(users.c.id, users.c.email).where(users.c.id == job.owner_id)).one()
            access = self.service.vault.resolve(conn, user, job.credential_id)
            billing = conn.execute(select(usage.c.actual_usd, usage.c.estimated_usd).where(
                usage.c.job_id == job.id, usage.c.owner_id == job.owner_id,
            )).one_or_none()
        spent = max(billing.actual_usd or 0, billing.estimated_usd) if billing else 0
        return book, access, spent

    def _workspace(self, job, book):
        root = self.settings.work_dir / job.owner_id / job.book_id / job.id / job.lease
        book_dir = root / "book"
        checkpoint_dir = root / "checkpoints"
        with self.db.engine.connect() as conn:
            previous = conn.scalar(select(checkpoints.c.path).where(
                checkpoints.c.job_id == job.id, checkpoints.c.owner_id == job.owner_id,
            ))
        checkpoint_dir.mkdir(parents=True)
        if previous:
            self._restore(Path(previous), checkpoint_dir)
        with self.db.owner_transaction(job.owner_id) as conn:
            if not conn.execute(lease_update(job).where(
                jobs.c.cancel_requested.is_(False),
            ).values(heartbeat_at=time.time())).rowcount:
                raise Cancelled()
            if previous:
                conn.execute(update(checkpoints).where(
                    checkpoints.c.job_id == job.id, checkpoints.c.owner_id == job.owner_id,
                ).values(path=str(checkpoint_dir)))
            else:
                conn.execute(insert(checkpoints).values(job_id=job.id, owner_id=job.owner_id, path=str(checkpoint_dir)))
        index_path = Path(book.index_path) if book.index_path and job.mode == "cinematic" else None
        if index_path is not None:
            copytree(index_path, book_dir, ignore=lambda _, names: {"book.json", "chapters.json", "source.txt", "source.pdf"} & set(names))
        else:
            book_dir.mkdir()
        storage = self.service.storage
        (book_dir / f"source{Path(book.source_path).suffix}").write_bytes(storage.read(book.source_path))
        (book_dir / "chapters.json").write_bytes(storage.read(book.chapters_path))
        (book_dir / "book.json").write_text(json.dumps({"id": book.id, "title": book.title}), encoding="utf-8")
        return book_dir, checkpoint_dir

    def _restore(self, previous: Path, target: Path):
        graph = previous / "graph.sqlite"
        if not graph.is_symlink() and graph.is_file():
            # SQLite includes committed WAL data even if the old worker still has the graph open.
            uri = f"{graph.absolute().as_uri()}?mode=ro"
            with (
                closing(sqlite3.connect(uri, uri=True)) as source_db,
                closing(sqlite3.connect(target / graph.name)) as destination_db,
            ):
                source_db.backup(destination_db)
        for directory, _, filenames in previous.walk():
            restored = target / directory.relative_to(previous)
            restored.mkdir(exist_ok=True)
            for filename in filenames:
                if directory == previous and filename in (
                    "graph.sqlite", "graph.sqlite-wal", "graph.sqlite-shm", "graph.sqlite-journal",
                ):
                    continue
                source = directory / filename
                if not source.is_symlink() and source.is_file():
                    _restore_checkpoint_file(source, restored / filename)

    def _heartbeat(self, job, stopped, lost):
        while not stopped.wait(self.settings.heartbeat_seconds):
            try:
                if not self.state.update_heartbeat(job):
                    lost.set()
                    return
            except Exception:
                log.warning("Could not update heartbeat for V4 job %s", job.id)

    def _build_runner(self, job):
        if job.mode == "deterministic":
            return RuleRunner()
        if job.mode == "experimental" and self.settings.pipeline != "fake":
            return ExperimentalRunner()
        return self.runner

    def _finish(self, job, book_dir, result, access):
        report = sanitized_report(result.report, stages_for(job))
        totals = usage_metrics(result.report, access)
        with self.db.owner_transaction(job.owner_id) as conn:
            current = conn.execute(lease_update(job).where(
                jobs.c.cancel_requested.is_(False),
            ).values(heartbeat_at=time.time()).returning(jobs)).one_or_none()
            if current is None:
                raise Cancelled()
            if job.chapter is None:
                conn.execute(update(books).where(books.c.id == job.book_id, books.c.owner_id == job.owner_id)
                             .values(index_path=str(book_dir)))
            else:
                story = result.story
                if access is not None:
                    serialized = json_bytes(story).decode().replace(access.api_key.get_secret_value(), "[redacted]")
                    story = json.loads(redact(serialized))
                self._publish(conn, job, story, {**report, "usage": totals})
            self._store_usage(conn, job, totals)
            transition(conn, current, "ready", report=report)

    def _publish(self, conn, job, story, report):
        chapter_filter = (chapters.c.owner_id == job.owner_id, chapters.c.book_id == job.book_id,
                          chapters.c.number == job.chapter)
        previous = conn.execute(select(artifacts).join(chapters, chapters.c.latest_artifact_id == artifacts.c.id)
                                .where(*chapter_filter, artifacts.c.owner_id == job.owner_id)).one_or_none()
        if not isinstance(story, dict) or not {"title", "start", "actors", "scenes"} <= story.keys():
            raise ValueError("Invalid story")
        story = {**story, "id": f"{job.book_id}-{job.chapter}"}
        if story.get("version") == 4:
            story["meta"] = {**story.get("meta", {}), "mode": job.mode, "preset": job.preset}
        size = len(json_bytes(story)) + len(json_bytes(report))
        check_storage_quota(conn, job.owner_id, size, self.settings.storage_bytes_per_user)
        bundle = publish_bundle(self.service.storage, job.owner_id, job.book_id, job.chapter, story, report)
        artifact_id = conn.scalar(insert(artifacts).values(
            owner_id=job.owner_id, book_id=job.book_id, chapter=job.chapter,
            version=previous.version + 1 if previous else 1, path=bundle.path,
            content_hash=bundle.content_hash, size_bytes=size,
        ).returning(artifacts.c.id))
        conn.execute(update(chapters).where(*chapter_filter).values(latest_artifact_id=artifact_id))
        add_event(conn, job, "publishing", 1, 1)

    def _fail(self, job, code, access, *, transient=False, report=None):
        with self.db.owner_transaction(job.owner_id) as conn:
            current = conn.execute(lease_update(job).values(heartbeat_at=time.time()).returning(jobs)).one_or_none()
            if current is None:
                return
            self._store_usage(conn, job, usage_metrics(report, access if job.mode != "deterministic" else None))
            if code == "cancelled":
                transition(conn, current, "cancelled")
                return
            result = self.state.retry_or_finish(conn, current, code, transient=transient)
            if report is not None and result.state == "failed":
                conn.execute(update(jobs).where(jobs.c.id == job.id).values(report=sanitized_report(report, stages_for(job))))

    def _store_usage(self, conn, job, totals):
        exists = conn.scalar(select(usage.c.job_id).where(usage.c.job_id == job.id))
        if not exists:
            conn.execute(insert(usage).values(job_id=job.id, owner_id=job.owner_id, **totals))
            return
        amounts = {
            key: usage.c[key] + totals[key] for key in ("calls", "input_tokens", "output_tokens", "estimated_usd")
        }
        if totals["actual_usd"] is not None:
            amounts["actual_usd"] = func.coalesce(usage.c.actual_usd, 0) + totals["actual_usd"]
        conn.execute(update(usage).where(usage.c.job_id == job.id, usage.c.owner_id == job.owner_id).values(**amounts))


class StorageQuota(Exception):
    pass


def _restore_checkpoint_file(source: Path, target: Path):
    try:
        if source.suffix != ".json":
            copyfile(source, target)
            return
        contents = source.read_bytes()
        json.loads(contents)
    except (FileNotFoundError, ValueError):
        return
    target.write_bytes(contents)


def check_storage_quota(conn, owner_id, additional_bytes, limit):
    uploaded = conn.scalar(select(func.coalesce(func.sum(books.c.size_bytes), 0))
                           .where(books.c.owner_id == owner_id, books.c.deleted.is_(False)))
    published = conn.scalar(select(func.coalesce(func.sum(artifacts.c.size_bytes), 0)).join(
        books, books.c.id == artifacts.c.book_id,
    ).where(artifacts.c.owner_id == owner_id, books.c.deleted.is_(False)))
    if uploaded + published + additional_bytes > limit:
        raise StorageQuota()
