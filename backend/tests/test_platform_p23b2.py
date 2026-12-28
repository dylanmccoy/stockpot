"""P23B2: challenge cases. Synthetic fixtures, a temporary database and the fake queue."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import hashlib
import json
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys

import pytest
from sqlalchemy.exc import IntegrityError

from platform_app import (challenges, evaluation, evaluation_bundle, evaluation_queue, evaluation_runs, source_families,
                          span_resolution)
from platform_app.queue_client import Provider
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import clock, purge_preview, queue, unread_lines
from tests.test_platform_p22b import (GLUGS, GLUGS_TERMS, LEMON, LEMON_TERMS, Reviews, quantity, term, unit, unknown,
                                      words)
from tests.test_platform_p23a2 import HYBRID, answer_to, manifest
from tests.test_platform_p23b1a import case as registered_case, dataset, dump, member, refusal
from tests.test_platform_p23b3 import OPEN, allow, codes, preview as preview_training, download as download_training

BACKEND = Path(__file__).resolve().parents[1]
P09 = {case["id"]: case for case in json.loads(
    (BACKEND / "tests/fixtures/p09/manifest.json").read_text())["cases"]}
SQUASH, TOAST, SOUP = "chal_temp_conflict", "chal_plain_unstructured", "rep_jsonld_soup"
UNKNOWN_UNIT = {"terms": [{"field": "quantity", "start": 0, "end": 1, "value": "2"},
                          {"field": "food", "start": 8, "end": 12, "value": None}], "abstain": ["unit"]}
UUID = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"


def expected_recipe(case_id):
    return P09[case_id]["expected"]


class Challenges(Reviews):
    # --- Making evidence ---

    def glugs(self, origin=None, line=GLUGS, terms=GLUGS_TERMS):
        """An unfamiliar line, in a recipe typed here or imported from an address. Returns its proposal."""
        if origin is None:
            _, view = self.reviewed(line, terms)
            return view
        imported = self.imported(self.page(line, title=origin), origin)  # Each address has its own page.
        saved = self.alice.post(f"/api/imports/{imported['id']}/approve", json={
            "operation_id": self.key(), "draft_id": imported["draft_id"]})
        assert saved.status_code == 200, saved.text
        view = self.request(self.read({"id": saved.json()["recipe_id"]}), rank=True).json()
        self.complete(*terms)
        return self.view(view)

    def page(self, *lines, title="Glugs"):
        return ('<html><script type="application/ld+json">' + json.dumps({
            "@type": "Recipe", "name": title, "recipeIngredient": list(lines), "recipeInstructions": ["Stir."]})
            + "</script></html>")

    def imported(self, page, origin="", client=None):
        response = (client or self.alice).post("/api/imports", content=page.encode(), headers={
            "Content-Type": "text/html", "X-Operation-Key": self.key(), "X-Source-Origin": origin})
        assert response.status_code == 201, response.text
        return response.json()

    def corrected(self, imported, *texts, client=None):
        """Correct the first line once for each text."""
        client = client or self.alice
        for text in texts:
            current = client.get(f"/api/imports/{imported['id']}").json()
            document = current["document"]
            document["ingredients"][0]["text"] = text
            saved = client.put(f"/api/imports/{imported['id']}", json={
                "operation_id": self.key(), "draft_id": current["draft_id"], "document": document})
            assert saved.status_code == 200, saved.text
        return imported

    def attempt(self, name, *, content=None, calls=None, **answer):
        """One finished hybrid attempt on every case of a registered manifest."""
        started = self.alice.post("/api/evaluation-runs/live", json={
            "operation_id": self.key(), "manifest_id": name, "workflow": HYBRID, "repetitions": 1})
        assert started.status_code == 201, started.text
        run_id, worker = started.json()["run_id"], self.worker()
        for _ in range(40):
            self.tick(worker)
            if self.alice.get(f"/api/evaluation-runs/{run_id}").json()["state"] not in ("pending", "running"):
                break
            for number, job in enumerate(self.queue.jobs.values()):
                if job["status"] == "queued":
                    self.queue.complete(content or answer_to(job["body"], **answer), number)
        [row] = self.rows("SELECT id, job_id FROM evaluation_attempts WHERE run_id = :id", id=run_id)
        if calls:
            self.sql("UPDATE owned_jobs SET calls = :calls WHERE id = :id", calls=calls, id=row["job_id"])
        return {**row, "run_id": run_id}

    # --- The routes ---

    def listed(self, client=None, **filters):
        response = (client or self.alice).get("/api/challenges", params=filters)
        assert response.status_code == 200, response.text
        return response.json()["challenges"]

    def only(self, **filters):
        [found] = self.listed(**filters)
        return self.case(found["challenge_id"])

    def case(self, challenge_id, client=None):
        response = (client or self.alice).get(f"/api/challenges/{challenge_id}")
        assert response.status_code == 200, response.text
        return response.json()

    def act(self, case, action, client=None, key=None, **body):
        return (client or self.alice).post(f"/api/challenges/{case['challenge_id']}/{action}", json={
            "operation_id": key or self.key(), "version": case["version"], **body})

    def verify(self, case, expected=None, **body):
        return self.act(case, "verify", **{"reason": "Checked against the source.",
                                           "expected": expected or UNKNOWN_UNIT, **body})

    def verified(self, case, expected=None):
        response = self.verify(case, expected)
        assert response.status_code == 200, response.text
        return self.case(response.json()["challenge_id"])

    def assign(self, case, name):
        response = self.act(case, "assign-family", source_family=name)
        assert response.status_code == 200, response.text
        return self.case(response.json()["challenge_id"])

    def preview(self, *cases):
        response = self.alice.post("/api/challenges/export/preview", json={
            "challenge_ids": [case["challenge_id"] for case in cases]})
        assert response.status_code == 200, response.text
        return response.json()

    def export(self, *cases, **changes):
        shown = self.preview(*cases)
        return self.alice.post("/api/challenges/export", json={
            "challenge_ids": [case["challenge_id"] for case in cases],
            "preview_digest": shown["preview_digest"] or "none",
            "reviewed_challenge_ids": [entry["case_id"] for entry in (shown["bundle"] or {"entries": []})["entries"]],
            **changes})

    def left_out(self, *cases):
        return {item["id"]: item["code"] for item in self.preview(*cases)["exclusions"]}

    def purge(self, recipe_id, change=lambda: None):
        recipe = self.read({"id": recipe_id})
        archived = self.alice.post(f"/api/recipes/{recipe_id}/archive", json={
            "operation_id": self.key(), "base_revision": recipe["revision_id"]})
        assert archived.status_code == 200, archived.text
        shown = purge_preview(self.alice, f"/api/recipes/{recipe_id}")
        change()
        return shown, self.alice.post(f"/api/recipes/{recipe_id}/purge", json={
            "operation_id": self.key(), "base_revision": recipe["revision_id"],
            "preview_digest": shown["preview_digest"]})


@pytest.fixture
def bench(tmp_path, queue, clock, monkeypatch, unread_lines):
    monkeypatch.setattr(evaluation_queue, "now", clock)
    for name, case_id in (("squash", SQUASH), ("toast", TOAST), ("soup", SOUP)):
        manifest(tmp_path, monkeypatch, name, [case_id])
    with fixtures.installation(tmp_path / "platform.sqlite", inference=Provider(queue.url)) as platform:
        yield Challenges(platform, queue, clock)


# --- Discovery --------------------------------------------------------------------

def test_each_reason_is_found(bench):
    proposal = bench.glugs()
    dispute = bench.attempt("squash", without=(2,))  # 1 tbsp olive oil
    rejected = bench.attempt("toast", content={"recipes": [{"title": 0, "ingredients": [99], "steps": []}]})
    costly = bench.attempt("soup", calls=3)
    imported = bench.corrected(bench.imported(bench.page("1 cup oats")), "2 cups oats", "3 cups oats")
    found = {case["reasons"][0]: case for case in bench.listed()}
    assert {name: (case["risk"], case["evidence_count"], case["call_count"], case["task"], case["title"])
            for name, case in found.items()} == {
        "unfamiliar": ("high", 1, 1, "measurement_spans", GLUGS),
        "disputed": ("high", 1, 1, "recipe", "Roast Squash"),
        "invalid": ("normal", 1, 1, "recipe", "Skillet Toast"),
        "expensive": ("normal", 1, 3, "recipe", "Simple Lentil Soup"),
        "repeatedly_corrected": ("high", 1, 0, "recipe", "Glugs")}
    for reason, case in found.items():
        assert bench.listed(reason=reason) == [case]

    def evidence(reason):
        [item] = bench.case(found[reason]["challenge_id"])["evidence"]
        return item
    assert evidence("unfamiliar") == {
        "kind": "food_proposal", "id": proposal["id"], "reasons": ["unfamiliar"], "call_count": 1,
        "source_family": "recipe:" + proposal["recipe_id"], "source_available": True,
        "recipe_id": proposal["recipe_id"], "ingredient_id": proposal["ingredient_id"]}
    assert evidence("disputed") == {
        "kind": "evaluation_attempt", "id": dispute["id"], "reasons": ["disputed"], "call_count": 1,
        "source_family": "family-conflict-c", "source_available": True, "run_id": dispute["run_id"],
        "manifest_id": "squash", "case_id": SQUASH}
    assert (evidence("invalid")["id"], evidence("expensive")["id"]) == (rejected["id"], costly["id"])
    digest = hashlib.sha256(bench.page("1 cup oats").encode()).hexdigest()
    assert (evidence("repeatedly_corrected")["id"], evidence("repeatedly_corrected")["source_family"]) == (
        imported["id"], "digest:" + digest)


def test_what_is_not_a_challenge(bench):
    bench.reviewed("2 cups flour", [quantity(0, 1, "2"), unit(2, 6, "cup"), words("food", 7, 12)])
    bench.attempt("squash")  # Agrees with the draft and took one call.
    lost = bench.attempt("toast", calls=2)
    bench.sql("UPDATE owned_jobs SET state = 'cancelled' WHERE id = :id", id=lost["job_id"])
    bench.corrected(bench.imported(bench.page("1 cup oats")), "2 cups oats")
    assert bench.listed() == []


def test_risk_of_each_reason(bench):
    bench.glugs(line="2 cups flour, sifted twice",
                terms=[quantity(0, 1, "2"), unit(2, 6, "cup"), words("food", 7, 12), unknown(14, 26)])
    bench.attempt("squash", steps=[6])  # The disputed step is "Toss squash with oil."
    bench.corrected(bench.imported(bench.page("1 cup oats")), "1 cup oat", "1 cup rolled oats")
    assert [(case["reasons"], case["risk"]) for case in sorted(bench.listed(), key=lambda case: case["reasons"])] == [
        (["disputed"], "normal"), (["repeatedly_corrected"], "normal"), (["unfamiliar"], "normal")]
    both = bench.attempt("soup", calls=2, without=(2,))
    [case] = [case for case in bench.listed(reason="expensive")]
    assert (case["reasons"], case["evidence_count"], case["risk"]) == (["disputed", "expensive"], 1, "high")
    assert bench.case(case["challenge_id"])["evidence"][0]["id"] == both["id"]


def test_a_retried_proposal_is_one_case(bench):
    _, view = bench.reviewed(GLUGS, [quantity(0, 1, "3"), unknown(2, 7, field="unit"), words("food", 8, 12)])
    before = bench.only()
    bench.retried(view, 0, 1, quantity(0, 1, "2"))
    after = bench.only()
    assert (after["state"], after["evidence_count"], after["call_count"]) == ("unverified", 1, 2)
    assert after["challenge_id"] == before["challenge_id"]
    assert bench.only() == after


def test_filters_and_the_cap(bench, monkeypatch):
    first, second = bench.glugs(), bench.glugs(line="3 glugs cream", terms=[
        quantity(0, 1, "3"), unknown(2, 7, field="unit"), words("food", 8, 13)])
    bench.attempt("squash", without=(2,))
    bench.verified(next(case for case in bench.listed() if case["title"] == GLUGS))
    titles = lambda **filters: {case["title"] for case in bench.listed(**filters)}
    assert titles(state="verified") == {GLUGS} and titles(state="unverified") == {"3 glugs cream", "Roast Squash"}
    assert titles(reason="unfamiliar") == {GLUGS, "3 glugs cream"}
    assert titles(reason="unfamiliar", state="unverified") == {"3 glugs cream"}
    assert titles(reason="disputed", state="verified") == set()
    assert first["id"] != second["id"]
    monkeypatch.setattr(challenges, "LIST_LIMIT", 2)
    reply = bench.alice.get("/api/challenges").json()
    assert len(reply["challenges"]) == 2 and reply["challenges_truncated"] is True
    # The limit comes after the filter.
    assert bench.alice.get("/api/challenges", params={"state": "verified"}).json()["challenges_truncated"] is False


def test_an_assignment_joins_two_sources(bench):
    one, two = bench.glugs("https://one.example/r"), bench.glugs("https://two.example/r")
    other = bench.glugs("https://two.example/r", "3 glugs cream",
                        [quantity(0, 1, "3"), unknown(2, 7, field="unit"), words("food", 8, 13)])
    assert len(bench.listed()) == 3
    by_family = {case["source_family"]: case for case in bench.listed() if case["title"] == GLUGS}
    first = by_family["url:https://one.example/r"]
    joined = bench.assign(first, "Syndicate")
    assert joined["evidence_count"] == 1
    joined = bench.assign(by_family["url:https://two.example/r"], "syndicate ")
    assert {item["id"] for item in joined["evidence"]} == {one["id"], two["id"]}
    assert [item["source_family"] for item in joined["evidence"]] == [
        "url:https://one.example/r", "url:https://two.example/r"]
    cases = {case["title"]: case for case in bench.listed()}
    # The other line of the second source moved with it.
    assert len(cases) == 2 and {case["source_family"] for case in cases.values()} == {"syndicate"}
    assert bench.case(cases["3 glugs cream"]["challenge_id"])["evidence"][0]["id"] == other["id"]
    rows = bench.table("challenge_families")
    assert [(row["recorded_family"], row["assigned_family"]) for row in rows] == [
        ("url:https://one.example/r", "Syndicate"), ("url:https://two.example/r", "syndicate")]
    [alice] = bench.rows("SELECT id FROM users")
    assert all(row["actor_id"] == alice["id"] and row["assigned_at"] for row in rows)


def test_what_counts_as_the_same_input(bench):
    origin = "https://one.example/r"
    bench.glugs(line=" 2  Glugs milk", terms=[
        quantity(1, 2, "2"), unknown(4, 9, field="unit"), words("food", 10, 14)])
    assert bench.assign(bench.only(), "url:" + origin)["title"] == " 2  Glugs milk"
    bench.glugs(origin)
    bench.glugs(origin, "2 glugs of milk", [quantity(0, 1, "2"), unknown(2, 7, field="unit"), words("food", 11, 15)])
    bench.glugs("https://two.example/r")
    assert sorted((case["source_family"][12:15], case["evidence_count"]) for case in bench.listed()) == [
        ("one", 1), ("one", 2), ("two", 1)]
    page = bench.page("1 cup oats")
    for source in (page, page, page + " "):
        bench.corrected(bench.imported(source, origin), "2 cups oats", "3 cups oats")
    assert sorted(case["evidence_count"] for case in bench.listed(reason="repeatedly_corrected")) == [1, 2]


@pytest.mark.parametrize("order", [(0, 1), (1, 0)])
def test_family_names_are_followed(order):
    steps = [("Family A", "family b"), (" FAMILY B", "Family C")]
    rows = [{"id": str(n), "recorded_family": source_families.key(steps[n][0]), "assigned_family": steps[n][1]}
            for n in order]
    families = source_families.Families(rows)
    assert {families.family(name) for name in ("family a", "Family B ", "family c")} == {"family c"}
    assert families.name("family a") == "Family C"
    loop = source_families.Families([*rows, {"id": "3", "recorded_family": "family c", "assigned_family": "Family A"}])
    assert {loop.family(name) for name in ("Family A", "family b", "FAMILY C")} == {"family a"}
    assert loop.family("elsewhere") == "elsewhere"
    undone = source_families.Families([*rows, {"id": "4", "recorded_family": "family a", "assigned_family": None}])
    assert (undone.family("family a"), undone.family("family b")) == ("family a", "family c")


def test_ids_survive_joins_and_splits(bench, tmp_path):
    bench.glugs("https://one.example/r")
    bench.glugs("https://two.example/r")
    apart = {case["source_family"]: case for case in bench.listed()}
    one, two = apart["url:https://one.example/r"], apart["url:https://two.example/r"]
    verified = bench.verified(one)
    assert verified["challenge_id"] == one["challenge_id"]
    bench.glugs("https://one.example/r")
    assert bench.case(one["challenge_id"])["evidence_count"] == 2

    bench.assign(verified := bench.case(one["challenge_id"]), "Shared")
    joined = bench.assign(two, "Shared")
    assert joined["challenge_id"] == one["challenge_id"] and joined["evidence_count"] == 3
    for old in (one, two):
        assert bench.case(old["challenge_id"]) == joined
    with fixtures.installation(bench.platform.path) as again:
        assert again.login().get("/api/challenges").json() == bench.alice.get("/api/challenges").json()

    bench.assign(joined, None)
    assert {case["source_family"]: (case["challenge_id"], case["evidence_count"]) for case in bench.listed()} == {
        "url:https://one.example/r": (one["challenge_id"], 2), "url:https://two.example/r": (two["challenge_id"], 1)}


def test_a_join_by_the_name_of_another_source(bench):
    """A person can point one address straight at the other."""
    bench.glugs("https://one.example/r")
    bench.glugs("https://two.example/r")
    one = next(case for case in bench.listed() if "one" in case["source_family"])
    joined = bench.assign(one, "url:https://two.example/r")
    assert (joined["evidence_count"], joined["source_family"]) == (2, "url:https://two.example/r")
    assert len(bench.listed()) == 1


def test_the_order_of_cases(bench):
    def cream(count, origin, calls=1, risk="unit"):
        """`risk` is what stays unread. Without an amount in doubt the risk is normal."""
        line = f"{count} cups flour, sifted twice"
        terms = [quantity(0, 1, str(count)), unit(2, 6, "cup"), words("food", 7, 12), unknown(14, 26)]
        if risk == "unit":
            terms[1] = unknown(2, 6, field="unit")
        view = bench.glugs(origin, line, terms)
        bench.sql("UPDATE owned_jobs SET calls = :calls WHERE owner_id = :id", calls=calls, id=view["id"])
        return view

    origin = "https://one.example/r"
    cream(2, origin, risk="other", calls=9)
    cream(2, origin, risk="other", calls=9)
    cream(3, origin)
    cream(4, origin, calls=2)
    for _ in range(2):
        cream(5, origin)
    cream(6, origin)
    order = [(case["title"][0], case["risk"], case["evidence_count"], case["call_count"]) for case in bench.listed()]
    assert order[:2] == [("5", "high", 2, 2), ("4", "high", 1, 2)]
    assert order[-1] == ("2", "normal", 2, 18)
    tied = [case["challenge_id"] for case in bench.listed() if case["title"][0] in "36"]
    assert {item[0] for item in order[2:4]} == {"3", "6"} and tied == sorted(tied)


# --- Sealing ----------------------------------------------------------------------

def held_out(page="<p>held</p>", family="Kept-Back", **changes):
    return registered_case("held", page, split="held_out", source_family=family, **changes)


def test_a_related_held_out_case_seals(bench, dataset):
    dataset(held_out(), registered_case("plain", "<p>1 egg</p>", license=OPEN))
    bench.glugs("https://one.example/r")
    bench.glugs("https://two.example/r")
    one, two = sorted(bench.listed(), key=lambda case: case["source_family"])
    bench.verified(one)
    sealed = bench.assign(bench.case(one["challenge_id"]), " kept-back")
    assert sealed["sealed"] is True and sealed["state"] == "verified"
    assert [sealed[name] for name in ("title", "input", "suggested_answer", "recorded_answer")] == [None] * 4
    assert sealed["decision"]["expected"] is None and sealed["decision"]["reason"]
    assert refusal(bench.verify(sealed)) == (409, "blocked")
    assert bench.left_out(sealed) == {sealed["challenge_id"]: "sealed"}
    # Equal text relates nothing.
    assert bench.case(two["challenge_id"])["sealed"] is False
    assert GLUGS not in json.dumps([case for case in bench.listed() if case["sealed"]])

    # Undone, the case is as it was.
    assert bench.assign(sealed, None)["input"]["text"] == GLUGS


def test_sealing_takes_any_number_of_steps(bench, dataset):
    """A line, its address, a page imported from there, a registered copy of that page, its family, the held-out case."""
    page = bench.page("1 cup oats")
    dataset(held_out(), registered_case("copy", page, split="challenge", source_family="family-copy"))
    bench.glugs("https://one.example/r")
    line = bench.only()
    bench.corrected(bench.imported(page, "https://one.example/r"), "2 cups oats", "3 cups oats")
    corrected = bench.only(reason="repeatedly_corrected")
    assert not line["sealed"] and not corrected["sealed"]
    dispute = bench.attempt("squash", without=(2,))
    # A chain of names that only this household assigned.
    squash = bench.assign(bench.only(reason="disputed"), "family-copy")
    assert dispute["id"] == squash["evidence"][0]["id"] and not squash["sealed"]
    assert bench.preview(squash)["exclusions"][0]["code"] == "not_verified"
    dataset(held_out(family="family-copy"), name="later")
    assert bench.case(line["challenge_id"])["sealed"] is True
    assert bench.case(corrected["challenge_id"])["sealed"] is True
    assert bench.case(squash["challenge_id"])["sealed"] is True
    assert refusal(bench.verify(bench.case(corrected["challenge_id"]), expected_recipe(SQUASH))) == (409, "blocked")


def test_an_import_of_the_held_out_page_is_sealed(bench, dataset):
    page = bench.page("1 cup oats")
    dataset(held_out(page))
    bench.corrected(bench.imported(page, "https://one.example/r"), "2 cups oats", "3 cups oats")
    assert bench.only()["sealed"] is True


def test_a_deleted_import_keeps_its_line_sealed(bench, dataset):
    origin = "https://one.example/r"
    dataset(held_out(bench.page(GLUGS, title=origin)))
    bench.glugs(origin)
    assert bench.only()["sealed"] is True
    [found] = bench.rows("SELECT id FROM imports")
    deleted = bench.alice.request("DELETE", f"/api/imports/{found['id']}", json={"operation_id": "delete"})
    assert deleted.status_code == 200, deleted.text
    assert bench.only()["sealed"] is True
    assert refusal(bench.verify(bench.only())) == (409, "blocked")


def bundle_preview(client, *case_ids, manifest_id="one"):
    return client.post("/api/evaluation-bundles/preview", json={
        "manifest_id": manifest_id, "case_ids": list(case_ids)}).json()


def test_an_assignment_closes_bundles_and_training(bench, dataset):
    dataset(held_out(), registered_case("squash", (BACKEND / "tests/fixtures/p09" / P09[SQUASH]["input_path"]).read_text(),
                                        source_family="family-conflict-c", license=OPEN),
            registered_case("check", "<p>2 eggs</p>", split="regression", source_family="Family-Check"))
    bench.attempt("squash", without=(2,))
    assert allow(bench.alice, "squash").status_code == 200
    bundle, lines = bundle_preview(bench.alice, "squash"), preview_training(bench.alice, ["squash"]).json()
    assert bundle["bundle"] and lines["lines"]

    regression = bench.assign(bench.only(), "family-check")
    assert codes(preview_training(bench.alice, ["squash"]).json()) == {"squash": ["regression"]}
    assert bundle_preview(bench.alice, "squash")["bundle"], "A regression case can still be bundled"

    bench.assign(regression, "kept-back")
    # With the preview and consent from before.
    exported = bench.alice.post("/api/evaluation-bundles/export", json={
        "manifest_id": "one", "case_ids": ["squash"], "preview_digest": bundle["preview_digest"],
        "reviewed_case_ids": ["squash"]})
    assert refusal(exported) == (409, "preview_changed")
    assert refusal(download_training(bench.alice, lines, ["squash"])) == (409, "preview_changed")
    assert bundle_preview(bench.alice, "squash")["exclusions"][0]["code"] == "sealed"
    assert codes(preview_training(bench.alice, ["squash"]).json()) == {"squash": ["sealed"]}
    listed = bench.alice.get("/api/evaluation-bundles/choices").json()["manifests"]
    assert next(item["sealed_count"] for item in listed if item["manifest_id"] == "one") == 2
    # The regression checks of another household, and its files, are untouched.
    bob = bench.platform.register("bob")
    assert bundle_preview(bob, "squash")["bundle"]
    assert codes(preview_training(bob, ["squash"]).json()) == {"squash": ["training_not_allowed"]}


# --- Decisions --------------------------------------------------------------------

def test_a_decision_is_saved_once(bench):
    member(bench.platform, "beth")
    bench.glugs()
    before = bench.only()
    body = {"reason": " The line names no known unit. ", "expected": UNKNOWN_UNIT, "key": "decide"}
    reply = bench.act(before, "verify", **body)
    assert reply.status_code == 200 and reply.json().keys() == {"challenge_id", "state", "version"}
    after = bench.only()
    assert after["version"] == reply.json()["version"] != before["version"]
    decision = after["decision"]
    assert (decision["state"], decision["decided_by"], decision["reason"], decision["expected"]) == (
        "verified", "alice", " The line names no known unit. ", UNKNOWN_UNIT)
    assert decision["evidence_id"] == before["evidence"][0]["id"] and decision["decided_at"]
    assert bench.act(before, "verify", **body).json() == reply.json()
    assert bench.count("challenge_decisions") == 1

    rejected = bench.act(after, "reject", reason="Not a source question.", correction_origin="household_preference")
    assert rejected.status_code == 200, rejected.text
    # A retry still gets its first reply.
    assert bench.act(before, "verify", **body).json() == reply.json()
    newest = bench.only()
    assert newest["state"] == "rejected" and newest["decision"]["correction_origin"] == "household_preference"
    assert [row["state"] for row in newest["earlier_decisions"]] == ["verified"]
    with pytest.raises(IntegrityError, match="cannot change"):
        bench.sql("UPDATE challenge_decisions SET reason = 'other'")
    with pytest.raises(IntegrityError, match="cannot change"):
        bench.assign(newest, "Name")
        bench.sql("UPDATE challenge_families SET assigned_family = 'other'")


def test_two_devices_leave_one_decision(bench):
    bench.glugs()
    case = bench.only()
    with ThreadPoolExecutor(2) as pool:
        replies = list(pool.map(lambda key: bench.verify(case, key=key), ("phone", "laptop")))
    assert sorted(reply.status_code for reply in replies) == [200, 409]
    assert bench.count("challenge_decisions") == 1
    case = bench.only()
    with ThreadPoolExecutor(2) as pool:
        replies = list(pool.map(lambda key: bench.act(case, "assign-family", key=key, source_family="One"), "ab"))
    assert sorted(reply.status_code for reply in replies) == [200, 409]
    assert bench.count("challenge_families") == 1


def test_a_failed_save_leaves_nothing(bench):
    bench.glugs()
    case = bench.only()
    with fixtures.fail_after_write(bench.engine):
        for action, body in (("verify", {"reason": "Checked.", "expected": UNKNOWN_UNIT}),
                             ("assign-family", {"source_family": "Name"})):
            with pytest.raises(Exception, match="fixture failure"):
                bench.act(case, action, **body)
    assert bench.count("challenge_decisions") == bench.count("challenge_families") == 0
    assert bench.only() == case


def test_corrections_never_verify(bench):
    bench.corrected(bench.imported(bench.page("1 cup oats")), *(f"{count} cups oats" for count in range(2, 9)))
    case = bench.only()
    assert (case["state"], case["decision"]) == ("unverified", None)
    assert bench.left_out(case) == {case["challenge_id"]: "not_verified"}
    # A preference can only be recorded when the case is rejected.
    assert refusal(bench.verify(case, case["suggested_answer"], correction_origin="household_preference")) == (
        422, "invalid_request")
    assert bench.act(case, "reject", reason="We like it so.", correction_origin="household_preference").status_code == 200
    assert bench.left_out(case) == {case["challenge_id"]: "household_preference_excluded"}


def test_what_makes_a_version_outdated(bench, dataset):
    page = (BACKEND / "tests/fixtures/p09" / P09[SQUASH]["input_path"]).read_text()
    dataset(registered_case("squash", page, source_family="family-conflict-c"))
    bench.attempt("one", without=(2,))
    bench.attempt("squash", without=(2,))
    seen = [bench.only()]
    bench.attempt("squash", without=(3,))
    assert bench.only()["version"] == seen[0]["version"], "More of the same evidence changes nothing"

    def outdated(change):
        old = bench.only()
        change(old)
        refused = bench.verify(old, expected_recipe(SQUASH))
        assert refusal(refused) == (409, "challenge_changed")
        assert refused.json()["detail"]["version"] == bench.only()["version"]

    outdated(lambda case: bench.act(case, "reject", reason="No."))
    outdated(lambda case: bench.assign(case, "Name"))
    outdated(lambda case: bench.assign(case, "Name"))  # The same name again is another assignment.
    # Another page under that name, so the first evidence is no longer what is shown.
    outdated(lambda case: dataset(registered_case("squash", "<p>1 egg</p>", source_family="other")))


def test_a_joined_source_makes_a_version_outdated(bench):
    for origin in ("https://one.example/r", "https://two.example/r"):
        bench.glugs(origin)
    one, two = sorted(bench.listed(), key=lambda case: case["source_family"])
    kept = {"reason": "Checked.", "expected": UNKNOWN_UNIT, "key": "lost"}
    first = bench.act(two, "verify", **kept).json()
    moved = {"source_family": one["source_family"], "key": "moved"}
    joined = bench.act(bench.case(two["challenge_id"]), "assign-family", **moved)
    assert joined.json()["challenge_id"] == one["challenge_id"]
    # Nobody touched the first case itself, but it now holds another source.
    refused = bench.verify(one)
    assert refusal(refused) == (409, "challenge_changed")
    assert refused.json()["detail"]["version"] == joined.json()["version"]
    # The reply that was lost still comes back, though that case is part of another now.
    assert bench.act(two, "verify", **kept).json() == first
    assert bench.act({**two, "version": first["version"]}, "assign-family", **moved).json() == joined.json()


def test_a_missing_source_blocks(bench, dataset, monkeypatch):
    page = (BACKEND / "tests/fixtures/p09" / P09[SQUASH]["input_path"]).read_text()
    dataset(registered_case("squash", page, source_family="family-conflict-c"))
    bench.attempt("one", without=(2,))
    case = bench.verified(bench.only(), expected_recipe(SQUASH))
    assert bench.preview(case)["bundle"]

    dataset(registered_case("squash", page + " ", source_family="family-conflict-c"))
    for gone in (False, True):
        if gone:
            monkeypatch.delitem(evaluation_runs.MANIFESTS, "one")
        now = bench.only()
        assert (now["source_available"], now["evidence"][0]["source_available"], now["input"]) == (False, False, None)
        assert now["state"] == "verified" and now["decision"]["expected"] == expected_recipe(SQUASH)
        assert refusal(bench.verify(now, expected_recipe(SQUASH))) == (409, "blocked")
        assert bench.left_out(now) == {now["challenge_id"]: "source_missing"}
        assert refusal(bench.export(now)) == (409, "preview_changed")


def test_a_registered_preference_is_no_source_answer(bench, dataset):
    page = (BACKEND / "tests/fixtures/p09" / P09[SQUASH]["input_path"]).read_text()
    dataset(registered_case("squash", page, source_family="family-conflict-c"))
    bench.attempt("one", without=(2,))
    dataset(registered_case("squash", page, source_family="family-conflict-c",
                            correction_origin="household_preference"))
    case = bench.verified(bench.only(), expected_recipe(SQUASH))
    assert bench.left_out(case) == {case["challenge_id"]: "household_preference_excluded"}


UNFIT = [
    {"terms": [], "abstain": []}, {"terms": [], "abstain": ["unit", "unit"]}, {"terms": [], "abstain": ["colour"]},
    {"terms": []}, {"title": "", "ingredients": [], "steps": []}, {},
    {"terms": [{"field": "unit", "start": 2, "end": 13, "value": "glug"}], "abstain": []},
    {"terms": [{"field": "unit", "start": 2, "end": 2, "value": "glug"}], "abstain": []},
    {"terms": [{"field": "unit", "start": -1, "end": 2, "value": "glug"}], "abstain": []},
    {"terms": [{"field": "unit", "start": True, "end": 2, "value": "glug"}], "abstain": []},
    {"terms": [{"field": "unit", "start": 1, "end": 7, "value": "glug"}], "abstain": []},
    {"terms": [{"field": "unit", "start": 2, "end": 7, "value": None}], "abstain": []},
    {"terms": [{"field": "unit", "start": 2, "end": 7, "value": "glug"}], "abstain": ["unit"]},
    {"terms": [{"field": "food", "start": 8, "end": 12, "value": "milk"}], "abstain": []},
    {"terms": [{"field": "quantity", "start": 0, "end": 1, "value": "two"}], "abstain": []},
    {"terms": [{"field": "yield", "start": 0, "end": 1, "value": "2 g"}], "abstain": []},
    {"terms": [{"field": "food", "start": 2, "end": 7, "value": None},
               {"field": "food", "start": 8, "end": 12, "value": None}], "abstain": []},
    {"terms": [{"field": "food", "start": 2, "end": 12, "value": None},
               {"field": "unit", "start": 2, "end": 7, "value": "glug"}], "abstain": []},
]


def test_an_answer_must_fit_the_line(bench):
    bench.glugs()
    for expected in UNFIT:
        assert refusal(bench.verify(bench.only(), expected or {"x": 1})) == (422, "invalid_request"), expected
        assert bench.count("challenge_decisions") == 0, expected


@pytest.mark.parametrize("expected", [
    UNKNOWN_UNIT, {"title": "", "ingredients": [], "steps": [], "notes": ""}, {"title": None, "ingredients": [], "steps": []},
    {"title": "", "ingredients": [{"text": " ", "group": None}], "steps": []},
    {"title": "", "ingredients": [{"text": "1 egg"}], "steps": []}, {"title": "", "ingredients": "1 egg", "steps": []},
])
def test_an_answer_must_fit_the_page(bench, expected):
    bench.corrected(bench.imported(bench.page("1 cup oats")), "2 cups oats", "3 cups oats")
    assert refusal(bench.verify(bench.only(), expected)) == (422, "invalid_request")


def test_invalid_requests(bench):
    bench.glugs()
    case = bench.only()
    beyond = {"terms": [{"field": "unit", "start": 2, "end": 7, "value": "glug"}], "abstain": []}
    invalid = [bench.verify(case, reason=reason) for reason in (" ", "", "x" * 501)]
    invalid += [bench.act(case, "assign-family", source_family=name) for name in (
        "", " ", "recipe:x", "Digest:x", "two words", "x" * 201)]
    invalid += [bench.act(case, "assign-family"), bench.verify(case, key="internal:x")]
    # Half a character, or a number without a value, is valid JSON that cannot be saved.
    body = json.dumps({"operation_id": "raw", "version": case["version"], "reason": "x", "expected": UNKNOWN_UNIT})
    for old, new in (('"x"', r'"\ud800"'), ('"unit"', r'"\ud800"'), ('"unit"', "NaN")):
        invalid.append(bench.alice.post(f"/api/challenges/{case['challenge_id']}/verify", content=body.replace(old, new),
                                        headers={"Content-Type": "application/json"}))
    invalid += [bench.alice.get("/api/challenges", params=filters) for filters in (
        {"reason": "boring"}, {"state": "open"})]
    ids = [case["challenge_id"]]
    for chosen in ([], ids * 2, [str(n) for n in range(501)]):
        invalid.append(bench.alice.post("/api/challenges/export/preview", json={"challenge_ids": chosen}))
    invalid.append(bench.alice.post("/api/challenges/export", json={
        "challenge_ids": ids, "preview_digest": "x", "reviewed_challenge_ids": ["other"]}))
    assert [refusal(response) for response in invalid] == [(422, "invalid_request")] * len(invalid)
    assert bench.count("challenge_decisions") == bench.count("challenge_families") == 0
    # What today's parser cannot read can still be the right answer.
    assert bench.verified(case, beyond)["decision"]["expected"] == beyond


def test_decisions_after_a_join_and_a_split(bench):
    bench.glugs("https://one.example/r")
    bench.glugs("https://two.example/r")

    def apart():
        return sorted(bench.listed(), key=lambda case: case["source_family"])

    one, two = apart()
    bench.verified(one)
    bench.act(two, "reject", reason="Not useful.")
    for case in apart():
        joined = bench.assign(case, "Shared")
    assert (joined["state"], joined["decision"]) == ("unverified", None)
    assert [row["state"] for row in joined["earlier_decisions"]] == ["rejected", "verified"]
    assert bench.left_out(joined) == {joined["challenge_id"]: "not_verified"}

    decided = bench.verified(joined)
    assert decided["state"] == "verified" and len(decided["earlier_decisions"]) == 2
    bench.assign(decided, None)
    states = {case["source_family"][12:15]: case["state"] for case in bench.listed()}
    # The newest decision was made on the first source, so the second has none that still counts.
    assert states == {"one": "verified", "two": "unverified"}
    assert [row["state"] for row in bench.case(two["challenge_id"])["earlier_decisions"]] == ["verified", "rejected"]


def test_a_join_with_an_undecided_source_needs_a_review(bench):
    for origin in ("https://one.example/r", "https://two.example/r"):
        bench.glugs(origin)
    one, two = sorted(bench.listed(), key=lambda case: case["source_family"])
    bench.verified(two)
    for case in (one, bench.case(two["challenge_id"])):
        joined = bench.assign(case, "Shared")
    assert (joined["state"], len(joined["earlier_decisions"])) == ("unverified", 1)
    assert bench.left_out(joined) == {joined["challenge_id"]: "not_verified"}
    # New evidence of a source that was reviewed changes nothing.
    assert bench.verified(joined)["state"] == "verified"
    bench.glugs("https://two.example/r")
    assert (bench.only()["state"], bench.only()["evidence_count"]) == ("verified", 3)


def test_an_answer_stays_with_its_own_line(bench):
    """Offsets into a line with two spaces name other words in the line that a joined case shows."""
    spaced = "2  glugs milk"
    bench.glugs("https://one.example/r")
    bench.glugs("https://two.example/r", spaced, [
        quantity(0, 1, "2"), unknown(3, 8, field="unit"), words("food", 9, 13)])
    for case in bench.listed():
        # Equal answers, so only the line itself tells them apart.
        bench.verified(case, {"terms": [], "abstain": ["unit"]})
    # The newest decision is about the later line.
    two = next(case for case in bench.listed() if case["title"] == spaced)
    bench.verified(bench.case(two["challenge_id"]), {"terms": [], "abstain": ["unit"]})
    for case in bench.listed():
        joined = bench.assign(case, "Shared")
    assert joined["input"]["text"] == GLUGS
    assert (joined["state"], joined["decision"]) == ("unverified", None)
    [entry] = bench.preview(bench.verified(joined))["bundle"]["entries"]
    assert entry["input"]["text"] == GLUGS


def test_equal_decisions_agree_after_a_join(bench):
    for origin in ("https://one.example/r", "https://two.example/r"):
        bench.glugs(origin)
    for case in bench.listed():
        bench.verified(case)
    for case in bench.listed():
        joined = bench.assign(case, "Shared")
    assert joined["state"] == "verified" and len(joined["earlier_decisions"]) == 1


# --- Removal ----------------------------------------------------------------------

def test_removal_takes_the_reviews(bench):
    kept, gone = bench.glugs(), bench.glugs()
    for case in bench.listed():
        bench.assign(case, "Shared")
    joined = bench.only()
    assert joined["evidence"][0]["id"] == kept["id"]
    bench.verified(joined)
    # A page of its own, so only its own decision is on the other recipe.
    outdated = {}

    def decide_again():
        outdated.update(bench.verified(bench.only(), {"terms": [], "abstain": ["unit"]}))
    shown, refused = bench.purge(kept["recipe_id"], decide_again)
    assert shown["challenge_review_count"] == 1
    assert refusal(refused) == (409, "preview_changed")

    recipe = bench.read({"id": kept["recipe_id"]})
    shown = purge_preview(bench.alice, f"/api/recipes/{kept['recipe_id']}")
    assert shown["challenge_review_count"] == 2 and shown["challenge_candidate_count"] == 1
    removed = bench.alice.post(f"/api/recipes/{kept['recipe_id']}/purge", json={
        "operation_id": bench.key(), "base_revision": recipe["revision_id"], "preview_digest": shown["preview_digest"]})
    assert removed.status_code == 200, removed.text
    assert bench.count("challenge_decisions") == 0
    left = bench.only()
    assert (left["state"], left["earlier_decisions"], [item["id"] for item in left["evidence"]]) == (
        "unverified", [], [gone["id"]])
    assert kept["recipe_id"] not in json.dumps([bench.table("challenge_decisions"), bench.table("challenge_families")])
    assert bench.purge(gone["recipe_id"])[1].status_code == 200
    assert bench.listed() == [] and bench.count("challenge_families") == 0


def test_a_removed_rejection_does_not_verify(bench):
    page = bench.page("1 cup oats")
    first = bench.corrected(bench.imported(page, "https://one.example/r"), "2 cups oats", "3 cups oats")
    rejected, _ = (bench.corrected(bench.imported(page, "https://two.example/r"), "2 cups oats", "3 cups oats")
                   for _ in range(2))
    one, two = sorted(bench.listed(), key=lambda case: case["source_family"])
    assert (one["evidence_count"], two["evidence_count"]) == (1, 2)
    bench.verified(one, {"title": "Oats", "ingredients": [], "steps": []})
    assert bench.act(two, "reject", reason="We like it so.",
                     correction_origin="household_preference").status_code == 200
    for case in bench.listed():
        joined = bench.assign(case, "Shared")
    assert joined["state"] == "unverified"
    deleted = bench.alice.request("DELETE", f"/api/imports/{rejected['id']}", json={"operation_id": "delete"})
    assert deleted.status_code == 200, deleted.text
    left = bench.only()
    assert (left["state"], left["evidence_count"], left["evidence"][0]["id"]) == ("unverified", 2, first["id"])
    assert bench.left_out(left) == {left["challenge_id"]: "not_verified"}


def test_an_older_decision_does_not_return(bench):
    """The newest decision goes with its import. The older one was already replaced."""
    page = bench.page("1 cup oats")
    first = bench.corrected(bench.imported(page, "https://one.example/r"), "2 cups oats", "3 cups oats")
    second = bench.corrected(bench.imported(page, "https://two.example/r"), "2 cups oats", "3 cups oats")
    answer = {"title": "Oats", "ingredients": [{"text": "1 cup oats", "group": None}], "steps": []}
    for case in bench.listed():
        bench.verified(case, answer)
    for case in bench.listed():
        joined = bench.assign(case, "Shared")
    assert joined["state"] == "verified" and joined["evidence"][0]["id"] == first["id"]
    assert bench.act(joined, "reject", reason="Not useful.").status_code == 200

    deleted = bench.alice.request("DELETE", f"/api/imports/{first['id']}", json={"operation_id": "delete"})
    assert deleted.status_code == 200, deleted.text
    left = bench.only()
    assert (left["state"], left["decision"]) == ("unverified", None)
    assert [item["id"] for item in left["evidence"]] == [second["id"]]
    assert [row["state"] for row in left["earlier_decisions"]] == ["verified"]
    assert bench.verified(left, answer)["state"] == "verified"


# --- Export -----------------------------------------------------------------------

def test_an_unknown_exports_with_its_abstention(bench):
    bench.glugs()
    case = bench.verified(bench.assign(bench.only(), "Family/Glugs"))
    shown = bench.preview(case)
    [entry] = shown["bundle"]["entries"]
    decision = case["decision"]
    raw = GLUGS.encode()
    assert {name: value for name, value in entry.items() if name != "digest"} == {
        "case_id": case["challenge_id"], "task": "measurement_spans", "split": "challenge",
        "source_family": "Family/Glugs",
        "input": {"media_type": "text/plain", "origin": None, "text": GLUGS, "sha256": hashlib.sha256(raw).hexdigest()},
        "expected": UNKNOWN_UNIT, "recorded_answer": {"terms": GLUGS_TERMS},
        "verification": {"review_level": "verified", "correction_origin": None, "verified_by": "[REDACTED]",
                         "verified_at": decision["decided_at"], "reason": "Checked against the source."},
        "provenance": "Stockpot challenge: unfamiliar", "license": None,
        "versions": {"dataset": "stockpot-challenges-1", "scorer": "measurement-spans-score/1",
                     "redaction": "bundle-redaction/2"}}
    exported = bench.export(case)
    assert exported.status_code == 200 and hashlib.sha256(exported.content).hexdigest() == shown["preview_digest"]
    assert len(exported.content) == shown["byte_size"] and json.loads(exported.content) == shown["bundle"]
    assert exported.headers["content-disposition"] == 'attachment; filename="stockpot-challenges-v1.json"'
    refused = bench.export(case, reviewed_challenge_ids=[])
    assert refusal(refused) == (422, "review_required")
    assert refused.json()["detail"]["challenge_ids"] == [case["challenge_id"]]


def test_a_page_keeps_the_bundle_v1_fields(bench):
    bench.attempt("squash", without=(2,), calls=2)
    case = bench.verified(bench.only(), expected_recipe(SQUASH))
    [entry] = bench.preview(case)["bundle"]["entries"]
    bundled = bundle_preview(bench.alice, SQUASH, manifest_id="p09")["bundle"]["entries"][0]
    assert entry.keys() == bundled.keys() and "task" not in entry
    changed = {name for name in entry if entry[name] != bundled[name]}
    assert changed == {"case_id", "verification", "provenance", "versions", "digest"}
    assert (entry["split"], entry["versions"]["dataset"], entry["provenance"]) == (
        "challenge", "stockpot-challenges-1", "Stockpot challenge: disputed, expensive")
    assert entry["license"] == P09[SQUASH]["license"]


def test_the_recorded_answer_reads_the_same(bench):
    line = "1 small wineglass of stock (about 150 ml)"
    terms = [quantity(0, 1, "9"), words("size", 2, 7), unknown(8, 17, field="unit"), words("food", 21, 26),
             term("equivalent", 28, 40, "conversion", "150 ml")]
    _, view = bench.reviewed(line, terms)
    first = json.loads(bench.jobs(view)[0]["result"])["terms"]
    bench.retried(view, 0, 1, quantity(0, 1, "1"))
    case = bench.only()
    assert case["recorded_answer"] == {"terms": terms}
    again = span_resolution.validate({"text": line}, json.dumps(case["recorded_answer"]))["terms"]
    assert again == first
    # The suggestion starts from the newest reading.
    assert case["suggested_answer"] == {
        "terms": [{"field": "quantity", "start": 0, "end": 1, "value": "1"},
                  {"field": "size", "start": 2, "end": 7, "value": None},
                  {"field": "food", "start": 21, "end": 26, "value": None}], "abstain": ["unit", "equivalent"]}


def test_what_an_export_leaves_out(bench):
    def line_case(text, terms, expected, name=None):
        bench.glugs(line=text, terms=terms)
        case = next(case for case in bench.listed() if case["title"] == text)
        if name:
            case = bench.assign(case, name)
        return bench.verified(bench.case(case["challenge_id"]), expected)

    food = {"terms": [], "abstain": ["other"]}
    unnamed = line_case(GLUGS, GLUGS_TERMS, None)
    mail = "2 cups flour from ann@example.org"
    private = line_case(mail, [quantity(0, 1, "2"), unknown(2, 33)], food, "mail")
    named = line_case("2 cups flour like alice makes", [quantity(0, 1, "2"), unknown(2, 29)], food, "member")
    # A recorded value can hold what the line does not.
    value = line_case("3 glugs cream", [quantity(0, 1, "3"), unit(2, 7, "a@b.example"), unknown(8, 13)], food, "value")
    fits = line_case("4 glugs cream", [quantity(0, 1, "4"), unknown(2, 7, field="unit")],
                     {"terms": [], "abstain": ["unit"]}, "fits")
    bench.corrected(bench.imported(bench.page("1 cup oats")), "2 cups oats", "3 cups oats")
    undecided = bench.only(reason="repeatedly_corrected")
    everything = (unnamed, private, named, value, fits, undecided)
    shown = bench.preview(*everything)
    assert {item["id"]: item["code"] for item in shown["exclusions"]} == {
        unnamed["challenge_id"]: "family_required", private["challenge_id"]: "unsupported_case",
        named["challenge_id"]: "username_in_recipe", value["challenge_id"]: "unsupported_case",
        undecided["challenge_id"]: "not_verified"}
    assert [entry["case_id"] for entry in shown["bundle"]["entries"]] == [fits["challenge_id"]]
    assert all(item["message"] and item["kind"] == "case" for item in shown["exclusions"])
    assert "ann@example.org" not in json.dumps(shown)

    text = bench.export(*everything).text
    ids = {value for table in ("recipes", "revisions", "food_proposals", "challenge_candidates", "owned_jobs", "users",
                               "households", "imports", "import_sources", "challenge_decisions")
           for row in bench.rows(f"SELECT id FROM {table}") for value in row.values()}
    assert ids and not [value for value in ids if value in text]
    [household] = bench.rows("SELECT id FROM households")
    assert bench.left_out(unnamed) == {unnamed["challenge_id"]: "family_required"}
    # An import without an address is named by the hash of its page.
    page = bench.verified(undecided, undecided["suggested_answer"])
    assert page["source_family"].startswith("digest:") and bench.left_out(page) == {
        page["challenge_id"]: "family_required"}
    assert household["id"] not in text


def test_export_is_cleaned_as_a_bundle(bench):
    secret = "9c1f0d2ab34cd56ef7890a1b2c3d4e5f"
    page = bench.page("1 cup oats").replace("<html>", f"<html><p>PHPSESSID={secret}; mail ann@example.org</p>")
    bench.corrected(bench.imported(page, "https://one.example/r"), "2 cups oats", "3 cups oats")
    case = bench.verified(bench.only(), {"title": "Oats", "ingredients": [], "steps": []})
    shown = bench.preview(case)
    assert secret not in json.dumps(shown) and "ann@example.org" not in json.dumps(shown)
    assert hashlib.sha256(page.encode()).hexdigest() not in json.dumps(shown)
    assert {(item["path"], *item["categories"]) for item in shown["removals"]} == {
        ("input.text", "email", "token"), ("verification.verified_by", "username")}
    assert all(item["id"] == case["challenge_id"] for item in shown["removals"])


# --- Replay -----------------------------------------------------------------------

def run(module, *arguments):
    return subprocess.run([sys.executable, "-m", f"platform_app.{module}", *map(str, arguments)], cwd=BACKEND,
                          capture_output=True, text=True, timeout=120)


def unpacked(bench, tmp_path, *cases):
    exported = bench.export(*cases)
    assert exported.status_code == 200, exported.text
    bundle, folder = tmp_path / "challenges.json", tmp_path / "unpacked"
    bundle.write_bytes(exported.content)
    result = run("evaluation_bundle", "unpack", bundle, folder)
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == str(folder / "manifest.json")
    return bundle, folder


def mixed(bench):
    bench.attempt("squash", without=(2,))
    page = bench.verified(bench.only(), expected_recipe(SQUASH))
    bench.glugs()
    line = bench.verified(bench.assign(bench.only(reason="unfamiliar"), "Family/Glugs"))
    return page, line


def test_every_character_of_a_line_counts(bench, tmp_path):
    """A page's text loses its byte order mark, but the offsets of a line count one."""
    line = "\ufeff" + GLUGS
    bench.glugs("https://one.example/r", line, [
        quantity(1, 2, "2"), unknown(3, 8, field="unit"), words("food", 9, 13)])
    case = bench.only()
    assert case["input"]["text"] == line
    case = bench.verified(case, case["suggested_answer"])
    [entry] = bench.preview(case)["bundle"]["entries"]
    assert (entry["input"]["text"], entry["input"]["sha256"]) == (line, hashlib.sha256(line.encode()).hexdigest())
    _, folder = unpacked(bench, tmp_path, case)
    report = evaluation.replay_manifest(folder / "manifest.json", baseline="platform_cards")
    assert report["lines"]["cases"][0]["fields"] == {"correct": 2, "total": 2}


