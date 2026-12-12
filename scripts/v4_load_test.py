"""Run concurrent fake-pipeline workflows against an isolated local uvicorn API."""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import math
import os
import platform
import socket
import subprocess
import sys
import tempfile
import time
from collections import Counter
from contextlib import AsyncExitStack
from datetime import datetime, timezone
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "demos/books/gift-of-the-magi/source.txt"
BASE = "/api/v4"
sys.path.insert(0, str(ROOT))


class LoadTest:
    """Keep raw request timings and terminal job states, including failures."""

    def __init__(self, origin: str, clients: int, timeout: float, poll_seconds: float):
        self.origin, self.clients = origin, clients
        self.timeout, self.poll_seconds = timeout, poll_seconds
        self.requests: list[dict] = []
        self.jobs: list[dict] = []
        self.source = SOURCE.read_bytes()
        self.started = 0.0

    async def run(self) -> dict:
        async with AsyncExitStack() as stack:
            clients = [await stack.enter_async_context(httpx.AsyncClient(
                base_url=self.origin, headers={"Origin": self.origin}, trust_env=False, timeout=self.timeout,
            )) for _ in range(self.clients)]
            self.started = time.perf_counter()
            workflows = await asyncio.gather(*(self.workflow(client, i) for i, client in enumerate(clients)))
            wall = time.perf_counter() - self.started
        ready = Counter(job["type"] for job in self.jobs if job["state"] == "ready")
        return {
            "clients": self.clients, "successful_clients": sum(w["success"] for w in workflows),
            "failed_clients": sum(not w["success"] for w in workflows), "wall_seconds": wall,
            "ready_jobs": sum(ready.values()), "ready_jobs_by_type": dict(ready),
            "jobs_per_minute": sum(ready.values()) * 60 / wall,
            "chapter_jobs_per_minute": ready["build_chapter"] * 60 / wall,
            "successful_requests": sum(r["success"] for r in self.requests),
            "failed_requests": sum(not r["success"] for r in self.requests),
            "endpoints": self.summarize(), "workflows": workflows, "jobs": self.jobs,
            "requests": self.requests,
        }

    async def workflow(self, client: httpx.AsyncClient, number: int) -> dict:
        started = time.perf_counter()
        stage = "register"
        try:
            await self.request(client, number, stage, "POST", f"{BASE}/auth/register", 201,
                               json={"email": f"load-{number}@example.test", "password": "offline load test password"})
            stage = "credential"
            await self.request(client, number, stage, "POST", f"{BASE}/credentials", 201,
                               json={"provider": "fake", "api_key": "fake-load-test-credential"})
            stage = "upload"
            upload = await self.request(client, number, stage, "POST", f"{BASE}/books", 202,
                                        files={"file": ("gift-of-the-magi.txt", self.source, "text/plain")})
            stage = "index_job"
            await self.wait_job(client, number, upload["job_id"], "index_book")
            chapter = f"{BASE}/books/{upload['book_id']}/chapters/1"
            stage = "generate"
            build = await self.request(client, number, stage, "POST", f"{chapter}/generate", 202,
                                       json={"mode": "cinematic", "preset": "standard"})
            stage = "build_job"
            await self.wait_job(client, number, build["job_id"], "build_chapter")
            stage = "story"
            story = await self.request(client, number, stage, "GET", f"{chapter}/story", 200)
            if (story.get("meta", {}).get("generator") != "v4-fake-runner"
                    or story.get("start") not in story.get("scenes", {})):
                raise RuntimeError("Response is not a playable fake-pipeline story")
            return {"client": number, "success": True, "seconds": time.perf_counter() - started}
        except (httpx.HTTPError, RuntimeError, ValueError, KeyError) as error:
            return {"client": number, "success": False, "stage": stage,
                    "seconds": time.perf_counter() - started, "error": str(error)}

    async def request(self, client, number, endpoint, method, path, expected, **kwargs):
        started = time.perf_counter()
        record = {"client": number, "endpoint": endpoint, "method": method, "path": path,
                  "offset_seconds": started - self.started, "status": None, "success": False}
        try:
            response = await client.request(method, path, **kwargs)
            record.update(status=response.status_code, success=response.status_code == expected)
            if not record["success"]:
                record["error"] = response.text[:500]
                raise RuntimeError(f"{endpoint}: HTTP {response.status_code}: {response.text[:500]}")
            return response.json()
        except httpx.HTTPError as error:
            record["error"] = str(error)
            raise
        finally:
            record["seconds"] = time.perf_counter() - started
            self.requests.append(record)

    async def wait_job(self, client, number, job_id, job_type):
        started = time.perf_counter()
        record = {"client": number, "job_id": job_id, "type": job_type, "state": "unobserved"}
        try:
            while time.perf_counter() - started < self.timeout:
                job = await self.request(client, number, "poll_job", "GET", f"{BASE}/jobs/{job_id}", 200)
                record.update(state=job["state"], attempt=job["attempt"], error=job["error"])
                if job["state"] == "ready":
                    return
                if job["state"] in ("failed", "cancelled"):
                    raise RuntimeError(f"{job_type}: {job['state']}: {job['error']}")
                await asyncio.sleep(self.poll_seconds)
            raise RuntimeError(f"{job_type} timed out in state {record['state']}")
        finally:
            record["observed_wait_seconds"] = time.perf_counter() - started
            self.jobs.append(record)

    def summarize(self) -> dict:
        endpoints = {}
        for name in ("register", "credential", "upload", "poll_job", "generate", "story"):
            rows = [r for r in self.requests if r["endpoint"] == name]
            ms = [r["seconds"] * 1000 for r in rows]
            endpoints[name] = {
                "requests": len(rows), "successes": sum(r["success"] for r in rows),
                "failures": sum(not r["success"] for r in rows),
                "status_counts": dict(Counter(str(r["status"]) for r in rows)),
                "p50_ms": percentile(ms, 0.5), "p95_ms": percentile(ms, 0.95), "max_ms": max(ms, default=None),
            }
        return endpoints


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--clients", type=int, default=20)
    parser.add_argument("--port", type=int, default=0, help="0 selects an unused loopback port")
    parser.add_argument("--timeout", type=float, default=120)
    parser.add_argument("--poll-seconds", type=float, default=0.5)
    parser.add_argument("--output", type=Path, default=ROOT / "docs/evidence/load_test.json")
    args = parser.parse_args()
    if args.clients < 1 or args.timeout <= 0 or args.poll_seconds <= 0:
        parser.error("clients, timeout, and poll-seconds must be positive")
    overall = time.perf_counter()
    report = {"timestamp_utc": datetime.now(timezone.utc).isoformat(),
              "command": " ".join(["python", *sys.argv]), "python": platform.python_version(),
              "platform": platform.platform(), "logical_cpus": os.cpu_count(), "requested_clients": args.clients,
              "source": str(SOURCE.relative_to(ROOT)), "source_bytes": SOURCE.stat().st_size,
              "source_sha256": hashlib.sha256(SOURCE.read_bytes()).hexdigest(),
              "caveat": "One laptop, one uvicorn process, SQLite WAL, thread workers, fake pipeline. Not production or model throughput.",
              "method": {
                  "concurrency": "N independent cookie sessions start together, each with one sequential workflow; no request retries",
                  "latency": "Client elapsed request/response time in milliseconds, including failed attempts; nearest-rank percentiles",
                  "wall_seconds": "All client workflows after server readiness and HTTP client creation, through final story fetch",
                  "total_wall_seconds": "Server startup, client workflows, server shutdown, and temporary data deletion",
                  "jobs_per_minute": "Index plus chapter jobs observed ready / client workflow wall time * 60",
                  "chapter_jobs_per_minute": "Chapter jobs observed ready / client workflow wall time * 60",
                  "startup": "Readiness GET /api/v4/demos is outside endpoint statistics",
                  "fake_usage": "FakeRunner emits synthetic usage counters; these are not actual model calls",
              }}
    try:
        run_server(args, report, overall)
    except Exception as error:
        report["error"] = f"{type(error).__name__}: {error}"
    report["total_wall_seconds"] = time.perf_counter() - overall
    directory = report.get("temporary_data_dir")
    report["temporary_data_removed"] = directory is None or not Path(directory).exists()
    report["status"] = "completed" if "measurement" in report else "not_measured"
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2) + "\n")
    measurement = report.get("measurement", {})
    print(json.dumps({"output": str(args.output), "status": report["status"],
                      **{k: v for k, v in measurement.items() if k not in ("requests", "jobs", "workflows")},
                      "error": report.get("error"), "server_exit_code": report.get("server_exit_code")}, indent=2))
    if report.get("error") or measurement.get("failed_clients") or report.get("server_exit_code") != 0:
        raise SystemExit(1)


