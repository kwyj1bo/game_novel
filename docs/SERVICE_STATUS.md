# V4 service status

The worktree on `v4-backend-infra` contains the multi-user API at `/api/v4`. It provides Argon2 authentication, revocable sessions, encrypted provider credentials, per-account quotas, and scoped access to books, bundles, progress, and usage.

The job service runs indexing and chapter builds through local worker threads or RQ. It records stage counts and usage, accepts cancellation, retries transient failures, and resumes stale jobs from checkpoints. Chapter builds publish a content-addressed bundle before updating the database pointer. Deterministic jobs run the existing rule pipeline with model access disabled.

[Service setup and API](SERVICE.md) covers the local and Compose configurations. The shared legacy build and library routes are available in local mode.

## Verification

| Check | Result |
| --- | --- |
| `./venv/bin/pytest -q` with the offline validator on `PATH` | 124 passed, 0 failed, 0 skipped, 5 warnings in 19.63 seconds. |
| `./venv/bin/pytest -q -s tests/v4/test_jobs.py::test_concurrent_playback_and_generation` | 1 passed, 0 failed, 0 skipped in 3.32 seconds. |
| Python compile check and Git whitespace checks | Passed. |
| Compose YAML parse | Passed. |
| PostgreSQL dialect DDL compilation | Compiled 11 tables and 14 indexes. |
| Fake story checked with the existing engine validator | The one-scene story passed after removing its new V4 `version` field for the legacy validator. The legacy validator rejects that field. |

The full suite includes 90 existing tests and 34 V4 tests. The existing tests initially reported 90 passed and 5 failed because `vite-node` was absent from this worktree. The passing run used a temporary copy of this worktree's web files and existing Node dependencies. It required no package installation. The five warnings came from PyMuPDF's SWIG bindings.

The concurrency test used SQLite, local storage, five worker threads, and the fake runner on macOS arm64. Across three accounts, 20 playback requests completed in 0.109 seconds. The slowest request took 0.071 seconds. Playback and all five generation jobs completed in 0.648 seconds. The test also checked cross-account access to jobs and stories.

A regression test for deterministic mode failed when the worker called the legacy AI director. It passed after the worker stopped initializing that director.

## Pending

- The cinematic studio and V4 engine are in a separate worktree. Verify the real studio adapter, V4 bundle playback, and public demo catalog after integration.
- The unit tests use fake models, fakeredis, and moto. On 26 December 2026 the compose stack ran on macOS arm64 with Docker Desktop: live Postgres 16, Redis 7, SeaweedFS 4.59, the API, an RQ worker and nginx. Through nginx, a run registered an account, saved a fake credential, uploaded a two-page PDF, indexed it, generated chapter 1 and read the story back. Both jobs ran in the worker container. Postgres held the rows and SeaweedFS held the source PDF, chapters.json, story.json and report.json. All of it was still there after `docker compose down` and `up`. Provider calls remain unverified in compose. Job usage and retry spend depend on the metrics the runner reports. A worker interrupted before it reports usage can leave unrecorded charges.
- Git staging failed because the sandbox could not create the external worktree's `index.lock`. The escalation requests returned `approval request failed`. The requested commits are pending. The branch still points to `88f84dc9`.