def test_two_replays_agree(bench, tmp_path):
    page, line = mixed(bench)
    _, folder = unpacked(bench, tmp_path, page, line)
    assert sorted(path.name for path in folder.iterdir()) == ["1.input", "2.input", "manifest.json"]
    path = folder / "manifest.json"
    for baseline in evaluation.BASELINES:
        reports = []
        for name in ("first", "second"):
            output = tmp_path / f"{baseline}-{name}.json"
            result = run("evaluation", "replay", "--manifest", path, "--baseline", baseline, "--output", output)
            assert result.returncode == 0, result.stderr
            reports.append(json.loads(output.read_text()))
        first, second = reports
        assert evaluation.compare_runs(first, second)["deterministic"] is True
        for part in ("cases", "lines"):
            shown = [first, second] if part == "cases" else [first["lines"], second["lines"]]
            assert [[case["id"] for case in report["cases"]] for report in shown] == [
                [(page if part == "cases" else line)["challenge_id"]]] * 2
        assert first["excluded"] == second["excluded"] == [] and first["lines"] == second["lines"]
        assert first["manifest_sha256"] == hashlib.sha256(path.read_bytes()).hexdigest()
        # The page scores as its registered case does.
        [scored] = first["cases"]
        source = evaluation.replay_manifest(evaluation_runs.MANIFESTS["p09"], baseline=baseline)
        original = next(case for case in source["cases"] if case["id"] == SQUASH)
        assert {name: scored[name] for name in ("score", "error", "checks")} == {
            name: original[name] for name in ("score", "error", "checks")}
        # The line has its own scorer and totals, and no total covers both.
        lines = first["lines"]
        assert lines["scorer_version"] == "measurement-spans-score/1"
        [scored] = lines["cases"]
        assert (scored["fields"], scored["abstention"], scored["critical_failures"]) == (
            {"correct": 2, "total": 2}, {"correct": 1, "total": 1}, [])
        assert (scored["source_family"], scored["split"]) == ("Family/Glugs", "challenge")
        assert first["splits"]["challenge"]["scorable_cases"] == 1
        assert lines["totals"]["fields"] == {"correct": 2, "total": 2}
        assert "lines" not in source


