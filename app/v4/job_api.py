"""Expose job status, progress events, and usage to job owners."""

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select

from .auth import User, current_user, get_service
from .db import books, job_events, jobs, usage
from .runners import stages_for

router = APIRouter(tags=["V4 jobs"])


@router.get("/jobs")
def list_jobs(limit: int = Query(100, ge=1, le=200), offset: int = Query(0, ge=0),
              user: User = Depends(current_user), service=Depends(get_service)):
    with service.db.engine.connect() as conn:
        rows = conn.execute(select(jobs).join(books, jobs.c.book_id == books.c.id).where(
            jobs.c.owner_id == user.id, books.c.owner_id == user.id, books.c.deleted.is_(False),
        ).order_by(jobs.c.created_at.desc(), jobs.c.id).offset(offset).limit(limit)).all()
    return [public_job(row) for row in rows]


@router.get("/jobs/{job_id}")
def get_job(job_id: str, user: User = Depends(current_user), service=Depends(get_service)):
    with service.db.engine.connect() as conn:
        job = service.jobs.owned(conn, user.id, job_id)
        return {**public_job(job), "progress": work_progress(conn, job)}


@router.get("/jobs/{job_id}/events")
def events(job_id: str, after: int = Query(0, ge=0, le=2**31 - 1), limit: int = Query(200, ge=1, le=1000),
           user: User = Depends(current_user), service=Depends(get_service)):
    with service.db.engine.connect() as conn:
        service.jobs.owned(conn, user.id, job_id)
        rows = conn.execute(select(job_events).where(
            job_events.c.owner_id == user.id, job_events.c.job_id == job_id, job_events.c.id > after,
        ).order_by(job_events.c.id).limit(limit)).all()
    return [public_event(row) for row in rows]


@router.post("/jobs/{job_id}/cancel")
def cancel(job_id: str, user: User = Depends(current_user), service=Depends(get_service)):
    with service.db.owner_transaction(user.id) as conn:
        job = service.jobs.cancel(conn, service.jobs.owned(conn, user.id, job_id))
    service.wake.set()
    return public_job(job)


@router.get("/usage")
def get_usage(limit: int = Query(100, ge=1, le=200), offset: int = Query(0, ge=0),
              user: User = Depends(current_user), service=Depends(get_service)):
    with service.db.engine.connect() as conn:
        rows = conn.execute(select(usage).join(jobs, jobs.c.id == usage.c.job_id).where(
            usage.c.owner_id == user.id, jobs.c.owner_id == user.id,
        ).order_by(jobs.c.created_at.desc(), jobs.c.id).offset(offset).limit(limit)).all()
    return [public_usage(row) for row in rows]


@router.get("/dashboard/jobs/{job_id}")
def dashboard(job_id: str, user: User = Depends(current_user), service=Depends(get_service)):
    with service.db.engine.connect() as conn:
        job = service.jobs.owned(conn, user.id, job_id)
        amounts = conn.execute(select(usage).where(usage.c.job_id == job.id, usage.c.owner_id == user.id)).one_or_none()
        rows = conn.execute(select(job_events).where(
            job_events.c.owner_id == user.id, job_events.c.job_id == job.id,
        ).order_by(job_events.c.id)).all()
    stages = stage_timings(rows)
    report = job.report or {}
    for stage, metrics in report.get("stages", {}).items():
        stages.setdefault(stage, {}).update(metrics)
    return {
        "job": public_job(job), "duration_seconds": max(0, job.updated_at - job.created_at), "stages": stages,
        "usage": public_usage(amounts) if amounts else None, "cache": report.get("cache", {}),
        "validation": report.get("validation", {}), "repairs": report.get("repairs", 0),
        "trace": report.get("trace", []), "nodes": report.get("nodes", {}),
    }


def public_job(row):
    return {key: getattr(row, key) for key in (
        "id", "book_id", "chapter", "type", "mode", "preset", "pipeline_version",
        "state", "cancel_requested", "attempt", "error", "created_at", "updated_at",
    )}


def public_event(row):
    return {key: getattr(row, key) for key in ("id", "stage", "done", "total", "attempt", "created_at")}


def public_usage(row):
    return {key: getattr(row, key) for key in (
        "job_id", "provider", "model", "calls", "input_tokens", "output_tokens", "estimated_usd", "actual_usd",
    )}


def work_progress(conn, job):
    stages = stages_for(job)
    completed = conn.scalars(select(job_events.c.stage).where(
        job_events.c.job_id == job.id, job_events.c.owner_id == job.owner_id,
        job_events.c.attempt == job.attempt, job_events.c.total > 0, job_events.c.done == job_events.c.total,
        job_events.c.stage.in_(stages),
    ).distinct()).all()
    if job.state == "ready" and "repairing" in stages and "repairing" not in completed:
        stages = tuple(stage for stage in stages if stage != "repairing")
    current = conn.execute(select(job_events).where(
        job_events.c.job_id == job.id, job_events.c.owner_id == job.owner_id,
    ).order_by(job_events.c.id.desc()).limit(1)).one()
    return {
        "finished_stages": len(completed), "total_stages": len(stages),
        "done": current.done, "total": current.total,
    }


def stage_timings(events):
    stages = {}
    for row, following in zip(events, events[1:]):
        metrics = stages.setdefault(row.stage, {"duration_seconds": 0.0})
        metrics["duration_seconds"] += max(0, following.created_at - row.created_at)
        metrics.update(done=row.done, total=row.total)
    return stages
