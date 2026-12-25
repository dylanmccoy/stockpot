"""U17A: the replies that the evaluation screens read are described. Synthetic fixtures and the fake queue."""
import json
import sys
from typing import NotRequired, get_args, get_origin, get_type_hints, is_typeddict

from pydantic import TypeAdapter
import pytest

from platform_app import evaluation_runs
from tests.platform_fixtures import clock, queue
from tests.test_platform_p23a2 import CASES, CONSTRAINED, GENERATION, HYBRID, manifest
from tests.test_platform_p23b1b import bundle, entry, publish
from tests.test_platform_p23b4 import (NO_SALT, RUNS, SAVED_AT, SOUP, SQUASH, TOAST, VERSIONS, bake, bench, compare,
                                       compared, keep, leave_out_salt, said, sets)
from tests.test_platform_t01 import reachable

RUN, COMPARED, OPENED = RUNS + "/{run_id}", RUNS + "/compare", SAVED_AT + "/{qualification_id}"
IMPORTED = "/api/evaluation-namespaces"
ROUTES = {("GET", RUNS): 200, ("POST", RUNS): 201, ("POST", RUNS + "/live"): 201, ("GET", RUN): 200,
          ("POST", COMPARED): 200, ("GET", SAVED_AT): 200, ("POST", SAVED_AT): 201, ("GET", OPENED): 200,
          ("GET", IMPORTED): 200}


def route_of(app, method, path):
    return next(route for route in app.routes if route.path == path and method in route.methods)


def model_of(app, method, path):
    """What the route itself says that it replies."""
    return route_of(app, method, path).responses[ROUTES[method, path]]["model"]


def replay(bench, manifest_id, baseline="platform_cards"):
    return bench.alice.post(RUNS, json={"operation_id": bench.key(), "manifest_id": manifest_id, "baseline": baseline})


@pytest.fixture
def replies(bench, tmp_path, monkeypatch):
    """Real replies of every route, for runs in each state. Pairs of a route and its JSON."""
    manifest(tmp_path, monkeypatch, "mixed", ["reg_nested_howto", *CASES])
    found = []

    def saw(method, path, reply):
        found.append(((method, path), reply))
        return reply

    def read(run_id, **params):
        return saw("GET", RUN, bench.read(run_id, **params))

    def judged(baseline, candidate, **changes):
        return saw("POST", COMPARED, compare(bench, sets(baseline, candidate, **changes)))

    saw("GET", RUNS, bench.alice.get(RUNS).json())
    saw("GET", SAVED_AT, bench.alice.get(SAVED_AT).json())

    # Offline runs: complete, with a case left out, of imported cases, and failed.
    first = saw("POST", RUNS, replay(bench, "qualify").json())["run_id"]
    second = replay(bench, "qualify", "library_recipe_scrapers").json()["run_id"]
    read(second, compare_to=first)
    manifest(tmp_path, monkeypatch, "excluding", ["excl_household_pref", *CASES])
    assert read(replay(bench, "excluding").json()["run_id"])["report"]["excluded"]
    imported = publish(bench.alice, bundle(entry())).json()["namespace_id"]
    assert saw("GET", IMPORTED, bench.alice.get(IMPORTED).json())["namespaces"]
    other = replay(bench, imported).json()["run_id"]
    assert read(other)["manifest"]["synthetic"] is False
    assert read(second, compare_to=other)["comparison"]["status"] == "manifest_mismatch"
    with monkeypatch.context() as broken:
        broken.setattr(evaluation_runs, "command", lambda *_: [sys.executable, "-c", "raise SystemExit(3)"])
        failed = replay(bench, "qualify").json()["run_id"]
    assert read(failed)["error"]["code"] == "evaluator_exited"

    # Live runs: with refused and failed answers, waiting, running, with a lost answer, cancelled and complete.
    number_of = iter(range(3))

    def mixed(number):
        turn = next(number_of)
        if turn == 0:
            bench.answer(number, {"recipes": [{"title": None, "ingredients": [99], "steps": []}]})
        elif turn == 1:
            bench.queue.job(number).update(status="failed", error="out of memory")
        else:
            bench.answer(number)

    read(bench.drive(bench.start(manifest_id="mixed", repetitions=1), mixed)["run_id"])

    waiting = saw("POST", RUNS + "/live", bench.submit(manifest_id="qualify").json())["run_id"]
    assert read(waiting)["state"] == "pending"
    assert read(waiting, compare_to=first)["comparison"]["status"] == "unavailable"
    bench.queue.lose_acknowledgement = True
    bench.tick()
    bench.tick()
    bench.queue.lose_acknowledgement = False
    running = read(waiting)
    assert running["state"] == "running" and running["queued"]["attention"]
    judged(first, waiting)
    bench.cancel(waiting)
    assert read(waiting)["state"] == "cancelled"

    late = bench.start(manifest_id="qualify", repetitions=1)
    read(bench.drive(late, lambda number: bench.answer(number, created_at=0, started_at=0, finished_at=3600))["run_id"])

    for workflow in (CONSTRAINED, GENERATION, HYBRID):
        done = bench.drive(bench.start(manifest_id="qualify", workflow=workflow, repetitions=1))["run_id"]
        read(done, compare_to=first)
    again = read(bench.start(manifest_id="qualify", workflow=GENERATION, repetitions=1, uncached=False))["run_id"]
    bench.drive(again)
    assert any(attempt["cached_from"] for attempt in read(again)["queued"]["attempts"])

    # Two models: a clean set, a worse one and a recorded finding.
    clean, worse = bench.finished("model-a"), bench.finished("model-b", leave_out_salt(bench))
    read(worse, compare_to=clean)
    assert judged(clean, worse)["verdict"] == "needs_rationale"
    finding = {"kind": "unsafe_merge", "reason": "It undid a corrected line."}
    body = sets(clean, worse, findings=[finding])
    judged(clean, worse, findings=[finding])
    for saved in (keep(bench, body), keep(bench, sets(first, clean))):
        opened = bench.alice.get(f"{SAVED_AT}/{saw('POST', SAVED_AT, saved.json())['qualification_id']}")
        saw("GET", OPENED, opened.json())
    saw("GET", RUNS, bench.alice.get(RUNS).json())
    saw("GET", SAVED_AT, bench.alice.get(SAVED_AT).json())

    # The rules read only what they are given, so the rarer reasons need no run of their own.
    clean_pass = ({}, {})
    for report in (compared(clean_pass, ({}, {SQUASH: bake("Bake at 375 degrees for 25 minutes.")})),
                   compared(clean_pass, ({}, {TOAST: said(TOAST, steps=["Melt butter in skillet."])})),
                   compared(before={"blocked": (TOAST,)}, after={"blocked": (TOAST,)}),
                   compared(clean_pass, clean_pass, after={"builds": ("build-2",)}),
                   compared(clean_pass, clean_pass, after={"versions": {**VERSIONS, "prompt": "2"}})):
        saw("POST", COMPARED, json.loads(json.dumps({"variable": "model", **report})))
    return found


