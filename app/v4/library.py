"""Upload and browse the books and bundles owned by an account."""

from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile
from pydantic import BaseModel
from sqlalchemy import and_, func, insert, select, update

from .auth import User, current_user, get_service
from .db import artifacts, books, chapters, jobs, new_id
from .ingest import read_upload
from .jobs import StorageQuota, check_storage_quota
from .runners import TERMINAL
from .storage import json_bytes

router = APIRouter(prefix="/books", tags=["V4 books"])


class Generate(BaseModel):
    mode: Literal["cinematic", "deterministic", "experimental"] = "cinematic"
    preset: Literal["preview", "standard", "cinematic"] = "standard"
    credential_id: str | None = None


@router.post("", status_code=202)
def upload_book(file: UploadFile = File(...), credential_id: str | None = Form(None),
                user: User = Depends(current_user), service=Depends(get_service)):
    filename, extension, data, items = read_upload(file, service.settings)
    book_id = new_id()
    title = Path(filename).stem.replace("_", " ").strip() or "Untitled"
    prefix = f"originals/{user.id}/{book_id}"
    source, normalized = f"{prefix}/source{extension}", f"{prefix}/chapters.json"
    parsed = json_bytes(items)
    stored = False
    try:
        with service.db.owner_transaction(user.id) as conn:
            size = len(data) + len(parsed)
            check_storage_quota(conn, user.id, size, service.settings.storage_bytes_per_user)
            book = conn.execute(insert(books).values(
                id=book_id, owner_id=user.id, filename=filename, title=title,
                source_path=source, chapters_path=normalized, size_bytes=size,
            ).returning(books)).one()
            job = service.jobs.enqueue(conn, user, book_id, credential_id=credential_id)
            conn.execute(insert(chapters), [
                {"owner_id": user.id, "book_id": book_id, "number": number,
                 "title": item["title"][:255], "heading": item["heading"][:255]}
                for number, item in enumerate(items, 1)
            ])
            stored = True
            service.storage.write(source, data)
            service.storage.write(normalized, parsed)
    except StorageQuota:
        raise HTTPException(413, "Account storage limit reached") from None
    except Exception:
        if stored:
            service.storage.delete_prefix(prefix)
        raise
    service.wake.set()
    return {"id": book.id, "book_id": book.id, "job_id": job.id, "state": job.state}


@router.get("")
def list_books(limit: int = Query(100, ge=1, le=200), offset: int = Query(0, ge=0),
               user: User = Depends(current_user), service=Depends(get_service)):
    latest_index = (
        select(jobs.c.id).where(
            jobs.c.owner_id == user.id, jobs.c.book_id == books.c.id, jobs.c.type == "index_book",
        ).order_by(jobs.c.created_at.desc(), jobs.c.id.desc()).limit(1).correlate(books).scalar_subquery()
    )
    chapter_count = select(func.count()).select_from(chapters).where(
        chapters.c.owner_id == user.id, chapters.c.book_id == books.c.id,
    ).correlate(books).scalar_subquery()
    query = select(books, jobs.c.id.label("index_job_id"), jobs.c.state, chapter_count.label("chapter_count")).outerjoin(
        jobs, and_(jobs.c.id == latest_index, jobs.c.owner_id == user.id),
    ).where(books.c.owner_id == user.id, books.c.deleted.is_(False))
    with service.db.engine.connect() as conn:
        rows = conn.execute(query.order_by(books.c.created_at.desc(), books.c.id).offset(offset).limit(limit)).all()
    return [public_book(row) for row in rows]


@router.get("/{book_id}")
def get_book(book_id: str, user: User = Depends(current_user), service=Depends(get_service)):
    with service.db.engine.connect() as conn:
        book = owned_book(conn, user.id, book_id)
        job = conn.execute(select(jobs.c.id, jobs.c.state).where(
            jobs.c.owner_id == user.id, jobs.c.book_id == book_id, jobs.c.type == "index_book",
        ).order_by(jobs.c.created_at.desc()).limit(1)).one()
        count = conn.scalar(select(func.count()).select_from(chapters).where(
            chapters.c.owner_id == user.id, chapters.c.book_id == book_id,
        ))
    return {**public_book(book), "index_job_id": job.id, "state": job.state, "chapter_count": count}


