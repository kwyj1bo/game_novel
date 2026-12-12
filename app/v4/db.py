"""Store private records with explicit tenant scopes."""

import time
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

from sqlalchemy import (
    JSON, BigInteger, Boolean, Column, Float, ForeignKey, Index, Integer, MetaData,
    String, Table, Text, UniqueConstraint, create_engine, event, update,
)
from sqlalchemy.engine import make_url
from sqlalchemy.pool import StaticPool

metadata = MetaData()


def new_id() -> str:
    return uuid4().hex


def identity():
    return Column("id", String(32), primary_key=True, default=new_id)


def owner():
    return Column("owner_id", String(32), ForeignKey("users.id"), nullable=False, index=True)


def timestamp(name, *, default=None):
    return Column(name, Float, default=default, nullable=default is None)


users = Table(
    "users", metadata, identity(),
    Column("email", String(254), nullable=False, unique=True),
    Column("password_hash", String(255), nullable=False),
    timestamp("created_at", default=time.time),
)

sessions = Table(
    "sessions", metadata, owner(),
    Column("token_hash", String(64), primary_key=True),
    Column("expires_at", Float, nullable=False),
)

books = Table(
    "books", metadata, identity(), owner(),
    Column("filename", String(255), nullable=False),
    Column("title", String(255), nullable=False),
    Column("source_path", String(255), nullable=False),
    Column("chapters_path", String(255), nullable=False),
    Column("size_bytes", BigInteger, nullable=False),
    Column("index_path", Text),
    Column("deleted", Boolean, nullable=False, default=False),
    Column("purged", Boolean, nullable=False, default=False),
    timestamp("created_at", default=time.time),
)

chapters = Table(
    "chapters", metadata, owner(),
    Column("book_id", ForeignKey("books.id"), primary_key=True),
    Column("number", Integer, primary_key=True),
    Column("title", String(255), nullable=False),
    Column("heading", String(255), nullable=False),
    Column("latest_artifact_id", String(32)),
)

credentials = Table(
    "credentials", metadata, identity(), owner(),
    Column("provider", String(16), nullable=False),
    Column("ciphertext", Text, nullable=False),
    Column("last_four", String(4), nullable=False),
    Column("models", JSON, nullable=False),
    Column("max_usd", Float, nullable=False),
    Column("validated", Boolean, nullable=False, default=False),
    timestamp("created_at", default=time.time),
    UniqueConstraint("owner_id", "provider"),
)

jobs = Table(
    "jobs", metadata, identity(), owner(),
    Column("book_id", ForeignKey("books.id"), nullable=False, index=True),
    Column("chapter", Integer),
    Column("type", String(16), nullable=False),
    Column("mode", String(16), nullable=False),
    Column("preset", String(16), nullable=False),
    Column("pipeline_version", String(64), nullable=False),
    Column("credential_id", String(32)),
    Column("idempotency_key", String(64), unique=True),
    Column("state", String(32), nullable=False),
    Column("cancel_requested", Boolean, nullable=False, default=False),
    Column("attempt", Integer, nullable=False, default=0),
    Column("lease", String(32)),
    timestamp("heartbeat_at"),
    timestamp("next_run_at", default=time.time),
    timestamp("dispatch_after", default=time.time),
    Column("error", String(64)),
    Column("report", JSON),
    timestamp("created_at", default=time.time),
    timestamp("updated_at", default=time.time),
    Index("ix_jobs_owner_created", "owner_id", "created_at"),
    Index("ix_jobs_dispatch", "state", "dispatch_after"),
    Index("ix_jobs_heartbeat", "lease", "heartbeat_at"),
)

job_events = Table(
    "job_events", metadata, owner(),
    Column("job_id", ForeignKey("jobs.id"), primary_key=True),
    Column("id", Integer, primary_key=True),
    Column("stage", String(32), nullable=False),
    Column("done", Integer, nullable=False),
    Column("total", Integer, nullable=False),
    Column("attempt", Integer, nullable=False),
    timestamp("created_at", default=time.time),
)

checkpoints = Table(
    "checkpoints", metadata, owner(),
    Column("job_id", ForeignKey("jobs.id"), primary_key=True),
    Column("path", Text, nullable=False),
)

artifacts = Table(
    "artifacts", metadata, identity(), owner(),
    Column("book_id", ForeignKey("books.id"), nullable=False, index=True),
    Column("chapter", Integer, nullable=False),
    Column("version", Integer, nullable=False),
    Column("content_hash", String(64), nullable=False),
    Column("size_bytes", BigInteger, nullable=False),
    Column("path", String(255), nullable=False),
    timestamp("created_at", default=time.time),
    UniqueConstraint("book_id", "chapter", "version"),
)

usage = Table(
    "usage", metadata, owner(),
    Column("job_id", ForeignKey("jobs.id"), primary_key=True),
    Column("provider", String(16)),
    Column("model", String(160)),
    Column("calls", Integer, nullable=False),
    Column("input_tokens", BigInteger, nullable=False),
    Column("output_tokens", BigInteger, nullable=False),
    Column("estimated_usd", Float, nullable=False),
    Column("actual_usd", Float),
)

progress = Table(
    "progress", metadata,
    Column("story_id", String(100), primary_key=True),
    Column("owner_id", ForeignKey("users.id"), primary_key=True),
    Column("data", JSON, nullable=False),
    timestamp("updated_at", default=time.time),
)


class Database:
    def __init__(self, url: str):
        url = make_url(url)
        if url.drivername in ("postgres", "postgresql"):
            url = url.set(drivername="postgresql+psycopg")
        options = {"hide_parameters": True, "pool_pre_ping": True}
        sqlite = url.get_backend_name() == "sqlite"
        if sqlite:
            options["connect_args"] = {"check_same_thread": False, "timeout": 30}
            if url.database in ("", ":memory:", None):
                options["poolclass"] = StaticPool
            else:
                Path(url.database).parent.mkdir(parents=True, exist_ok=True)
        self.engine = create_engine(url, **options)
        if sqlite:
            event.listen(self.engine, "connect", self._configure_sqlite)

    def create_tables(self):
        with self.engine.begin() as conn:
            if self.engine.dialect.name == "postgresql":
                conn.exec_driver_sql("SELECT pg_advisory_xact_lock(741424)")
            else:
                conn.exec_driver_sql("BEGIN IMMEDIATE")
            metadata.create_all(conn)

    @contextmanager
    def owner_transaction(self, owner_id: str):
        """Serialize tenant admission and mutations in either database."""
        with self.engine.begin() as conn:
            conn.execute(update(users).where(users.c.id == owner_id).values(email=users.c.email))
            yield conn

    @staticmethod
    def _configure_sqlite(connection, _):
        cursor = connection.cursor()
        cursor.execute("PRAGMA foreign_keys = ON")
        cursor.execute("PRAGMA journal_mode = WAL")
        cursor.close()
