"""P23B3: training examples. Synthetic fixtures and a temporary database."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import hashlib
import json
from pathlib import Path
import sqlite3

import pytest
from sqlalchemy import text

from platform_app import evaluation_bundle, evaluation_runs, training_export
from platform_app.database import read_transaction
from platform_app.queue_client import Provider
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import platform
from tests.test_platform_p23b1a import capture, case, compact, dataset, dump, member, refusal

P09 = Path(__file__).resolve().parent / "fixtures/p09"
TWO = ["chal_temp_conflict", "rep_grouped_bread"]
TWO_SHA = "4b0330c5cc8a6022ed6ece095e6d01c3290fad0838dfc538fb73ac2eabbdceee"
OPEN = "CC0-1.0"
NOTE = "Synthetic fixture written for Stockpot. No third-party content."


def example(case_id="one", page=None, **changes):
    """A case that only lacks consent. Each has its own page, because equal pages are related."""
    return case(case_id, page or f"<p>1 cup sugar, {case_id}</p>", **{"license": OPEN, **changes})


def allow(client, case_id="one", manifest_id="one", version=0, reason="Synthetic", key=None):
    return client.post("/api/training-consents/allow", json={
        "operation_id": key or f"allow-{manifest_id}-{case_id}-{version}", "manifest_id": manifest_id,
        "case_id": case_id, "version": version, "reason": reason})


def revoke(client, case_id="one", manifest_id="one", version=1, key=None):
    return client.post("/api/training-consents/revoke", json={
        "operation_id": key or f"revoke-{manifest_id}-{case_id}-{version}", "manifest_id": manifest_id,
        "case_id": case_id, "version": version})


def preview(client, case_ids=("one",), manifest_id="one"):
    return client.post("/api/training-exports/preview", json={"manifest_id": manifest_id, "case_ids": list(case_ids)})


def download(client, shown, case_ids=("one",), manifest_id="one", key="download", **changes):
    """Download what a preview showed, with every line reviewed unless a change says otherwise."""
    return client.post("/api/training-exports/download", json={
        "operation_id": key, "manifest_id": manifest_id, "case_ids": list(case_ids),
        "preview_digest": shown["preview_digest"] or "none",
        "reviewed_case_ids": [line["case_id"] for line in shown["lines"]], **changes})


def codes(shown):
    return {item["case_id"]: [reason["code"] for reason in item["reasons"]] for item in shown["exclusions"]}


def rows(platform, table):
    with read_transaction(platform.app.state.engine) as connection:
        return [dict(row) for row in connection.execute(text(f"SELECT * FROM {table} ORDER BY rowid")).mappings()]


def listed(client, manifest_id="one"):
    manifests = client.get("/api/training-exports/choices").json()["manifests"]
    [found] = [item for item in manifests if item["manifest_id"] == manifest_id]
    return {item["case_id"]: item for item in found["cases"]}


# --- Eligibility ------------------------------------------------------------------

def test_one_of_five_is_included(platform):
    alice = platform.register()
    chosen = ["rep_grouped_bread", "rep_jsonld_soup", "excl_unreviewed", "excl_household_pref", "reg_nested_howto"]
    assert preview(alice, chosen, "p09").json()["lines"] == []
    assert allow(alice, "rep_grouped_bread", "p09").status_code == 200
    shown = preview(alice, chosen, "p09").json()
    assert [line["case_id"] for line in shown["lines"]] == ["rep_grouped_bread"]
    assert codes(shown) == {
        "excl_household_pref": ["household_preference_excluded", "training_not_allowed"],
        "excl_unreviewed": ["unreviewed", "training_not_allowed"],
        "reg_nested_howto": ["regression", "training_not_allowed"], "rep_jsonld_soup": ["training_not_allowed"]}
    assert list(codes(shown)) == sorted(codes(shown))
    assert all(reason["message"] for item in shown["exclusions"] for reason in item["reasons"])


def test_every_reason_is_listed(platform, dataset):
    dataset(example("all", split="regression", review_level="unreviewed", license="MIT"),
            example("pref", correction_origin="household_preference", review_level="accepted", license=" "),
            example("held", split="held_out", review_level="unreviewed", license=None),
            example("image", media_type="image/png"),
            example("named", expected={"title": "Eggs", "ingredients": [{"text": "1 egg", "group": None}], "steps": []}),
            example("fits"))
    cook = platform.register("egg")
    for case_id in ("image", "named", "fits"):
        assert allow(cook, case_id).status_code == 200
    shown = preview(cook, ["fits", "all", "pref", "held", "image", "named"]).json()
    assert [line["case_id"] for line in shown["lines"]] == ["fits"]
    assert codes(shown) == {
        "all": ["regression", "unreviewed", "license_not_accepted", "training_not_allowed"],
        "pref": ["household_preference_excluded", "license_missing", "training_not_allowed"],
        "held": ["sealed"], "image": ["unsupported_case"], "named": ["username_in_recipe"]}


@pytest.mark.parametrize(("license_text", "reason"), [
    ("CC0-1.0", None), ("CC-BY-4.0", None), (NOTE, None), (" CC0-1.0\n", None),
    (None, "license_missing"), ("", "license_missing"), (" \n", "license_missing"), (["CC0-1.0"], "license_missing"),
    ("CC-BY-4.0 except photos", "license_not_accepted"), ("not CC0-1.0", "license_not_accepted"),
    ("MIT", "license_not_accepted"), ("All rights reserved", "license_not_accepted"),
    ("cc0-1.0", "license_not_accepted"), ("CC-BY-NC-4.0", "license_not_accepted"), ("CC0-1.0 ", None),
    ("CC0‑1.0", "license_not_accepted"), (NOTE + " Private.", "license_not_accepted"),
    ("Private correction from our kitchen", "license_not_accepted"),
])
def test_license_table(platform, dataset, license_text, reason):
    """A private correction names no accepted license, so it stays out whatever it does say."""
    dataset(example(license=license_text, provenance="A correction from our own kitchen"))
    alice = platform.register()
    allowed = allow(alice)
    assert codes(preview(alice).json()) == ({"one": [reason, "training_not_allowed"]} if reason else {})
    assert refusal(allowed) == (409, "blocked") if reason else allowed.status_code == 200


def test_a_private_correction_without_a_license(platform, dataset):
    dataset(example("allowed"), {name: value for name, value in example("private").items() if name != "license"})
    alice = platform.register()
    allow(alice, "allowed")
    assert refusal(allow(alice, "private")) == (409, "blocked")
    assert codes(preview(alice, ["allowed", "private"]).json()) == {"private": ["license_missing", "training_not_allowed"]}


def test_a_username_in_the_license_leaves_the_case_out(platform, dataset):
    dataset(example(license=NOTE))
    cook = platform.register("fixture")
    assert allow(cook).status_code == 200
    shown = preview(cook).json()
    assert shown["exclusions"] == [{"case_id": "one", "reasons": [{
        "code": "license_not_accepted",
        "message": "Its license contains a word that is also a username in this household."}]}]
    assert shown["removals"] == []


def test_a_sealed_sibling_excludes_its_family(platform, dataset):
    alice = platform.register()
    dataset(example(source_family="Family-X "), example("other"))
    held = example("s-held", "<p>Held page</p>", split="held_out", source_family="family-x", input_path="secret.html",
                   expected={"title": "Held title", "ingredients": [], "steps": []})
    dataset(held, name="two")
    refused, listing = allow(alice), alice.get("/api/training-exports/choices")
    allow(alice, "other")
    shown = preview(alice, ["one", "other"])
    assert refusal(refused) == (409, "blocked")
    assert [reason["code"] for reason in refused.json()["detail"]["reasons"]] == ["sealed"]
    assert codes(shown.json()) == {"one": ["sealed"]}
    counted = {item["manifest_id"]: (item["sealed_count"], len(item["cases"])) for item in listing.json()["manifests"]}
    assert (counted["one"], counted["two"]) == ((1, 1), (1, 0))
    for answer in (refused, listing, shown):
        for secret in ("Held page", "Held title", "secret.html", held["input_sha256"], "s-held", "amily-x", "amily-X"):
            assert secret not in answer.text


def test_regression_families_are_excluded(platform, dataset):
    dataset(example("kin", source_family="Kin "), example("copy", "<p>Copy</p>"), example("free", "<p>Free</p>"),
            example("chal", "<p>Hard</p>", split="challenge"))
    dataset(example("r1", "<p>R1</p>", split="regression", source_family="kin"),
            example("r2", "<p>Copy</p>", split="regression"), name="two")
    alice = platform.register()
    assert [allow(alice, case_id).status_code for case_id in ("kin", "copy", "free", "chal")] == [409, 409, 200, 200]
    assert codes(preview(alice, ["kin", "copy", "free", "chal"]).json()) == {
        "copy": ["regression", "training_not_allowed"], "kin": ["regression", "training_not_allowed"]}


def test_unverified_and_preferences_are_excluded(platform, dataset):
    dataset(example("raw", review_level="unreviewed"), example("soft", review_level="accepted"),
            example("odd", verification=None), example("pref", correction_origin="household_preference"))
    alice = platform.register()
    expected = {"raw": "unreviewed", "soft": "accepted_not_verified", "odd": "missing_or_mismatched_verification",
                "pref": "household_preference_excluded"}
    for case_id, code in expected.items():
        refused = allow(alice, case_id)
        assert refusal(refused) == (409, "blocked")
        assert [reason["code"] for reason in refused.json()["detail"]["reasons"]] == [code]
    assert codes(preview(alice, expected).json()) == {
        case_id: [code, "training_not_allowed"] for case_id, code in expected.items()}
    assert rows(platform, "training_consents") == []


# --- Consent ----------------------------------------------------------------------

def test_allow_revoke_and_allow_again(platform, dataset):
    dataset(example())
    alice = platform.register("alice")
    first = allow(alice, reason="We wrote it").json()
    assert first == {"manifest_id": "one", "case_id": "one", "consent": {
        "state": "allowed", "version": 1, "decided_by": "alice", "reason": "We wrote it",
        "decided_at": first["consent"]["decided_at"]}}
    assert listed(alice)["one"]["consent"] == first["consent"] and listed(alice)["one"]["reasons"] == []
    second = revoke(alice).json()["consent"]
    assert (second["state"], second["version"], second["reason"]) == ("revoked", 2, None)
    assert codes(preview(alice).json()) == {"one": ["training_revoked"]}
    assert refusal(revoke(alice, version=2)) == (409, "blocked")
    assert allow(alice, version=2).json()["consent"]["version"] == 3
    assert len(preview(alice).json()["lines"]) == 1
    saved = rows(platform, "training_consents")
    assert [(row["version"], row["state"], row["reason"]) for row in saved] == [
        (1, "allowed", "We wrote it"), (2, "revoked", None), (3, "allowed", "Synthetic")]
    # A repeat after the consent moved on still returns its own first answer.
    assert allow(alice, reason="We wrote it").json() == first
    assert rows(platform, "training_consents") == saved


def test_a_sealed_or_missing_case_can_still_be_revoked(platform, dataset, monkeypatch):
    alice = platform.register()
    dataset(example())
    allow(alice)
    monkeypatch.delitem(evaluation_runs.MANIFESTS, "one")
    assert revoke(alice).json()["consent"]["state"] == "revoked"
    refused = revoke(alice, "never")
    assert refusal(refused) == (409, "training_consent_changed") and refused.json()["detail"]["version"] == 0


def test_an_imported_claim_grants_nothing(platform, dataset):
    claims = {"training_allowed": True, "consent": {"state": "allowed", "version": 1}, "permissions": ["training"],
              "provenance": "Training use allowed by its author", "training": "yes"}
    one = example(**claims)
    one["verification"]["training_allowed"] = True
    dataset(one, training_allowed=True, consent="granted")
    alice = platform.register()
    assert codes(preview(alice).json()) == {"one": ["training_not_allowed"]}
    assert listed(alice)["one"]["consent"] is None
    allow(alice)
    assert codes(preview(alice).json()) == {}


def test_consent_stays_in_its_dataset_and_household(platform, dataset):
    dataset(example())
    dataset(example(), name="copy")
    alice, bob = platform.register("alice"), platform.register("bob")
    allow(alice)
    assert codes(preview(alice, manifest_id="copy").json()) == {"one": ["training_not_allowed"]}
    assert codes(preview(bob).json()) == {"one": ["training_not_allowed"]}
    member(platform, "carol")
    assert codes(preview(alice).json()) == {}


def test_another_household_sees_nothing(platform, dataset):
    dataset(example())
    alice, bob = platform.register("alice"), platform.register("bob")
    allow(alice, reason="Grandma said yes")
    shown = preview(alice).json()
    assert download(alice, shown).status_code == 200
    answers = [bob.get("/api/training-exports/choices"), preview(bob), revoke(bob), download(bob, shown)]
    assert [answer.status_code for answer in answers] == [200, 200, 409, 409]
    assert answers[2].json()["detail"]["version"] == 0
    for answer in answers:
        assert "alice" not in answer.text and "Grandma" not in answer.text
    missing = [allow(bob, "nothing"), allow(bob, manifest_id="nothing"), preview(bob, ["one", "nothing"]),
               preview(bob, manifest_id="nothing"), download(bob, shown, ["one", "nothing"], key="a"),
               download(bob, shown, manifest_id="nothing", key="b")]
    assert {refusal(answer) for answer in missing} == {(404, "not_found")}
    assert len({answer.text for answer in missing}) == 1


@pytest.mark.parametrize("changes", [
    {"page": "<p>2 cups sugar</p>"}, {"license": "CC-BY-4.0"}, {"provenance": "Elsewhere"}, {"notes": "New"},
    {"expected": {"title": "Sirup", "ingredients": [{"text": "1 cup sugar", "group": None}], "steps": []}},
    {"verification": {**example()["verification"], "reason": "Checked twice."}}, {"origin": None},
    {"source_family": "another"}, {"split": "challenge"}, "version"])
def test_any_change_needs_new_consent(platform, dataset, changes):
    alice = platform.register()
    dataset(example())
    allow(alice)
    shown = preview(alice).json()
    if changes == "version":
        dataset(example(), dataset_version="one-2")
    else:
        dataset(example(**changes))
    assert codes(preview(alice).json()) == {"one": ["training_case_changed"]}
    assert [reason["code"] for reason in listed(alice)["one"]["reasons"]] == ["training_case_changed"]
    refused = download(alice, shown)
    assert refusal(refused) == (409, "training_consent_changed") and refused.json()["detail"]["case_ids"] == ["one"]
    assert allow(alice, version=1).status_code == 200
    assert codes(preview(alice).json()) == {}


def test_two_members_decide_at_once(platform, dataset):
    dataset(example())
    alice = platform.register("alice")
    carol = platform.register("carol")
    with platform.app.state.engine.begin() as connection:
        connection.execute(text("""UPDATE users SET household_id =
            (SELECT household_id FROM users WHERE username = 'alice') WHERE username = 'carol'"""))
    allow(alice)
    answers = fixtures.race_writes(platform.app.state.engine, lambda: revoke(alice, key="a"),
                                   lambda: allow(carol, version=1, key="c"))
    won, lost = sorted(answers, key=lambda answer: answer.status_code)
    assert won.json()["consent"]["version"] == 2
    assert refusal(lost) == (409, "training_consent_changed") and lost.json()["detail"]["version"] == 2
    assert len(rows(platform, "training_consents")) == 2


# --- The file ---------------------------------------------------------------------

def test_the_file_matches_the_worked_example(platform):
    alice = platform.register()
    for case_id in TWO:
        allow(alice, case_id, "p09")
    shown = preview(alice, reversed(TWO), "p09").json()
    file = download(alice, shown, TWO, "p09")
    assert file.status_code == 200, file.text
    assert (len(file.content), hashlib.sha256(file.content).hexdigest()) == (2710, TWO_SHA)
    assert (shown["byte_size"], shown["preview_digest"]) == (2710, TWO_SHA)
    assert file.content == b"".join(compact(line) + b"\n" for line in shown["lines"])
    assert file.headers["content-type"] == "application/x-ndjson"
    assert file.headers["content-disposition"] == 'attachment; filename="stockpot-training-examples-v1.jsonl"'
    assert (file.headers["cache-control"], file.headers["x-content-type-options"]) == ("no-store", "nosniff")

    lines = [json.loads(line) for line in file.content.split(b"\n")[:-1]]
    p09 = {item["id"]: item for item in json.loads((P09 / "manifest.json").read_text())["cases"]}
    for case_id, line in zip(TWO, lines, strict=True):
        source, page = p09[case_id], (P09 / p09[case_id]["input_path"]).read_text()
        assert line == {
            "schema": "stockpot-training-example/1", "case_id": case_id, "dataset_version": "p09-synthetic-1",
            "redaction": "bundle-redaction/1", "input": {
                "media_type": "text/html", "origin": source["origin"], "text": page,
                "sha256": hashlib.sha256(page.encode()).hexdigest()},
            "target": source["expected"], "abstention": None, "provenance": source["provenance"], "license": NOTE}


def test_target_or_abstention(platform, dataset):
    answers = {"blank": {"title": " ", "ingredients": [], "steps": []},
               "titled": {"title": "Soup", "ingredients": [], "steps": []},
               "untitled": {"title": "", "ingredients": [], "steps": [{"text": "Stir.", "group": None}]}}
    dataset(*(example(case_id, expected=answer) for case_id, answer in answers.items()))
    alice = platform.register()
    for case_id in answers:
        allow(alice, case_id)
    lines = {line["case_id"]: (line["target"], line["abstention"]) for line in preview(alice, answers).json()["lines"]}
    assert lines == {"blank": (None, {"reason": "no_recipe"}), "titled": (answers["titled"], None),
                     "untitled": (answers["untitled"], None)}


def test_private_notes_stay_out(platform, dataset):
    note = "Grandma hides the good butter"
    one = example(notes=note, household_note=note)
    one["verification"]["note"] = note
    dataset(one, notes=note)
    alice = platform.register("alice")
    fixtures.recipe(alice, document={"title": "Peas", "steps": [{"text": note}]})
    saved = capture(alice, f"<h1>Soup</h1><p>{note}</p>")
    allow(alice, reason=note)
    shown = preview(alice)
    file = download(alice, shown.json())
    for answer in (shown, file):
        assert answer.status_code == 200
        for private in (note, saved["id"], "alice", "fixture-curator", "verif", "split", "family"):
            assert private not in answer.text


def test_removals_name_the_line(platform, dataset):
    dataset(example(page="a@b.example and PHPSESSID=k9", provenance="By alice", expected={
        "title": "Syrup by bob@home.example", "ingredients": [], "steps": []},
        verification={**example()["verification"], "reason": "Asked c@d.example", "source_digest": hashlib.sha256(
            b"a@b.example and PHPSESSID=k9").hexdigest()}))
    alice = platform.register("alice")
    allow(alice)
    shown = preview(alice)
    assert shown.json()["removals"] == [
        {"case_id": "one", "path": "input.text", "categories": ["email", "token"], "count": 2},
        {"case_id": "one", "path": "target.title", "categories": ["email"], "count": 1},
        {"case_id": "one", "path": "provenance", "categories": ["username"], "count": 1}]
    file = download(alice, shown.json())
    for secret in ("b.example", "k9", "home.example", "alice", "d.example"):
        assert secret not in shown.text and secret not in file.text


def test_no_hash_of_the_original_text_in_training(platform, dataset):
    page = "Call 555-867-5309"
    dataset(example(page=page))
    original = hashlib.sha256(page.encode()).hexdigest()
    alice = platform.register()
    allowed = allow(alice)
    shown = preview(alice)
    file = download(alice, shown.json())
    [consent] = rows(platform, "training_consents")
    saved = json.dumps(rows(platform, "operations") + rows(platform, "training_exports"))
    choices = alice.get("/api/training-exports/choices").text
    for answer in (allowed.text, shown.text, file.text, choices, saved, revoke(alice).text):
        assert original not in answer and consent["case_digest"] not in answer
    assert shown.json()["lines"][0]["input"]["sha256"] == hashlib.sha256(b"Call [REDACTED]").hexdigest()


@pytest.mark.long
def test_the_exact_size_limit(platform, dataset):
    alice = platform.register()
    limit = 10_485_760

    def size(first, second="<p>b</p>"):
        dataset(example("a", first), example("b", second))
        version = (listed(alice)["a"]["consent"] or {"version": 0})["version"]
        for case_id in "ab":
            assert allow(alice, case_id, version=version).status_code == 200
        return preview(alice, "ab")

    room = limit - size("x").json()["byte_size"] + 1
    page = "a " * (room // 2) + "x" * (room % 2)
    shown = size(page).json()
    assert shown["byte_size"] == limit
    file = download(alice, shown, "ab")
    assert file.status_code == 200 and len(file.content) == limit
    refused = size(page + "x")
    assert refusal(refused) == (413, "too_large")
    assert (refused.json()["detail"]["byte_size"], refused.json()["detail"]["byte_limit"]) == (limit + 1, limit)
    assert refusal(download(alice, shown, "ab", key="more")) == (413, "too_large")
    assert len(rows(platform, "training_exports")) == 1


def test_case_limit(platform, dataset):
    ids = [f"case-{number:03}" for number in range(501)]
    dataset(*(example(case_id, f"<p>{case_id}</p>") for case_id in ids))
    alice = platform.register()
    allow(alice, ids[0])
    shown = preview(alice, ids[:500]).json()
    assert (len(shown["lines"]), len(shown["exclusions"])) == (1, 499)
    assert download(alice, shown, ids[:500]).status_code == 200
    for refused in (preview(alice, ids), download(alice, shown, ids)):
        assert refusal(refused) == (422, "invalid_request")
        assert refused.json()["detail"]["message"] == "Choose at most 500 cases."


# --- Download ---------------------------------------------------------------------

def test_revoked_after_the_preview(platform, dataset):
    dataset(example(), example("two"))
    alice = platform.register("alice")
    allow(alice), allow(alice, "two")
    shown = preview(alice, ["one", "two"]).json()
    revoke(alice)
    before = dump(platform)
    refused = download(alice, shown, ["one", "two"])
    assert refusal(refused) == (409, "training_consent_changed")
    assert refused.json()["detail"]["case_ids"] == ["one"]
    assert dump(platform) == before


def test_changed_after_the_preview(platform, dataset, monkeypatch):
    dataset(example(page="<p>1 cup sugar from mildred</p>"), example("two"))
    alice = platform.register("alice")
    allow(alice), allow(alice, "two")
    shown = preview(alice).json()
    changed = (409, "preview_changed")
    assert refusal(download(alice, preview(alice, ["two"]).json(), reviewed_case_ids=["one"], key="other")) == changed
    with monkeypatch.context() as patch:
        patch.setattr(evaluation_bundle, "REDACTION", "bundle-redaction/2")
        assert refusal(download(alice, shown)) == changed
    # Sealing says nothing about consent, so it only drops the case.
    dataset(example("s", "<p>held</p>", split="held_out", source_family="family-one"), name="held")
    assert refusal(download(alice, shown)) == changed
    monkeypatch.delitem(evaluation_runs.MANIFESTS, "held")
    member(platform, "mildred")
    assert refusal(download(alice, shown)) == changed
    assert rows(platform, "training_exports") == []


def test_nothing_eligible_gives_no_file(platform, dataset):
    dataset(example())
    alice = platform.register()
    shown = preview(alice).json()
    assert (shown["lines"], shown["byte_size"], shown["preview_digest"], shown["removals"]) == ([], 0, None, [])
    empty = hashlib.sha256(b"").hexdigest()
    assert refusal(download(alice, shown, preview_digest=empty)) == (409, "preview_changed")
    assert refusal(download(alice, shown, preview_digest=empty, reviewed_case_ids=["one"])) == (
        409, "training_consent_changed")
    assert refusal(download(alice, shown, [])) == (422, "invalid_request")
    assert rows(platform, "training_exports") == []


def test_unreviewed_lines_are_refused(platform, dataset):
    dataset(example(), example("two"))
    alice = platform.register()
    allow(alice), allow(alice, "two")
    shown = preview(alice, ["one", "two"]).json()
    refused = download(alice, shown, ["one", "two"], reviewed_case_ids=["one"])
    assert refusal(refused) == (422, "review_required") and refused.json()["detail"]["case_ids"] == ["two"]
    assert rows(platform, "training_exports") == []


def test_a_repeat_returns_the_same_file(platform, dataset):
    dataset(example())
    alice = platform.register()
    allow(alice)
    shown = preview(alice).json()
    fixtures.discard_success(lambda: download(alice, shown))
    saved = dump(platform)
    # A renewed consent still permits the repeat.
    revoke(alice), allow(alice, version=2)
    again = download(alice, shown)
    assert again.status_code == 200 and hashlib.sha256(again.content).hexdigest() == shown["preview_digest"]
    assert dump(platform)["training_exports"] == saved["training_exports"]
    [record] = rows(platform, "training_exports")
    assert json.loads(record["cases"])[0]["consent_version"] == 1


@pytest.mark.parametrize("since", ["allowed", "gone"])
def test_a_repeat_ignores_a_case_that_was_left_out(platform, dataset, since):
    dataset(example(), example("two"))
    alice = platform.register()
    allow(alice)
    shown = preview(alice, ["one", "two"]).json()
    first = download(alice, shown, ["one", "two"])
    if since == "allowed":
        allow(alice, "two")
    else:
        dataset(example())
    again = download(alice, shown, ["one", "two"])
    assert again.status_code == 200 and again.content == first.content
    assert len(rows(platform, "training_exports")) == 1


def test_a_repeat_after_a_revocation(platform, dataset):
    dataset(example())
    alice = platform.register()
    allow(alice)
    shown = preview(alice).json()
    first = download(alice, shown)
    revoke(alice)
    before = dump(platform)
    assert refusal(download(alice, shown)) == (409, "training_consent_changed")
    assert dump(platform) == before and len(before["training_exports"]) == 1
    allow(alice, version=2)
    again = download(alice, shown)
    assert again.status_code == 200 and again.content == first.content
    assert len(rows(platform, "training_exports")) == 1


@pytest.mark.parametrize("meanwhile", ["revoked", "changed and allowed again", "sealed"])
def test_a_revocation_while_building_wins(platform, dataset, monkeypatch, meanwhile):
    dataset(example())
    alice = platform.register()
    allow(alice)
    shown = preview(alice).json()
    clean = evaluation_bundle.clean_entries

    def slow(*args):
        built = clean(*args)
        if meanwhile == "sealed":
            dataset(example("s", split="held_out", source_family="family-one"), name="held")
        elif meanwhile == "revoked":
            assert revoke(alice).status_code == 200
        else:
            dataset(example(license="CC-BY-4.0"))
            assert allow(alice, version=1).status_code == 200
        return built

    monkeypatch.setattr(evaluation_bundle, "clean_entries", slow)
    refused = download(alice, shown)
    assert refusal(refused) == (409, "training_consent_changed" if meanwhile == "revoked" else "preview_changed")
    assert rows(platform, "training_exports") == []
    assert "training.export" not in json.dumps(rows(platform, "operations"))
    assert len(rows(platform, "operations")) == (1 if meanwhile == "sealed" else 2)


def test_two_devices_confirm_once(platform, dataset):
    dataset(example())
    alice, phone = platform.register("alice"), platform.login("alice")
    allow(alice)
    shown = preview(alice).json()
    first, second = fixtures.race_writes(platform.app.state.engine, lambda: download(alice, shown),
                                         lambda: download(phone, shown))
    assert first.status_code == second.status_code == 200 and first.content == second.content
    assert len(rows(platform, "training_exports")) == 1


def test_a_failed_save_leaves_nothing(platform, dataset):
    dataset(example())
    alice = platform.register()
    allow(alice)
    shown = preview(alice).json()
    before = dump(platform)
    with fixtures.fail_after_write(platform.app.state.engine), pytest.raises(Exception, match="fixture failure"):
        download(alice, shown)
    assert dump(platform) == before
    assert download(alice, shown).status_code == 200


def test_the_audit_record_holds_no_text(platform, dataset):
    dataset(example(), example("two", "<p>2 cups oats</p>"))
    alice = platform.register("alice")
    allow(alice, reason="Private reason"), allow(alice, "two"), revoke(alice, "two"), allow(alice, "two", version=2)
    shown = preview(alice, ["one", "two"]).json()
    file = download(alice, shown, ["one", "two"])
    [record] = rows(platform, "training_exports")
    with read_transaction(platform.app.state.engine) as connection:
        user, household = connection.execute(text("SELECT id, household_id FROM users")).one()
    lines = [line + b"\n" for line in file.content.split(b"\n")[:-1]]
    assert record == {
        "id": record["id"], "household_id": household, "actor_id": user, "created_at": record["created_at"],
        "manifest_id": "one", "dataset_version": "one-1", "file_sha256": shown["preview_digest"],
        "byte_size": len(file.content), "cases": json.dumps([
            {"case_id": case_id, "consent_version": version, "line_sha256": hashlib.sha256(line).hexdigest()}
            for case_id, version, line in zip(("one", "two"), (1, 3), lines, strict=True)], separators=(",", ":"))}
    [reply] = [row["response"] for row in rows(platform, "operations") if row["operation_id"] == "download"]
    assert json.loads(reply) == {"training_export_id": record["id"], "file_sha256": shown["preview_digest"]}


# --- Boundaries -------------------------------------------------------------------

def test_only_the_two_tables_change(platform, dataset, monkeypatch):
    def called(*_args, **_kwargs):
        raise AssertionError("A provider was called")

    for name in [name for name, value in vars(Provider).items() if callable(value) and not name.startswith("__")]:
        monkeypatch.setattr(Provider, name, called)
    dataset(example())
    alice = platform.register()
    fixtures.recipe(alice)
    before = dump(platform)
    with closing(sqlite3.connect(platform.path)) as watcher:
        # SQLite changes this number after any commit by another connection.
        version = watcher.execute("PRAGMA data_version").fetchone()
        assert alice.get("/api/training-exports/choices").status_code == 200
        shown = preview(alice).json()
        assert download(alice, shown).status_code == 409
        assert watcher.execute("PRAGMA data_version").fetchone() == version
    assert dump(platform) == before
    allow(alice)
    download(alice, preview(alice).json())
    revoke(alice)
    after = dump(platform)
    assert {name for name in after if after[name] != before[name]} == {
        "training_consents", "training_exports", "operations"}
    # Learning reads these. They are named so that a renamed table cannot hide a change.
    assert after["observations"] == before["observations"] and "owned_jobs" in after and "recipes" in after


def test_a_reimport_with_a_sealed_sibling_stays_out(platform, dataset):
    dataset(example(), name="import-1")
    alice = platform.register()
    allow(alice, manifest_id="import-1")
    shown = preview(alice, manifest_id="import-1").json()
    assert len(shown["lines"]) == 1
    dataset(example("s", "<p>held</p>", split="held_out", source_family="FAMILY-one"), name="import-2")
    assert codes(preview(alice, manifest_id="import-1").json()) == {"one": ["sealed"]}
    assert refusal(download(alice, shown, manifest_id="import-1")) == (409, "preview_changed")
    assert [row["state"] for row in rows(platform, "training_consents")] == ["allowed"]
    assert rows(platform, "training_exports") == []


def test_only_an_eligible_case_can_be_allowed(platform):
    alice = platform.register()
    before = dump(platform)
    refused = allow(alice, "reg_nested_howto", "p09")
    assert refusal(refused) == (409, "blocked")
    assert refused.json()["detail"]["reasons"] == [
        {"code": "regression", "message": training_export.REASONS["regression"]}]
    assert dump(platform) == before


def test_signed_out(platform):
    guest = platform.client()
    shown = {"preview_digest": TWO_SHA, "lines": []}
    for answer in (guest.get("/api/training-exports/choices"), allow(guest), revoke(guest), preview(guest),
                   download(guest, shown)):
        assert refusal(answer) == (401, "sign_in_required")


@pytest.mark.parametrize(("route", "changes"), [
    *((route, changes) for route in ("training-exports/preview", "training-exports/download") for changes in (
        {"case_ids": []}, {"case_ids": ["one", "one"]}, {"case_ids": [""]}, {"case_ids": ["a" * 129]},
        {"case_ids": None}, {"import_ids": []}, {"manifest_id": ""}, {"household_id": "x"}, {"case_ids": ["\ud800"]})),
    *(("training-exports/download", changes) for changes in (
        {"reviewed_case_ids": ["two"]}, {"reviewed_case_ids": ["one", "one"]}, {"reviewed_case_ids": None},
        {"preview_digest": ""}, {"operation_id": ""}, {"operation_id": "internal:x"})),
    *(("training-consents/allow", changes) for changes in (
        {"reason": ""}, {"reason": " \n"}, {"reason": "x" * 501}, {"reason": None}, {"reason": "\ud800"},
        {"version": -1}, {"state": "allowed"}, {"case_id": ""})),
    *(("training-consents/revoke", changes) for changes in ({"version": 0}, {"reason": "x"}, {"case_id": None})),
])
def test_invalid_requests(platform, dataset, route, changes):
    dataset(example())
    alice = platform.register()
    allow(alice)
    bodies = {"training-exports/preview": {"case_ids": ["one"]},
              "training-exports/download": {"operation_id": "key", "case_ids": ["one"], "reviewed_case_ids": ["one"],
                                            "preview_digest": preview(alice).json()["preview_digest"]},
              "training-consents/allow": {"operation_id": "key", "case_id": "one", "version": 1, "reason": "Fine"},
              "training-consents/revoke": {"operation_id": "key", "case_id": "one", "version": 1}}
    before = dump(platform)
    refused = alice.post("/api/" + route, content=json.dumps({"manifest_id": "one", **bodies[route], **changes}),
                         headers={"Content-Type": "application/json"})
    assert refusal(refused) == (422, "invalid_request")
    assert dump(platform) == before


def test_routes_and_refusals(platform, dataset, monkeypatch):
    dataset(example(), example("two"))
    alice = platform.register("alice")
    choices = alice.get("/api/training-exports/choices").json()
    assert choices.keys() == {"manifests", "case_limit", "byte_limit"}
    assert (choices["case_limit"], choices["byte_limit"]) == (500, 10_485_760)
    [one] = [item for item in choices["manifests"] if item["manifest_id"] == "one"]
    assert one.keys() == {"manifest_id", "dataset_version", "sealed_count", "cases", "cases_truncated"}
    assert one["cases"][0] == {
        "case_id": "one", "title": "Syrup", "split": "representative", "source_family": "family-one", "license": OPEN,
        "consent": None, "reasons": [{"code": "training_not_allowed",
                                      "message": training_export.REASONS["training_not_allowed"]}]}
    allow(alice)
    shown = preview(alice).json()
    assert shown.keys() == {"lines", "byte_size", "preview_digest", "removals", "exclusions"}
    assert download(alice, shown).status_code == 200

    # One request breaks every later rule too, and each fix uncovers the next refusal.
    wrong = {"case_ids": ["one", "nothing"], "preview_digest": "x", "reviewed_case_ids": []}
    answers = [download(alice, shown, **{**wrong, "extra": 1})]
    answers.append(download(alice, shown, **wrong))
    with monkeypatch.context() as patch:
        broken = evaluation_runs.MANIFESTS["one"].parent / "broken.json"
        broken.write_text("{")
        patch.setitem(evaluation_runs.MANIFESTS, "broken", broken)
        assert refusal(download(alice, shown, **wrong)) == (409, "key_reused")
        answers.append(download(alice, shown, key="new", **wrong))
    answers.append(download(alice, shown, key="new", **wrong))
    wrong["case_ids"] = ["one", "two"]
    answers.append(download(alice, shown, key="new", **{**wrong, "reviewed_case_ids": ["two"]}))
    with monkeypatch.context() as patch:
        patch.setattr(evaluation_bundle, "BYTE_LIMIT", 5)
        answers.append(download(alice, shown, key="new", **wrong))
    answers.append(download(alice, shown, key="new", **wrong))
    answers.append(download(alice, shown, key="new", **{**wrong, "preview_digest": shown["preview_digest"]}))
    assert [refusal(answer) for answer in answers] == [
        (422, "invalid_request"), (409, "key_reused"), (503, "unavailable"), (404, "not_found"),
        (409, "training_consent_changed"), (413, "too_large"), (409, "preview_changed"), (422, "review_required")]

    # A decision: the version is checked before what blocks it.
    dataset(example(review_level="unreviewed"), example("two"))
    assert refusal(allow(alice, version=7, key="v")) == (409, "training_consent_changed")
    assert refusal(allow(alice, version=1, key="v")) == (409, "blocked")


def test_a_reused_key_returns_no_file(platform, dataset):
    dataset(example(), example("two"))
    alice = platform.register()
    allow(alice), allow(alice, "two")
    shown = preview(alice).json()
    assert download(alice, shown).status_code == 200
    both = preview(alice, ["one", "two"]).json()
    assert refusal(download(alice, both, ["one", "two"])) == (409, "key_reused")
    assert refusal(allow(alice, "two", version=1, key="download")) == (409, "key_reused")


def test_downloads_do_not_block_writers_while_building(platform, dataset, monkeypatch):
    """Another write must finish while a file is built, so the build may hold no write lock."""
    dataset(example())
    alice = platform.register()
    allow(alice)
    shown = preview(alice).json()
    clean = evaluation_bundle.clean_entries

    def slow(*args):
        with ThreadPoolExecutor(max_workers=1) as pool:
            pool.submit(fixtures.recipe, alice, "meanwhile").result(timeout=20)
        return clean(*args)

    monkeypatch.setattr(evaluation_bundle, "clean_entries", slow)
    assert download(alice, shown).status_code == 200
