# Game Novel V4 service

The API stores uploaded books and queues work. Workers index books and generate chapters. Playback reads an immutable bundle through the current database pointer. It makes no model calls.

## Local mode

Use the project virtual environment. It needs the dependencies in `requirements.txt`, the spaCy model `en_core_web_sm`, and the NLTK WordNet corpus for the rule pipeline.

```sh
V4_PIPELINE=fake ./venv/bin/python -m uvicorn app.main:app --port 8000
```

Use `fake` for an offline walkthrough. Register an account and add a `fake` credential with a synthetic value of at least eight characters. The fake pipeline publishes a small playable story without a provider. When the cinematic studio is present, omit `V4_PIPELINE=fake` and add your own provider key.

Local mode uses SQLite, local object storage, and worker threads by default. The default private directory is `library/v4`. The existing `/api/build` and `/api/library` routes remain available for the legacy frontend in local mode.

Run the backend tests with `./venv/bin/pytest -q`. The existing story validator tests also need the web dependencies installed.

## Server mode

1. Copy `.env.example` to `.env`.
2. Generate a session secret with `./venv/bin/python -c 'import secrets; print(secrets.token_urlsafe(48))'`.
3. Generate an encryption key with `./venv/bin/python -c 'from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())'`.
4. Set `SECRET_KEY` and `CREDENTIALS_KEY` to those values.
5. Set the Postgres credentials and the object storage keys (`S3_ACCESS_KEY`, `S3_SECRET_KEY`). Update `DATABASE_URL` with the Postgres password and URL-encode it if needed.
6. Run `docker compose up --build`.
7. Put an HTTPS reverse proxy in front of the web port before opening access to browsers.

Compose uses Postgres for metadata, Redis and RQ for jobs, SeaweedFS (an S3-compatible store, image `chrislusf/seaweedfs:4.59`) for original files and bundles, and a shared volume for checkpoints. The worker command is `python -m app.v4.worker`. Run more worker containers with `docker compose up --scale worker=3` if needed. Nginx serves `web/dist` and forwards API requests on the same origin. The sample binds the web port to loopback. For deployments with an extra proxy, configure trusted forwarding at the ingress if rate limits need the original client IP.

SeaweedFS replaced MinIO in December 2026, when MinIO withdrew its public container images. The `objects` service writes its access key to a config file at startup and creates the `game-novel` bucket. If port 8080 is in use on the host, set `WEB_PORT` in `.env`.

Server mode requires Redis and explicit secrets. It sets the session cookie's `Secure` flag and leaves the shared legacy library and synchronous build routes private to local mode.

## Settings

| Setting | Default or use |
| --- | --- |
| `V4_MODE` | `local`. Use `server` for shared deployments. |
| `DATABASE_URL` | SQLite in `library/v4/v4.db`. Use `postgresql+psycopg://...` for Postgres. |
| `STORAGE_URL`, `S3_ENDPOINT_URL` | Local directory `library/v4/storage` or `s3://bucket`. Set the endpoint for SeaweedFS or another S3-compatible store. |
| `V4_WORK_DIR`, `V4_DEMOS_DIR` | `library/v4/work` and `web/public/demos`. Mount the same private work directory on all workers. |
| `REDIS_URL`, `WORKERS` | Redis enables RQ. Local thread count defaults to 4. |
| `CONCURRENT_JOBS`, `DAILY_JOBS` | 3 active jobs, including queued jobs, and 30 new jobs per account per UTC day. |
| `MAX_RETRIES`, `RETRY_SECONDS` | 2 retries after the first attempt, with exponential backoff starting at 2 seconds. |
| `HEARTBEAT_SECONDS`, `STALE_SECONDS`, `DISPATCH_SECONDS` | 5, 60, and 2 seconds. The API checks for expired leases and redispatches queued work. |
| `UPLOAD_BYTES`, `UPLOAD_PAGES`, `UPLOAD_CHARS`, `UPLOAD_CHAPTERS`, `UPLOAD_SECONDS` | 10 MiB, 500 pages, 1.5 million characters, 40 chapters, and 15 seconds. |
| `STORAGE_BYTES_PER_USER` | 100 MiB of original, extracted, and published data per account. |
| `IP_RATE`, `USER_RATE`, `SESSION_SECONDS` | 600 and 300 requests per minute, with a 7-day session. Login and registration share a smaller IP bucket. |
| `V4_PIPELINE`, `V4_PIPELINE_VERSION` | `studio` and `v4.1`. Change the pipeline version when outputs or checkpoint formats change. |
| `OWNER_FUNDED_ACCOUNT_IDS` | Empty. In local mode only, listed accounts can use the operator's `ANTHROPIC_API_KEY`. Sign in to each intended account, get its `id` from `GET /api/v4/auth/me`, and set the comma-separated IDs on the API and workers. |