def test_an_invented_conversion_fails_a_verified_line(bench, tmp_path):
    """Nobody knows how much a glug is. An answer that makes it 60 ml still reads every known part."""
    _, line = mixed(bench)
    _, folder = unpacked(bench, tmp_path, line)
    path = folder / "manifest.json"
    honest = evaluation.replay_manifest(path, baseline="platform_cards")
    manifest = json.loads(path.read_text())
    manifest["cases"][0]["recorded_answer"]["terms"].append(
        {"field": "equivalent", "start": 0, "end": 7, "kind": "conversion", "value": "60 ml", "reason": None})
    path.write_text(json.dumps(manifest))
    invented = evaluation.replay_manifest(path, baseline="platform_cards")
    before, after = (report["lines"]["cases"][0] for report in (honest, invented))
    assert (before["invented_numbers"], before["critical_failures"]) == (0, [])
    assert (after["invented_numbers"], after["critical_failures"]) == (1, ["invented_number"])
    assert after["fields"] == before["fields"] == {"correct": 2, "total": 2}


def test_compare_covers_the_lines(bench, tmp_path):
    _, folder = unpacked(bench, tmp_path, *mixed(bench))
    before = evaluation.replay_manifest(folder / "manifest.json", baseline="platform_cards")
    after = json.loads(json.dumps(before))
    after["lines"]["cases"][0]["fields"]["correct"] = 1
    compared = evaluation.compare_runs(before, after)
    assert compared["deterministic"] is False and compared["changed_cases"] == [before["lines"]["cases"][0]["id"]]
    after = {name: value for name, value in before.items() if name != "lines"}
    assert evaluation.compare_runs(before, after)["deterministic"] is False
    after = json.loads(json.dumps(before))
    after["lines"]["versions"]["parser"] = "newer"
    assert evaluation.compare_runs(before, after)["deterministic"] is False


