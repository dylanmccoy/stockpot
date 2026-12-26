"""Pasted links, whose pages the app reads in the background.

A link is the owner of its jobs in `owned_jobs`: an answer is a new version, a retry a new attempt. The newest job
says how far it is, and once the page was read, the import does. The address is only in the jobs' `frozen_input`,
until the import is made.
"""
from collections import OrderedDict
from contextlib import asynccontextmanager
from datetime import datetime, timezone
import hashlib
import json
from threading import Lock
import time
from typing import Annotated, Literal, TypedDict
from urllib.parse import urlsplit

from fastapi import Depends, HTTPException
from pydantic import Field

from platform_app import operations, owned_jobs
from platform_app.background_threads import Stopped, Threads
from platform_app.contracts import StrictModel
from platform_app.database import is_busy, one, read_transaction, write_transaction
from platform_app.imports import (
    MATCH_LIMIT, capture, capture_identity, for_review, observe_url_failure, read_import, url_hash, url_matches,
)
from platform_app.lists import capped
from platform_app.persistence import encode, execute, uid
from platform_app.public_url import FetchError, destination
from platform_app.refusals import refuse
from platform_app.stages import finished
from platform_app.stale import stale_edit
from platform_app.worker_log import log_failure

KIND, TASK = "import_link", "fetch"
AT_ONCE = 3
LISTED_SECONDS = 24 * 3600
COUNT_SECONDS = 1.0  # what one list may spend on counting doubts
COUNTS_KEPT = 1000
OUR_REFUSALS = ("HTML source ", "No recipe content ", "Source ", "Too many ")  # any other message may quote the page
UNREADABLE = "This page could not be read as a recipe. Paste the recipe instead."
INTERRUPTED = "Reading this page was interrupted three times. Try again or paste the recipe."
UNEXPECTED = "Something went wrong while this page was read. Try again or paste the recipe."
TAKES = {"answer": ("question",), "retry": ("failed",), "cancel": ("waiting", "reading", "question", "failed"),
         "dismiss": ("question", "failed", "ready_to_check", "saved")}


