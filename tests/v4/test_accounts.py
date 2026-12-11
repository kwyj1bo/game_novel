import logging
import time

from cryptography.fernet import Fernet
from sqlalchemy import select, update

from app.v4.auth import COOKIE
from app.v4.config import LOCAL_CREDENTIALS, LOCAL_SECRET, Settings
from app.v4.db import credentials, sessions, users
from app.v4.security import KeyFilter

from .helpers import (
    BASE, KEY, PASSWORD, account, another_client, client_for, generate, indexed_book, settings_for, upload, wait_job,
)


def test_register_login_logout_and_expiry(tmp_path):
    with client_for(settings_for(tmp_path)) as client:
        result = client.post(f"{BASE}/auth/register", json={"email": " ALICE@example.test ", "password": PASSWORD})
        assert result.status_code == 201
        cookie = result.headers["set-cookie"]
        assert "HttpOnly" in cookie and "SameSite=lax" in cookie and "Secure" not in cookie
        user = result.json()
        raw = client.cookies[COOKIE]
        db = client.app.state.v4.db
        with db.engine.connect() as conn:
            assert conn.scalar(select(users.c.password_hash)).startswith("$argon2id$")
            assert conn.scalar(select(sessions.c.token_hash)) != raw
        assert client.get(f"{BASE}/auth/me").json() == user
        assert client.post(f"{BASE}/auth/logout").status_code == 204
        replay = another_client(client)
        replay.cookies.set(COOKIE, raw)
        assert replay.get(f"{BASE}/auth/me").status_code == 401
        assert client.post(f"{BASE}/auth/login", json={"email": user["email"], "password": "wrong"}).status_code == 401
        assert client.post(f"{BASE}/auth/login", json={"email": user["email"], "password": PASSWORD}).json() == user
        with db.engine.begin() as conn:
            conn.execute(update(sessions).values(expires_at=time.time() - 1))
        assert client.get(f"{BASE}/auth/me").status_code == 401


def test_server_config_and_secure_cookie(tmp_path, monkeypatch):
    import fakeredis
    import pytest

    monkeypatch.setenv("V4_MODE", "server")
    monkeypatch.setenv("REDIS_URL", "redis://test")
    monkeypatch.setenv("SECRET_KEY", LOCAL_SECRET)
    monkeypatch.setenv("CREDENTIALS_KEY", LOCAL_CREDENTIALS)
    with pytest.raises(ValueError, match="SECRET_KEY"):
        Settings.from_env()
    monkeypatch.setenv("SECRET_KEY", "test-only-secret-longer-than-32-characters")
    with pytest.raises(ValueError, match="CREDENTIALS_KEY"):
        Settings.from_env()
    settings = settings_for(
        tmp_path, mode="server", redis_url="redis://test", secret_key="test-only-secret-longer-than-32-characters",
        credentials_key=Fernet.generate_key().decode(), owner_funded_emails=frozenset({"alice@example.test"}),
    )
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-test-synthetic-owner")
    with client_for(settings, redis=fakeredis.FakeRedis()) as client:
        result = client.post(f"{BASE}/auth/register", json={"email": "alice@example.test", "password": PASSWORD})
        assert result.status_code == 201 and "Secure" in result.headers["set-cookie"]
        assert upload(client).status_code == 409
        assert client.get(f"{BASE}/auth/me").status_code == 200


def test_credentials_are_encrypted_masked_configurable_and_redacted(tmp_path, caplog):
    class FakeValidator:
        def validate(self, provider, key):
            assert provider == "openai"
            assert key.get_secret_value() == KEY
            logging.getLogger("test-validator").warning("Sensitive %s", key.get_secret_value())
            return True

    with client_for(settings_for(tmp_path), validator=FakeValidator()) as client:
        account(client, credential=False)
        invalid = client.post(f"{BASE}/credentials", json={"provider": "wrong", "api_key": {"x": KEY}})
        assert invalid.status_code == 422 and KEY not in invalid.text
        result = client.post(f"{BASE}/credentials", json={"provider": "openai", "api_key": KEY})
        assert result.status_code == 201 and KEY not in result.text
        credential = result.json()
        assert credential["masked_key"] == "••••0001"
        service = client.app.state.v4
        with service.db.engine.connect() as conn:
            secret = conn.scalar(select(credentials.c.ciphertext))
        assert KEY not in secret
        assert Fernet(service.settings.credentials_key).decrypt(secret.encode()).decode() == KEY
        url = f"{BASE}/credentials/{credential['id']}"
        update_settings = client.put(url, json={"models": {"creative": "test-model"}, "max_usd": 0.25})
        assert update_settings.json()["max_usd"] == 0.25
        assert client.post(f"{url}/validate").json() == {"valid": True}
        assert client.get(f"{BASE}/credentials").json()[0]["models"] == {"creative": "test-model"}
        assert KEY not in caplog.text and "[redacted]" in caplog.text
        assert client.delete(url).status_code == 204
        assert client.get(f"{BASE}/credentials").json() == []

    record = logging.LogRecord("test", logging.ERROR, "", 1, "key: %s", ("sk-ant-synthetic-private",), None)
    assert KeyFilter().filter(record)
    assert record.getMessage() == "key: [redacted]"