def run_server(args, report: dict, overall: float) -> None:
    """Own the listening socket and server lifetime, even when the test fails."""
    from app.v4.config import Environment

    defaults = Environment.defaults()
    with tempfile.TemporaryDirectory(prefix="v4-load-") as directory, socket.socket() as listener:
        root = Path(directory)
        report["temporary_data_dir"] = "<temporary directory, deleted after the run>"
        env = server_environment(root)
        listener.bind(("127.0.0.1", args.port))
        listener.listen(128)
        origin = f"http://127.0.0.1:{listener.getsockname()[1]}"
        command = [sys.executable, "-m", "uvicorn", "app.main:app", "--fd", str(listener.fileno()),
                   "--workers", "1", "--no-access-log"]
        report.update(origin=origin, server_command=["python", *command[1:]], server_environment=public_env(env, root),
                      settings={**{key: defaults[key] for key in ("workers", "ip_rate", "user_rate", "dispatch_seconds")},
                                "poll_seconds": args.poll_seconds, "timeout_seconds": args.timeout})
        with (root / "server.log").open("w+") as log:
            process = subprocess.Popen(command, cwd=ROOT, env=env, pass_fds=(listener.fileno(),),
                                       stdout=log, stderr=subprocess.STDOUT)
            listener.close()
            try:
                asyncio.run(wait_server(origin, process))
                report["startup_seconds"] = time.perf_counter() - overall
                report["measurement"] = asyncio.run(LoadTest(
                    origin, args.clients, args.timeout, args.poll_seconds,
                ).run())
            except Exception as error:
                report["error"] = f"{type(error).__name__}: {error}"
            finally:
                process.terminate()
                try:
                    process.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
                log.seek(0)
                report.update(server_exit_code=process.returncode, server_log=log.read())