def test_real_replies_fit_their_models(bench, replies):
    for (method, path), reply in replies:
        TypeAdapter(model_of(bench.platform.app, method, path)).validate_python(reply, strict=True, extra="forbid")
    assert {route for route, _ in replies} == set(ROUTES)
    states = {(reply["kind"], reply["state"]) for (_, path), reply in replies if path == RUN}
    assert states == {("offline", "complete"), ("offline", "failed"), ("queued", "pending"), ("queued", "running"),
                      ("queued", "cancelled"), ("queued", "failed"), ("queued", "complete")}


def records(hint, value):
    """Each described object in a reply, with its model."""
    if get_origin(hint) is NotRequired:
        hint = get_args(hint)[0]
    if is_typeddict(hint) and isinstance(value, dict):
        yield hint, value
        for name, inner in get_type_hints(hint, include_extras=True).items():
            if name in value:
                yield from records(inner, value[name])
    elif get_origin(hint) is dict and isinstance(value, dict):
        for inner in value.values():
            yield from records(get_args(hint)[1], inner)
    elif get_origin(hint) is list and isinstance(value, list):
        for inner in value:
            yield from records(get_args(hint)[0], inner)
    else:  # A choice, such as a record or nothing. Values without a model yield nothing.
        for choice in get_args(hint):
            # Two records can be a choice, such as the answer for a page or for a line.
            if get_origin(choice) in (dict, list) or is_typeddict(choice) and isinstance(value, dict) and (
                    choice.__required_keys__ <= value.keys() <= choice.__required_keys__ | choice.__optional_keys__):
                yield from records(choice, value)


def absent_and_optional(replies):
    """For each model in these replies: the fields that some record lacks, and those that may be absent."""
    seen = {}
    for described, reply in replies:
        for model, record in records(described, reply):
            seen.setdefault(model, []).append(record.keys())
    return {model: (set().union(*found) - set.intersection(*map(set, found)),
                    {name for name, hint in get_type_hints(model, include_extras=True).items()
                     if get_origin(hint) is NotRequired}) for model, found in seen.items()}


def test_a_field_may_be_absent_only_where_a_reply_lacks_it(bench, replies):
    seen = absent_and_optional((model_of(bench.platform.app, *route), reply) for route, reply in replies)
    schema = bench.platform.app.openapi()
    replied = [schema["paths"][path][method.lower()]["responses"][str(status)] for (method, path), status in ROUTES.items()]
    assert {model.__name__ for model in seen} == reachable(schema, replied)
    for model, (absent, optional) in seen.items():
        assert optional == absent, model.__name__


def test_the_replies_are_described_and_not_changed(bench):
    """`response_model` would rewrite a reply, also a saved one. A shared name would rename a body."""
    schema = bench.platform.app.openapi()
    described = [schema["paths"][path][method.lower()]["responses"][str(status)] for (method, path), status in ROUTES.items()]
    assert all(route_of(bench.platform.app, *route).response_model is None for route in ROUTES)
    names = reachable(schema, described)
    bodies = [method.get("requestBody") for path in schema["paths"].values() for method in path.values()]
    assert not names & reachable(schema, bodies)
    assert not [name for name in names if "__" in name]
