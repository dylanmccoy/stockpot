"""P22B: review the parts of one measurement as spans, and keep uncertain claims visible.

Behavior is driven over HTTP and through `Worker.tick` with the fake loopback queue and a fake clock.
The term rules are also driven straight through `span_resolution`, which is pure.
"""

from contextlib import closing
import hashlib
import json
import re
from pathlib import Path
import sqlite3
import time

import pytest
from fastapi import HTTPException
from sqlalchemy import event

from platform_app import owner_work, span_resolution, span_resolution_benchmark
from platform_app.learning import ACTIONS
from platform_app.queue_client import Provider
from platform_app.worker_ticks import Worker
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import clock, queue  # noqa: F401  (fixtures)
from tests.test_platform_p22a2 import Bench, choice_of, drain, edit, events, held_call
from tests.platform_fixtures import purge_preview, unkeyed

CUPS = "🍋 2 cups"
LEMON = "🍋 2 cups flour, sifted twice"
WINEGLASS = "1 small wineglass of stock"
VESSEL = WINEGLASS + " (about 150 ml)"
GLUGS = "2 glugs milk"
BREASTS = "3 whole chicken breasts, about 200 g each"
UNITS = "2 cups/500 g flour"
DRAINED = "240 g drained chickpeas"
SPANS = "measurement-spans"


def term(field, start, end, kind, value=None, reason=None):
    return {"field": field, "start": start, "end": end, "kind": kind, "value": value, "reason": reason}


def quantity(start, end, value, kind="number"):
    return term("quantity", start, end, kind, value)


def unit(start, end, value):
    return term("unit", start, end, "unit", value)


def words(field, start, end):
    return term(field, start, end, "words")


def unknown(start, end, reason="unfamiliar", field="other"):
    return term(field, start, end, "unknown", reason=reason)


CUPS_TERMS = [quantity(2, 3, "2"), unit(4, 8, "cup")]
LEMON_TERMS = [quantity(2, 3, "2"), unit(4, 8, "cup"), words("food", 9, 14), unknown(0, 1), unknown(16, 28)]
WINEGLASS_TERMS = [quantity(0, 1, "1"), words("size", 2, 7), unit(8, 17, "wineglass"), words("food", 21, 26)]
VESSEL_TERMS = WINEGLASS_TERMS + [term("equivalent", 28, 40, "conversion", "150 ml")]
GLUGS_TERMS = [quantity(0, 1, "2"), unknown(2, 7, field="unit"), words("food", 8, 12)]


def judged(text, *terms):
    return span_resolution.validate({"text": text}, json.dumps({"terms": list(terms)}))["terms"]


def verdicts(terms):
    return [(x["state"], x["code"]) for x in terms]


class Reviews(Bench):
    def request(self, recipe, client=None, **body):
        return self.post(recipe, client=client, task=SPANS, **body)

    def review(self, line, rank=True):
        recipe = self.recipe(line)
        response = self.request(recipe, rank=rank)
        assert response.status_code == 201, response.text
        return recipe, response.json()

    def complete(self, *terms, worker=None):
        worker = worker or self.worker()
        self.submit(worker)
        self.answer({"terms": list(terms)}, worker)

    def reviewed(self, line, terms):
        recipe, view = self.review(line)
        self.complete(*terms)
        return recipe, self.view(view)

    def retry(self, view, identity, after, **body):
        return self.send(view, "retry-term", term=identity, job_id=self.job_id(view, after), **body)

    def retried(self, view, identity, after, answer):
        response = self.retry(view, identity, after)
        assert response.status_code == 200, response.text
        self.complete(answer)
        return self.view(view)

    def approve_terms(self, view, *identities, **body):
        return self.send(view, "approve-terms", **{
            "base_revision": view["revision_id"], "terms": list(identities), **body})

    def approved(self, view, *identities):
        response = self.approve_terms(view, *identities)
        assert response.status_code == 200, response.text
        return response.json()

    def candidates(self):
        return self.rows("SELECT * FROM challenge_candidates")

    def table(self, name):
        return self.rows(f"SELECT * FROM {name}")

    def messages(self):
        return [message["content"] for message in self.queue.submissions[-1]["payload"]["messages"]]


@pytest.fixture
def bench(tmp_path, queue, clock):  # noqa: F811
    clock.value = time.time()
    with fixtures.installation(tmp_path / "platform.sqlite", inference=Provider(queue.url)) as platform:
        yield Reviews(platform, queue, clock)


def states(view):
    return [(x["text"], x["state"], x["code"]) for x in view["review"]["terms"]]


# --- Spans -------------------------------------------------------------------

def test_review_returns_terms(bench):
    recipe, view = bench.reviewed(LEMON, LEMON_TERMS)
    assert view["task"] == SPANS and view["choice"] is None and view["state"] == "open"
    assert view["frozen"] == {"text": LEMON, "conflict": None}
    assert view["revision_id"] == recipe["revision_id"]
    assert [x["state"] for x in view["review"]["terms"]] == ["accepted"] * 3 + ["unresolved"] * 2
    assert [x["text"] for x in view["review"]["terms"]] == ["2", "cups", "flour", "🍋", "sifted twice"]
    assert [x["reason"] for x in view["review"]["terms"]][3:] == ["unfamiliar", "unfamiliar"]
    assert view["input_digest"] and view["ranking"]["attempt"] == 1 and view["ranking"]["state"] == "complete"
    assert view["ranking"]["requested"] == {"model_policy": "default", "priority": 0}
    assert view["ranking"]["result"] is None and view["unavailable"] == {}
    assert view["versions"] == {"workflow": "measurement-spans/1", "prompt": "1", "schema": "1", "validator": "1",
                                "parser": "ingredient-rules-4"}
    listed = bench.alice.get(f"/api/recipes/{recipe['id']}/food-proposals",
                             params={"task": SPANS, "ingredient_id": view["ingredient_id"]}).json()
    assert [x["id"] for x in listed["proposals"]] == [view["id"]]
    assert listed["line"] == {"blocked": None, "problem": None}
    assert bench.alice.get(f"/api/recipes/{recipe['id']}/food-proposals").json()["proposals"] == []


def test_offsets_count_code_points(bench):
    _, view = bench.reviewed(CUPS, CUPS_TERMS)
    assert states(view) == [("2", "accepted", None), ("cups", "accepted", None)]
    assert [(x["start"], x["end"]) for x in view["review"]["terms"]] == [(2, 3), (4, 8)]
    # A UTF-16 slice of the same offsets would return a space.
    assert CUPS.encode("utf-16-le")[4:6].decode("utf-16-le") == " "