def public_env(env: dict[str, str], root: Path) -> dict[str, str]:
    """The environment as recorded in the report: no local paths (home folder,
    PATH, temporary directory) in a file that is committed."""
    out = {}
    for key, value in env.items():
        if key in ("PATH", "HOME", "TMPDIR"):
            out[key] = "<local>"
        else:
            out[key] = value.replace(str(root), "<tmp>")
    return out


def server_environment(root: Path) -> dict[str, str]:
    """Exclude inherited provider keys, Redis, and developer configuration."""
    env = {key: os.environ[key] for key in ("PATH", "HOME", "TMPDIR", "LANG") if key in os.environ}
    env.update(V4_MODE="local", V4_PIPELINE="fake", DATABASE_URL=f"sqlite:///{root / 'v4.db'}",
               STORAGE_URL=str(root / "storage"), V4_WORK_DIR=str(root / "work"),
               V4_DEMOS_DIR=str(root / "demos"), NOVEL_EMBEDDINGS="0", PYTHONUTF8="1",
               HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1")
    return env


async def wait_server(origin: str, process) -> None:
    deadline = time.perf_counter() + 60
    async with httpx.AsyncClient(trust_env=False, timeout=1) as client:
        while time.perf_counter() < deadline:
            if process.poll() is not None:
                raise RuntimeError("uvicorn exited before becoming ready")
            try:
                if (await client.get(f"{origin}{BASE}/demos", headers={"Origin": origin})).status_code == 200:
                    return
            except httpx.HTTPError:
                pass
            await asyncio.sleep(0.1)
    raise RuntimeError("uvicorn startup timed out")


def percentile(values: list[float], fraction: float) -> float | None:
    """Nearest-rank percentile over all attempts, including failed requests."""
    return sorted(values)[max(0, math.ceil(len(values) * fraction) - 1)] if values else None


if __name__ == "__main__":
    main()
