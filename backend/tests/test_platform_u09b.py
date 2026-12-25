"""U09B: the replies that a cook's check of a diagram reads, why one was rejected, and accepting without a model."""
import json

import pytest

from tests import platform_fixtures as fixtures
from tests.platform_fixtures import clock, queue
from tests.test_platform_b05 import UNKNOWN, Bench, bench, household
from tests.test_platform_e03a2 import answered as exchanged, split
from tests.test_platform_e03a3 import graph
from tests.test_platform_t01 import fits, model_of

LIST = "/api/recipes/{recipe_id}/engineering-conversions"
ONE = "/api/engineering-conversions/{engineering_conversion_id}"


@pytest.fixture
def described(bench):
    """One request, checked against what its route says that it replies."""
    def ask(method, route, draft=None, recipe=None, status=200, **body):
        path = route.format(recipe_id=recipe and recipe["id"], engineering_conversion_id=draft and draft["id"])
        sent = {} if method == "GET" else {"json": body}
        reply = bench.alice.request(method, path, **sent)
        assert reply.status_code == status, reply.text
        model_of(bench.platform.app, method, route, status).validate_python(reply.json(), strict=True, extra="forbid")
        return reply.json()

    def write(method, route, draft=None, recipe=None, status=200, **body):
        return ask(method, route, draft, recipe, status, operation_id=bench.key(), **body)

    ask.write = write
    return ask


def listed(described, recipe):
    return described("GET", LIST, recipe=recipe)["engineering_conversions"]


def test_conversion_replies_match_their_models(bench, described):
    # The app's own suggestion, answered, corrected and accepted.
    recipe = bench.imported()
    assert listed(described, recipe) == []
    draft = bench.answered(recipe)
    read = described("GET", ONE, draft)
    assert (read["generated"]["requested"]["automatic"], read["warnings"][0]["kind"]) == (True, "duration")
    assert read["allocations"] and read["generation"]["execution"]["queue_seconds"] is None
    read["document"]["engineering"]["actions"][0]["cue"] = "Foaming"
    corrected = described.write("PATCH", ONE, draft, version=read["version"], document=read["document"])
    assert "automatic" not in corrected["provenance"]
    [entry] = listed(described, recipe)
    assert (entry["answer_ready"], entry["doubt_count"]) == (True, 0)

    # The recipe changes, so the corrections move to a draft of their own.
    latest = bench.change_recipe(recipe)
    assert described("GET", ONE, corrected)["stale"] is True
    wanted = {"version": corrected["version"], "target_revision": latest["revision_id"]}
    preview = described("POST", ONE + "/transfer/preview", corrected, **wanted)
    carried = described.write("POST", ONE + "/transfer", corrected, status=201, **wanted,
                              preview_digest=preview["preview_digest"])
    assert carried["origin_engineering_conversion_id"] == corrected["id"]
    described.write("POST", ONE + "/cancel", corrected, version=corrected["version"])
    described.write("POST", ONE + "/approve", carried, version=carried["version"], complete=True)
    assert [entry["state"] for entry in listed(described, recipe)] == ["approved", "cancelled"]


def test_the_replies_of_an_own_draft_match_too(bench, described):
    recipe = bench.recipe()
    draft = described.write("POST", LIST, recipe=recipe, status=201, base_revision=recipe["revision_id"],
                            document=recipe["document"])
    assert (draft["generation"], draft["generated"]) == (None, None)
    asked = described.write("POST", ONE + "/generate", draft, version=1)
    described.write("POST", ONE + "/generate/cancel", draft, job_id=asked["generation"]["job_id"])
    described.write("POST", ONE + "/generate", draft, version=1)
    bench.submit()
    bench.answer(UNKNOWN)
    assert described("GET", ONE, draft)["generation"]["outcome"] == "abstained"
    described.write("POST", ONE + "/reject", draft, version=1)

    # A chat answer whose changed ingredient has to be settled again on the latest recipe.
    exchange, digest = exchanged(bench.alice, {}, recipe, split())
    pasted = described.write("POST", LIST, recipe=recipe, status=201, base_revision=recipe["revision_id"],
                             exchange_id=exchange["id"], response_digest=digest)
    assert pasted["provenance"]["exchange_id"]
    recipe["document"]["ingredients"][0]["text"] = "120 g butter"
    changed = bench.alice.put(f"/api/recipes/{recipe['id']}", json={
        "operation_id": bench.key(), "base_revision": recipe["revision_id"], "document": recipe["document"]})
    wanted = {"version": pasted["version"], "target_revision": changed.json()["revision_id"]}
    preview = described("POST", ONE + "/transfer/preview", pasted, **wanted)
    carried = described.write("POST", ONE + "/transfer", pasted, status=201, **wanted,
                              preview_digest=preview["preview_digest"])
    assert [item["kind"] for item in carried["conflicts"]] == ["allocation"]


