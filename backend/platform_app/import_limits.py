"""Calls, attempts and active time for queued import work. The caller passes the default limits.

Calls and active time belong to the original import, so a regeneration proposal shares
them. Nothing is stored as a running total: every count is read from the stage rows,
and only a confirmed extension raises one task's limit for one budget.
"""

import math

from platform_app.database import one
from platform_app.persistence import execute

BUDGETS = ("calls", "active_seconds")
RUNNING = ("sending", "submitted")
NEVER_SENT = ("internal_error", "not_sendable", "unknown_task")


def observed(view):
    """Measured seconds of one job view and whether they are its whole active time, or None.

    None means the view says nothing about time yet. Only closed intervals of the
    broker's own attempts count, so queue waits and preempted gaps never do.
    """
    status = view.get("status")
    terminal = status in ("completed", "failed", "cancelled")
    history = view.get("attempt_history")
    if not isinstance(history, list):
        return (0.0, False) if terminal else None
    seen, seconds, whole = set(), 0.0, not (status == "completed" and not history)
    for index, entry in enumerate(history):
        if not isinstance(entry, dict):
            whole = False
            continue
        identity = str(entry.get("id", index))
        if identity in seen:
            continue
        seen.add(identity)
        start, end = entry.get("started_at"), entry.get("ended_at")
        if end is None and status == "running" and index == len(history) - 1:
            continue
        if not isinstance(start, (int, float)) or not isinstance(end, (int, float)) \
                or isinstance(start, bool) or isinstance(end, bool):
            whole = False
            continue
        try:
            elapsed = float(end) - float(start)
        except OverflowError:
            whole = False
            continue
        if not math.isfinite(elapsed) or elapsed < 0:
            whole = False
            continue
        seconds += elapsed
    return round(seconds, 3), whole and terminal


def timing(row, view):
    """The stage columns that one poll updates. A job that has not finished is never whole."""
    seen = observed(view)
    if seen is None:
        return {"active_complete": 0}
    return {"active_seconds": max(seen[0], row["active_seconds"] or 0), "active_complete": int(seen[1])}


def sent(row):
    """Whether a submission may have reached the queue, so that it counts as a call."""
    state = row["state"]
    if state in ("sending", "submitted", "complete", "superseded"):
        return True
    if state == "failed":
        return row["problem"] not in NEVER_SENT
    if state == "needs_attention":
        return row["problem"] != "limit_reached"
    if state == "cancelled":
        # A cancellation in flight keeps a remote request open until the submission returns.
        return row["external_id"] is not None or row["remote_cancel"] is not None
    return False


def _rows(connection, household, budget_import_id):
    return execute(connection, """SELECT * FROM import_stages WHERE household_id = :household
        AND budget_import_id = :budget ORDER BY rowid""", household=household, budget=budget_import_id).mappings().all()


def usage(connection, household, budget_import_id, lineage_id=None):
    """Counts for one original import. `attempts` holds the sent attempt numbers of one retry lineage."""
    rows = [row for row in _rows(connection, household, budget_import_id) if sent(row)]
    jobs = {}
    for row in rows:
        job = jobs.setdefault(row["external_id"] or row["id"], {"seconds": 0.0, "whole": False, "open": False})
        job["seconds"] = max(job["seconds"], row["active_seconds"] or 0)
        job["whole"] = job["whole"] or bool(row["active_complete"])
        # A refused submission never ran. Work still in the queue is not yet incomplete.
        job["open"] = job["open"] or row["state"] in RUNNING or row["problem"] == "rejected"
    measured = round(sum(job["seconds"] for job in jobs.values()), 3)
    unknown = any(not (job["whole"] or job["open"]) for job in jobs.values())
    return {"calls": len(rows), "attempts": {row["attempt"] for row in rows if row["lineage_id"] == lineage_id},
            "measured_seconds": measured, "active_seconds": None if unknown else measured}


def limits(connection, household, budget_import_id, task, defaults):
    """The defaults, raised by this task's latest confirmed extension of each budget."""
    allowed = dict(defaults)
    for budget in BUDGETS:
        grant = one(connection, """SELECT allowance FROM import_stage_grants WHERE household_id = :household
            AND budget_import_id = :budget AND task = :task AND budget = :kind ORDER BY rowid DESC LIMIT 1""",
                    household=household, budget=budget_import_id, task=task, kind=budget)
        if grant:
            allowed[budget] = grant["allowance"]
    return allowed


def exhausted(window, allowed):
    """The extendable budgets that are used up."""
    used = {"calls": window["calls"], "active_seconds": window["measured_seconds"]}
    return [budget for budget in BUDGETS if used[budget] >= allowed[budget]]


def describe(budget, allowed):
    if budget == "calls":
        return f"{int(allowed['calls'])} queue calls used for this import"
    return f"{int(allowed['active_seconds']) // 60} minutes of active inference used"


def grant(connection, **values):
    execute(connection, """INSERT INTO import_stage_grants (id, household_id, budget_import_id, import_id, task,
        budget, allowance, actor_id, operation_id, after, payload_hash, created_at)
        VALUES (:id, :household_id, :budget_import_id, :import_id, :task, :budget, :allowance, :actor_id,
        :operation_id, :after, :payload_hash, :created_at)""", **values)


def granted(connection, actor_id, operation_id):
    """The fingerprint already recorded for this extension key, or None."""
    row = one(connection, """SELECT payload_hash FROM import_stage_grants
        WHERE actor_id = :actor AND operation_id = :key""", actor=actor_id, key=operation_id)
    return row["payload_hash"] if row else None
