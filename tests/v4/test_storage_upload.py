import json
import time

import boto3
import fitz
import pytest
from moto import mock_aws
from sqlalchemy import select

from app.v4.db import books, checkpoints
from app.v4.storage import LocalStorage, S3Storage, publish_bundle

from .helpers import BASE, BOOK, account, client_for, generate, indexed_book, settings_for, upload, wait_job


@pytest.mark.parametrize(("name", "data", "expected"), [
    ("bad.zip", b"x", 400),
    ("bad.txt", b"\0\1some text", 400),
    ("bad.txt", b"\x89PNG\r\n\x1a\nzip", 400),
    ("bad.pdf", b"%PDF-1.4\nbogus\n%%EOF", 400),
    ("../escaped.txt", BOOK, 400),
    ("..\\escaped.txt", BOOK, 400),
    ("too-large.txt", b"x" * 3000, 413),
    ("empty.txt", b"   ", 422),
])
def test_invalid_uploads_do_not_create_records(tmp_path, name, data, expected):
    with client_for(settings_for(tmp_path, upload_bytes=2048)) as client:
        account(client)
        assert upload(client, filename=name, data=data).status_code == expected
        assert client.get(f"{BASE}/books").json() == []
        assert not (tmp_path / "storage").exists()


def test_pdf_type_page_limit_and_chapter_limit(tmp_path):
    with fitz.open() as doc:
        lines = ["Chapter One", "The Pier", "A boat came in.", "The bell rang.",
                 "The keeper waved.", "The light faded.", "The water calmed."]
        for i in range(2):
            page = doc.new_page()
            for y, line in enumerate(lines):
                page.insert_text((40, 40 + y * 30), line)
        pdf = doc.tobytes()
        doc.delete_page(1)
        single_page = doc.tobytes()
    with client_for(settings_for(tmp_path, upload_pages=1)) as client:
        account(client)
        assert upload(client, filename="book.pdf", data=pdf).status_code == 413
    with client_for(settings_for(tmp_path, upload_pages=2, upload_chapters=1)) as client:
        assert client.post(f"{BASE}/auth/login", json={
            "email": "alice@example.test", "password": "a long test password",
        }).status_code == 200
        assert upload(client, filename="book.pdf", data=pdf).status_code == 413
        response = upload(client, filename="book.pdf", data=single_page)
        assert response.status_code == 202
        assert wait_job(client, response.json()["job_id"])["state"] == "ready"


def test_text_character_limit(tmp_path):
    with client_for(settings_for(tmp_path, upload_chars=25)) as client:
        account(client)
        assert upload(client).status_code == 413


def test_delete_hides_book_and_purges_objects(tmp_path):
    with client_for(settings_for(tmp_path)) as client:
        account(client)
        book = indexed_book(client)
        job_id = generate(client, book).json()["id"]
        assert wait_job(client, job_id)["state"] == "ready"
        db = client.app.state.v4.db
        with db.engine.connect() as conn:
            marker = conn.scalar(select(checkpoints.c.path).where(checkpoints.c.job_id == job_id))
        assert client.delete(f"{BASE}/books/{book}").status_code == 204
        assert client.get(f"{BASE}/books/{book}").status_code == 404
        assert client.get(f"{BASE}/jobs/{job_id}").status_code == 404
        assert client.get(f"{BASE}/books/{book}/chapters/1/story").status_code == 404
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            with db.engine.connect() as conn:
                purged = conn.scalar(select(books.c.purged).where(books.c.id == book))
                if purged:
                    assert conn.scalar(select(checkpoints.c.path).where(checkpoints.c.job_id == job_id)) is None
                    break
            time.sleep(0.02)
        else:
            pytest.fail("The deleted book was not purged")
        from pathlib import Path

        assert not Path(marker).exists()
        assert not list((tmp_path / "storage").rglob("*.json"))


def test_atomic_publish_preserves_previous_story(tmp_path):
    class InterruptedStorage(LocalStorage):
        interrupt = False

        def copy(self, source, destination):
            if self.interrupt and destination.endswith("/story.json"):
                raise OSError("simulated failure before the pointer update")
            super().copy(source, destination)

    settings = settings_for(tmp_path)
    storage = InterruptedStorage(tmp_path / "storage")
    with client_for(settings, storage=storage) as client:
        account(client)
        book = indexed_book(client)
        job = generate(client, book, preset="preview").json()["id"]
        assert wait_job(client, job)["state"] == "ready"
        url = f"{BASE}/books/{book}/chapters/1/story"
        earlier = client.get(url)
        storage.interrupt = True
        job = generate(client, book, preset="cinematic").json()["id"]
        assert wait_job(client, job)["state"] == "failed"
        after = client.get(url)
        assert after.content == earlier.content
        assert after.headers["etag"] == earlier.headers["etag"]
        assert not list((tmp_path / "storage" / "staging").rglob("*.json"))
        assert len(list((tmp_path / "storage" / "bundles").rglob("*.json"))) == 2


@mock_aws
def test_s3_content_addressed_bundle_and_namespace():
    client = boto3.client("s3", region_name="us-east-1")
    client.create_bucket(Bucket="novel-test")
    storage = S3Storage("novel-test", client=client)
    bundle = publish_bundle(storage, "alice", "my-book", 1, {"title": "A story"}, {"calls": 0})
    assert bundle.path == f"bundles/alice/my-book/1/{bundle.content_hash[:12]}/story.json"
    assert json.loads(storage.read(bundle.path)) == {"title": "A story"}
    assert json.loads(storage.read(bundle.path.replace("story.json", "report.json"))) == {"calls": 0}
    with pytest.raises(ValueError):
        storage.write("a/../../private.json", b"no")
    with pytest.raises(ValueError):
        publish_bundle(storage, "../bob", "my-book", 1, {}, {})
    assert all(key["Key"].startswith("bundles/alice/") for key in
               client.list_objects_v2(Bucket="novel-test")["Contents"])
    storage.delete_prefix("bundles/alice/my-book")
    with pytest.raises(FileNotFoundError):
        storage.read(bundle.path)