@pytest.mark.parametrize("changed", [
    lambda draft: draft.pop("blockers"),
    lambda draft: draft["local"].update(can_generate="yes"),
    lambda draft: draft["warnings"][0].update(kind="odd"),
    lambda draft: draft["provenance"].update(extra=True),
])
def test_a_changed_draft_does_not_fit(bench, changed):
    draft = bench.answered(bench.imported())
    model = model_of(bench.platform.app, "GET", ONE)
    assert fits(model, draft)
    changed(draft)
    assert not fits(model, draft)


def test_a_reason_is_recorded_once(bench):
    draft = bench.answered(bench.imported())
    body = {"operation_id": "no", "version": draft["version"], "reason": "missing_content"}
    first, again = (bench.post(draft, "reject", body) for _ in range(2))
    assert (first.status_code, first.json()["state"], again.json()) == (200, "rejected", first.json())
    found = [event for row in bench.rows("SELECT envelope FROM observations")
             if (event := json.loads(row["envelope"]))["action"] == "conversion.rejected"]
    assert [event["context"] for event in found] == [{"reason": "missing_content"}]


def test_a_diagram_is_accepted_without_a_provider(tmp_path, queue, clock):
    with household(tmp_path, queue, clock) as before:
        recipe = before.imported()
        before.answered(recipe)
    with fixtures.installation(tmp_path / "platform.sqlite") as platform:
        bench = Bench.__new__(Bench)
        bench.platform, bench.keys, bench.alice = platform, 100, platform.login()
        found = bench.listing(recipe)
        [entry] = found["engineering_conversions"]
        assert (found["local"]["configured"], entry["answer_ready"]) == (False, True)
        assert bench.accept(bench.view(entry)).json()["state"] == "approved"
        assert bench.latest(recipe["id"])["document"]["engineering"]["complete"] is True
        # One that a person writes by hand works too.
        draft = bench.open()
        by_hand = {"complete": False, **graph(draft)["engineering"]}
        draft = bench.edit(draft, {**draft["document"], "engineering": by_hand})
        assert bench.accept(draft).json()["state"] == "approved"


def test_the_sentences_that_the_check_page_explains(bench):
    """`frontend/src/platform/diagramCheck/doubts.ts` finds the reason and place of a blocker by these words."""
    never = "Tick Complete graph when every link is reviewed."
    draft = bench.answered(bench.imported())
    assert draft["blockers"] == [never]

    def blocked(change):
        document = json.loads(json.dumps(draft["document"]))
        change(document["engineering"]["actions"])
        found = bench.edit(bench.view(draft), document)
        return found["blockers"], [(each["field"], each["message"]) for each in found["warnings"]]

    def share(actions):
        actions[0]["outputs"] = [{"id": "made", "label": "Base"}]
        actions[1]["inputs"] += [{"source": "output", "source_id": "made"}] * 2

    def swap(actions):
        actions[0]["prerequisites"], actions[1]["prerequisites"] = [actions[1]["id"]], []

    def amount(actions):
        actions[0]["inputs"][0]["quantity"] = "70"

    def forget(actions):
        for action in actions:
            action["inputs"] = []

    def lose(actions):
        actions[1]["prerequisites"] = ["not-there"]

    assert "Add at least one action." in blocked(lambda actions: actions.clear())[0]
    sentences, warnings = blocked(lose)
    assert sentences == [never, "Unknown prerequisite"]
    assert any(field.endswith(".prerequisites") and message == "An earlier action is missing." for field, message in warnings)
    assert blocked(share)[0] == [never, "Shared allocations require quantities or an explicit remainder"]
    assert blocked(swap)[0] == [never, "Prose order violates an action dependency"]
    sentences, warnings = blocked(amount)
    assert any(" is not stated in the source step. Use the source's amounts" in each for each in sentences)
    assert any(field.startswith("actions.") and field.endswith(".inputs.0")
               and message.endswith(" is not stated in the source step.") for field, message in warnings)
    sentences, warnings = blocked(forget)
    assert any(each.startswith("The total for ") and each.endswith(" is not used by any action.") for each in sentences)
    assert any(field.startswith("ingredients.") and message == "No action uses this ingredient." for field, message in warnings)
