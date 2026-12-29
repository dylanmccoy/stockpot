"""What Settings says about updates of the app, and the request to install the one that waits.

The app cannot change its own release. An installation (`platform_deploy`) hands it a folder. There it finds `shown.json`,
written by the installation, and leaves `request.json`. A request names an offer that the installation made and nothing
else. Without a folder, as in development and tests, nobody keeps the app up to date and Settings shows nothing.

Pages of the release before ask `GET /api/updates` too, so its fields may only grow.
"""
from contextlib import suppress
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from typing import Literal, TypedDict

from fastapi import Depends, HTTPException
from fastapi.responses import JSONResponse
from pydantic import Field

from platform_app import cook_sessions, operations
from platform_app.contracts import StrictModel
from platform_app.refusals import refuse
from platform_app.stale import stale_edit

SHOWN, REQUEST = "shown.json", "request.json"  # As `platform_deploy.offers` names them.
TAKEN_WITHIN = timedelta(minutes=1)  # A request that nothing took by then never starts.
COOKING = timedelta(hours=3)  # As `platform_deploy.nightly` counts.
READS = {"GET", "HEAD", "OPTIONS"}


class Waiting(TypedDict):
    offer: str
    changes_database: bool
    can_install: bool


class Running(TypedDict):
    by: Literal["request", "night"]
    state: Literal["checking", "installing"]
    started_at: str


class Trouble(TypedDict):
    at: str
    code: Literal["did_not_work", "cooking", "cut_off", "not_possible"]


class News(TypedDict):
    came_at: str
    lines: list[str]


class Updates(TypedDict):
    managed: bool
    updated_at: str | None
    looks: bool
    looked_at: str | None
    update: Waiting | None
    running: Running | None
    problem: Trouble | None
    whats_new: News | None


class Accepted(TypedDict):
    accepted_at: str


class UpdateRequest(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    offer: str = Field(min_length=1, max_length=128)
    cooks_digest: str | None = Field(max_length=128)


UNMANAGED = Updates(managed=False, updated_at=None, looks=False, looked_at=None, update=None, running=None, problem=None,
                    whats_new=None)


def _read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def _told(folder):
    try:
        return _read(folder / SHOWN)
    except (OSError, ValueError):
        raise HTTPException(503, "What is known about updates cannot be read right now.") from None


def _asked_at(folder):
    """When the request that nothing took yet was made, or None."""
    try:
        return datetime.fromisoformat(_read(folder / REQUEST)["accepted_at"])
    except (OSError, ValueError, KeyError, TypeError):
        return None


def shown(folder, now):
    asked = _asked_at(folder)  # First, because the installation takes it away only once `shown.json` has it.
    told = _told(folder)
    found = {"managed": True, **{name: told[name] for name in Updates.__annotations__ if name != "managed"}}
    if asked and not found["running"]:
        at = asked.isoformat()
        if timedelta(0) <= now - asked <= TAKEN_WITHIN:
            found.update(running={"by": "request", "state": "checking", "started_at": at}, problem=None)
        else:
            found["problem"] = {"at": at, "code": "cut_off"}
    return found


def _cooks(connection, actor, now):
    """Who would be interrupted: what this household may read, whether others cook too, and a name for each cook."""
    found = cook_sessions.under_way_anywhere(connection.connection, now, COOKING)
    ours = [{"started_by": row["started_by"], "dish_titles": cook_sessions.dish_titles(row)}
            for row in cook_sessions.active(connection, actor) if row["id"] in found]
    return ours, len(ours) < len(found), sorted(map(cook_sessions.name_for_update, found))


def _ask(folder, values):
    """Leave the request, whole or not at all."""
    unfinished = folder / f".{REQUEST}.unfinished"
    try:
        with open(os.open(unfinished, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as file:
            json.dump(values, file)
            file.flush()
            os.fsync(file.fileno())
        os.replace(unfinished, folder / REQUEST)
    except OSError:
        with suppress(OSError):
            unfinished.unlink()
        raise HTTPException(503, "The request could not be left for the PC, so nothing was started.") from None


class HoldsWrites:
    """Refuses each write until an update to another database is confirmed. Going back would lose what it saved.

    With `starting` the page sends it again by itself.
    """

    def __init__(self, app, folder):
        self.app, self.folder = app, folder

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and scope["method"] not in READS and self._holds():
            message = "The app was updated a moment ago and is still starting. This attempt saved nothing, and trying again is safe."
            return await JSONResponse({"detail": {"code": "busy", "message": message, "starting": True}}, 503)(scope, receive, send)
        return await self.app(scope, receive, send)

    def _holds(self):
        try:
            return _read(self.folder / SHOWN).get("holds_writes") is True
        except (OSError, ValueError, AttributeError):
            return False


def install(app, authenticate, engine, folder, clock):
    if folder:
        app.add_middleware(HoldsWrites, folder=folder)

    def now():
        return datetime.fromtimestamp(clock(), timezone.utc)

    @app.get("/api/updates", responses={200: {"model": Updates}})
    def updates(_=Depends(authenticate)):
        return shown(folder, now()) if folder else UNMANAGED

    @app.post("/api/updates", status_code=202, responses={202: {"model": Accepted}})
    def ask_for_update(payload: UpdateRequest, actor=Depends(authenticate)):
        """Ask for the update that waits. The installation starts it, after its own checks."""
        if not folder:
            raise HTTPException(404, "Nothing keeps this app up to date.")

        def change(connection):
            moment = now()
            found = shown(folder, moment)
            if found["running"]:
                raise refuse(409, "update_running", "The app is updating or looking for updates already.")
            waiting = found["update"]
            if not waiting or waiting["offer"] != payload.offer:
                raise stale_edit("update_changed", "This update no longer waits. Look at what waits now.")
            if not waiting["can_install"]:
                raise refuse(409, "update_not_set_up", "The PC is not set up to install updates from here.")
            cooks, others_cook, names = _cooks(connection, actor, moment)
            digest = hashlib.sha256(" ".join(names).encode()).hexdigest()
            if names and payload.cooks_digest != digest:
                raise refuse(409, "somebody_cooks", "Somebody is cooking. The update would interrupt them.", cooks=cooks,
                             others_cook=others_cook, cooks_digest=digest)
            accepted_at = moment.isoformat()
            # Last, so that nothing after it can refuse. Only the cooks that this person saw may be interrupted.
            _ask(folder, {"offer": payload.offer, "cooks": names, "accepted_at": accepted_at})
            return {"accepted_at": accepted_at}

        return operations.run(engine, actor, payload.operation_id, "update.ask", operations.sent(payload), change, about=[])
