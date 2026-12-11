"""Store and resolve model access for the owner of a job."""

import os
import re
from dataclasses import dataclass
from typing import Literal, Protocol

import httpx
from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field, SecretStr, field_validator
from sqlalchemy import delete, insert, select, update

from .auth import User, current_user, get_service
from .db import credentials, new_id

router = APIRouter(prefix="/credentials", tags=["V4 credentials"])
Provider = Literal["anthropic", "openai", "fake"]
MODEL = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}")
DEFAULT_MODELS = {"anthropic": "claude-sonnet-5-5", "openai": "gpt-4.1-mini", "fake": "fake"}
MODEL_ENDPOINTS = {
    "anthropic": "https://api.anthropic.com/v1/models",
    "openai": "https://api.openai.com/v1/models",
}


class MissingCredential(Exception):
    pass


class Validator(Protocol):
    def validate(self, provider: str, key: SecretStr) -> bool: ...


class ProviderValidator:
    def validate(self, provider: str, key: SecretStr) -> bool:
        if provider == "fake":
            return True
        if not matches_provider(provider, key.get_secret_value()):
            return False
        try:
            with httpx.Client(timeout=5, trust_env=False) as client:
                response = client.get(MODEL_ENDPOINTS[provider], headers=provider_headers(provider, key))
        except httpx.HTTPError:
            raise HTTPException(502, "Provider validation is unavailable") from None
        if response.status_code in (401, 403):
            return False
        if not response.is_success:
            raise HTTPException(502, "Provider validation is unavailable")
        return True


class CredentialSettings(BaseModel):
    models: dict[str, str] = Field(default_factory=dict, max_length=24)
    max_usd: float = Field(default=2, gt=0, le=1000)

    @field_validator("models")
    @classmethod
    def validate_models(cls, models):
        if any(
            not re.fullmatch(r"[a-z][a-z0-9_]{0,39}", task)
            or not MODEL.fullmatch(model) or "sk-" in model.lower()
            for task, model in models.items()
        ):
            raise ValueError("Invalid task or model")
        return models


class CredentialInput(CredentialSettings):
    provider: Provider
    api_key: SecretStr = Field(min_length=8, max_length=512)


@dataclass(frozen=True)
class ModelAccess:
    provider: str
    api_key: SecretStr
    models: dict[str, str]
    max_usd: float


class CredentialVault:
    def __init__(self, db, settings, validator: Validator):
        self.db = db
        self.settings = settings
        self.validator = validator
        self.fernet = Fernet(settings.credentials_key.encode("ascii"))

    def owned(self, conn, owner_id: str, credential_id: str):
        return conn.execute(
            select(credentials).where(credentials.c.id == credential_id, credentials.c.owner_id == owner_id)
        ).one_or_none()

    def choose(self, conn, user: User, credential_id: str | None, *, experimental=False):
        if credential_id is not None:
            row = self.owned(conn, user.id, credential_id)
            if row is None:
                raise HTTPException(404, "Credential not found")
            if experimental and row.provider == "openai":
                raise HTTPException(422, "Experimental mode requires an Anthropic credential")
            return row.id
        query = select(credentials.c.id).where(credentials.c.owner_id == user.id)
        if experimental:
            query = query.where(credentials.c.provider.in_(("anthropic", "fake")))
        selected = conn.scalar(query.order_by(credentials.c.validated.desc(), credentials.c.created_at.desc(),
                                              credentials.c.id).limit(1))
        if selected is None and not self.owner_access(user):
            raise MissingCredential()
        return selected

    def resolve(self, conn, user: User, credential_id: str | None) -> ModelAccess:
        if credential_id is None:
            if access := self.owner_access(user):
                return access
            raise MissingCredential()
        row = self.owned(conn, user.id, credential_id)
        if row is None:
            raise MissingCredential()
        key = self.decrypt(row.ciphertext)
        if not matches_provider(row.provider, key.get_secret_value()):
            raise MissingCredential()
        return ModelAccess(
            row.provider, key, {"default": DEFAULT_MODELS[row.provider], **row.models}, row.max_usd,
        )

    def owner_access(self, user: User) -> ModelAccess | None:
        if self.settings.mode != "local" or user.id not in self.settings.owner_funded_account_ids:
            return None
        if key := os.getenv("ANTHROPIC_API_KEY"):
            return ModelAccess("anthropic", SecretStr(key), {"default": DEFAULT_MODELS["anthropic"]}, 2)
        return None

    def decrypt(self, ciphertext: str) -> SecretStr:
        try:
            return SecretStr(self.fernet.decrypt(ciphertext.encode()).decode())
        except (InvalidToken, UnicodeError):
            raise MissingCredential() from None