def test_invalid_terms(bench):
    assert verdicts(judged(CUPS, quantity(2, 3, "2"), unit(4, 9, "cup"))) == [
        ("accepted", None), ("rejected", "outside")]
    altered = judged(CUPS, quantity(2, 3, "3"), unit(4, 8, "g"))
    assert verdicts(altered) == [("rejected", "number"), ("rejected", "unit")]
    assert [x["message"] for x in altered] == ["The line says 2, not 3.", "The line says cup, not g."]
    for line, claim, code in (
            ("1½ cups flour", quantity(0, 1, "1"), "cut"),
            ("1 1/2 cups flour", quantity(0, 1, "1"), "cut"),
            ("1.5 cups flour", quantity(0, 1, "1"), "cut"),
            ("2-3 cups flour", quantity(0, 1, "2"), "cut"),
            ("2 - 3 cups flour", quantity(4, 5, "3"), "cut"),
            ("about 2 cups flour", quantity(6, 7, "2"), "cut"),
            ("2 cups flour", words("food", 7, 11), "cut"),
            ("2 cups flour", unit(1, 6, "cup"), "cut"),
            ("a couple cups", quantity(0, 8, "2"), "unreadable"),
            ("2 eggs and 3 yolks", quantity(11, 12, "3"), "not_first"),
            ("2 glugs milk", unit(2, 7, "cup"), "unreadable"),
            ("2 cups or so", words("food", 2, 9), "unreadable"),
            ("2 cups flour", words("preparation", 7, 12), "unreadable"),
            ("2 cups flour", words("size", 7, 12), "unreadable"),
            ("2 cups flour", quantity(0, 1, "2-3", "range"), "number"),
            ("2 cups flour", quantity(0, 1, "two"), "number"),
            ("2 cups flour", quantity(0, 1, "1/0"), "number"),
    ):
        assert verdicts(judged(line, claim)) == [("rejected", code)], (line, claim)
    for line, claim in (
            ("2-3 cups flour", quantity(0, 3, "2-3", "range")),
            ("about 2 cups flour", quantity(0, 7, "2")),
            ("1½ cups flour", quantity(0, 2, "3/2")),
            ("2 large eggs, beaten", words("size", 2, 7)),
            ("2 large eggs, beaten", words("preparation", 14, 20)),
    ):
        assert verdicts(judged(line, claim)) == [("accepted", None)], (line, claim)
    # A rejected term never fails its neighbor, and an outside one has no words to show.
    _, view = bench.reviewed(CUPS, [quantity(2, 3, "2"), unit(4, 9, "cup")])
    assert states(view) == [("2", "accepted", None), (None, "rejected", "outside")]


def test_conflicting_terms(bench):
    terms = [quantity(0, 1, "2"), unit(2, 6, "cup"), unit(11, 12, "g"), words("food", 13, 18)]
    assert verdicts(judged(UNITS, *terms)) == [
        ("accepted", None), ("rejected", "conflict"), ("rejected", "conflict"), ("accepted", None)]
    assert verdicts(judged("2 cups flour", words("food", 7, 12), unknown(2, 12))) == [("rejected", "conflict")] * 2
    # A stated conversion may overlap the parts it is made of.
    overlapping = judged("2 cups flour", quantity(0, 1, "2"), unit(2, 6, "cup"),
                         term("equivalent", 0, 6, "conversion", "2 cups"))
    assert verdicts(overlapping) == [("accepted", None)] * 2 + [("unresolved", None)]


def test_invalid_shape(bench):
    good = quantity(0, 1, "2")
    for answer in (
            "not json", json.dumps({"terms": [good], "note": 1}), json.dumps({"terms": []}),
            json.dumps({"terms": [good] * 21}), json.dumps({"terms": [{**good, "extra": 1}]}),
            json.dumps({"terms": [{**good, "start": True}]}), json.dumps({"terms": [{**good, "end": 1.0}]}),
            json.dumps({"terms": [{**good, "value": None}]}), json.dumps({"terms": [{**good, "value": "2" * 41}]}),
            json.dumps({"terms": [{**good, "value": "\ud800"}]}), json.dumps({"terms": [{**good, "kind": "words"}]}),
            json.dumps({"terms": [{**good, "reason": "ambiguous"}]}),
            json.dumps({"terms": [unknown(0, 1, None)]}), json.dumps({"terms": [unknown(0, 1, "other")]}),
            json.dumps({"terms": [{**good, "field": "other"}]}), json.dumps({"terms": [{**good, "field": []}]}),
    ):
        with pytest.raises(owner_work.Invalid):
            span_resolution.validate({"text": GLUGS}, answer)
    _, view = bench.review(GLUGS)
    worker = bench.worker()
    bench.submit(worker)
    bench.answer("not json", worker)
    after = bench.view(view)
    assert (after["ranking"]["state"], after["ranking"]["problem"]) == ("failed", "invalid_result")
    assert after["review"] is None and after["challenge"] is None and after["can_rank"]
    assert bench.rank(view, 1).status_code == 200
    bench.submit(worker)
    assert bench.messages()[-1] == "The last answer was rejected: The answer is not the expected shape."
    bench.answer({"terms": GLUGS_TERMS}, worker)
    assert len(bench.view(view)["review"]["terms"]) == 3


# --- Retry -------------------------------------------------------------------

def test_retry_sends_one_term(bench):
    _, view = bench.reviewed(CUPS, [quantity(2, 3, "3"), unit(4, 8, "cup")])
    assert view["review"]["terms"][0]["can_retry"] and not view["review"]["terms"][1]["can_retry"]
    assert bench.retry(view, 1, 1).status_code == 409
    assert bench.retry(view, 0, 0).status_code == 409
    response = bench.retry(view, 0, 1)
    assert response.status_code == 200, response.text
    assert bench.retry(view, 0, 2).status_code == 409  # One is already running.
    bench.submit()
    system, user, rejection = bench.messages()
    assert json.loads(user) == {"line": CUPS, "term": {
        "field": "quantity", "start": 2, "end": 3, "kind": "number", "value": "3"}}
    assert rejection == "The last answer was rejected: The line says 2, not 3."
    assert "exactly one term" in system


def test_retry_keeps_neighbors(bench):
    _, view = bench.reviewed(CUPS, [quantity(2, 3, "3"), unit(4, 8, "cup")])
    first = bench.jobs(view)[0]["result"]
    after = bench.retried(view, 0, 1, quantity(2, 3, "2"))
    assert states(after) == [("2", "accepted", None), ("cups", "accepted", None)]
    assert after["review"]["terms"][1] == view["review"]["terms"][1]
    assert bench.jobs(view)[0]["result"] == first
    assert bench.jobs(view)[1]["input_version"] == 2

    # A retry that clashes with a kept part rejects only the new part.
    _, view = bench.reviewed(CUPS, [quantity(2, 3, "3"), unit(4, 8, "cup")])
    after = bench.retried(view, 0, 1, quantity(2, 8, "2"))
    assert [x["state"] for x in after["review"]["terms"]] == ["rejected", "accepted"]

    # A retry that answers another field, or two terms, fails as a whole.
    worker = bench.worker()
    assert bench.retry(view, 0, 2).status_code == 200
    bench.complete(unit(4, 8, "cup"), worker=worker)
    failed = bench.view(view)
    assert failed["ranking"]["state"] == "failed" and states(failed) == states(after)
    # `rank` asks the same term again, exactly as before.
    asked = bench.jobs(view)[-1]["frozen_input"]
    assert bench.rank(view, 3).status_code == 200
    assert bench.jobs(view)[-1]["frozen_input"] == asked and bench.jobs(view)[-1]["input_version"] == 3
    bench.complete(quantity(2, 3, "2"), worker=worker)
    assert [x["state"] for x in bench.view(view)["review"]["terms"]] == ["accepted", "accepted"]


def test_retry_limit(bench):
    wrong = quantity(0, 1, "3")
    _, view = bench.reviewed("2 cups flour", [wrong, unit(2, 6, "cup"), words("food", 7, 12)])
    for after in (1, 2, 3):
        view = bench.retried(view, 0, after, wrong)
    assert view["retries_left"] == 0 and not view["review"]["terms"][0]["can_retry"]
    refused = bench.retry(view, 0, 4)
    assert refused.status_code == 409 and "3 retries" in refused.json()["detail"]["message"]
    assert bench.approved(view, 2)["state"] == "approved"


