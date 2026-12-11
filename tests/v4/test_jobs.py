import hashlib
import json
import sqlite3
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path

import fakeredis
from rq import SimpleWorker
from rq.serializers import JSONSerializer
from sqlalchemy import insert, update

from app.v4 import worker
from app.v4.db import Database, checkpoints, jobs
from app.v4.fake_runner import FakeRunner
from app.v4.runners import BUILD_STAGES, TransientError
from app.v4.service import Service
from app.v4.storage import json_bytes

from .helpers import (
    BASE, KEY, PASSWORD, account, another_client, client_for, generate, indexed_book, settings_for, upload, wait_job,
)


def test_job_lifecycle_events_dedupe_and_dashboard(tmp_path):
    class PrivateReport(FakeRunner):
        def build_chapter(self, req, progress, cancelled):
            result = super().build_chapter(req, progress, cancelled)
            result.report.update(
                prompts=["private material"],
                stages={"writing": {"seconds": 2, "details": "private material"}},
                validation={"errors": 2, "notes": ["private material"]}, repairs={"attempts": 2},
            )
            return result

    with client_for(settings_for(tmp_path), runner=PrivateReport(delay=0.02)) as client:
        account(client)
        book = indexed_book(client)
        with ThreadPoolExecutor(max_workers=4) as pool:
            replies = list(pool.map(lambda _: generate(client, book).json(), range(4)))
        job_id = replies[0]["job_id"]
        assert {response["job_id"] for response in replies} == {job_id}
        job = wait_job(client, job_id)
        assert job["state"] == "ready"
        assert job["progress"]["finished_stages"] == job["progress"]["total_stages"] == len(BUILD_STAGES)
        assert generate(client, book).json()["job_id"] == job_id
        assert len(client.get(f"{BASE}/jobs").json()) == 2
        endpoint = f"{BASE}/jobs/{job_id}/events"
        events = client.get(endpoint).json()
        sequence = [event["id"] for event in events]
        assert sequence == list(range(1, len(events) + 1))
        assert list(dict.fromkeys(event["stage"] for event in events)) == ["queued", *BUILD_STAGES, "ready"]
        assert events[0]["stage"] == "queued"
        assert client.get(endpoint, params={"after": sequence[-2]}).json() == events[-1:]
        for stage in BUILD_STAGES:
            units = [event["done"] for event in events if event["stage"] == stage]
            assert units == sorted(units) and units[-1] > 0
        dashboard = client.get(f"{BASE}/dashboard/jobs/{job_id}")
        assert dashboard.json()["usage"]["input_tokens"] == 22
        assert dashboard.json()["validation"] == {"errors": 2}
        assert dashboard.json()["repairs"] == {"attempts": 2}
        assert dashboard.json()["stages"]["writing"]["seconds"] == 2
        assert "private material" not in dashboard.text
        assert len(client.get(f"{BASE}/usage").json()) == 2
        story = client.get(f"{BASE}/books/{book}/chapters/1/story").json()
        assert story["version"] == 4 and story["actors"]["reader"]["name"] == "Reader"


def test_deduplication_uses_resolved_credential(tmp_path):
    settings = settings_for(tmp_path)
    with client_for(settings) as client:
        user = account(client)
        book = indexed_book(client)
        fake_id = client.get(f"{BASE}/credentials").json()[0]["id"]
        first = generate(client, book, credential_id=fake_id).json()["job_id"]
        assert wait_job(client, first)["state"] == "ready"
        assert generate(client, book).json()["job_id"] == first

        # Existing jobs have keys that predate credential-aware deduplication.
        scope = [user["id"], book, 1, "cinematic", "standard", settings.pipeline_version]
        key = hashlib.sha256(json_bytes(scope)).hexdigest()
        with client.app.state.v4.db.engine.begin() as conn:
            conn.execute(update(jobs).where(jobs.c.id == first).values(idempotency_key=key))
        assert generate(client, book, credential_id=fake_id).json()["job_id"] == first

        credential = client.post(f"{BASE}/credentials", json={"provider": "openai", "api_key": KEY})
        assert credential.status_code == 201
        openai_id = credential.json()["id"]
        second = generate(client, book, credential_id=openai_id).json()["job_id"]
        assert second != first
        assert generate(client, book).json()["job_id"] == second
        assert generate(client, book, credential_id=fake_id).json()["job_id"] == first
        assert wait_job(client, second)["state"] == "ready"


def test_cancel_running_and_release_quota(tmp_path):
    with client_for(settings_for(tmp_path, concurrent_jobs=1), runner=FakeRunner(delay=0.04)) as client:
        account(client)
        book = indexed_book(client)
        job = generate(client, book).json()["job_id"]
        assert wait_job(client, job, ("planning", "retrieving", "writing"))["state"] != "queued"
        assert generate(client, book, preset="preview").status_code == 429
        assert client.post(f"{BASE}/jobs/{job}/cancel").json()["cancel_requested"]
        assert wait_job(client, job)["state"] == "cancelled"
        assert client.get(f"{BASE}/books/{book}/chapters/1/story").status_code == 404
        fresh = generate(client, book).json()["job_id"]
        assert fresh != job
        assert wait_job(client, fresh)["state"] == "ready"


