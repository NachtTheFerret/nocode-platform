"""The admin API of the app, version 1, revision 20: what the tool reads of it. It lists the
features it serves (`explicit`), and serves no runs: the workflows stay in the APIs of the tool."""

import hashlib
import hmac
import uuid
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request

from app.logs import LEVELS, MAX_BYTES, MAX_LINE, MAX_LINES, kept
from app.settings import settings

REVISION = 20
FEATURES = ["meta", "meta.app", "meta.instance", "meta.commit", "logs", "explicit"]
INSTANCE = str(uuid.uuid4())
STARTED_AT = datetime.now(UTC).isoformat()
MAX_READ = 500


def _digest(text: str) -> bytes:
    return hashlib.sha256(text.encode()).digest()


def admin_key(request: Request) -> None:
    """Whoever holds ADMIN_API_KEY, as `Authorization: Bearer <key>`; closed without it."""
    if settings.admin_api_key is None:
        raise HTTPException(404, "Not Found")
    header = request.headers.get("authorization", "")
    given = header.removeprefix("Bearer ") if header.startswith("Bearer ") else ""
    if not hmac.compare_digest(_digest(given), _digest(settings.admin_api_key)):
        raise HTTPException(401, "Unauthorized")


def make_router(app_id: str) -> APIRouter:
    router = APIRouter(prefix="/admin/v1", dependencies=[Depends(admin_key)], tags=["admin"])

    @router.get("/meta")
    def admin_read_meta():
        return {
            "api": "admin",
            "version": 1,
            "revision": REVISION,
            "features": FEATURES,
            "limits": {"runs": 0, "steps": 0},
            "now": datetime.now(UTC).isoformat(),
            "app": {"id": app_id},
            "branch": None,
            "commit": settings.app_commit,
            "test": False,
            "startedAt": STARTED_AT,
            "instance": {"id": INSTANCE},
        }

    @router.get("/logs")
    def admin_read_logs(
        after: Annotated[int | None, Query(ge=0)] = None,
        level: Annotated[str | None, Query(pattern="^(" + "|".join(LEVELS) + ")$")] = None,
        q: Annotated[str | None, Query(max_length=200)] = None,
        limit: Annotated[int, Query(ge=1, le=MAX_READ)] = MAX_READ,
    ):
        with kept.guard:
            lines = list(kept.lines)
            last = kept.seq
        if after is not None:
            lines = [line for line in lines if line["seq"] > after]
        if level is not None:
            lines = [line for line in lines if LEVELS[line["level"]] >= LEVELS[level]]
        if q:
            words = q.lower().split()
            lines = [line for line in lines if all(w in line["text"].lower() for w in words)]
        return {
            "instance": {"id": INSTANCE},
            "lines": lines[-limit:],
            "first": kept.lines[0]["seq"] if kept.lines else last + 1,
            "last": last,
            "limits": {"lines": MAX_LINES, "bytes": MAX_BYTES, "line": MAX_LINE},
        }

    return router