def test_retry_races(bench):
    worker = bench.worker()
    for action in (lambda view: bench.approved(view, 2), bench.cancel):
        # Hold the retry at submit, then at poll. Its late answer is unfamiliar.
        for held in ("submit", "poll"):
            recipe, view = bench.reviewed("2 cups flour", [
                quantity(0, 1, "2"), unit(2, 6, "g"), words("food", 7, 12)])
            assert bench.retry(view, 1, 1).status_code == 200
            if held == "submit":
                held_call(bench, worker, lambda _: action(view))
            else:
                bench.submit(worker)
            bench.queue.complete({"terms": [unknown(2, 6, field="unit")]})
            if held == "poll":
                held_call(bench, worker, lambda _: action(view))
            drain(bench, worker)
            after = bench.view(view)
            assert after["state"] != "open" and after["review"]["terms"][1]["code"] == "unit"
            assert after["challenge"] is None
    assert bench.candidates() == []


# --- Partial interpretation --------------------------------------------------

def test_opaque_unit(bench):
    recipe, view = bench.reviewed(WINEGLASS, WINEGLASS_TERMS)
    assert [x["opaque"] for x in view["review"]["terms"]] == [False, False, True, False]
    assert view["review"]["terms"][0]["value"] == "1"
    after = bench.approved(view, 0, 1, 2, 3)
    assert after["decision"]["unresolved"] == []
    choice = choice_of(bench.line(recipe))
    assert (choice["amount"]["value"], choice["amount"]["unit"], choice["size"], choice["food"]) == (
        "1", "wineglass", "small", "stock")
    shown = bench.alice.post(f"/api/recipes/{recipe['id']}/measurements",
                             json={"units": {choice["id"]: "ml"}})
    assert shown.status_code == 200, shown.text
    assert next(iter(shown.json()["lines"].values()))[0]["resolution"]["status"] == "unavailable"


def test_unsupported_arithmetic(bench):
    claimed = judged(VESSEL, *WINEGLASS_TERMS, term("equivalent", 8, 17, "conversion", "150 ml"))
    assert claimed[-1]["message"] == "The line does not say 150 ml."
    stated = judged(VESSEL, *VESSEL_TERMS)[-1]
    assert (stated["state"], stated["reason"]) == ("unresolved", "unsupported")

    # A directional yield cannot be read backwards, even with saved evidence for it.
    response = bench.alice.post("/api/measurements/evidence", json={
        "operation_id": bench.key(), "food": "chickpeas", "convention": "metric", "context": "drained",
        "source": "scale", "from_amount": {"value": "400", "unit": "g"}, "to_amount": {"value": "240", "unit": "g"},
        "certainty": "exact", "provenance": "measured"})
    assert response.status_code == 200, response.text
    _, view = bench.reviewed(DRAINED, [quantity(0, 3, "240"), unit(4, 5, "g"), words("food", 14, 23),
                                       term("yield", 0, 5, "conversion", "400 g")])
    assert view["review"]["terms"][-1]["message"] == "The line does not say 400 g."
    assert view["suggestions"]["knowledge"] is None

    # A substitution factor changes no sum.
    garlic = bench.food("Garlic confit")
    bench.relate(garlic, "food:garlic", kind="substitute", quantity_factor="5", requested_unit="clove",
                 substitute_unit="clove")
    assert verdicts(judged("2 cloves garlic", quantity(0, 1, "10"))) == [("rejected", "number")]
    total = span_resolution.interpret("1 cup plus 2 tbsp milk").requirements[0].choices[0].amount.sum
    assert [(x.value, x.unit) for x in total] == [("1", "cup"), ("2", "tbsp")]


def test_weight_does_not_satisfy_a_count(bench):
    assert verdicts(judged(BREASTS, quantity(0, 1, "600"))) == [("rejected", "number")]
    recipe, view = bench.reviewed(BREASTS, [quantity(0, 1, "3"), words("food", 2, 23),
                                            unknown(25, 41, "unsupported")])
    after = bench.approved(view, 0, 1)
    assert after["decision"]["unresolved"] == ["about 200 g each"]
    food = bench.food("Whole chicken breasts")
    tracked = {"operation_id": bench.key(), "scope": "food", "target": food, "mode": "quantity"}
    token = bench.alice.post("/api/stock/settings/preview", json=unkeyed(tracked)).json()["preview_digest"]
    assert bench.alice.post("/api/stock/settings", json={**tracked, "preview_digest": token}).status_code == 200
    saved = bench.read(recipe)
    line = saved["document"]["ingredients"][0]
    line["interpretation"]["requirements"][0]["choices"][0]["food_id"] = food
    edit(bench, recipe, ingredients=[line])
    fixtures.stock(bench.alice, food_id=food, amount="600", unit="g")
    url = f"/api/recipes/{recipe['id']}/cooking-plan"
    plan = bench.alice.get(url).json()
    saved = bench.alice.put(url, json={"operation_id": bench.key(), "base_revision": plan["revision_id"], "version": 0,
                                       "scale": "1", "checked": [], "component_choices": [],
                                       "selections": plan["selections"]})
    assert saved.status_code == 200, saved.text
    assert bench.alice.get(url).json()["requirements"][0]["stock"] == "unknown"
    groceries = bench.alice.post(url + "/groceries", json={
        "operation_id": bench.key(), "version": saved.json()["version"]})
    assert groceries.status_code == 201, groceries.text
    row, unresolved = groceries.json()["lines"]
    assert (row["shortfall"], row["unit"], row["uncertain"]) == ("3", "unit", True), row
    assert unresolved["food_id"] is None and unresolved["shortfall"] is None


def test_conflicting_units_stay_flagged(bench):
    recipe, view = bench.reviewed(UNITS, [quantity(0, 1, "2"), unit(2, 6, "cup"), unit(11, 12, "g"),
                                          words("food", 13, 18)])
    refused = bench.approve_terms(view, 0, 3)
    assert refused.status_code == 422
    assert refused.json()["detail"]["message"] == "Resolve “cups/500 g” before saving the amount."
    after = bench.approved(view, 3)
    assert after["decision"]["unresolved"] == ["2 cups/500 g"]
    line = bench.line(recipe)
    assert line["text"] == UNITS and line["interpretation"]["unresolved"] == ["2 cups/500 g"]
    assert choice_of(line)["amount"]["kind"] == "unspecified"


def test_partial_approval(bench):
    recipe, view = bench.reviewed(LEMON, LEMON_TERMS)
    body = {"operation_id": "lemon", "base_revision": view["revision_id"], "terms": [0, 1, 2]}
    url = f"/api/food-proposals/{view['id']}/approve-terms"
    first = bench.alice.post(url, json=body)
    assert first.status_code == 200, first.text
    assert bench.alice.post(url, json=body).json() == first.json()
    decision = first.json()["decision"]
    assert [(x["start"], x["end"], x["text"]) for x in decision["terms"]] == [
        (2, 3, "2"), (4, 8, "cups"), (9, 14, "flour")]
    assert decision["unresolved"] == ["🍋", "sifted twice"] and decision["changed"]
    head = bench.read(recipe)
    line = head["document"]["ingredients"][0]
    assert head["number"] == 2 and bench.count("revisions") == 2 and line["text"] == LEMON
    choice = choice_of(line)
    assert (choice["amount"]["value"], choice["amount"]["unit"], choice["food"]) == ("2", "cup", "flour")
    assert line["interpretation"]["unresolved"] == ["🍋", "sifted twice"]
    assert first.json()["applied_revision"] == head["revision_id"]
    reason = bench.rows("SELECT reason FROM revisions WHERE number = 2")[0]["reason"]
    assert reason == "Measurement reviewed: 2 cups flour"