def test_daily_quota_is_per_account(tmp_path):
    with client_for(settings_for(tmp_path, daily_jobs=2)) as client:
        account(client)
        book = indexed_book(client)
        job = generate(client, book).json()["job_id"]
        assert wait_job(client, job)["state"] == "ready"
        assert generate(client, book).json()["job_id"] == job
        assert generate(client, book, preset="preview").status_code == 429
        bob = another_client(client)
        account(bob, "bob")
        assert indexed_book(bob)


def test_stale_restart_resumes_checkpoint_and_stops_at_limit(tmp_path, monkeypatch):
    class ResumeRunner(FakeRunner):
        def build_chapter(self, req, progress, cancelled):
            assert json.loads((req.checkpoint_dir / "planning.json").read_text()) == {"done": 2}
            assert not (req.checkpoint_dir / "partial.json").exists()
            with closing(sqlite3.connect(req.checkpoint_dir / "graph.sqlite")) as graph:
                assert graph.execute("SELECT node FROM finished").fetchall() == [("planning",)]
            cache_entry = req.checkpoint_dir / "llm_cache" / "answer.json"
            assert json.loads(cache_entry.read_text()) == {"text": "cached answer"}
            return super().build_chapter(req, progress, cancelled)

    monkeypatch.setattr(Service, "dispatch", lambda _: None)
    settings = settings_for(tmp_path, max_retries=1)
    with client_for(settings) as client:
        owner = account(client)["id"]
        body = upload(client).json()
        service = client.app.state.v4
        service.executor.run(body["job_id"])
        book = body["book_id"]
        build_id = generate(client, book).json()["id"]
        stale = service.jobs.claim(build_id)
        assert stale.attempt == 1
        service.jobs.track(stale, "planning", {"done": 2, "total": 2})
        marker = Path(settings.work_dir / "simulated" / "checkpoints")
        marker.mkdir(parents=True)
        (marker / "planning.json").write_text('{"done":2}')
        (marker / "partial.json").write_text('{"incomplete":')
        cache = marker / "llm_cache"
        cache.mkdir()
        (cache / "answer.json").write_text('{"text":"cached answer"}')
        with service.db.engine.begin() as conn:
            conn.execute(insert(checkpoints).values(owner_id=owner, job_id=build_id, path=str(marker)))
        exhausted = generate(client, book, preset="preview").json()["id"]
        service.jobs.claim(exhausted)
        with service.db.engine.begin() as conn:
            conn.execute(update(jobs).where(jobs.c.id == exhausted).values(attempt=2))

    database = Database(settings.database_url)
    with database.engine.begin() as conn:
        conn.execute(update(jobs).where(jobs.c.id.in_((build_id, exhausted))).values(heartbeat_at=time.time() - 1000))
    database.engine.dispose()
    with (
        closing(sqlite3.connect(marker / "graph.sqlite")) as graph,
        client_for(settings, runner=ResumeRunner()) as client,
    ):
        graph.execute("PRAGMA journal_mode = WAL")
        graph.execute("CREATE TABLE finished (node TEXT)")
        graph.execute("INSERT INTO finished VALUES ('planning')")
        graph.commit()
        assert (marker / "graph.sqlite-wal").stat().st_size > 0
        graph.execute("INSERT INTO finished VALUES ('writing')")
        assert client.post(f"{BASE}/auth/login", json={"email": "alice@example.test", "password": PASSWORD}).status_code == 200
        service = client.app.state.v4
        assert wait_job(client, build_id, ("queued",))["error"] == "stale_worker"
        assert wait_job(client, exhausted)["state"] == "failed"
        assert service.jobs.cancelled(stale)
        assert not service.jobs.track(stale, "writing", {"done": 1, "total": 1})
        time.sleep(settings.retry_seconds + 0.02)
        service.executor.run(build_id)
        final = wait_job(client, build_id)
        assert final["state"] == "ready" and final["attempt"] == 2


def test_transient_retry_uses_backoff(tmp_path):
    class FlakyRunner(FakeRunner):
        attempts = 0

        def build_chapter(self, req, progress, cancelled):
            self.attempts += 1
            if self.attempts == 1:
                raise TransientError()
            return super().build_chapter(req, progress, cancelled)

    with client_for(settings_for(tmp_path, retry_seconds=0.125), runner=FlakyRunner()) as client:
        account(client)
        book = indexed_book(client)
        build_id = generate(client, book).json()["id"]
        assert wait_job(client, build_id)["attempt"] == 2
        events = client.get(f"{BASE}/jobs/{build_id}/events").json()
        retry, resumption = events[1:3]
        assert retry["stage"] == "queued" and retry["attempt"] == 1
        assert resumption["created_at"] - retry["created_at"] >= 0.12


