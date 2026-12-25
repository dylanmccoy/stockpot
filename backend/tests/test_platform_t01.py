"""T01: the schema the client's types come from, and the four measurement replies it describes."""
from copy import deepcopy
import json
import os
from pathlib import Path
import re
import subprocess
import sys

from pydantic import TypeAdapter, ValidationError

from platform_app.persistence import encode
from scripts.platform_openapi import describe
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
    assert as_recorded(exchanges(platform.register())) == json.loads(BEFORE.read_text(encoding="utf-8"))


def test_a_saved_reply_keeps_its_text(platform):
    """Also one that an older build saved with other fields than the model has."""
    alice = platform.register()
    cases = seed_original_replies(platform)
    older = {"food": "Flour", "unit": "g", "since_removed": True}
    with platform.app.state.engine.begin() as db:
        db.exec_driver_sql("INSERT INTO operations (actor_id,operation_id,payload_hash,response,about) SELECT id,?,?,?,'[]' FROM users",
                           ("older", fixtures.request_hash("measurement.accounting", fixtures.unkeyed(PREF)), encode(older)))
    for path, body, saved in [*cases, (ACCOUNTING, {**PREF, "operation_id": "older"}, older)]:
        reply = alice.post(path, json=body)
        assert (reply.status_code, reply.text) == (200, encode(saved))


# The keys that some replies lack. Every other key is in every reply.
SOMETIMES = {"source_unit", "unassigned"}


def model_of(app, method, path, status=200):
    """What the route itself says that it replies."""
    route = next(route for route in app.routes if route.path == path and method in route.methods)
    return TypeAdapter(route.responses[status]["model"])


def fits(model, reply):
    try:
        model.validate_python(reply, strict=True, extra="forbid")
    except ValidationError:
        return False
    return True


def test_real_replies_fit_their_models(platform, kitchen, pair):
    replies = [(reply.request.method, reply.request.url.path, reply.json())
               for _, reply in exchanges(kitchen.client) if reply.status_code == 200]
    # A split that leaves open which of the two foods a measurement is about.
    merged = kitchen.merge(*pair)
    measurement(kitchen.client, {"id": pair[1], "name": kitchen.name(pair[1])}, "open")
    kitchen.split(merged)
    replies.append(("GET", EVIDENCE, kitchen.client.get(EVIDENCE).json()))
    for method, path, reply in replies:
        model_of(platform.app, method, path).validate_python(reply, strict=True, extra="forbid")
    assert {(method, path) for method, path, _ in replies} == {(m, p) for m in ("GET", "POST") for p in (EVIDENCE, ACCOUNTING)}
    assert all(f'"{key}"' in json.dumps(replies) for key in SOMETIMES)


def records(value, place=()):
    """Where each object in a reply is."""
    if isinstance(value, dict):
        yield place
    for key, inner in value.items() if isinstance(value, dict) else enumerate(value) if isinstance(value, list) else ():
        yield from records(inner, (*place, key))


def test_a_changed_reply_does_not_fit(platform):
    alice = platform.register()
    for name, reply in exchanges(alice):
        if reply.status_code != 200:
            continue
        model = model_of(platform.app, reply.request.method, reply.request.url.path)

        def changed(place, change):
            copy = record = deepcopy(reply.json())
            for key in place:
                record = record[key]
            change(record)
            return copy

        for place in records(reply.json()):
            assert not fits(model, changed(place, lambda record: record.update(new_field=1))), (name, place)
            record = reply.json()
            for key in place:
                record = record[key]
            for key in record:
                assert not fits(model, changed(place, lambda record: record.update({key: 7}))), (name, place, key)
                assert fits(model, changed(place, lambda record: record.pop(key))) == (key in SOMETIMES), (name, place, key)


def reachable(schema, value):
    """The names of the models that part of a schema uses, directly or not."""
    found, left = set(), [value]
    while left:
        for name in re.findall(r'"#/components/schemas/([^"]+)"', json.dumps(left.pop())):
            if name not in found:
                found.add(name)
                left.append(schema["components"]["schemas"][name])
    return found


def test_only_two_reply_fields_can_be_absent(platform):
    schema = platform.app.openapi()
    models = reachable(schema, [method["responses"]["200"] for path in (EVIDENCE, ACCOUNTING) for method in schema["paths"][path].values()])
    assert len(models) == 6
    described = [schema["components"]["schemas"][name] for name in models]
    assert {key for model in described for key in model["properties"].keys() - set(model["required"])} == SOMETIMES


def test_replies_rename_no_body_schema(platform):
    """A model that a body and a reply share gets two names, and so do two models of one name."""
    schema = platform.app.openapi()
    methods = [method for path in schema["paths"].values() for method in path.values()]
    replies = reachable(schema, [schema["paths"][path][method]["responses"]["200"] for path in (EVIDENCE, ACCOUNTING) for method in ("get", "post")])
    assert not replies & reachable(schema, [method.get("requestBody") for method in methods])
    assert not [name for name in replies if "__" in name]


def test_route_order_does_not_change_the_schema(platform):
    before = describe(platform.app)
    platform.app.router.routes.reverse()
    platform.app.openapi_schema = None
    assert describe(platform.app) == before


def test_the_schema_script_leaves_nothing_behind(platform, tmp_path):
    here, temporary = tmp_path / "here", tmp_path / "temporary"
    here.mkdir()
    temporary.mkdir()
    done = subprocess.run([sys.executable, "-m", "scripts.platform_openapi"], cwd=here, capture_output=True, text=True, check=True, env={
        **os.environ, "PYTHONPATH": str(Path(__file__).parents[1]), "PYTHONDONTWRITEBYTECODE": "1",
        "TMPDIR": str(temporary), "STOCKPOT_PLATFORM_DB": str(here / "household.sqlite")})
    assert done.stdout == describe(platform.app)
    assert not [*here.iterdir(), *temporary.iterdir()]