def test_partial_approval_needs_the_unit(bench):
    recipe, view = bench.reviewed(GLUGS, GLUGS_TERMS)
    refused = bench.approve_terms(view, 0, 2)
    assert refused.status_code == 422 and refused.json()["detail"]["message"] == "Resolve “glugs” before saving the amount."
    assert bench.approve_terms(view, 0, 1, 2).json()["detail"]["message"] == "Only accepted parts can be approved."
    assert bench.approve_terms(view, 9).status_code == 422
    assert bench.count("revisions") == 1 and bench.view(view)["state"] == "open"
    after = bench.approved(view, 2)
    assert after["decision"]["unresolved"] == ["2 glugs"]
    choice = choice_of(bench.line(recipe))
    assert choice["food"] == "milk" and choice["amount"]["kind"] == "unspecified"


def test_only_parser_readings_apply(bench):
    recipe, view = bench.reviewed("2 chopped cups flour", [
        quantity(0, 1, "2"), words("preparation", 2, 9), unit(10, 14, "cup"), words("food", 15, 20)])
    assert [x["state"] for x in view["review"]["terms"]] == ["accepted"] * 4
    refused = bench.approve_terms(view, 0, 1, 2, 3)
    assert refused.status_code == 422
    assert refused.json()["detail"]["message"] == "The ingredient parser reads these parts differently."
    assert bench.count("revisions") == 1
    assert bench.approve_terms(view, 2, 3).json()["detail"]["message"] == "Select the amount too."


def test_unchanged_reading_adds_no_revision(bench):
    recipe, view = bench.reviewed(WINEGLASS, WINEGLASS_TERMS)
    assert bench.approved(view, 0, 1, 2, 3)["decision"]["changed"]
    again = bench.request(bench.read(recipe), rank=True).json()
    bench.complete(*WINEGLASS_TERMS)
    after = bench.approved(bench.view(again), 0, 1, 2, 3)
    assert after["decision"]["changed"] is False
    assert after["applied_revision"] == bench.read(recipe)["revision_id"] and bench.read(recipe)["number"] == 2


def test_chosen_food_survives(bench):
    recipe = bench.recipe("1 onion")
    chosen = bench.post(recipe, rank=False).json()
    assert bench.approve(chosen, "food:yellow-onion").status_code == 200
    recipe = bench.read(recipe)
    line = recipe["document"]["ingredients"][0]
    line["interpretation"]["requirements"][0]["optional"] = True
    line["interpretation"]["requirements"][0]["choices"][0]["notes"] = "from the market"
    line["interpretation"]["requirements"][0]["choices"][0]["amount"] = {"value": "3"}
    recipe = edit(bench, recipe, ingredients=[line])
    before = choice_of(bench.line(recipe))
    assert before["food_id"] == "food:yellow-onion" and before["satisfaction"] and before["selection_evidence"]
    view = bench.request(recipe).json()
    bench.complete(quantity(0, 1, "1"), words("food", 2, 7))
    bench.approved(bench.view(view), 0, 1)
    line = bench.line(recipe)
    after = choice_of(line)
    assert after["amount"]["value"] == "1"
    for name in ("id", "food", "food_id", "satisfaction", "selection_evidence", "notes"):
        assert after[name] == before[name], name
    assert line["interpretation"]["requirements"][0]["optional"] is True


# --- Suggestions -------------------------------------------------------------

def test_suggestions_are_separate(bench):
    recipe, view = bench.reviewed(VESSEL, VESSEL_TERMS)
    knowledge = view["suggestions"]["knowledge"]
    assert (knowledge["food"], knowledge["from_amount"]["unit"], knowledge["to_amount"]["value"],
            knowledge["to_amount"]["unit"]) == ("stock", "wineglass", "150", "ml")
    assert knowledge["context"] == VESSEL and knowledge["source"] == "Recipe: Soup"
    bench.approved(view, 0, 1, 2, 3)
    assert bench.table("measurement_evidence") == []
    saved = bench.alice.post("/api/measurements/evidence", json={
        **knowledge, "operation_id": bench.key(), "convention": "metric", "certainty": "estimated",
        "provenance": "accepted_estimate"})
    assert saved.status_code == 200, saved.text
    assert len(bench.table("measurement_evidence")) == 1

    _, view = bench.reviewed(GLUGS, GLUGS_TERMS)
    assert view["suggestions"]["tracking"] == {"food_id": "food:milk", "name": "Milk", "mode": "presence"}
    assert bench.table("stock_settings") == []
    milk_category = bench.rows("SELECT category_id FROM foods WHERE id = 'food:milk'")[0]["category_id"]
    for scope, target in (("food", "food:milk"), ("category", milk_category)):
        preview = {"operation_id": bench.key(), "scope": scope, "target": target, "mode": "quantity"}
        token = bench.alice.post("/api/stock/settings/preview", json=unkeyed(preview)).json()["preview_digest"]
        applied = bench.alice.post("/api/stock/settings", json={**preview, "preview_digest": token})
        assert applied.status_code == 200, applied.text
        explicit = bench.table("stock_settings")
        assert bench.view(view)["suggestions"]["tracking"] is None
        assert bench.table("stock_settings") == explicit
        bench.sql("DELETE FROM stock_settings")


