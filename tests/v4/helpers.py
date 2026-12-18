import time
from dataclasses import replace
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.v4.api import install
from app.v4.config import Settings

BASE = "/api/v4"
PASSWORD = "a long test password"
BOOK = (Path(__file__).parents[1] / "pipeline" / "fixtures" / "lighthouse.txt").read_bytes()
KEY = "sk-test-synthetic-0001"


def settings_for(tmp_path, **changes):
    settings = Settings(
        database_url=f"sqlite:///{tmp_path / 'test.db'}", storage_url=str(tmp_path / "storage"),
        work_dir=tmp_path / "work", demos_dir=tmp_path / "demos", pipeline="fake",
        dispatch_seconds=0.025, retry_seconds=0.05, heartbeat_seconds=0.05, stale_seconds=30,
        ip_rate=2000, user_rate=1000,
    )
    return replace(settings, **changes)


def client_for(settings, **options):
    app = FastAPI()
    install(app, settings=settings, **options)
    return TestClient(app, base_url="https://testserver")


def account(client, name="alice", *, credential=True):
    result = client.post(f"{BASE}/auth/register", json={"email": f"{name}@example.test", "password": PASSWORD})
    assert result.status_code == 201, result.text
    if credential:
        result_key = client.post(f"{BASE}/credentials", json={"provider": "fake", "api_key": KEY})
        assert result_key.status_code == 201, result_key.text
    return result.json()


def upload(client, *, filename="lighthouse.txt", data=BOOK):
    return client.post(f"{BASE}/books", files={"file": (filename, data)})


def indexed_book(client):
    result = upload(client)
    assert result.status_code == 202, result.text
    body = result.json()
    assert wait_job(client, body["job_id"])["state"] == "ready"
    return body["book_id"]


def generate(client, book_id, *, preset="standard", mode="cinematic", **extra):
    return client.post(f"{BASE}/books/{book_id}/chapters/1/generate",
                       json={"preset": preset, "mode": mode, **extra})


def wait_job(client, job_id, states=("ready", "failed", "cancelled"), timeout=12):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        reply = client.get(f"{BASE}/jobs/{job_id}")
        assert reply.status_code == 200, reply.text
        job = reply.json()
        if job["state"] in states:
            return job
        time.sleep(0.015)
    raise AssertionError(f"Job did not reach {states}: {job}")


def another_client(client):
    return TestClient(client.app, base_url=str(client.base_url))
