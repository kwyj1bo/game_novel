"""Mount the API, initialize shared services, and apply request limits."""

from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import APIRouter, Request
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy.engine import make_url
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import Headers, MutableHeaders
from starlette.formparsers import MultiPartException

from . import auth, credentials, job_api, library, playback
from .config import Settings
from .service import Service

router = APIRouter(prefix="/api/v4")
for routes in (auth, library, job_api, playback, credentials):
    router.include_router(routes.router)

AUTH_BODY_LIMIT = 32_768


def install(app, *, settings=None, **service_options):
    @asynccontextmanager
    async def lifespan(_):
        service = Service(settings or Settings.from_env(), **service_options)
        app.state.v4 = service
        try:
            await run_in_threadpool(service.start)
            yield
        finally:
            await run_in_threadpool(service.close)
            del app.state.v4

    app.router.lifespan_context = lifespan
    app.include_router(router)
    app.add_middleware(RequestLimits)
    app.add_exception_handler(RequestValidationError, validation_error)


async def validation_error(request: Request, error: RequestValidationError):
    if v4_path(request.url.path):
        return JSONResponse({"detail": "Invalid request fields"}, status_code=422)
    return await request_validation_exception_handler(request, error)


class RequestLimits:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        app = scope["app"]
        path = scope["path"]
        service = getattr(app.state, "v4", None)
        if not v4_path(path):
            if block_legacy(path, service):
                await JSONResponse({"detail": "Not found"}, status_code=404)(scope, receive, send)
                return
            await self.app(scope, receive, send)
            return
        if service is None:
            await JSONResponse({"detail": "Service unavailable"}, status_code=503)(scope, receive, send)
            return
        headers = Headers(scope=scope)
        remote = scope.get("client")
        ip = remote[0] if remote else "unknown"
        auth_request = path.rstrip("/") in {"/api/v4/auth/register", "/api/v4/auth/login"}
        bucket = f"auth:{ip}" if auth_request else f"ip:{ip}"
        rate = min(service.settings.ip_rate, 20) if auth_request else service.settings.ip_rate
        if not await run_in_threadpool(service.rate.allow, bucket, rate):
            await JSONResponse({"detail": "IP rate limit reached"}, status_code=429)(scope, receive, send)
            return
        if scope["method"] in {"POST", "PUT", "DELETE", "PATCH"} and "origin" in headers:
            try:
                origin = urlsplit(headers["origin"])
            except ValueError:
                origin = urlsplit("")
            if origin.scheme not in {"https", "http"} or origin.netloc != headers.get("host"):
                await JSONResponse({"detail": "Origin denied"}, status_code=403)(scope, receive, send)
                return
        upload = path.rstrip("/") == "/api/v4/books" and scope["method"] == "POST"
        limit = service.settings.upload_bytes + 65_536 if upload else AUTH_BODY_LIMIT
        await self._bounded_request(scope, receive, send, limit)

    async def _bounded_request(self, scope, receive, send, limit):
        seen = 0
        exceeded = False
        try:
            length = int(Headers(scope=scope).get("content-length", "0"))
        except ValueError:
            length = 0
        if length > limit:
            await JSONResponse({"detail": "Request body is too large"}, status_code=413)(scope, receive, send)
            return

        async def bounded_receive():
            nonlocal seen, exceeded
            message = await receive()
            seen += len(message.get("body", b""))
            if seen > limit:
                exceeded = True
                raise MultiPartException("Request body is too large")
            return message

        async def bounded_send(message):
            if exceeded:
                if message["type"] == "http.response.start":
                    await JSONResponse({"detail": "Request body is too large"}, status_code=413)(scope, receive, send)
                return
            if message["type"] == "http.response.start" and not scope["path"].startswith("/api/v4/demos/"):
                MutableHeaders(scope=message)["Cache-Control"] = "private, no-store"
            await send(message)

        await self.app(scope, bounded_receive, bounded_send)


def v4_path(path):
    return path == "/api/v4" or path.startswith("/api/v4/")


def block_legacy(path, service):
    from app.api.build import library_dir

    if service and service.settings.mode == "server":
        return path in {"/api/build", "/api/build/", "/extract-text", "/extract-text/",
                        "/extract-chapters", "/extract-chapters/", "/api/library"} or path.startswith("/api/library/")
    if not path.startswith("/api/library/"):
        return False
    settings = service.settings if service else Settings.from_env()
    legacy = library_dir().resolve()
    requested = (legacy / path.removeprefix("/api/library/")).resolve()
    database = make_url(settings.database_url)
    protected = [settings.work_dir, Path(settings.storage_url)] if not settings.storage_url.startswith("s3://") else [settings.work_dir]
    if database.get_backend_name() == "sqlite" and database.database not in ("", ":memory:", None):
        protected.extend(Path(database.database + suffix) for suffix in ("", "-wal", "-shm", "-journal"))
    candidates = {str(candidate).casefold() for candidate in (requested, *requested.parents)}
    return any(str(root.resolve()).casefold() in candidates for root in protected)
