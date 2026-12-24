"""T01: the schema the client's types come from, and the four measurement replies it describes."""
import json
from pathlib import Path
import re

import pytest

from platform_app.persistence import encode
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import food, measurement, platform
from tests.test_platform_f05 import ACCOUNTING, EVIDENCE, MEASURE, PREF, seed_original_replies
from tests.test_platform_p13b2 import kitchen, pair

# What main returned before the replies were described. Never record it again.
BEFORE = Path(__file__).parent / "fixtures" / "measurement_replies_t01.json"
UUID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")


def exchanges(client):
    """Every kind of answer the four routes give, by name."""
    flour = food(client)
    linked = {"food": flour["name"], "food_id": flour["id"]}
    words = {**MEASURE, "operation_id": "words", "from_amount": {"value": "1", "unit": "cup", "source_unit": "cups"}}
    sized = {**MEASURE, **linked, "operation_id": "sized", "unit_kind": "package", "package_size": {"value": "400", "unit": "g"}}
    unit = {**PREF, **linked, "operation_id": "unit"}
    yield "evidence saved", client.post(EVIDENCE, json=MEASURE)
    yield "evidence repeated", (first := client.post(EVIDENCE, json=MEASURE))
    yield "evidence as written", client.post(EVIDENCE, json=words)
    yield "evidence of a package", client.post(EVIDENCE, json=sized)
    correction = {**MEASURE, "operation_id": "correction", "supersedes": first.json()["id"]}
    yield "evidence corrected", client.post(EVIDENCE, json=correction)
    yield "evidence corrected twice", client.post(EVIDENCE, json={**correction, "operation_id": "late"})
    yield "evidence repeated after a correction", client.post(EVIDENCE, json=MEASURE)
    yield "evidence with a used key", client.post(EVIDENCE, json={**MEASURE, "context": "packed"})
    yield "evidence not valid", client.post(EVIDENCE, json={**MEASURE, "convention": "old"})
    yield "evidence of no known food", client.post(EVIDENCE, json={**MEASURE, "operation_id": "none", "food_id": "none"})
    yield "evidence listed", client.get(EVIDENCE)
    yield "unit saved", client.post(ACCOUNTING, json=PREF)
    yield "unit repeated", client.post(ACCOUNTING, json=PREF)
    yield "unit of a food", client.post(ACCOUNTING, json=unit)
    yield "unit with a used key", client.post(ACCOUNTING, json={**PREF, "unit": "oz"})
    yield "unit not valid", client.post(ACCOUNTING, json={**PREF, "unit": " "})
    yield "units listed", client.get(ACCOUNTING)


def as_recorded(replies):
    """Status and exact text, with each random ID as the number of its first appearance."""
    seen = {}
    return {name: [reply.status_code, UUID.sub(lambda found: f"ID{seen.setdefault(found[0], len(seen))}", reply.text)]
            for name, reply in replies}


def test_replies_equal_those_of_main(platform):
    recorded = as_recorded(exchanges(platform.register()))
    if not BEFORE.exists():
        BEFORE.write_text(json.dumps(recorded, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    assert recorded == json.loads(BEFORE.read_text(encoding="utf-8"))
