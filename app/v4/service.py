"""Configure the service and dispatch database-backed jobs."""

import logging
import time
from concurrent.futures import ThreadPoolExecutor
from shutil import rmtree
from threading import Event, Thread

from redis import Redis
from redis.exceptions import WatchError
from rq import Queue
from rq.serializers import JSONSerializer
from sqlalchemy import delete, select, update

from .config import Settings
from .credentials import CredentialVault, ProviderValidator
from .db import Database, artifacts, books, chapters, checkpoints, jobs, progress
from .fake_runner import FakeRunner
from .job_state import JobState
from .jobs import JobExecutor
from .rate_limit import RateLimiter
from .runners import StudioRunner
from .security import install_key_filter
from .storage import open_storage

log = logging.getLogger(__name__)
QUEUE_NAME = "game-novel-v4"


class Service:
    def __init__(self, settings: Settings, *, runner=None, validator=None, storage=None, redis=None):
        install_key_filter()
        self.settings = settings
        self.db = Database(settings.database_url)
        self.storage = storage if storage is not None else open_storage(settings.storage_url, settings.s3_endpoint_url)
        self.redis = redis if redis is not None else (
            Redis.from_url(settings.redis_url, socket_connect_timeout=3, socket_timeout=5)
            if settings.redis_url else None
        )
        self.queue = (
            Queue(QUEUE_NAME, connection=self.redis, serializer=JSONSerializer, default_timeout=1900)
            if self.redis is not None else None
        )
        self.rate = RateLimiter(self.redis if settings.mode == "server" else None)
        self.vault = CredentialVault(self.db, settings, validator or ProviderValidator())
        self.jobs = JobState(self.db, settings, self.vault)
        self.executor = JobExecutor(self, runner or (FakeRunner() if settings.pipeline == "fake" else StudioRunner()))
        self.pool = None
        self.inflight = set()
        self.thread = None
        self.stop = Event()
        self.wake = Event()

    def start(self):
        self.db.create_tables()
        self.jobs.recover_stale_jobs()
        if self.queue is None:
            self.pool = ThreadPoolExecutor(max_workers=self.settings.workers, thread_name_prefix="v4-job")
        self.thread = Thread(target=self._dispatch_loop, daemon=True, name="v4-dispatch")
        self.thread.start()

    def close(self):
        self.stop.set()
        self.wake.set()
        if self.thread is not None:
            self.thread.join()
        if self.pool is not None:
            self.pool.shutdown()
        self.db.engine.dispose()
        if self.redis is not None:
            self.redis.close()

    def dispatch(self):
        self.inflight = {task for task in self.inflight if not task.done()}
        slots = self.settings.workers - len(self.inflight) if self.pool is not None else 100
        if not slots:
            return
        now = time.time()
        with self.db.engine.connect() as conn:
            deliveries = conn.execute(select(jobs.c.id, jobs.c.attempt).where(
                jobs.c.state == "queued", jobs.c.lease.is_(None), jobs.c.dispatch_after <= now,
            ).order_by(jobs.c.created_at).limit(slots)).all()
        for job_id, attempt in deliveries:
            with self.db.engine.begin() as conn:
                reserved = conn.execute(update(jobs).where(
                    jobs.c.id == job_id, jobs.c.state == "queued", jobs.c.lease.is_(None),
                    jobs.c.dispatch_after <= now, jobs.c.attempt == attempt,
                ).values(dispatch_after=now + max(30, self.settings.stale_seconds))).rowcount
            if not reserved:
                continue
            if self.queue is not None:
                self._enqueue_rq(job_id, attempt)
            else:
                task = self.pool.submit(self.executor.run, job_id)
                self.inflight.add(task)
                task.add_done_callback(lambda _: self.wake.set())

    def _enqueue_rq(self, job_id, attempt):
        delivery = f"v4-{job_id}-{attempt}"
        key = self.queue.job_class.key_for(delivery)
        try:
            with self.redis.pipeline() as pipe:
                pipe.watch(key)
                if pipe.exists(key):
                    return
                pipe.multi()
                self.queue.enqueue_call(
                    "app.v4.worker.execute_queued", args=(job_id,), job_id=delivery,
                    pipeline=pipe, result_ttl=0, failure_ttl=0,
                )
                pipe.execute()
        except WatchError:
            # Another dispatcher submitted the same delivery.
            return

    def purge_deleted(self):
        with self.db.engine.connect() as conn:
            pending = conn.execute(select(books.c.id, books.c.owner_id).where(
                books.c.deleted.is_(True), books.c.purged.is_(False),
            ).limit(50)).all()
        for book_id, owner_id in pending:
            with self.db.owner_transaction(owner_id) as conn:
                leased = conn.scalar(select(jobs.c.id).where(
                    jobs.c.owner_id == owner_id, jobs.c.book_id == book_id, jobs.c.lease.is_not(None),
                ).limit(1))
                if leased:
                    continue
                self.storage.delete_prefix(f"originals/{owner_id}/{book_id}")
                self.storage.delete_prefix(f"bundles/{owner_id}/{book_id}")
                self.storage.delete_prefix(f"staging/{owner_id}/{book_id}")
                folder = self.settings.work_dir / owner_id / book_id
                if folder.exists():
                    rmtree(folder)
                job_ids = select(jobs.c.id).where(jobs.c.owner_id == owner_id, jobs.c.book_id == book_id)
                conn.execute(delete(checkpoints).where(
                    checkpoints.c.owner_id == owner_id, checkpoints.c.job_id.in_(job_ids),
                ))
                conn.execute(delete(artifacts).where(artifacts.c.owner_id == owner_id, artifacts.c.book_id == book_id))
                conn.execute(delete(chapters).where(chapters.c.owner_id == owner_id, chapters.c.book_id == book_id))
                conn.execute(delete(progress).where(
                    progress.c.owner_id == owner_id, progress.c.story_id.startswith(f"{book_id}-"),
                ))
                conn.execute(update(books).where(books.c.id == book_id, books.c.owner_id == owner_id)
                             .values(purged=True, filename="", title="", source_path="", chapters_path="",
                                     index_path=None, size_bytes=0))

    def _dispatch_loop(self):
        while not self.stop.is_set():
            self.wake.clear()
            try:
                self.jobs.recover_stale_jobs()
                self.dispatch()
                self.purge_deleted()
            except Exception as error:
                log.error("V4 dispatch or cleanup failed (%s)", type(error).__name__)
            self.wake.wait(self.settings.dispatch_seconds)