def test_review_leaves_stock(bench):
    fixtures.stock(bench.alice, food_id="food:milk", amount="600", unit="ml")
    tables = [row["name"] for row in bench.rows(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'stock%'")]
    before = {name: bench.table(name) for name in tables}
    _, view = bench.reviewed(GLUGS, GLUGS_TERMS)
    bench.approved(view, 2)
    assert {name: bench.table(name) for name in tables} == before


# --- Challenge evidence ------------------------------------------------------

def twice(bench):
    """One review and one retry that both publish an unfamiliar result. Returns the view between them."""
    _, view = bench.reviewed(GLUGS, [quantity(0, 1, "3"), unknown(2, 7, field="unit"), words("food", 8, 12)])
    first = bench.candidates()
    assert len(first) == 1
    after = bench.retried(view, 0, 1, quantity(0, 1, "2"))
    assert bench.candidates() == first
    return view, after


def test_candidate_recorded_once(bench, tmp_path):
    view, after = twice(bench)
    jobs = bench.jobs(view)
    assert jobs[0]["input_digest"] != jobs[1]["input_digest"]
    [kept] = bench.candidates()
    assert kept["input_digest"] == view["input_digest"] and kept["job_id"] == jobs[0]["id"]
    assert after["challenge"]["id"] == kept["id"] and after["challenge"]["state"] == "unverified"

    target = tmp_path / "restored.sqlite"
    fixtures.restore_backup(bench.platform.path, target)
    with fixtures.installation(target, inference=Provider(bench.queue.url)) as restored:
        assert restored.login().get(f"/api/food-proposals/{view['id']}").json()["challenge"] == after["challenge"]
    with closing(sqlite3.connect(target)) as database:
        assert database.execute("SELECT id, status FROM challenge_candidates").fetchall() == [
            (kept["id"], "unverified")]
        assert database.execute("SELECT count(*) FROM food_proposals").fetchone()[0] == 1
        assert database.execute("SELECT count(*) FROM owned_jobs").fetchone()[0] == 2


def test_candidate_provenance(bench):
    _, view = bench.reviewed(GLUGS, GLUGS_TERMS)
    challenge = view["challenge"]
    [job] = bench.jobs(view)
    [proposal] = bench.table("food_proposals")
    assert (challenge["version"], challenge["proposal_id"], challenge["ingredient_id"], challenge["job_id"]) == (
        1, view["id"], view["ingredient_id"], job["id"])
    for frozen in (job["frozen_input"], proposal["frozen"]):
        assert hashlib.sha256(frozen.encode()).hexdigest() == challenge["input_digest"]
    assert (challenge["reason"], challenge["parser_version"]) == ("unfamiliar", "ingredient-rules-4")
    assert challenge["source_family"] == "recipe:" + view["recipe_id"]

    # A variant counts with its original.
    recipe = bench.read({"id": view["recipe_id"]})
    fork = bench.alice.post(f"/api/recipes/{recipe['id']}/variants", json={
        "operation_id": bench.key(), "base_revision": recipe["revision_id"], "revision_id": recipe["revision_id"]})
    assert fork.status_code in (200, 201), fork.text
    variant = bench.request(fork.json(), rank=True).json()
    bench.complete(*GLUGS_TERMS)
    assert bench.view(variant)["challenge"]["source_family"] == "recipe:" + view["recipe_id"]

    # An import counts with its source.
    page = ('<html><script type="application/ld+json">{"@type":"Recipe","name":"Glugs","recipeIngredient":'
            f'["{GLUGS}"],"recipeInstructions":["Stir."]}}</script></html>')
    imported = bench.alice.post("/api/imports", content=page.encode(), headers={
        "Content-Type": "text/html", "X-Operation-Key": "glugs", "X-Source-Origin": "https://example.test/glugs"})
    assert imported.status_code == 201, imported.text
    [source] = bench.rows("SELECT id, origin, digest FROM import_sources")
    draft = imported.json()
    saved = bench.alice.post(f"/api/imports/{draft['id']}/approve", json={
        "operation_id": bench.key(), "draft_id": draft["draft_id"]})
    assert saved.status_code in (200, 201), saved.text
    recipe_id = bench.rows("SELECT recipe_id FROM imports")[0]["recipe_id"]
    from_url = bench.request(bench.read({"id": recipe_id}), rank=True).json()
    bench.complete(*GLUGS_TERMS)
    expected = "url:" + source["origin"] if source["origin"] else "digest:" + source["digest"]
    assert bench.view(from_url)["challenge"]["source_family"] == expected


def test_failed_publication_leaves_no_candidate(bench):
    _, view = bench.review(GLUGS)
    bench.sql("CREATE TRIGGER abort_candidate AFTER INSERT ON challenge_candidates "
              "BEGIN SELECT RAISE(ABORT, 'fixture failure'); END")
    bench.complete(*GLUGS_TERMS)
    assert bench.job(view) == ("failed", "internal_error") and bench.jobs(view)[0]["result"] is None
    assert bench.candidates() == [] and bench.view(view)["review"] is None
    bench.sql("DROP TRIGGER abort_candidate")
    assert bench.rank(view, 1).status_code == 200
    bench.complete(*GLUGS_TERMS)
    assert len(bench.candidates()) == 1


def test_discovery_teaches_nothing(bench):
    learning = [row["name"] for row in bench.rows("""SELECT name FROM sqlite_master WHERE type = 'table'
        AND (name LIKE 'learn%' OR name IN ('food_aliases', 'measurement_evidence', 'stock_settings'))""")]
    _, view = bench.review(GLUGS)
    before = {name: bench.table(name) for name in learning + ["observations"]}
    bench.complete(*GLUGS_TERMS)
    assert {name: bench.table(name) for name in before} == before
    after = bench.view(view)
    assert after["challenge"]
    assert {name: bench.table(name) for name in learning} == {name: before[name] for name in learning}
    # Learning reads only the actions each capability lists, and none of these is listed.
    recorded = {json.loads(row["envelope"])["action"] for row in bench.rows("SELECT envelope FROM observations")}
    assert "food_proposal.requested" in recorded
    assert not set().union(*ACTIONS.values()) & {action for action in recorded if action.startswith("food_proposal.")}


# --- Refusals and ownership --------------------------------------------------

def test_tasks_stay_apart(bench):
    recipe = bench.recipe("1 onion")
    food = bench.post(recipe, rank=False).json()
    review = bench.request(recipe, rank=False).json()
    assert food["state"] == review["state"] == "open"
    again = bench.request(recipe)
    assert again.status_code == 409 and again.json()["detail"]["proposal_id"] == review["id"]
    assert bench.post(recipe).json()["detail"]["proposal_id"] == food["id"]
    assert bench.approve(review, "food:onion").status_code == 409
    assert bench.retry(food, 0, 0).status_code == 409
    assert bench.approve_terms(food, 0).status_code == 409
    assert bench.count("revisions") == 1


def test_lines_that_cannot_be_reviewed(bench):
    stale = bench.recipe(("2 cups flour", {"source_text": "1 cup flour", "needs_review": True, "requirements": [
        {"choices": [{"food": "flour"}]}]}))
    detailed = [
        {"choices": [{"food": "milk", "amount": {"sum": [{"value": "1", "unit": "cup"},
                                                         {"value": "2", "unit": "tbsp"}]}}]},
        {"choices": [{"food": "tomatoes", "amount": {"value": "2"}, "package": {"value": "400", "unit": "g"}}]},
        {"choices": [{"food": "onion"}, {"food": "shallot"}]},
    ]
    cases = [(stale, "Review this ingredient’s wording first.")]
    cases += [(bench.recipe(("line", {"requirements": [requirement]})),
               "This line already has a detailed reading. Edit it in the ingredient editor.")
              for requirement in detailed]
    for recipe, reason in cases:
        refused = bench.request(recipe)
        assert (refused.status_code, refused.json()["detail"]["message"]) == (422, reason)
        listed = bench.alice.get(f"/api/recipes/{recipe['id']}/food-proposals", params={
            "task": SPANS, "ingredient_id": recipe["document"]["ingredients"][0]["id"]}).json()
        assert listed["line"]["problem"] == reason
    assert bench.count("food_proposals") == 0


def test_request_refusals(bench):
    recipe, view = bench.reviewed(GLUGS, GLUGS_TERMS)
    other = bench.recipe(GLUGS)
    everything = lambda: {name: bench.table(name) for name in ("food_proposals", "owned_jobs", "revisions")}
    before = everything()
    for response in (
            bench.request(other, choice={"requirement": 0, "choice": 0}),
            bench.post(other, task="unknown"),
            bench.request(other, surprise=True),
            bench.alice.get(f"/api/recipes/{other['id']}/food-proposals", params={"task": "unknown"}),
            bench.approve_terms(view),
            bench.approve_terms(view, 2, 2),
            bench.approve_terms(view, *range(21)),
            bench.approve_terms(view, 2, surprise=True),
            bench.retry(view, -1, 1),
    ):
        assert response.status_code == 422, response.text
    assert everything() == before


def test_stale_recipe_conflicts(bench):
    recipe, view = bench.reviewed(CUPS, [quantity(2, 3, "3"), unit(4, 8, "cup")])
    head = edit(bench, recipe, title="Stew")
    for response in (bench.request(recipe), bench.retry(view, 0, 1), bench.approve_terms(view, 1)):
        assert response.status_code == 409, response.text
        assert response.json()["detail"]["current_revision"] == head["revision_id"]
    assert bench.view(view)["stale"] and not bench.view(view)["review"]["terms"][0]["can_retry"]
    # A new request closes the old revision's review.
    assert bench.request(head).status_code == 201
    assert bench.view(view)["state"] == "superseded"


def test_ownership(bench):
    recipe, view = bench.reviewed(GLUGS, GLUGS_TERMS)
    bob = bench.platform.register("bob")
    stranger = bench.platform.client()
    base = {"operation_id": "x"}
    calls = [
        ("post", f"/api/recipes/{recipe['id']}/food-proposals",
         {**base, "base_revision": recipe["revision_id"], "ingredient_id": view["ingredient_id"], "task": SPANS}),
        ("get", f"/api/recipes/{recipe['id']}/food-proposals?task={SPANS}", None),
        ("get", f"/api/food-proposals/{view['id']}", None),
        ("post", f"/api/food-proposals/{view['id']}/retry-term", {**base, "job_id": bench.job_id(view, 1), "term": 0}),
        ("post", f"/api/food-proposals/{view['id']}/approve-terms",
         {**base, "base_revision": recipe["revision_id"], "terms": [2]}),
        ("post", f"/api/food-proposals/{view['id']}/cancel", base),
    ]
    tables = ("food_proposals", "owned_jobs", "revisions", "challenge_candidates")
    before = {table: bench.table(table) for table in tables}
    for method, url, body in calls:
        for client, status in ((stranger, 401), (bob, 404)):
            response = client.request(method, url, json=body)
            assert response.status_code == status, (url, response.text)
            assert view["challenge"]["id"] not in response.text
    assert {table: bench.table(table) for table in tables} == before


# --- Replays, concurrency and failure ----------------------------------------

def writes(bench):
    """Each new write once: (url, body, first response)."""
    recipe = bench.recipe(CUPS)
    request = {"operation_id": "request", "base_revision": recipe["revision_id"], "task": SPANS,
               "ingredient_id": recipe["document"]["ingredients"][0]["id"]}
    url = f"/api/recipes/{recipe['id']}/food-proposals"
    made = bench.alice.post(url, json=request)
    view = made.json()
    bench.complete(quantity(2, 3, "3"), unit(4, 8, "cup"))
    base = f"/api/food-proposals/{view['id']}"
    retry = {"operation_id": "retry", "job_id": bench.job_id(view, 1), "term": 0}
    retried = bench.alice.post(base + "/retry-term", json=retry)
    bench.complete(quantity(2, 3, "2"))
    other, second = bench.review(GLUGS)
    bench.complete(*GLUGS_TERMS)
    approve = {"operation_id": "approve", "base_revision": other["revision_id"], "terms": [2]}
    approved_url = f"/api/food-proposals/{second['id']}/approve-terms"
    approved = bench.alice.post(approved_url, json=approve)
    cancel = {"operation_id": "cancel"}
    cancelled = bench.alice.post(base + "/cancel", json=cancel)
    return recipe, [(url, request, made), (base + "/retry-term", retry, retried), (approved_url, approve, approved),
                    (base + "/cancel", cancel, cancelled)]


def test_writes_replay_after_the_recipe_moved_on(bench):
    recipe, sent = writes(bench)
    edit(bench, recipe, title="Stew")
    everything = lambda: {name: bench.table(name) for name in ("food_proposals", "owned_jobs", "revisions")}
    before = everything()
    for url, body, first in sent:
        assert first.status_code in (200, 201), first.text
        again = bench.alice.post(url, json=body)
        assert (again.status_code, again.json()) == (first.status_code, first.json()), url
        changed = {**body, **({"terms": [0, 2]} if "terms" in body else {"term": 1} if "term" in body
                              else {"rank": False} if "task" in body else {})}
        if changed != body:
            assert bench.alice.post(url, json=changed).status_code == 409, url
    # A cancel key reused on another review conflicts.
    assert bench.alice.post(sent[2][0].replace("approve-terms", "cancel"),
                            json=sent[3][1]).status_code == 409
    assert everything() == before


def test_concurrent_writes(bench):
    _, view = bench.reviewed(CUPS, [quantity(2, 3, "3"), unit(4, 8, "cup")])
    body = {"operation_id": "retry", "job_id": bench.job_id(view, 1), "term": 0}
    retry = lambda: bench.alice.post(f"/api/food-proposals/{view['id']}/retry-term", json=body)
    first, second = fixtures.race_writes(bench.engine, retry, retry)
    assert first.status_code == second.status_code == 200 and first.json() == second.json()
    assert len(bench.jobs(view)) == 2 and len(events(bench, "food_proposal.term_retried")) == 1
    bench.complete(quantity(2, 3, "2"))

    recipe, view = bench.reviewed(GLUGS, GLUGS_TERMS)
    body = {"operation_id": "approve", "base_revision": recipe["revision_id"], "terms": [2]}
    approve = lambda: bench.alice.post(f"/api/food-proposals/{view['id']}/approve-terms", json=body)
    first, second = fixtures.race_writes(bench.engine, approve, approve)
    assert first.status_code == second.status_code == 200 and first.json() == second.json()
    assert bench.read(recipe)["number"] == 2
    assert len(events(bench, "food_proposal.terms_approved")) == 1


def test_failed_write_rolls_back(bench):
    tables = ("food_proposals", "owned_jobs", "revisions", "observations", "operations")
    everything = lambda: {table: bench.table(table) for table in tables}
    _, view = bench.reviewed(CUPS, [quantity(2, 3, "3"), unit(4, 8, "cup")])
    before = everything()
    with fixtures.fail_after_write(bench.engine), pytest.raises(Exception, match="fixture failure"):
        bench.retry(view, 0, 1)
    assert everything() == before
    _, view = bench.reviewed(GLUGS, GLUGS_TERMS)
    before = everything()
    with fixtures.fail_after_write(bench.engine), pytest.raises(Exception, match="fixture failure"):
        bench.approve_terms(view, 2)
    assert everything() == before


def test_observations(bench):
    recipe, sent = writes(bench)
    for url, body, _ in sent:
        bench.alice.post(url, json=body)
    counts = {name: len(events(bench, name)) for name in (
        "food_proposal.requested", "food_proposal.term_retried", "food_proposal.terms_approved",
        "food_proposal.cancelled", "food_proposal.rank_requested")}
    assert counts == {"food_proposal.requested": 2, "food_proposal.term_retried": 1,
                      "food_proposal.terms_approved": 1, "food_proposal.cancelled": 1,
                      "food_proposal.rank_requested": 0}
    assert [event["result"] for event in events(bench, "recipe.saved")].count("edited") == 1
    # Queuing, polling and publishing add none.
    before = bench.count("observations")
    _, view = bench.review(GLUGS)
    requested = bench.count("observations")
    bench.complete(*GLUGS_TERMS)
    assert bench.count("observations") == requested and requested > before


def test_unapproved_work_changes_nothing(bench):
    recipe = bench.recipe(VESSEL)
    tables = ("revisions", "foods", "food_aliases", "food_relations", "measurement_evidence", "stock_settings")
    before = {table: bench.table(table) for table in tables}
    view = bench.request(recipe).json()
    bench.complete(*VESSEL_TERMS)
    assert bench.view(view)["suggestions"]["knowledge"]
    assert {table: bench.table(table) for table in tables} == before


def test_without_a_provider(tmp_path, queue, clock):  # noqa: F811
    for name, provider, reason in (
            ("none", None, "Local AI is not configured"),
            ("disabled", Provider(queue.url, verification="disabled"), "Local AI checks are disabled"),
            ("unreachable", Provider("http://127.0.0.1:9"), None),
    ):
        with fixtures.installation(tmp_path / f"{name}.sqlite", inference=provider) as platform:
            bench = Reviews(platform, queue, clock)
            clock.value = time.time()
            recipe = bench.recipe(GLUGS)
            line = recipe["document"]["ingredients"][0]
            listed = bench.alice.get(f"/api/recipes/{recipe['id']}/food-proposals",
                                     params={"task": SPANS, "ingredient_id": line["id"]}).json()
            assert listed["line"] == {"blocked": reason, "problem": None}
            view = bench.request(recipe).json()
            assert bool(view["ranking"]) is bool(provider and not reason)
            if view["ranking"]:
                Worker(bench.engine, provider, clock=clock).tick()
                assert bench.view(view)["ranking"]["state"] == "queued"
            saved = edit(bench, recipe, ingredients=[{**line, "interpretation": {
                "requirements": [{"choices": [{"food": "milk"}]}]}}])
            assert saved["number"] == 2
    assert queue.requests == []


def test_request_sends_only_the_line(bench):
    _, view = bench.review(GLUGS)
    bench.submit()
    body = bench.queue.submissions[-1]
    assert body["task"] == SPANS and body["group_id"] == view["id"]
    assert set(body) == {"payload", "priority", "client", "task", "group_id", "idempotency_key", "model_policy"}
    system, user = bench.messages()
    assert json.loads(user) == {"line": GLUGS}


def test_recipe_edit_races(bench):
    worker = bench.worker()
    recipe, view = bench.review(GLUGS)
    edit(bench, recipe, title="Stew")
    drain(bench, worker)
    assert bench.job(view) == ("superseded", "owner_changed") and bench.queue.requests == []

    recipe, view = bench.review(GLUGS)
    bench.submit(worker)
    line = recipe["document"]["ingredients"][0]
    saved = edit(bench, recipe, ingredients=[{**line, "text": "1 cup milk"}])
    bench.answer({"terms": GLUGS_TERMS}, worker)
    after = bench.view(view)
    assert after["state"] == "open" and after["stale"] and after["frozen"]["text"] == GLUGS
    assert states(after)[2] == ("milk", "accepted", None)
    assert bench.approve_terms(view, 2).status_code == 409
    assert bench.read(recipe)["revision_id"] == saved["revision_id"]
    edit(bench, recipe, ingredients=[])
    assert bench.view(view)["frozen"]["text"] == GLUGS


# --- Storage -----------------------------------------------------------------

def test_restart_and_restore(bench, tmp_path):
    worker = bench.worker()
    kept = {}
    _, kept["approved"] = bench.reviewed(GLUGS, GLUGS_TERMS)
    body = {"operation_id": "replayed", "base_revision": kept["approved"]["revision_id"], "terms": [2]}
    url = f"/api/food-proposals/{kept['approved']['id']}/approve-terms"
    first = bench.alice.post(url, json=body).json()
    _, kept["cancelled"] = bench.review(GLUGS, rank=False)
    bench.cancel(kept["cancelled"])
    recipe, kept["superseded"] = bench.review(GLUGS, rank=False)
    assert bench.request(edit(bench, recipe, title="Stew"), rank=False).status_code == 201
    _, kept["open"] = bench.reviewed(CUPS, [quantity(2, 3, "3"), unit(4, 8, "cup")])
    assert bench.retry(kept["open"], 0, 1).status_code == 200
    bench.submit(worker)
    views = {name: bench.view(view) for name, view in kept.items()}
    assert {name: view["state"] for name, view in views.items()} == {name: name for name in kept}
    tables = ("food_proposals", "owned_jobs", "challenge_candidates")
    rows = {table: bench.table(table) for table in tables}

    provider = Provider(bench.queue.url)
    with fixtures.installation(bench.platform.path, inference=provider) as reopened:
        client = reopened.login()
        for view in views.values():
            assert client.get(f"/api/food-proposals/{view['id']}").json() == view
    assert {table: bench.table(table) for table in tables} == rows

    target = tmp_path / "restored.sqlite"
    fixtures.restore_backup(bench.platform.path, target)
    submitted = len(bench.queue.submissions)
    with fixtures.installation(target, inference=provider) as restored:
        client = restored.login()
        assert client.post(url, json=body).json() == first
        bench.queue.complete({"terms": [quantity(2, 3, "2")]})
        bench.clock.advance(120)
        Worker(restored.app.state.engine, provider, clock=bench.clock).tick()
        answered = client.get(f"/api/food-proposals/{kept['open']['id']}").json()
        assert [x["state"] for x in answered["review"]["terms"]] == ["accepted", "accepted"]
    assert len(bench.queue.submissions) == submitted


def test_purge(bench):
    recipe = bench.recipe(GLUGS)
    url = f"/api/recipes/{recipe['id']}"
    view = bench.request(recipe).json()
    head = {"base_revision": recipe["revision_id"]}
    assert bench.alice.post(url + "/archive", json={"operation_id": "archive", **head}).status_code == 200
    seen = purge_preview(bench.alice, url)
    assert seen["food_proposal_count"] == 1 and "challenge_candidate_count" not in seen
    # The worker still publishes for an archived recipe, so the preview goes stale.
    bench.complete(*GLUGS_TERMS)
    assert len(bench.candidates()) == 1
    stale = bench.alice.post(url + "/purge", json={
        "operation_id": "purge", "preview_digest": seen["preview_digest"], **head})
    assert stale.status_code == 409
    seen = purge_preview(bench.alice, url)
    assert seen["challenge_candidate_count"] == 1
    purged = bench.alice.post(url + "/purge", json={
        "operation_id": "purge", "preview_digest": seen["preview_digest"], **head})
    assert purged.status_code == 200, purged.text
    assert bench.candidates() == [] and bench.count("food_proposals") == 0 and bench.jobs(view) == []
    with closing(sqlite3.connect(bench.platform.path)) as database:
        stored = "\n".join(database.iterdump())
    assert GLUGS not in stored


# --- Replay ------------------------------------------------------------------

def test_replay(monkeypatch):
    def refuse(*args, **kwargs):
        raise AssertionError("Replay must not open a database")

    monkeypatch.setattr(sqlite3, "connect", refuse)
    monkeypatch.setattr(sqlite3.dbapi2, "connect", refuse)
    path = Path(__file__).parent / "fixtures" / "measurement_spans_p22b.json"
    corpus = json.loads(path.read_text(encoding="utf-8"))
    first = span_resolution_benchmark.replay(corpus)
    assert span_resolution_benchmark.replay(corpus) == first
    print(json.dumps(first, indent=2, sort_keys=True, ensure_ascii=False))
    assert first["dataset"] == "measurement-spans-v1" and first["scorer_version"] == "measurement-spans-score/1"
    ratio = lambda correct, total: {"correct": correct, "total": total}
    assert first["groups"] == {
        "known": {"fields": ratio(6, 9), "whole_lines": ratio(1, 3), "correct_abstention": "unavailable"},
        "ambiguous": {"fields": ratio(4, 5), "whole_lines": ratio(0, 3), "correct_abstention": ratio(3, 4)},
        "novel": {"fields": ratio(17, 17), "whole_lines": ratio(0, 5), "correct_abstention": ratio(3, 5)}}
    assert first["totals"] == {"fields": ratio(27, 31), "whole_lines": ratio(1, 11), "false_abstentions": 1,
                               "rejected": 7, "invented_numbers": 4, "accepted_inventions": 0}
    cases = {case["id"]: case for case in first["cases"]}
    assert cases["lemon"]["fields"] == ratio(3, 3) and cases["lemon"]["whole_line"] is False
    assert cases["cumin"]["false_abstentions"] == 1
    assert cases["altered"]["invented_numbers"] == 1 and "invented_number" in cases["altered"]["critical_failures"]
    assert first["live_seconds"] == "unavailable"


# --- Wording that must stay unclear ------------------------------------------

# Line, the amount claimed, its unit and food as written, then what approving all three does.
@pytest.mark.parametrize("line, amount, value, measure, food, expected", [
    (".5 cup milk", "5", "5", "cup", "milk", "cut"),
    ("about .5 cup milk", "5", "5", "cup", "milk", "cut"),
    (",5 cup milk", "5", "5", "cup", "milk", "cut"),
    ("0.5 cup milk", "5", "5", "cup", "milk", "cut"),
    ("1⅜ cups flour", "1", "1", "cups", "flour", "cut"),
    ("1⅚ cups flour", "1", "1", "cups", "flour", "cut"),
    ("1⁄2 cup flour", "2", "2", "cup", "flour", "cut"),
    ("⅞ cup plus 2 tbsp milk", "2", "2", "tbsp", "milk", "not_first"),
    ("1 cup half-and-half", "1", "1", "cup", "half", "cut"),
    ("1 cup sugar-free syrup", "1", "1", "cup", "sugar", "cut"),
    ("2 cups cream-style corn", "2", "2", "cups", "cream", "cut"),
    ("2 garlic cloves", "2", "2", None, "garlic", "cloves"),
    ("2 milk glugs", "2", "2", None, "milk", "glugs"),
    ("1 cup milk plus 2 tbsp", "1", "1", "cup", "milk", "plus 2 tbsp"),
    ("1 cup flour sifted", "1", "1", "cup", "flour", "sifted"),
    ("1 cup chicken (or vegetable) stock", "1", "1", "cup", "chicken", "(or vegetable) stock"),
    ("up to 2 cups flour", "2", "2", "cups", "flour", "up to"),
    ("approx. 2 cups flour", "2", "2", "cups", "flour", "approx."),
    ("~2 cups flour", "2", "2", "cups", "flour", "~"),
    ("one and 1/2 cups flour", "1/2", "1/2", "cups", "flour", "one and"),
    ("Two 6 oz salmon fillets", "6", "6", "oz", "salmon fillets", "Two"),
    ("milk, 2 glugs", "2", "2", None, "milk", "glugs"),
    ("garlic, 2 cloves", "2", "2", None, "garlic", "cloves"),
    ("milk, 2 cups plus 2 tbsp", "2", "2", "cups", "milk", "plus 2 tbsp"),
    ("Salmon fillets, 6 oz each", "6", "6", "oz", "Salmon fillets", "each"),
    ("1 cup milk, plus 2 tbsp", "1", "1", "cup", "milk", "plus 2 tbsp"),
    ("1 cup milk (plus 2 tbsp)", "1", "1", "cup", "milk", "(plus 2 tbsp)"),
    ("milk, 2 cups", "2", "2", "cups", "milk", None),
    ("1 cup stock (about 150 ml)", "1", "1", "cup", "stock", None),
    ("1.5 cups milk", "1.5", "3/2", "cups", "milk", None),
    ("1 cup all-purpose flour", "1", "1", "cup", "all-purpose flour", None),
    ("1 cup flour, sifted", "1", "1", "cup", "flour", None),
    ("1 cup flour - sifted", "1", "1", "cup", "flour", None),
    ("1 cup milk (cold)", "1", "1", "cup", "milk", None),
    ("- 1 cup milk", "1", "1", "cup", "milk", None),
    ("🍋 1 cup milk", "1", "1", "cup", "milk", None),
])
def test_wording_is_saved_only_when_it_proves_the_reading(line, amount, value, measure, food, expected):
    def at(text):
        return line.index(text), line.index(text) + len(text)

    terms = [quantity(*at(amount), value), words("food", *at(food))]
    if measure:
        terms.append(unit(*at(measure), measure))
    found = judged(line, *terms)
    selected = [x["id"] for x in found]
    if expected in ("cut", "not_first"):
        assert expected in [x["code"] for x in found], found
        return
    assert [x["state"] for x in found] == ["accepted"] * len(found), found
    if expected is None:
        span_resolution.approval({"text": line}, found, selected)
        return
    with pytest.raises(HTTPException) as refused:
        span_resolution.approval({"text": line}, found, selected)
    assert refused.value.detail == f"Resolve “{expected}” before saving the amount."


def test_words_past_a_selected_preparation_are_still_read():
    line = "1 cup chicken (diced) stock"
    found = judged(line, quantity(0, 1, "1"), unit(2, 5, "cup"), words("food", 6, 13), words("preparation", 15, 20))
    with pytest.raises(HTTPException) as refused:
        span_resolution.approval({"text": line}, found, [0, 1, 2, 3])
    assert refused.value.detail == "Resolve “(diced) stock” before saving the amount."
    line = "garlic, 2 cloves, minced"
    found = judged(line, words("food", 0, 6), quantity(8, 9, "2"), unit(10, 16, "clove"),
                   words("preparation", 18, 24))
    assert span_resolution.approval({"text": line}, found, [0, 1, 2, 3])[0]


@pytest.mark.parametrize("line, stated, offered", [
    ("1 cup stock (about 150 ml)", "about 150 ml", True),
    ("1 cup stock, 150 ml.", "150 ml", True),
    ("1 cup stock, about 400 g each", "about 400 g", False),
    ("1 cup stock (400 g each)", "400 g", False),
    ("1 cup stock, 400 g per cup", "400 g", False),
    ("1 cup stock, each about 400 g", "about 400 g", False),
    ("2 cans stock (400 g)", "400 g", False),
])
def test_only_a_closing_equivalent_is_suggested(bench, line, stated, offered):
    start = line.index(stated)
    measured = re.search(r"[\d.]+ (?:ml|g)", stated)[0]
    measure = line.split()[1]
    at = line.index("stock")
    _, view = bench.reviewed(line, [quantity(0, 1, line[0]), unit(2, 2 + len(measure), measure),
                                    words("food", at, at + 5),
                                    term("equivalent", start, start + len(stated), "conversion", measured)])
    assert bool(view["suggestions"]["knowledge"]) is offered, view["review"]["terms"]


def test_saved_estimate_is_not_offered_again(bench):
    _, view = bench.reviewed(VESSEL, VESSEL_TERMS)
    knowledge = view["suggestions"]["knowledge"]
    saved = bench.alice.post("/api/measurements/evidence", json={
        **knowledge, "operation_id": bench.key(), "convention": "metric", "certainty": "estimated",
        "provenance": "accepted_estimate"})
    assert saved.status_code == 200, saved.text
    assert bench.view(view)["suggestions"]["knowledge"] is None