@router.delete("/{book_id}", status_code=204)
def delete_book(book_id: str, user: User = Depends(current_user), service=Depends(get_service)):
    with service.db.owner_transaction(user.id) as conn:
        owned_book(conn, user.id, book_id)
        active = conn.execute(select(jobs).where(
            jobs.c.owner_id == user.id, jobs.c.book_id == book_id, jobs.c.state.not_in(TERMINAL),
        )).all()
        for job in active:
            service.jobs.cancel(conn, job)
        conn.execute(update(books).where(books.c.id == book_id, books.c.owner_id == user.id).values(deleted=True))
    service.wake.set()
    return Response(status_code=204)


@router.get("/{book_id}/chapters")
def list_chapters(book_id: str, user: User = Depends(current_user), service=Depends(get_service)):
    with service.db.engine.connect() as conn:
        owned_book(conn, user.id, book_id)
        rows = conn.execute(select(chapters, artifacts.c.version).outerjoin(
            artifacts, and_(artifacts.c.id == chapters.c.latest_artifact_id, artifacts.c.owner_id == user.id),
        ).where(chapters.c.book_id == book_id, chapters.c.owner_id == user.id).order_by(chapters.c.number)).all()
    return [{"number": row.number, "title": row.title, "heading": row.heading,
             "version": row.version, "story_id": f"{book_id}-{row.number}" if row.version else None} for row in rows]


@router.post("/{book_id}/chapters/{number}/generate", status_code=202)
def generate(book_id: str, number: int, request: Generate,
             user: User = Depends(current_user), service=Depends(get_service)):
    with service.db.owner_transaction(user.id) as conn:
        book = owned_book(conn, user.id, book_id)
        number = owned_chapter(conn, user.id, book_id, number).number
        if request.mode == "cinematic" and book.index_path is None:
            raise HTTPException(409, "The book index must finish before generation")
        job = service.jobs.enqueue(conn, user, book_id, chapter=number, **request.model_dump())
    service.wake.set()
    return {"id": job.id, "job_id": job.id, "state": job.state}


@router.get("/{book_id}/chapters/{number}/story")
def story(book_id: str, number: int, user: User = Depends(current_user), service=Depends(get_service)):
    with service.db.engine.connect() as conn:
        artifact = latest_artifact(conn, user.id, book_id, number)
    try:
        contents = service.storage.read(artifact.path)
    except FileNotFoundError:
        raise HTTPException(404, "Story not found") from None
    return Response(contents, media_type="application/json", headers={"ETag": f'"{artifact.content_hash}"'})


def owned_book(conn, owner_id, book_id):
    row = conn.execute(select(books).where(
        books.c.id == book_id, books.c.owner_id == owner_id, books.c.deleted.is_(False),
    )).one_or_none()
    if row is None:
        raise HTTPException(404, "Book not found")
    return row


def owned_chapter(conn, owner_id, book_id, number):
    row = conn.execute(select(chapters).where(
        chapters.c.book_id == book_id, chapters.c.owner_id == owner_id, chapters.c.number == number,
    )).one_or_none() if 0 < number <= 2**31 - 1 else None
    if row is None:
        raise HTTPException(404, "Chapter not found")
    return row


def latest_artifact(conn, owner_id, book_id, number):
    if not 0 < number <= 2**31 - 1:
        raise HTTPException(404, "Story not found")
    row = conn.execute(select(artifacts).join(
        chapters, artifacts.c.id == chapters.c.latest_artifact_id,
    ).join(books, books.c.id == chapters.c.book_id).where(
        books.c.id == book_id, books.c.owner_id == owner_id, books.c.deleted.is_(False),
        chapters.c.owner_id == owner_id, chapters.c.number == number, artifacts.c.owner_id == owner_id,
    )).one_or_none()
    if row is None:
        raise HTTPException(404, "Story not found")
    return row


def public_book(row):
    return {
        "id": row.id, "title": row.title, "filename": row.filename, "created_at": row.created_at,
        "index_job_id": getattr(row, "index_job_id", None), "state": getattr(row, "state", None),
        "chapter_count": getattr(row, "chapter_count", None),
    }
