"""Authenticate users with password hashes and revocable cookie sessions."""

import hashlib
import hmac
import re
import secrets
import time
from dataclasses import dataclass

from argon2 import PasswordHasher
from argon2.exceptions import VerificationError
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field, SecretStr
from sqlalchemy import delete, insert, select, update
from sqlalchemy.exc import IntegrityError

from .db import new_id, sessions, users

router = APIRouter(prefix="/auth", tags=["V4 auth"])
COOKIE = "game_novel_v4"
EMAIL = re.compile(r"[^\s@]+@[^\s@]+\.[^\s@]+")
PASSWORDS = PasswordHasher()
DUMMY_HASH = PASSWORDS.hash(secrets.token_urlsafe(32))


@dataclass(frozen=True)
class User:
    id: str
    email: str


class Account(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    password: SecretStr = Field(min_length=1, max_length=1024)


def get_service(request: Request):
    return request.app.state.v4


def optional_user(request: Request) -> User | None:
    token = request.cookies.get(COOKIE)
    if not token or len(token) != 43 or not token.isascii():
        return None
    service = get_service(request)
    with service.db.engine.connect() as conn:
        row = conn.execute(
            select(users.c.id, users.c.email).join(sessions, users.c.id == sessions.c.owner_id)
            .where(sessions.c.token_hash == token_hash(service.settings.secret_key, token),
                   sessions.c.expires_at > time.time())
        ).one_or_none()
    if row is None:
        return None
    if not service.rate.allow(f"user:{row.id}", service.settings.user_rate):
        raise HTTPException(429, "Account rate limit reached")
    return User(row.id, row.email)


def current_user(user: User | None = Depends(optional_user)) -> User:
    if user is None:
        raise HTTPException(401, "Sign in first")
    return user


@router.post("/register", status_code=201)
def register(account: Account, response: Response, service=Depends(get_service)):
    email = normalize_email(account.email)
    password = account.password.get_secret_value()
    if len(password) < 8:
        raise HTTPException(422, "Use at least 8 characters for the password")
    user = User(new_id(), email)
    password_hash = PASSWORDS.hash(password)
    try:
        with service.db.engine.begin() as conn:
            conn.execute(insert(users).values(id=user.id, email=email, password_hash=password_hash))
            token = create_session(conn, service.settings, user.id)
    except IntegrityError:
        raise HTTPException(409, "An account already uses that email") from None
    set_cookie(response, service.settings, token)
    return user


@router.post("/login")
def login(account: Account, request: Request, response: Response, service=Depends(get_service)):
    email = normalize_email(account.email)
    password = account.password.get_secret_value()
    with service.db.engine.connect() as conn:
        row = conn.execute(select(users).where(users.c.email == email)).one_or_none()
    try:
        PASSWORDS.verify(row.password_hash if row else DUMMY_HASH, password)
    except VerificationError:
        raise HTTPException(401, "Invalid email or password") from None
    if row is None:
        raise HTTPException(401, "Invalid email or password")
    with service.db.owner_transaction(row.id) as conn:
        if PASSWORDS.check_needs_rehash(row.password_hash):
            conn.execute(update(users).where(users.c.id == row.id).values(password_hash=PASSWORDS.hash(password)))
        revoke_session(conn, service.settings, request.cookies.get(COOKIE))
        token = create_session(conn, service.settings, row.id)
    set_cookie(response, service.settings, token)
    return User(row.id, row.email)


@router.post("/logout", status_code=204)
def logout(request: Request, response: Response, service=Depends(get_service)):
    with service.db.engine.begin() as conn:
        revoke_session(conn, service.settings, request.cookies.get(COOKIE))
    response.delete_cookie(COOKIE, path="/api/v4", httponly=True, secure=service.settings.mode == "server")


@router.get("/me")
def me(user: User = Depends(current_user)):
    return user


def normalize_email(email: str) -> str:
    email = email.strip().casefold()
    if len(email) > 254 or not EMAIL.fullmatch(email):
        raise HTTPException(422, "Enter a valid email address")
    return email


def token_hash(secret: str, token: str) -> str:
    return hmac.new(secret.encode(), token.encode(), hashlib.sha256).hexdigest()


def create_session(conn, settings, owner_id):
    token = secrets.token_urlsafe(32)
    now = time.time()
    conn.execute(delete(sessions).where(sessions.c.owner_id == owner_id, sessions.c.expires_at <= now))
    conn.execute(insert(sessions).values(
        owner_id=owner_id, token_hash=token_hash(settings.secret_key, token),
        expires_at=now + settings.session_seconds,
    ))
    return token


def revoke_session(conn, settings, token):
    if token and len(token) == 43 and token.isascii():
        conn.execute(delete(sessions).where(sessions.c.token_hash == token_hash(settings.secret_key, token)))


def set_cookie(response, settings, token):
    response.set_cookie(
        COOKIE, token, max_age=settings.session_seconds, httponly=True,
        samesite="lax", secure=settings.mode == "server", path="/api/v4",
    )