@pytest.mark.long
def test_a_changed_fixture_stops_the_replay(bench, tmp_path):
    page, line = mixed(bench)
    _, folder = unpacked(bench, tmp_path, page, line)
    good = json.loads((folder / "manifest.json").read_text())
    output = tmp_path / "report.json"

    arguments = ["replay", "--manifest", str(folder / "manifest.json"), "--baseline", "platform_cards", "--output", str(output)]

    def replayed():
        code = evaluation.main(arguments)
        assert not output.exists() or code == 0
        return code

    for name in ("1.input", "2.input"):
        kept = (folder / name).read_bytes()
        (folder / name).write_bytes(kept + b" ")
        assert replayed() == run("evaluation", *arguments).returncode == 2
        assert not output.exists()
        (folder / name).write_bytes(kept)
    index = next(index for index, case in enumerate(good["cases"]) if "task" in case)
    for change in ({"task": "poetry"}, {"task": ["measurement_spans"]}, {"expected": {"terms": []}},
                   {"expected": {"terms": [], "abstain": []}}, {"recorded_answer": None},
                   {"recorded_answer": {"terms": [{"field": "unit"}]}}, {"expected": expected_recipe(SQUASH)}):
        changed = json.loads(json.dumps(good))
        changed["cases"][index].update(change)
        (folder / "manifest.json").write_text(json.dumps(changed))
        assert replayed() == 2, change
    (folder / "manifest.json").write_text(json.dumps(good))
    assert replayed() == 0


