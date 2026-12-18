"""Store private objects and publish immutable chapter bundles."""

import hashlib
import json
import os
import re
from dataclasses import dataclass
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Protocol
from urllib.parse import urlsplit
from uuid import uuid4

import boto3
from botocore.exceptions import ClientError

SLUG = re.compile(r"[a-z0-9][a-z0-9_-]{0,99}", re.ASCII)
FILE = re.compile(r"[a-z0-9][a-z0-9_-]{0,99}(?:\.[a-z0-9]{1,8})?", re.ASCII)


def storage_key(key: str) -> str:
    if not all(FILE.fullmatch(part) for part in key.split("/")):
        raise ValueError("Invalid storage key")
    return key


def json_bytes(value) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


class Storage(Protocol):
    def write(self, key: str, data: bytes) -> None: ...
    def read(self, key: str) -> bytes: ...
    def copy(self, source: str, destination: str) -> None: ...
    def delete(self, key: str) -> None: ...
    def delete_prefix(self, prefix: str) -> None: ...


class LocalStorage:
    def __init__(self, root: Path):
        self.root = root.resolve()

    def write(self, key: str, data: bytes):
        path = self._path(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        with NamedTemporaryFile(dir=path.parent, delete=False) as temp:
            temp_path = Path(temp.name)
            try:
                temp.write(data)
                temp.flush()
                os.fsync(temp.fileno())
                temp.close()
                temp_path.replace(path)
            finally:
                temp_path.unlink(missing_ok=True)

    def read(self, key: str) -> bytes:
        return self._path(key).read_bytes()

    def copy(self, source: str, destination: str):
        self.write(destination, self.read(source))

    def delete(self, key: str):
        self._path(key).unlink(missing_ok=True)

    def delete_prefix(self, prefix: str):
        from shutil import rmtree

        path = self._path(prefix)
        if path.is_dir():
            rmtree(path)

    def _path(self, key: str) -> Path:
        path = (self.root / storage_key(key)).resolve()
        if self.root not in path.parents:
            raise ValueError("Invalid storage path")
        return path


class S3Storage:
    def __init__(self, bucket: str, *, endpoint_url: str | None = None, client=None):
        self.bucket = bucket
        self.client = client if client is not None else boto3.client("s3", endpoint_url=endpoint_url)

    def write(self, key: str, data: bytes):
        self.client.put_object(Bucket=self.bucket, Key=storage_key(key), Body=data)

    def read(self, key: str) -> bytes:
        try:
            result = self.client.get_object(Bucket=self.bucket, Key=storage_key(key))
        except ClientError as error:
            if error.response["Error"]["Code"] in {"NoSuchKey", "404", "NotFound"}:
                raise FileNotFoundError(key) from None
            raise
        with result["Body"] as body:
            return body.read()

    def copy(self, source: str, destination: str):
        self.client.copy_object(
            Bucket=self.bucket, Key=storage_key(destination),
            CopySource={"Bucket": self.bucket, "Key": storage_key(source)},
        )

    def delete(self, key: str):
        self.client.delete_object(Bucket=self.bucket, Key=storage_key(key))

    def delete_prefix(self, prefix: str):
        pages = self.client.get_paginator("list_objects_v2").paginate(
            Bucket=self.bucket, Prefix=storage_key(prefix) + "/",
        )
        for page in pages:
            objects = [{"Key": item["Key"]} for item in page.get("Contents", [])]
            if objects:
                result = self.client.delete_objects(Bucket=self.bucket, Delete={"Objects": objects})
                if result.get("Errors"):
                    raise OSError("Object cleanup failed")


@dataclass(frozen=True)
class Bundle:
    path: str
    content_hash: str


def publish_bundle(storage: Storage, tenant: str, book: str, chapter: int, story: dict, report: dict) -> Bundle:
    """Prepare both files before the caller commits the latest database pointer."""
    if not all(SLUG.fullmatch(value) for value in (tenant, book, str(chapter))):
        raise ValueError("Invalid bundle identifier")
    story_data, report_data = json_bytes(story), json_bytes(report)
    digest = hashlib.sha256(story_data + b"\0" + report_data).hexdigest()
    prefix = f"bundles/{tenant}/{book}/{chapter}/{digest[:12]}"
    temp = f"staging/{tenant}/{book}/{uuid4().hex}"
    files = {"report.json": report_data, "story.json": story_data}
    written = []
    try:
        for name, data in files.items():
            storage.write(f"{temp}/{name}", data)
        for name, data in files.items():
            destination = f"{prefix}/{name}"
            try:
                existing = storage.read(destination)
            except FileNotFoundError:
                storage.copy(f"{temp}/{name}", destination)
                written.append(destination)
            else:
                if existing != data:
                    raise ValueError("A bundle already uses this content address")
    except Exception:
        for destination in written:
            storage.delete(destination)
        raise
    finally:
        storage.delete_prefix(temp)
    return Bundle(f"{prefix}/story.json", digest)


def open_storage(url: str, endpoint: str | None) -> Storage:
    if url.startswith("s3://"):
        parsed = urlsplit(url)
        if not parsed.netloc or parsed.path not in ("", "/") or parsed.query or parsed.fragment:
            raise ValueError("STORAGE_URL must use s3://bucket")
        return S3Storage(parsed.netloc, endpoint_url=endpoint)
    return LocalStorage(Path(url))