If you previously configured `OWNER_FUNDED_EMAILS`, replace it with `OWNER_FUNDED_ACCOUNT_IDS`.

## API

All routes below start with `/api/v4`. Use the session cookie returned by registration or login. FastAPI serves the request and response schemas at `/docs`.

| Method and path | Use |
| --- | --- |
| `POST /auth/register`, `POST /auth/login` | Send `email` and `password`. |
| `GET /auth/me`, `POST /auth/logout` | Get the current account or revoke the session. |
| `GET /credentials`, `POST /credentials` | List masked credentials or add `provider`, `api_key`, optional `models` by task, and `max_usd`. |
| `PUT /credentials/{id}`, `POST /credentials/{id}/validate`, `DELETE /credentials/{id}` | Replace the model and budget settings, check provider access, or remove a key. |
| `POST /books` | Upload multipart `file` and optional `credential_id`. Returns `book_id` and `job_id`. |
| `GET /books`, `GET /books/{id}`, `DELETE /books/{id}` | List, inspect, or remove books. Removal hides the book and cancels active work before cleanup. |
| `GET /books/{id}/chapters` | List chapter numbers, titles, and published versions. |
| `POST /books/{id}/chapters/{n}/generate` | Send `mode`, `preset`, and optional `credential_id`. Returns a job ID. |
| `GET /jobs`, `GET /jobs/{id}`, `POST /jobs/{id}/cancel` | List, poll, or request cancellation. |
| `GET /jobs/{id}/events?after=0` | Poll for stage events. Pass the last event ID as the next cursor. |
| `GET /books/{id}/chapters/{n}/story` | Read the current published story. It includes a stable story ID. |
| `GET /demos`, `GET /demos/{id}/story` | List and play public demos without signing in. The demo directory may contain `{id}.story.json` or `{id}/story.json`. |
| `GET /progress/{story_id}`, `PUT /progress/{story_id}` | Read or replace a saved playback state with a JSON object. |
| `GET /usage`, `GET /dashboard/jobs/{id}` | Read usage per job, stage times, and numeric cache and validation summaries. |

Generation modes are `cinematic`, `deterministic`, and `experimental`. Cinematic uses the V4 studio and requires a finished index. Deterministic uses the existing rule pipeline with parsed chapters and makes no model calls. Experimental uses the legacy AI studio with supported Anthropic models. Presets are `preview`, `standard`, and `cinematic`. They set different limits for model-assisted jobs.

The service assigns a credential to each new job. If a request omits the ID, it selects among the account's credentials and falls back to owner funding for eligible local accounts. The same account, book, chapter, mode, preset, pipeline version, and billing identity return the existing active or ready job. The billing identity is the selected credential ID or owner funding. A failed or cancelled job can be submitted again. If the index fails, correct the cause and upload the book again.

## Security and data handling

- Passwords use Argon2. Revocable sessions store only a token hash and expire.
- Queries check the current account before returning a private resource. Cross-account requests receive HTTP 404.
- Provider keys use Fernet encryption at rest. Workers look up the key by account and credential ID. The queue contains only a job ID. Keep database backups and the encryption key in separate protected locations.
- The upload parser checks actual file content and runs with a time limit. It stores files under generated tenant and book IDs. The API never uses the upload name as an object path.
- A worker prepares both bundle files before committing the new pointer. A retry uses complete checkpoint files from the previous attempt. A lease prevents a superseded worker from publishing.
- Displayed usage comes from the pipeline. Providers can omit actual charges. Stage events and diagnostics do not expose provider replies, prompts, or source passages.
- Public demo bundles are the only anonymous playback resources under the V4 API. Keep the public demo directory separate from all private data.

See [service status](SERVICE_STATUS.md) for the local checks and deployment verification limits.