def test_reported_cost_counts_against_budget_across_retries(tmp_path):
    class MeteredRunner(FakeRunner):
        attempts = 0

        def build_chapter(self, req, progress, cancelled):
            self.attempts += 1
            if self.attempts == 1:
                assert req.budget.max_usd == 0.25
                error = TransientError()
                error.report = {"usage": {"calls": 1, "estimated_usd": 0.2}}
                raise error
            assert 0.049 < req.budget.max_usd < 0.051
            return super().build_chapter(req, progress, cancelled)

    with client_for(settings_for(tmp_path), runner=MeteredRunner()) as client:
        account(client)
        credential = client.get(f"{BASE}/credentials").json()[0]["id"]
        assert client.put(f"{BASE}/credentials/{credential}", json={"max_usd": 0.25}).status_code == 200
        book = indexed_book(client)
        build_id = generate(client, book).json()["id"]
        assert wait_job(client, build_id)["state"] == "ready"
        amounts = client.get(f"{BASE}/dashboard/jobs/{build_id}").json()["usage"]
        assert amounts["calls"] == 2 and amounts["estimated_usd"] == 0.2


def test_rq_and_redis_rate_limits_with_fakeredis(tmp_path, monkeypatch):
    from app.v4.rate_limit import RateLimiter

    redis = fakeredis.FakeRedis()
    limiter = RateLimiter(redis)
    assert limiter.allow("ip:one", 2)
    assert RateLimiter(redis).allow("ip:one", 2)
    assert not limiter.allow("ip:one", 2)
    assert limiter.allow("ip:two", 2)

    settings = settings_for(tmp_path, redis_url="redis://test")
    monkeypatch.setattr(worker.Settings, "from_env", lambda: settings_for(tmp_path))
    with client_for(settings, redis=redis) as client:
        account(client)
        book = upload(client).json()
        service = client.app.state.v4
        deadline = time.monotonic() + 5
        while not service.queue.count and time.monotonic() < deadline:
            time.sleep(0.02)
        delivery, = service.queue.jobs
        assert list(delivery.args) == [book["job_id"]]
        assert not delivery.kwargs
        assert SimpleWorker([service.queue], connection=redis, serializer=JSONSerializer).work(burst=True)
        assert wait_job(client, book["job_id"])["state"] == "ready"


def test_deterministic_mode_runs_the_rule_pipeline(tmp_path, monkeypatch):
    from pipeline import director

    def unexpected_model():
        raise AssertionError("The rule pipeline tried to call a model")

    monkeypatch.setenv("NOVEL_ASSET_AI", "1")
    monkeypatch.setattr(director, "default_director", lambda _: unexpected_model())
    with client_for(settings_for(tmp_path)) as client:
        account(client)
        book = indexed_book(client)
        response = generate(client, book, mode="deterministic")
        assert response.status_code == 202
        job = wait_job(client, response.json()["job_id"])
        assert job["state"] == "ready" and job["mode"] == "deterministic"
        story = client.get(f"{BASE}/books/{book}/chapters/1/story").json()
        assert story["title"] == "The Keeper's Hall"
        assert any("choice" in scene for scene in story["scenes"].values())
        assert client.get(f"{BASE}/dashboard/jobs/{response.json()['job_id']}").json()["usage"]["calls"] == 0


def test_concurrent_playback_and_generation(tmp_path):
    with client_for(settings_for(tmp_path, workers=5), runner=FakeRunner(delay=0.02)) as first:
        clients = [first, another_client(first), another_client(first)]
        books = []
        for index, client in enumerate(clients):
            account(client, f"reader{index}")
            book = indexed_book(client)
            books.append(book)
            baseline = generate(client, book, preset="preview").json()["id"]
            assert wait_job(client, baseline)["state"] == "ready"

        def play(index):
            reader = index % len(clients)
            book = books[reader]
            started = time.monotonic()
            response = clients[reader].get(f"{BASE}/books/{book}/chapters/1/story")
            elapsed = time.monotonic() - started
            assert response.status_code == 200 and response.json()["id"] == f"{book}-1"
            return elapsed

        def build(index):
            reader = index % len(clients)
            preset = "standard" if index < 3 else "cinematic"
            reply = generate(clients[reader], books[reader], preset=preset)
            assert reply.status_code == 202, reply.text
            return reader, reply.json()["job_id"]

        started = time.monotonic()
        with ThreadPoolExecutor(max_workers=25) as pool:
            generations = [pool.submit(build, index) for index in range(5)]
            playbacks = [pool.submit(play, index) for index in range(20)]
            jobs = [task.result() for task in generations]
            durations = [task.result() for task in playbacks]
        playback_seconds = time.monotonic() - started
        assert len({job_id for _, job_id in jobs}) == 5
        for reader, job_id in jobs:
            assert wait_job(clients[reader], job_id)["state"] == "ready"
            other = clients[(reader + 1) % len(clients)]
            assert other.get(f"{BASE}/jobs/{job_id}").status_code == 404
            assert other.get(f"{BASE}/books/{books[reader]}/chapters/1/story").status_code == 404
        print(f"20 playback requests completed in {playback_seconds:.3f}s "
              f"(slowest {max(durations):.3f}s). Five jobs and playback completed in {time.monotonic() - started:.3f}s.")