class Paste(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    url: str = Field(min_length=1, max_length=2048)


class Action(StrictModel):
    """`job_id` is the job that the person saw."""
    operation_id: str = Field(min_length=1, max_length=128)
    job_id: str = Field(min_length=1, max_length=128)


class Answer(Action):
    decision: Literal["recheck", "copy"]


# What the routes reply. These only document, as in measurement_evidence.py.
class LinkMatch(TypedDict):
    id: str
    state: Literal["review", "approved", "rejected"]
    recipe_id: str | None
    title: str


class ImportLink(TypedDict):
    link_id: str
    stage: Literal["waiting", "reading", "question", "failed", "ready_to_check", "saved"]
    started_at: str
    site: str | None
    title: str | None
    job_id: str
    state: str
    done: bool
    cancelling: bool
    problem: str | None
    reason: str | None
    fallback: Literal["paste"] | None
    retries_left: int
    matches: list[LinkMatch]
    matches_truncated: bool
    import_id: str | None
    recipe_id: str | None
    doubt_count: Annotated[int | None, Field(description="Null while nobody counted yet, which is not 0.")]
    review_reasons: list[str] | None


class LinkList(TypedDict):
    links: list[ImportLink]


class RemovedLink(TypedDict):
    removed_link_id: str


def install(app, authenticate, engine, inference, clock, fetch):
    """Register before `GET /api/imports/{import_id}`, which would take the list's address for an import."""
    links = app.state.import_links = Links(engine, inference, clock, fetch)

    @app.post("/api/imports/links", status_code=202, responses={202: {"model": ImportLink}})
    def paste_link(payload: Paste, actor=Depends(authenticate)):
        return links.paste(actor, payload)

    @app.get("/api/imports/links", responses={200: {"model": LinkList}})
    def list_links(actor=Depends(authenticate)):
        return {"links": links.listed(actor)}

    @app.post("/api/imports/links/{link_id}/answer", status_code=202, responses={202: {"model": ImportLink}})
    def answer_link(link_id: str, payload: Answer, actor=Depends(authenticate)):
        return links.again(actor, link_id, payload, "answer")

    @app.post("/api/imports/links/{link_id}/retry", status_code=202, responses={202: {"model": ImportLink}})
    def retry_link(link_id: str, payload: Action, actor=Depends(authenticate)):
        return links.again(actor, link_id, payload, "retry")

    @app.post("/api/imports/links/{link_id}/cancel", responses={200: {"model": RemovedLink}})
    def cancel_link(link_id: str, payload: Action, actor=Depends(authenticate)):
        return links.remove(actor, link_id, payload, "cancel")

    @app.post("/api/imports/links/{link_id}/dismiss", responses={200: {"model": RemovedLink}})
    def dismiss_link(link_id: str, payload: Action, actor=Depends(authenticate)):
        return links.remove(actor, link_id, payload, "dismiss")


@asynccontextmanager
async def running(app):
    """The app's lifespan. Neither its start nor its end waits for a page."""
    links = app.state.import_links
    links.start()
    try:
        yield
    finally:
        links.stop()


class Counts:
    """How many doubts an open import has. Counting takes up to a second, and the answer is stored nowhere."""

    def __init__(self, engine):
        self.engine = engine
        self._known, self._lock = OrderedDict(), Lock()

    def _key(self, actor, import_id):
        """What the answer depends on, or None if the import is not open. Drafts and evidence never change."""
        with read_transaction(self.engine) as connection:
            row = one(connection, """SELECT head_id FROM imports WHERE id = :id AND household_id = :household
                AND state = 'review'""", id=import_id, household=actor["household_id"])
            if row is None:
                return None
            return import_id, row["head_id"], hashlib.sha256(encode(finished(connection, actor, import_id)).encode()).digest()

    def add(self, actor, views):
        """Fill in the count of every open import in `views`. What takes too long stays null until the next time."""
        until = time.monotonic() + COUNT_SECONDS
        for view in views:
            key = self._key(actor, view["import_id"]) if view["stage"] == "ready_to_check" else None
            if key is None:
                continue
            with self._lock:
                known = self._known.get(key)
            if known is None and time.monotonic() < until:
                known = self._count(actor, key)
            if known:
                view["doubt_count"], view["review_reasons"] = known[0], list(known[1])

    def _count(self, actor, key):
        try:
            with read_transaction(self.engine) as connection:
                view = read_import(connection, actor, key[0])
        except HTTPException:
            return None  # It was removed just now.
        if view["state"] != "review" or view["draft_id"] != key[1]:
            return None
        view = for_review(self.engine, actor, view)  # Newer than the key if a check finished meanwhile. The key then changes.
        known = len(view["doubts"]), tuple(view["review_reasons"])
        with self._lock:
            self._known[key] = known
            while len(self._known) > COUNTS_KEPT:
                self._known.popitem(last=False)
        return known


class Links:
    def __init__(self, engine, inference, clock, fetch):
        self.engine, self.inference, self.clock, self.fetch = engine, inference, clock, fetch
        self.counts = Counts(engine)
        self.threads = Threads(self.run_one, self._next_at, clock, AT_ONCE)

    def start(self):
        """Read what an earlier process left, and whatever comes."""
        self.threads.start()

    def stop(self):
        """Read nothing more. Waits for what is being saved, and for nothing else."""
        self.threads.stop()

    # --- What a person asks for ---

    def paste(self, actor, payload):
        operations.client_key(payload.operation_id)
        try:
            url, _, _ = destination(payload.url)
        except FetchError as exc:
            raise HTTPException(422, {"message": str(exc), "fallback": "paste"}) from exc

        def change(connection):
            now, link_id = self.clock(), uid()
            owned_jobs.forget_finished(connection, household_id=actor["household_id"], owner_kind=KIND,
                                       before=now - LISTED_SECONDS)
            job = self._queue(connection, actor, link_id, {"url": url, "decision": None}, version=1, attempt=1)
            matches = url_matches(connection, actor, url_hash(url), requested_url=url)
            if matches:
                owned_jobs.wait_for_answer(connection, job_id=job["id"], now=now, problem="imported_before",
                                           result=_question(**capped("matches", matches, MATCH_LIMIT)))
            return {"link_id": link_id}
        return self._reply(actor, payload, "import_link.paste", {}, change)

    def again(self, actor, link_id, payload, action):
        """Read the page again, after an answer or a failure."""
        def change(connection):
            job = self._current(connection, actor, link_id, payload, action)
            asked = json.loads(job["frozen_input"])
            if action == "answer":
                asked, version, attempt = {**asked, "decision": payload.decision}, job["input_version"] + 1, 1
            else:
                version, attempt = job["input_version"], job["attempt"] + 1
            try:
                self._queue(connection, actor, link_id, asked, version=version, attempt=attempt)
            except owned_jobs.RetryLimitReached as exc:
                raise refuse(409, "wrong_state", "This link was tried again three times. Paste the recipe instead.",
                             stage="failed") from exc
            return {"link_id": link_id}
        return self._reply(actor, payload, "import_link." + action, {"link_id": link_id}, change)

    def remove(self, actor, link_id, payload, action):
        def change(connection):
            self._current(connection, actor, link_id, payload, action)
            owned_jobs.remove_local(connection, **_owner(actor, link_id))
            return {"removed_link_id": link_id}
        return operations.run(self.engine, actor, payload.operation_id, "import_link." + action,
                              operations.sent(payload, link_id=link_id), change, about=[])

    def listed(self, actor):
        with read_transaction(self.engine) as connection:
            owners = owned_jobs.local_owners(connection, household_id=actor["household_id"], owner_kind=KIND)
            views = [self._view(connection, actor, each["owner_id"], each["started"]) for each in owners]
        views = [view for view in views if view]
        self.counts.add(actor, views)
        return views

    def _reply(self, actor, payload, action, target, change):
        """Commit and show the link as it is now. Only its ID is saved, so no saved reply holds a title."""
        def shown(connection, saved):
            view = self._view(connection, actor, saved["link_id"])
            if view is None:
                raise _gone()
            return view
        view = operations.run(self.engine, actor, payload.operation_id, action, operations.sent(payload, **target), change,
                              about=[], rebuild=shown)
        self.threads.wake()
        self.counts.add(actor, [view])
        return view

    def _queue(self, connection, actor, link_id, asked, *, version, attempt):
        asked = {"url": asked["url"], "decision": asked["decision"]}
        # The person who pressed last makes the import. The digest leaves that out, as it is the same page.
        return owned_jobs.enqueue(
            connection, **_owner(actor, link_id), input_version=version, task=TASK, attempt=attempt, now=self.clock(),
            input_digest=hashlib.sha256(encode(asked).encode()).hexdigest(),
            frozen_input=encode({**asked, "actor_id": actor["id"]}))

    def _current(self, connection, actor, link_id, payload, action):
        """The newest job, if the link is listed, the person saw that job and its stage takes the action."""
        view = self._view(connection, actor, link_id)
        if view is None:
            raise _gone()
        if view["job_id"] != payload.job_id:
            raise stale_edit("import_link_changed", "This link was changed on another device.", current_job_id=view["job_id"])
        if view["stage"] not in TAKES[action]:
            raise refuse(409, "wrong_state", "This link is no longer at that stage.", stage=view["stage"])
        return owned_jobs.latest(connection, **_owner(actor, link_id))

    # --- What a link says ---

    def _view(self, connection, actor, link_id, started=None):
        """A link as every reply shows it, still without the count of its doubts. None if it is not listed."""
        job = owned_jobs.latest(connection, **_owner(actor, link_id))
        if job is None:
            return None
        if started is None:
            started = owned_jobs.started(connection, **_owner(actor, link_id))
        view = {"link_id": link_id, "stage": None, "started_at": datetime.fromtimestamp(started, timezone.utc).isoformat(),
                "site": None, "title": None, **owned_jobs.describe(job), "fallback": None,
                "retries_left": owned_jobs.retries_left(connection, **_owner(actor, link_id), task=TASK),
                "matches": [], "matches_truncated": False, "import_id": None, "recipe_id": None, "doubt_count": None,
                "review_reasons": None}
        if job["state"] == "complete":
            made = self._made(connection, actor, job)
            return made and {**view, **made}
        view["site"] = _site(json.loads(job["frozen_input"])["url"])
        if job["state"] in ("queued", "sending"):
            view["stage"] = "waiting" if job["state"] == "queued" else "reading"
        elif job["state"] == "needs_attention" and job["problem"] == "imported_before":
            asked = json.loads(job["result"])
            view.update(stage="question", matches=_matches(connection, actor, asked["matches"]),
                        matches_truncated=asked["truncated"])
        else:
            view.update(stage="failed", fallback="paste")
            if job["state"] != "failed":  # Only another build leaves a link in such a state.
                view.update(problem="internal_error", reason=UNEXPECTED, done=True, cancelling=False)
        return view

    def _made(self, connection, actor, job):
        """What a finished link shows of its import, or None once there is nothing left to open."""
        if self.clock() - job["updated_at"] >= LISTED_SECONDS:
            return None
        found = one(connection, """SELECT i.id, i.state, i.recipe_id, s.origin, json_extract(d.document, '$.title') AS title
            FROM imports i JOIN import_sources s ON s.id = i.source_id JOIN import_drafts d ON d.id = i.head_id
            WHERE i.id = :id AND i.household_id = :household""",
                    id=json.loads(job["result"])["import_id"], household=actor["household_id"])
        if found is None or found["state"] == "rejected" or (found["state"] == "approved" and found["recipe_id"] is None):
            return None
        shown = {"import_id": found["id"], "title": found["title"], "site": _site(found["origin"])}
        if found["state"] == "review":
            return {**shown, "stage": "ready_to_check"}
        return {**shown, "stage": "saved", "recipe_id": found["recipe_id"], "doubt_count": 0, "review_reasons": []}

    # --- Reading a page ---

    def _next_at(self):
        with read_transaction(self.engine) as connection:
            return owned_jobs.next_local(connection, owner_kind=KIND)

    def run_one(self):
        """Read the page of one link. False when none waits."""
        at = self._next_at()
        if at is None or at > self.clock():
            return False
        with self.threads.saving(), write_transaction(self.engine) as connection:
            now = self.clock()
            lost = owned_jobs.release_lost(connection, owner_kind=KIND, now=now, detail=INTERRUPTED)
            for job in lost:
                _observe_failure(connection, job, INTERRUPTED)
            job = owned_jobs.claim_local(connection, owner_kind=KIND, now=now)
        if job:
            self._read(job)
        return bool(job or lost)

    def _read(self, job):
        try:
            self._import(job)
        except owned_jobs.OwnedJobError:
            pass  # It was cancelled, or took so long that another thread has it. Nothing was saved.
        except Stopped:
            raise  # Its claim runs out, and the next process reads the page.
        except FetchError as exc:
            self._fail(job, "fetch_failed", str(exc))
        except HTTPException as exc:
            self._refused(job, exc)
        except Exception as exc:
            log_failure("Could not import the page of job %s", job["id"])
            if not is_busy(exc):  # A locked database is tried again once the claim ends.
                self._fail(job, "internal_error", UNEXPECTED)

    def _import(self, job):
        asked, actor = json.loads(job["frozen_input"]), _actor(job)
        url, decision = asked["url"], asked["decision"]
        if decision is None:
            with read_transaction(self.engine) as connection:
                matches = url_matches(connection, actor, url_hash(url), requested_url=url)
            if matches:
                return self._ask(job, capped("matches", matches, MATCH_LIMIT))
        raw, media, final_url = self.fetch(url)

        def finish(connection, import_id):
            """Together with the import, so that neither exists without the other."""
            self._end(connection, job, state="complete", result={"import_id": import_id})
            owned_jobs.blank_input(connection, **_owner(actor, job["owner_id"]))
        with self.threads.saving():
            capture(self.engine, actor, _key(job), raw, media, "url", final_url, decision=decision, also=finish,
                    inference=self.inference, identity=capture_identity(["url", url, decision], True), save_when_clear=True)

    def _refused(self, job, exc):
        detail = exc.detail if isinstance(exc.detail, dict) else {"message": str(exc.detail)}
        if detail.get("code") == "imported_before":
            return self._ask(job, detail)
        if exc.status_code != 422:
            log_failure("Could not import the page of job %s", job["id"])
            return self._fail(job, "internal_error", UNEXPECTED)
        message = detail["message"]
        self._fail(job, "page_unreadable", message if message.startswith(OUR_REFUSALS) else UNREADABLE)

    def _ask(self, job, found):
        self._record(job, lambda connection: self._end(
            connection, job, state="needs_attention", problem="imported_before", result=_question(**found)))

    def _fail(self, job, problem, reason):
        def write(connection):
            self._end(connection, job, state="failed", problem=problem, detail=reason)
            _observe_failure(connection, job, reason)
        self._record(job, write)

    def _record(self, job, write):
        try:
            with self.threads.saving(), write_transaction(self.engine) as connection:
                write(connection)
        except owned_jobs.OwnedJobError:
            pass  # As above.

    def _end(self, connection, job, **outcome):
        owned_jobs.finish_local(connection, household_id=job["household_id"], token=job["claim_token"], now=self.clock(),
                                **outcome)


def _owner(actor, link_id):
    return {"household_id": actor["household_id"], "owner_kind": KIND, "owner_id": link_id}


def _actor(job):
    """The person who pressed last."""
    return {"id": json.loads(job["frozen_input"])["actor_id"], "household_id": job["household_id"]}


def _key(job):
    return "link:" + job["id"]


def _observe_failure(connection, job, reason):
    observe_url_failure(connection, _actor(job), _key(job), json.loads(job["frozen_input"])["url"], reason)


def _question(*, matches, matches_truncated, **_):
    return {"matches": [each["id"] for each in matches], "truncated": matches_truncated}


def _matches(connection, actor, ids):
    """The imports that a question is about, as they are now and in the order that was found."""
    return [dict(row) for row in execute(connection, """SELECT i.id, i.state, i.recipe_id,
        json_extract(d.document, '$.title') AS title FROM json_each(:ids) wanted JOIN imports i ON i.id = wanted.value
        JOIN import_drafts d ON d.id = i.head_id WHERE i.household_id = :household ORDER BY wanted.key""",
        ids=encode(ids), household=actor["household_id"]).mappings()]


def _site(url):
    return urlsplit(url).hostname if url else None


def _gone():
    return HTTPException(404, "Link not found")