def test_unpack_refuses(bench, tmp_path, capsys):
    bundle, folder = unpacked(bench, tmp_path, *mixed(bench))
    good = json.loads(bundle.read_bytes())

    def refuses(target=tmp_path / "other"):
        before = sorted(target.iterdir()) if target.is_dir() else None
        code, stderr = evaluation_bundle.main(["unpack", str(bundle), str(target)]), capsys.readouterr().err
        assert code == 2 and stderr.startswith("bundle error: "), stderr
        assert (sorted(target.iterdir()) if target.is_dir() else None) == before
        return stderr

    result = run("evaluation_bundle", "unpack", bundle, folder)
    assert (result.returncode, result.stderr) == (2, refuses(folder))
    refuses(bundle)
    line = next(index for index, entry in enumerate(good["entries"]) if "task" in entry)

    def sign(entry):
        entry["digest"] = hashlib.sha256(json.dumps(
            {name: entry[name] for name in entry if name != "digest"}, ensure_ascii=False, sort_keys=True,
            separators=(",", ":")).encode()).hexdigest()

    changes = [lambda entry: entry["input"].update(text="3 glugs milk"), lambda entry: entry.update(digest="0" * 64),
               lambda entry: (entry["expected"].update(abstain=["quantity"]), sign(entry)),
               lambda entry: (entry["recorded_answer"].update(terms=[]), sign(entry)),
               lambda entry: (entry.update(task="recipe"), sign(entry))]
    for change in changes:
        changed = json.loads(json.dumps(good))
        change(changed["entries"][line])
        bundle.write_text(json.dumps(changed))
        refuses()
    bundle.write_text("[")
    refuses()
    bundle.unlink()
    refuses()


