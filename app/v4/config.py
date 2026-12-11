"""Environment settings shared by the API and workers."""

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

from cryptography.fernet import Fernet
from pydantic import BaseModel, ConfigDict, Field, SecretStr, ValidationError

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "library" / "v4"
LOCAL_SECRET = "game-novel-local-development"
LOCAL_CREDENTIALS = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
PIPELINE_VERSION = "v4.1"


@dataclass(frozen=True)
class Settings:
    mode: Literal["local", "server"] = "local"
    database_url: str = field(default=f"sqlite:///{DATA / 'v4.db'}", repr=False)
    redis_url: str | None = field(default=None, repr=False)
    storage_url: str = field(default=str(DATA / "storage"), repr=False)
    s3_endpoint_url: str | None = None
    secret_key: str = field(default=LOCAL_SECRET, repr=False)
    credentials_key: str = field(default=LOCAL_CREDENTIALS, repr=False)
    owner_funded_account_ids: frozenset[str] = frozenset()
    work_dir: Path = DATA / "work"
    demos_dir: Path = ROOT / "web" / "public" / "demos"
    pipeline: Literal["studio", "fake"] = "studio"
    pipeline_version: str = PIPELINE_VERSION
    workers: int = 4
    concurrent_jobs: int = 3
    daily_jobs: int = 30
    max_retries: int = 2
    retry_seconds: float = 2
    stale_seconds: float = 60
    heartbeat_seconds: float = 5
    dispatch_seconds: float = 2
    session_seconds: int = 7 * 24 * 3600
    upload_bytes: int = 10 * 1024 * 1024
    upload_pages: int = 500
    upload_chars: int = 1_500_000
    upload_chapters: int = 40
    upload_seconds: int = 15
    storage_bytes_per_user: int = 100 * 1024 * 1024
    ip_rate: int = 600
    user_rate: int = 300

    def __post_init__(self):
        if self.mode == "server":
            if len(self.secret_key) < 32 or self.secret_key in {
                LOCAL_SECRET, "replace-with-a-random-secret-of-at-least-32-characters",
            }:
                raise ValueError("Set a strong SECRET_KEY in server mode")
            if self.credentials_key == LOCAL_CREDENTIALS:
                raise ValueError("Set CREDENTIALS_KEY in server mode")
            if not self.redis_url:
                raise ValueError("Set REDIS_URL in server mode")
        try:
            Fernet(self.credentials_key.encode("ascii"))
        except (ValueError, UnicodeError):
            raise ValueError("CREDENTIALS_KEY must be a Fernet key") from None
        if self.heartbeat_seconds >= self.stale_seconds:
            raise ValueError("The stale interval must exceed the heartbeat interval")

    @classmethod
    def from_env(cls):
        try:
            env = Environment.model_validate({
                name: os.environ.get(name.upper(), default)
                for name, default in Environment.defaults().items()
            })
        except ValidationError as error:
            fields = ", ".join(item["loc"][0].upper() for item in error.errors(include_input=False))
            raise ValueError(f"Invalid environment settings: {fields}") from None
        values = env.model_dump(exclude={"v4_mode", "v4_pipeline", "v4_work_dir", "v4_demos_dir",
                                         "v4_pipeline_version", "owner_funded_account_ids",
                                         "secret_key", "credentials_key"})
        return cls(
            **values, mode=env.v4_mode, pipeline=env.v4_pipeline,
            work_dir=env.v4_work_dir.resolve(), demos_dir=env.v4_demos_dir.resolve(),
            pipeline_version=env.v4_pipeline_version,
            owner_funded_account_ids=frozenset(
                account_id.strip() for account_id in env.owner_funded_account_ids.split(",") if account_id.strip()
            ),
            secret_key=env.secret_key.get_secret_value(),
            credentials_key=env.credentials_key.get_secret_value(),
        )


class Environment(BaseModel):
    model_config = ConfigDict(hide_input_in_errors=True)

    v4_mode: Literal["local", "server"] = "local"
    v4_pipeline: Literal["studio", "fake"] = "studio"
    v4_pipeline_version: str = Field(PIPELINE_VERSION, min_length=1, max_length=64)
    v4_work_dir: Path = DATA / "work"
    v4_demos_dir: Path = ROOT / "web" / "public" / "demos"
    database_url: str = f"sqlite:///{DATA / 'v4.db'}"
    redis_url: str | None = None
    storage_url: str = str(DATA / "storage")
    s3_endpoint_url: str | None = None
    secret_key: SecretStr = SecretStr(LOCAL_SECRET)
    credentials_key: SecretStr = SecretStr(LOCAL_CREDENTIALS)
    owner_funded_account_ids: str = ""
    workers: int = Field(4, ge=1)
    concurrent_jobs: int = Field(3, ge=1)
    daily_jobs: int = Field(30, ge=1)
    max_retries: int = Field(2, ge=0)
    retry_seconds: float = Field(2, gt=0)
    stale_seconds: float = Field(60, gt=0)
    heartbeat_seconds: float = Field(5, gt=0)
    dispatch_seconds: float = Field(2, gt=0)
    session_seconds: int = Field(604800, ge=1)
    upload_bytes: int = Field(10485760, ge=1)
    upload_pages: int = Field(500, ge=1)
    upload_chars: int = Field(1500000, ge=1)
    upload_chapters: int = Field(40, ge=1)
    upload_seconds: int = Field(15, ge=1)
    storage_bytes_per_user: int = Field(104857600, ge=1)
    ip_rate: int = Field(600, ge=1)
    user_rate: int = Field(300, ge=1)

    @classmethod
    def defaults(cls):
        return {name: info.default for name, info in cls.model_fields.items()}
