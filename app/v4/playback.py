"""Serve public demos and save playback state per account."""

import json
import re
import time

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy import insert, select, update

from .auth import User, current_user, get_service
from .db import progress
from .library import latest_artifact
from .storage import SLUG, json_bytes

router = APIRouter(tags=["V4 playback"])
STORY_ID = re.compile(r"([a-f0-9]{32})-([1-9][0-9]{0,9})")


@router.get("/demos")
def list_demos(service=Depends(get_service)):
    root = service.settings.demos_dir
    if not root.is_dir():
        return []
    result = []
    for entry in sorted(root.iterdir()):
        demo_id = entry.name.removesuffix(".story.json")
        if not SLUG.fullmatch(demo_id):
            continue
        try:
            contents = json.loads(demo_path(root, demo_id).read_bytes())
        except (OSError, ValueError, HTTPException):
            continue
        if isinstance(contents, dict) and isinstance(contents.get("title"), str):
            result.append({"id": demo_id, "story_id": f"demo-{demo_id}", "title": contents["title"]})
    return list({item["id"]: item for item in result}.values())


@router.get("/demos/{demo_id}/story")
def get_demo(demo_id: str, service=Depends(get_service)):
    path = demo_path(service.settings.demos_dir, demo_id)
    return Response(path.read_bytes(), media_type="application/json", headers={"Cache-Control": "public, max-age=300"})


@router.get("/progress/{story_id}")
def get_progress(story_id: str, user: User = Depends(current_user), service=Depends(get_service)):
    with service.db.engine.connect() as conn:
        authorize_story(conn, service, user, story_id)
        row = conn.execute(select(progress).where(
            progress.c.owner_id == user.id, progress.c.story_id == story_id,
        )).one_or_none()
    if row is None:
        raise HTTPException(404, "Progress not found")
    return row.data


@router.put("/progress/{story_id}")
def save_progress(story_id: str, data: dict, user: User = Depends(current_user), service=Depends(get_service)):
    try:
        size = len(json_bytes(data))
    except (ValueError, RecursionError):
        raise HTTPException(422, "Invalid playback progress") from None
    if size > 16_384:
        raise HTTPException(413, "Playback progress is too large")
    with service.db.owner_transaction(user.id) as conn:
        authorize_story(conn, service, user, story_id)
        changed = conn.execute(update(progress).where(
            progress.c.owner_id == user.id, progress.c.story_id == story_id,
        ).values(data=data, updated_at=time.time())).rowcount
        if not changed:
            conn.execute(insert(progress).values(owner_id=user.id, story_id=story_id, data=data))
    return data


def demo_path(root, demo_id):
    if SLUG.fullmatch(demo_id):
        for candidate in (root / f"{demo_id}.story.json", root / demo_id / "story.json"):
            path = candidate.resolve()
            if root.resolve() in path.parents and path.is_file():
                return path
    raise HTTPException(404, "Demo not found")


def authorize_story(conn, service, user, story_id):
    if match := STORY_ID.fullmatch(story_id):
        latest_artifact(conn, user.id, match[1], int(match[2]))
    elif story_id.startswith("demo-") and len(story_id) <= 100:
        demo_path(service.settings.demos_dir, story_id[5:])
    else:
        raise HTTPException(404, "Story not found")