# --- What stays apart ---------------------------------------------------------------

def test_imported_cases_stay_apart(bench, tmp_path):
    page, line = mixed(bench)
    before = bench.listed()
    exported = bench.export(page, line).content

    def send(path, data):
        return bench.alice.post("/api/evaluation-bundles/import" + path, content=data,
                                headers={"X-Operation-Key": bench.key()})

    index = next(index for index, entry in enumerate(json.loads(exported)["entries"]) if "task" in entry)
    for path in ("/preview", ""):
        refused = send(path, exported)
        assert refusal(refused) == (422, "invalid_request")
        assert f"entries[{index}].task" in [item["field"] for item in refused.json()["detail"]["fields"]]
    # A file of pages alone is an ordinary bundle. It claims to be verified and names the same source.
    imported = send("", bench.export(page).content)
    assert imported.status_code == 201, imported.text
    assert bench.listed() == before
    namespace = imported.json()["namespace_id"]
    ran = bench.alice.post("/api/evaluation-runs", json={
        "operation_id": bench.key(), "manifest_id": namespace, "baseline": "platform_cards"})
    assert ran.status_code in (200, 201), ran.text
    assert bench.listed() == before
    for action in ("verify", "reject", "assign-family"):
        body = {"verify": {"reason": "x", "expected": UNKNOWN_UNIT}, "reject": {"reason": "x"},
                "assign-family": {"source_family": "x"}}[action]
        assert refusal(bench.act({"challenge_id": namespace, "version": "x"}, action, **body)) == (404, "not_found")
    assert refusal(bench.alice.get(f"/api/challenges/{namespace}")) == (404, "not_found")
    assert refusal(bench.alice.post("/api/challenges/export/preview", json={"challenge_ids": [namespace]})) == (
        404, "not_found")
    # A verified challenge is no choice anywhere else.
    for path in ("/api/evaluation-runs", "/api/evaluation-bundles/choices", "/api/training-exports/choices"):
        answer = bench.alice.get(path).text
        assert page["challenge_id"] not in answer and line["challenge_id"] not in answer
    live = bench.alice.post("/api/evaluation-runs/live", json={
        "operation_id": bench.key(), "manifest_id": page["challenge_id"], "workflow": HYBRID, "repetitions": 1})
    assert live.status_code == 422