@router.get("")
def list_credentials(user: User = Depends(current_user), service=Depends(get_service)):
    with service.db.engine.connect() as conn:
        rows = conn.execute(select(credentials).where(credentials.c.owner_id == user.id)
                            .order_by(credentials.c.created_at)).all()
    return [public(row) for row in rows]


@router.post("", status_code=201)
def add_credential(body: CredentialInput, user: User = Depends(current_user), service=Depends(get_service)):
    if body.provider == "fake" and service.settings.pipeline != "fake":
        raise HTTPException(422, "The fake provider needs the fake pipeline")
    key = body.api_key.get_secret_value()
    if not re.fullmatch(r"[A-Za-z0-9_-]{8,512}", key):
        raise HTTPException(422, "Invalid API key format")
    if not matches_provider(body.provider, key):
        raise HTTPException(422, "API key does not match the selected provider")
    check_models(body.models, key)
    with service.db.owner_transaction(user.id) as conn:
        if conn.scalar(select(credentials.c.id).where(
            credentials.c.owner_id == user.id, credentials.c.provider == body.provider,
        )):
            raise HTTPException(409, "A credential already exists for this provider")
        row = conn.execute(insert(credentials).values(
            id=new_id(), owner_id=user.id, provider=body.provider,
            ciphertext=service.vault.fernet.encrypt(key.encode()).decode(), last_four=key[-4:],
            models=body.models, max_usd=body.max_usd,
        ).returning(credentials)).one()
    return public(row)


@router.put("/{credential_id}")
def configure_credential(credential_id: str, body: CredentialSettings,
                         user: User = Depends(current_user), service=Depends(get_service)):
    with service.db.owner_transaction(user.id) as conn:
        existing = service.vault.owned(conn, user.id, credential_id)
        if existing is None:
            raise HTTPException(404, "Credential not found")
        check_models(body.models, service.vault.decrypt(existing.ciphertext).get_secret_value())
        row = conn.execute(update(credentials).where(
            credentials.c.id == credential_id, credentials.c.owner_id == user.id,
        ).values(models=body.models, max_usd=body.max_usd).returning(credentials)).one_or_none()
    if row is None:
        raise HTTPException(404, "Credential not found")
    return public(row)


@router.post("/{credential_id}/validate")
def validate_credential(credential_id: str, user: User = Depends(current_user), service=Depends(get_service)):
    with service.db.engine.connect() as conn:
        row = service.vault.owned(conn, user.id, credential_id)
    if row is None:
        raise HTTPException(404, "Credential not found")
    try:
        valid = service.vault.validator.validate(row.provider, service.vault.decrypt(row.ciphertext))
    except MissingCredential:
        raise HTTPException(503, "Credential cannot be decrypted") from None
    except Exception:
        raise HTTPException(502, "Provider validation is unavailable") from None
    with service.db.owner_transaction(user.id) as conn:
        changed = conn.execute(update(credentials).where(
            credentials.c.id == credential_id, credentials.c.owner_id == user.id,
        ).values(validated=valid)).rowcount
    if not changed:
        raise HTTPException(404, "Credential not found")
    return {"valid": valid}


@router.delete("/{credential_id}", status_code=204)
def delete_credential(credential_id: str, user: User = Depends(current_user), service=Depends(get_service)):
    with service.db.owner_transaction(user.id) as conn:
        changed = conn.execute(delete(credentials).where(
            credentials.c.id == credential_id, credentials.c.owner_id == user.id,
        )).rowcount
    if not changed:
        raise HTTPException(404, "Credential not found")
    return Response(status_code=204)


def provider_headers(provider: str, key: SecretStr) -> dict:
    if provider == "anthropic":
        return {"x-api-key": key.get_secret_value(), "anthropic-version": "2023-06-01"}
    return {"Authorization": f"Bearer {key.get_secret_value()}"}


def matches_provider(provider: str, key: str) -> bool:
    is_anthropic = key.startswith("sk-ant-")
    if provider == "anthropic":
        return is_anthropic
    return provider != "openai" or not is_anthropic


def check_models(models, key):
    if any(key in field for field in (*models.keys(), *models.values())):
        raise HTTPException(422, "Invalid task or model")


def public(row):
    return {
        "id": row.id, "provider": row.provider, "masked_key": f"••••{row.last_four}",
        "models": row.models, "max_usd": row.max_usd, "validated": row.validated,
    }