def test_no_implicit_owner_fallback(tmp_path, monkeypatch):
    from app.v4.fake_runner import FakeRunner

    class RecordingRunner(FakeRunner):
        def index_book(self, req, progress, cancelled):
            assert req.llm.api_key.get_secret_value() == "sk-ant-test-synthetic-owner"
            return super().index_book(req, progress, cancelled)

    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-test-synthetic-owner")
    settings = settings_for(tmp_path, owner_funded_emails=frozenset({"owner@example.test"}))
    with client_for(settings, runner=RecordingRunner()) as client:
        assert upload(client).status_code == 401
        account(client, credential=False)
        assert upload(client).status_code == 409
        assert client.get(f"{BASE}/books").json() == []
        owner = another_client(client)
        account(owner, "owner", credential=False)
        assert indexed_book(owner)


def test_cross_user_resources_return_404(tmp_path):
    with client_for(settings_for(tmp_path)) as alice:
        account(alice)
        bob = another_client(alice)
        account(bob, "bob")
        book = indexed_book(alice)
        job_id = generate(alice, book).json()["job_id"]
        assert wait_job(alice, job_id)["state"] == "ready"
        story_url = f"{BASE}/books/{book}/chapters/1/story"
        story = alice.get(story_url).json()
        progress = f"{BASE}/progress/{story['id']}"
        assert alice.put(progress, json={"scene": "opening"}).status_code == 200
        assert alice.get(progress).json() == {"scene": "opening"}
        credential = alice.get(f"{BASE}/credentials").json()[0]["id"]
        for url in (f"{BASE}/books/{book}", f"{BASE}/books/{book}/chapters", story_url,
                    f"{BASE}/jobs/{job_id}", f"{BASE}/jobs/{job_id}/events",
                    progress, f"{BASE}/dashboard/jobs/{job_id}"):
            assert bob.get(url).status_code == 404, url
        assert bob.post(f"{BASE}/jobs/{job_id}/cancel").status_code == 404
        assert bob.delete(f"{BASE}/books/{book}").status_code == 404
        assert bob.delete(f"{BASE}/credentials/{credential}").status_code == 404
        assert bob.post(f"{BASE}/credentials/{credential}/validate").status_code == 404
        assert bob.put(progress, json={"scene": "elsewhere"}).status_code == 404
        assert generate(bob, book).status_code == 404
        assert bob.get(f"{BASE}/books").json() == bob.get(f"{BASE}/jobs").json() == bob.get(f"{BASE}/usage").json() == []
        assert alice.get(f"{BASE}/books").json()[0]["id"] == book


def test_public_demo_and_private_demo_progress(tmp_path):
    settings = settings_for(tmp_path)
    settings.demos_dir.mkdir()
    (settings.demos_dir / "sample.story.json").write_text('{"title":"A short story","id":"sample"}')
    with client_for(settings) as client:
        demos = client.get(f"{BASE}/demos").json()
        assert demos == [{"id": "sample", "story_id": "demo-sample", "title": "A short story"}]
        assert client.get(f"{BASE}/demos/sample/story").json()["title"] == "A short story"
        assert client.get(f"{BASE}/demos/..%2Fsample/story").status_code == 404
        assert client.get(f"{BASE}/books").status_code == 401
        assert client.put(f"{BASE}/progress/demo-sample", json={"beat": 2}).status_code == 401
        account(client)
        assert client.put(f"{BASE}/progress/demo-sample", json={"beat": 2}).status_code == 200
        bob = another_client(client)
        account(bob, "bob")
        assert bob.get(f"{BASE}/progress/demo-sample").status_code == 404
        assert client.get(f"{BASE}/progress/demo-sample").json() == {"beat": 2}


def test_main_mount_does_not_expose_v4_database_through_legacy_library(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from app.main import app

    library = tmp_path / "library"
    private = library / "v4"
    monkeypatch.setenv("NOVEL_LIBRARY", str(library))
    monkeypatch.setenv("V4_MODE", "local")
    monkeypatch.setenv("V4_PIPELINE", "fake")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{private / 'v4.db'}")
    monkeypatch.setenv("STORAGE_URL", str(private / "storage"))
    monkeypatch.setenv("V4_WORK_DIR", str(private / "work"))
    with TestClient(app) as client:
        account(client)
        assert (private / "v4.db").exists()
        assert client.get("/api/library/v4/v4.db").status_code == 404
        assert client.get("/api/library/V4/V4.DB").status_code == 404
        assert client.get("/api/library").status_code == 200
        assert client.get("/api/v4/auth/me").status_code == 200