def test_other_households_see_nothing(bench):
    bench.glugs()
    case = bench.verified(bench.only())
    bob, before = bench.platform.register("bob"), dump(bench.platform)
    assert bench.listed(bob) == []
    foreign, unknown_id = case["challenge_id"], "0b9f7a52-3c1d-4e8a-9f60-7d2c41a5e913"
    calls = [("GET", "", None), ("POST", "/verify", {"reason": "x", "expected": UNKNOWN_UNIT}),
             ("POST", "/reject", {"reason": "x"}), ("POST", "/assign-family", {"source_family": "x"})]
    for method, path, body in calls:
        answers = [bob.request(method, f"/api/challenges/{identity}{path}", json=body and {
            "operation_id": f"bob{path}{n}", "version": case["version"], **body})
            for n, identity in enumerate((foreign, unknown_id))]
        assert [refusal(answer) for answer in answers] == [(404, "not_found")] * 2
        assert answers[0].json() == answers[1].json()
    for path, body in (("/preview", {}), ("", {"preview_digest": "x", "reviewed_challenge_ids": []})):
        answers = [bob.post("/api/challenges/export" + path, json={"challenge_ids": [identity], **body})
                   for identity in (foreign, unknown_id)]
        assert [refusal(answer) for answer in answers] == [(404, "not_found")] * 2
        assert answers[0].json() == answers[1].json()
    out = bench.platform.client()
    for method, path in (("GET", ""), ("GET", "/x"), ("POST", "/x/verify"), ("POST", "/x/reject"),
                         ("POST", "/x/assign-family"), ("POST", "/export/preview"), ("POST", "/export")):
        assert refusal(out.request(method, "/api/challenges" + path)) == (401, "sign_in_required")
    assert dump(bench.platform) == before


