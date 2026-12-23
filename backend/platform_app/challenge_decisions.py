"""What people decided about challenge cases: saved once, never changed, gone with their evidence.

A case is computed (`challenge_cases`), so a decision lists every ID the case had and names the one
piece of evidence whose input the person saw.
"""
from datetime import datetime, timezone
import json

from platform_app.database import one
from platform_app.persistence import encode, execute, uid

_OF = "household_id = :household AND evidence_kind = :kind AND evidence_id IN (SELECT value FROM json_each(:ids))"


def _insert(connection, household, **row):
    last = one(connection, "SELECT max(number) AS n FROM challenge_decisions WHERE household_id = :household",
               household=household)
    values = {"id": uid(), "household_id": household, "number": (last["n"] or 0) + 1,
              "decided_at": datetime.now(timezone.utc).isoformat(), **row}
    execute(connection, f"""INSERT INTO challenge_decisions ({', '.join(values)})
        VALUES ({', '.join(':' + name for name in values)})""", **values)


def save(connection, actor, *, case_ids, state, evidence, expected, reason, correction_origin):
    _insert(connection, actor["household_id"], case_ids=encode(sorted(case_ids)), state=state,
            evidence_kind=evidence.kind, evidence_id=evidence.id, input_sha256=evidence.input_sha256,
            expected=encode(expected) if expected is not None else None, reason=reason,
            correction_origin=correction_origin, actor_id=actor["id"])


def read(connection, household):
    """Every decision of the household, oldest first."""
    rows = execute(connection, """SELECT d.*, u.username FROM challenge_decisions d LEFT JOIN users u ON u.id = d.actor_id
        WHERE d.household_id = :household ORDER BY d.number""", household=household).mappings()
    return [{**row, "case_ids": set(json.loads(row["case_ids"])),
             "expected": json.loads(row["expected"]) if row["expected"] else None} for row in rows]


def count(connection, household, kind, ids):
    return one(connection, f"SELECT count(*) AS n FROM challenge_decisions WHERE {_OF}",
               household=household, kind=kind, ids=encode(list(ids)))["n"]


def forget(connection, household, kind, ids):
    """Delete the decisions made on this evidence. An older one about the same case does not count again."""
    if not count(connection, household, kind, ids):
        return
    newest = {case_id: row["id"] for row in read(connection, household) for case_id in row["case_ids"]}
    execute(connection, f"DELETE FROM challenge_decisions WHERE {_OF}", household=household, kind=kind,
            ids=encode(list(ids)))
    left = read(connection, household)
    kept, decided = {row["id"] for row in left}, {case_id for row in left for case_id in row["case_ids"]}
    outdated = [case_id for case_id, row_id in newest.items() if row_id not in kept and case_id in decided]
    if outdated:
        _insert(connection, household, case_ids=encode(sorted(outdated)), state="withdrawn")