def test_only_the_two_tables_change(bench):
    page, line = mixed(bench)
    before = dump(bench.platform)
    bench.listed(reason="disputed", state="verified")
    bench.case(page["challenge_id"])
    bench.export(page, line)
    assert dump(bench.platform) == before
    bench.assign(bench.verified(bench.case(line["challenge_id"])), "Other")
    after = dump(bench.platform)
    assert {name for name in after if after[name] != before[name]} == {
        "challenge_decisions", "challenge_families", "operations"}


def test_routes_and_refusals(bench, monkeypatch):
    bench.glugs()
    case = bench.only()
    [summary] = bench.listed()
    assert summary.keys() == {"challenge_id", "task", "title", "state", "reasons", "risk", "evidence_count",
                              "call_count", "source_family", "source_available", "sealed", "version"}
    assert case.keys() == summary.keys() | {"input", "suggested_answer", "recorded_answer", "evidence", "decision",
                                            "earlier_decisions"}
    assert case["input"] == {"media_type": "text/plain", "origin": None, "text": GLUGS}
    verified = bench.verified(case)
    assert verified["decision"].keys() == {"state", "expected", "reason", "correction_origin", "decided_by",
                                           "decided_at", "evidence_id"}
    assert bench.preview(verified).keys() == {"bundle", "byte_size", "preview_digest", "removals", "exclusions"}

    # The order: a used key, then a dataset, then the case, then its version, then the answer.
    wrong = {"terms": [], "abstain": []}
    assert bench.verify(verified, key="used").status_code == 200
    assert refusal(bench.verify({**verified, "challenge_id": "missing"}, wrong, key="used")) == (409, "key_reused")
    assert refusal(bench.verify({**verified, "challenge_id": "missing"}, wrong)) == (404, "not_found")
    assert refusal(bench.verify(verified, wrong)) == (409, "challenge_changed")
    assert refusal(bench.verify(bench.only(), wrong)) == (422, "invalid_request")
    monkeypatch.setitem(evaluation_runs.MANIFESTS, "broken", BACKEND / "missing.json")
    assert refusal(bench.verify({**verified, "challenge_id": "missing"}, wrong)) == (503, "unavailable")
    assert refusal(bench.alice.get("/api/challenges")) == (503, "unavailable")


def test_cases_survive_a_restore(bench, tmp_path):
    page, line = mixed(bench)
    exported, listed = bench.export(page, line).content, bench.alice.get("/api/challenges").json()
    target = tmp_path / "restored.sqlite"
    fixtures.restore_backup(bench.platform.path, target)
    with fixtures.installation(target) as restored:
        client = restored.login()
        assert client.get("/api/challenges").json() == listed
        for case in (page, line):
            assert client.get(f"/api/challenges/{case['challenge_id']}").json() == bench.case(case["challenge_id"])
        ids = [case["challenge_id"] for case in (page, line)]
        again = client.post("/api/challenges/export", json={
            "challenge_ids": ids, "preview_digest": hashlib.sha256(exported).hexdigest(), "reviewed_challenge_ids": ids})
        assert again.content == exported
    with closing(sqlite3.connect(target)) as database:
        assert database.execute("SELECT count(*) FROM challenge_decisions").fetchone() == (2,)


def test_a_suggestion_counts_characters(bench):
    bench.glugs(line=LEMON, terms=LEMON_TERMS)
    case = bench.only()
    assert case["suggested_answer"] == {
        "terms": [{"field": "quantity", "start": 2, "end": 3, "value": "2"},
                  {"field": "unit", "start": 4, "end": 8, "value": "cup"},
                  {"field": "food", "start": 9, "end": 14, "value": None}], "abstain": ["other"]}
    assert bench.verified(case, case["suggested_answer"])["state"] == "verified"


def test_a_line_case_in_a_dataset_goes_nowhere(bench, tmp_path, monkeypatch):
    """No route registers a dataset, but a line case in one must not reach a bundle or training as a recipe."""
    _, line = mixed(bench)
    _, folder = unpacked(bench, tmp_path, line)
    kept = tmp_path / "registered"
    shutil.copytree(folder, kept)
    monkeypatch.setitem(evaluation_runs.MANIFESTS, "lines", kept / "manifest.json")
    shown = bundle_preview(bench.alice, line["challenge_id"], manifest_id="lines")
    assert shown["bundle"] is None and shown["exclusions"][0]["code"] == "unsupported_case"
    lines = preview_training(bench.alice, [line["challenge_id"]], "lines").json()
    assert lines["lines"] == []
