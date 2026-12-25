"""P07B: regenerate one import stage from retained evidence.

Each test drives the public HTTP API and the worker against the loopback fake queue.
Nothing may be fetched: any attempt to reach a public URL fails the test.
"""

import json
from pathlib import Path
from threading import Event, Thread

import pytest
from fastapi.testclient import TestClient
from pydantic import TypeAdapter
from sqlalchemy.exc import IntegrityError

from platform_app import imports, import_routes, public_url, selection, stages
from platform_app.main import create_app
from platform_app.queue_client import Provider
from platform_app.refresh import PageProposals
from platform_app.selection_benchmark import replay
from platform_app.worker_ticks import Worker
from tests.platform_fixtures import fail_after_write, purge_preview, race_writes, restore_backup
from tests.test_platform_p01 import register
from tests.test_platform_p07 import URL, Remote, page
from tests.test_platform_p20 import (
    app, auth, capture, check, client, clock, drain, queue, rows, stage_of, worker,
)

# Locators: 0 Cake, 1 Ingredients, 2 flour, 3 Steps, 4 Mix, 5 Glaze, 6 prose, 7 Ingredients, 8 sugar, 9 egg,
# 10 Steps, 11 Whisk, 12 prose.
TWO_CARDS = (b"<h2>Cake</h2><h3>Ingredients</h3><ul><li>1 cup flour</li></ul><h3>Steps</h3><ol><li>Mix</li></ol>"
             b"<h2>Glaze</h2><p>Brush it on warm.</p><h3>Ingredients</h3><ul><li>20 g sugar</li><li>1 egg</li></ul>"
             b"<h3>Steps</h3><ol><li>Whisk</li></ol><p>Keeps two days.</p>")


@pytest.fixture(autouse=True)
def no_fetch(monkeypatch):
    def refuse(*args, **kwargs):
        raise AssertionError("Regeneration fetched a URL")

    for module in (public_url, import_routes):
        monkeypatch.setattr(module, "fetch_public", refuse)


def post(client, auth, path, /, **body):
    return client.post(path, headers=auth, json=body)


def card(client, auth, index=1, body=TWO_CARDS, key="capture"):
    """Capture a page and open the card at `index` as its own review."""
    draft = capture(client, auth, key=key, body=body)
    if index == 0:
        return draft
    response = post(client, auth, f"/api/imports/{draft['id']}/candidate",
                    operation_id=f"{key}-card", draft_id=draft["draft_id"], index=index)
    assert response.status_code == 200, response.text
    return response.json()


def correct(client, auth, draft, old, new):
    document = json.loads(json.dumps(draft["document"]))
    for line in document["ingredients"]:
        if line["text"] == old:
            line["text"], line["interpretation"] = new, None
    response = client.put(f"/api/imports/{draft['id']}", headers=auth, json={
        "operation_id": "correct", "draft_id": draft["draft_id"], "document": document})
    assert response.status_code == 200, response.text
    return response.json()


def approve(client, auth, draft, key="approve"):
    response = post(client, auth, f"/api/imports/{draft['id']}/approve",
                    operation_id=key, draft_id=draft["draft_id"], reviewed_conflicts=True)
    assert response.status_code == 200, response.text
    return response.json()


def recipe(client, auth, recipe_id):
    return client.get(f"/api/recipes/{recipe_id}", headers=auth).json()


def preview(client, auth, draft, stage="extraction", status=200):
    response = post(client, auth, f"/api/imports/{draft['id']}/regenerate/preview",
                    draft_id=draft["draft_id"], task=stage)
    assert response.status_code == status, response.text
    return response.json()


def submission(draft, view, stage="extraction", key="regenerate"):
    return {"operation_id": key, "draft_id": draft["draft_id"], "task": stage,
            "preview_digest": view["preview_digest"]}


def regenerate(client, auth, draft, stage="extraction", key="regenerate", status=200, view=None):
    view = view or preview(client, auth, draft, stage)
    response = post(client, auth, f"/api/imports/{draft['id']}/regenerate",
                    **submission(draft, view, stage, key))
    assert response.status_code == status, response.text
    return response.json()


def newer_extractor(monkeypatch, old="20 g sugar", new="30 g sugar"):
    """A later code version that reads one retained line differently."""
    current = imports.extract_cards

    def extract(raw, media_type, origin=None, **options):
        document, evidence = current(raw, media_type, origin, **options)
        for candidate in evidence["candidates"]:
            for line in candidate["document"]["ingredients"]:
                if line["text"] == old:
                    line["text"] = new
        return document, evidence

    monkeypatch.setattr(imports, "extract_cards", extract)


def lines(document):
    return [line["text"] for line in document["ingredients"]]


def refreshes(client, auth, recipe_id):
    response = client.get(f"/api/recipes/{recipe_id}/refresh", headers=auth)
    assert response.status_code == 200, response.text
    TypeAdapter(PageProposals).validate_python(response.json(), strict=True, extra="forbid")
    return response.json()


def merge(client, auth, proposal, choices, key="merge", status=200):
    response = post(client, auth, f"/api/imports/{proposal['import']['id']}/merge",
                    operation_id=key, draft_id=proposal["import"]["draft_id"],
                    base_revision=proposal["preview"]["base_revision"], choices=choices)
    assert response.status_code == status, response.text
    return response.json()


def snapshot(app, *tables):
    return {table: rows(app, f"SELECT * FROM {table} ORDER BY rowid") for table in tables}


# --- Retained evidence -------------------------------------------------------

def test_regenerate_b_keeps_a_and_corrected_sugar(client, auth, monkeypatch):
    cake = approve(client, auth, card(client, auth, 0, key="a"), key="approve-a")
    glaze = card(client, auth, 1, key="a2")
    glaze = approve(client, auth, correct(client, auth, glaze, "20 g sugar", "25 g sugar"), key="approve-b")
    before = recipe(client, auth, cake["recipe_id"])

    newer_extractor(monkeypatch)
    count = len(client.get("/api/imports", headers=auth).json()["imports"])
    view = preview(client, auth, glaze)
    assert view["selected"] == {"index": 1, "title": "Glaze"}
    result = regenerate(client, auth, glaze, view=view)

    assert (result["outcome"], result["task"]) == ("proposed", "extraction")
    listed = client.get("/api/imports", headers=auth).json()["imports"]
    proposal = client.get(f"/api/imports/{result['proposal_import_id']}", headers=auth).json()
    assert len(listed) == count + 1
    assert (proposal["document"]["title"], lines(proposal["document"])) == ("Glaze", ["30 g sugar", "1 egg"])
    assert recipe(client, auth, cake["recipe_id"]) == before
    assert lines(recipe(client, auth, glaze["recipe_id"])["document"]) == ["25 g sugar", "1 egg"]

    open_one = refreshes(client, auth, glaze["recipe_id"])["regenerated"]
    fields = {item["field"]: item for item in open_one["preview"]["fields"]}
    assert fields["ingredients"]["status"] == "conflict"
    assert [fields["ingredients"][side] for side in ("previous", "incoming", "household")] == [
        ["20 g sugar", "1 egg"], ["30 g sugar", "1 egg"], ["25 g sugar", "1 egg"]]
    merged = merge(client, auth, open_one, {"ingredients": "household"})
    assert lines(merged["recipe"]["document"]) == ["25 g sugar", "1 egg"]


def test_import_review_correction_is_a_conflict(client, auth, monkeypatch):
    glaze = correct(client, auth, card(client, auth), "20 g sugar", "25 g sugar")
    glaze = approve(client, auth, glaze)
    newer_extractor(monkeypatch)
    regenerate(client, auth, glaze)
    proposal = refreshes(client, auth, glaze["recipe_id"])["regenerated"]

    refused = merge(client, auth, proposal, {}, status=422)

    assert refused["detail"]["fields"] == ["ingredients"]
    assert lines(recipe(client, auth, glaze["recipe_id"])["document"]) == ["25 g sugar", "1 egg"]


def test_preview_reports_previous_run_and_writes_nothing(app, client, auth):
    glaze = approve(client, auth, card(client, auth))
    tables = ("imports", "import_drafts", "import_runs", "import_stages", "operations", "observations")
    before = snapshot(app, *tables)

    view = preview(client, auth, glaze)

    run = rows(app, "SELECT id, version FROM import_runs WHERE import_id = :id", id=glaze["id"])[0]
    assert (view["previous_id"], view["previous_version"]) == (run["id"], {"extractor": run["version"]})
    assert view["current_version"] == {"extractor": run["version"]}
    assert view["previous_result"] == glaze["original_document"]
    assert len(view["input_digest"]) == 64
    assert view["base_revision"] == recipe(client, auth, glaze["recipe_id"])["revision_id"]
    assert view["blocked_reason"] is None
    assert snapshot(app, *tables) == before


def test_regenerate_replays_original_run(client, auth, monkeypatch):
    glaze = approve(client, auth, card(client, auth))
    newer_extractor(monkeypatch)
    view = preview(client, auth, glaze)
    first = regenerate(client, auth, glaze, view=view)

    assert regenerate(client, auth, glaze, view=view) == first
    changed = post(client, auth, f"/api/imports/{glaze['id']}/regenerate",
                   **{**submission(glaze, view), "preview_digest": "0" * 64})
    assert changed.status_code == 409

    assert client.request("DELETE", f"/api/imports/{first['proposal_import_id']}", headers=auth,
                          json={"operation_id": "drop"}).status_code == 200
    regenerate(client, auth, glaze, view=view, status=404)


@pytest.mark.parametrize("field, value", [("draft_id", "old"), ("preview_digest", "old")])
def test_stale_regeneration_is_refused(app, client, auth, monkeypatch, field, value):
    glaze = approve(client, auth, card(client, auth))
    newer_extractor(monkeypatch)
    body = {**submission(glaze, preview(client, auth, glaze)), field: value}
    before = snapshot(app, "imports", "operations")

    response = post(client, auth, f"/api/imports/{glaze['id']}/regenerate", **body)

    assert response.status_code == 409, response.text
    assert snapshot(app, "imports", "operations") == before


def test_removed_evidence_creates_no_run(app, client, auth):
    glaze = approve(client, auth, card(client, auth))
    view = preview(client, auth, glaze)
    assert client.request("DELETE", f"/api/imports/{glaze['id']}", headers=auth,
                          json={"operation_id": "drop"}).status_code == 200
    before = snapshot(app, "imports", "import_runs", "import_stages", "operations")

    preview(client, auth, glaze, status=404)
    regenerate(client, auth, glaze, view=view, status=404)

    assert snapshot(app, "imports", "import_runs", "import_stages", "operations") == before


def test_extraction_blocked_reasons(client, auth):
    draft = card(client, auth)
    assert "still open" in preview(client, auth, draft)["blocked_reason"]
    saved = approve(client, auth, draft)
    identity = saved["recipe_id"]
    current = recipe(client, auth, identity)
    assert post(client, auth, f"/api/recipes/{identity}/archive", operation_id="archive",
                base_revision=current["revision_id"]).status_code == 200
    assert "archived" in preview(client, auth, saved)["blocked_reason"]


def test_same_interpretation_creates_no_proposal(app, client, auth):
    glaze = approve(client, auth, card(client, auth))
    before = snapshot(app, "imports", "import_runs")

    result = regenerate(client, auth, glaze)

    assert result == {"import_id": glaze["id"], "task": "extraction", "outcome": "no_change", "run_id": None, "job_id": None,
                      "proposal_import_id": None}
    assert snapshot(app, "imports", "import_runs") == before


def test_ambiguous_card_creates_nothing(app, client, auth, monkeypatch):
    glaze = approve(client, auth, card(client, auth))
    current = imports.extract_cards

    def doubled(raw, media_type, origin=None, **options):
        document, evidence = current(raw, media_type, origin, **options)
        return document, {**evidence, "candidates": [*evidence["candidates"], evidence["candidates"][1]]}

    view = preview(client, auth, glaze)
    monkeypatch.setattr(imports, "extract_cards", doubled)
    before = snapshot(app, "imports", "operations")

    refused = regenerate(client, auth, glaze, view=view, status=409)

    assert "which card" in refused["detail"]["message"]
    assert snapshot(app, "imports", "operations") == before
    monkeypatch.setattr(imports, "extract_cards", current)
    assert regenerate(client, auth, glaze, view=view)["outcome"] == "no_change"


def test_second_regeneration_and_refresh_rules(client, auth, monkeypatch):
    glaze = approve(client, auth, card(client, auth))
    newer_extractor(monkeypatch)
    first = regenerate(client, auth, glaze, key="one")
    second = regenerate(client, auth, glaze, key="two")

    def state(identity):
        return client.get(f"/api/imports/{identity}", headers=auth).json()["state"]

    assert (state(first["proposal_import_id"]), state(second["proposal_import_id"])) == ("rejected", "review")
    open_one = refreshes(client, auth, glaze["recipe_id"])
    assert (open_one["proposal"], open_one["regenerated"]["import"]["id"]) == (None, second["proposal_import_id"])


def test_other_card_from_proposal_is_ordinary(client, auth, monkeypatch):
    glaze = approve(client, auth, card(client, auth))
    newer_extractor(monkeypatch)
    result = regenerate(client, auth, glaze)
    proposal = client.get(f"/api/imports/{result['proposal_import_id']}", headers=auth).json()

    other = post(client, auth, f"/api/imports/{proposal['id']}/candidate",
                 operation_id="other", draft_id=proposal["draft_id"], index=0).json()

    assert other["document"]["title"] == "Cake"
    assert not {"regeneration", "refresh_of"} & set(other["evidence"])


# --- Verification and notes ---------------------------------------------------

GLAZE_ANSWER = {"recipes": [{"title": 5, "ingredients": [8, 9], "steps": [11]}]}
CAKE_ANSWER = {"recipes": [{"title": 0, "ingredients": [2], "steps": [4]}]}
# The second card's headings and items, then everything between its neighbours.
GLAZE_CARD = [5, 7, 8, 9, 10, 11]
GLAZE_EXCERPT = [5, 6, 7, 8, 9, 10, 11, 12]


def sent(queue, number=-1):
    """The locators of one submission and the fields it asked for."""
    system, user = queue.submissions[number]["payload"]["messages"]
    return [span["id"] for span in json.loads(user["content"])], system["content"]


def check_post(client, auth, draft, after, key, status=200, **extra):
    response = post(client, auth, f"/api/imports/{draft['id']}/check", operation_id=key, job_id=after, **extra)
    assert response.status_code == status, response.text
    return response.json()


def answer(queue, clock, worker, content, **job):
    """Submit what is due, complete it, and apply the answer."""
    drain(worker, clock)
    queue.complete(content, **job)
    drain(worker, clock)


def checked(client, auth, queue, clock, worker, content=GLAZE_ANSWER):
    """The second card's review with its automatic page check answered."""
    draft = card(client, auth)
    for _ in range(2):
        drain(worker, clock)
    for number in range(len(queue.jobs)):
        queue.complete(content, number=number)
    for _ in range(2):
        drain(worker, clock)
    return draft


def test_card_scope_keeps_original_wording(client, auth, queue, clock, worker):
    draft = checked(client, auth, queue, clock, worker)
    before = len(queue.submissions)

    result = regenerate(client, auth, draft, stage="source-selection")
    assert (result["outcome"], result["proposal_import_id"]) == ("queued", None)
    answer(queue, clock, worker, GLAZE_ANSWER)

    locators, system = sent(queue)
    assert locators == GLAZE_CARD
    assert "Cake" not in json.dumps(queue.submissions[before]) and "flour" not in json.dumps(queue.submissions[before])
    stage = stage_of(client, auth, draft)
    assert (stage["job_id"], stage["card"], stage["state"]) == (result["job_id"], 1, "complete")
    [only] = stage["result"]["recipes"]
    assert [line["text"] for line in only["ingredients"]] == ["20 g sugar", "1 egg"]
    assert only["title"] == {"locator": 5, "text": "Glaze"}


def test_unresolved_decision_expands_once_to_card_excerpt(client, auth, queue, clock, worker):
    draft = checked(client, auth, queue, clock, worker)
    regenerate(client, auth, draft, stage="source-selection")
    answer(queue, clock, worker, {"recipes": [{"title": 5, "ingredients": [8, 9], "steps": []}]})
    before = len(queue.submissions)
    answer(queue, clock, worker, {"recipes": [{"steps": []}]})

    locators, system = sent(queue)
    assert locators == GLAZE_EXCERPT
    assert '"steps": [ids]' in system and '"ingredients"' not in system
    assert len(queue.submissions) == before + 1
    stage = stage_of(client, auth, draft)
    assert (stage["state"], stage["requested"]["context_level"]) == ("complete", 1)
    assert stage["decisions"]["steps"] == {"state": "unknown", "locators": []}
    assert stage["decisions"]["ingredients"] == {"state": "selected", "locators": [8, 9]}
    assert [line["locator"] for line in stage["result"]["recipes"][0]["ingredients"]] == [8, 9]


def test_oversized_excerpt_stays_unknown(monkeypatch, client, auth, queue, clock, worker):
    draft = checked(client, auth, queue, clock, worker)
    regenerate(client, auth, draft, stage="source-selection")
    drain(worker, clock)
    before = len(queue.submissions)
    # The card itself fits one request. Its excerpt, with the prose around it, does not.
    content = queue.submissions[-1]["payload"]["messages"][-1]["content"]
    monkeypatch.setattr(selection, "MAX_PROMPT_CHARS", len(content))
    queue.complete({"recipes": [{"title": 5, "ingredients": [8, 9], "steps": []}]})
    for _ in range(3):
        drain(worker, clock)

    assert len(queue.submissions) == before
    stage = stage_of(client, auth, draft)
    assert (stage["state"], stage["decisions"]["steps"]["state"]) == ("complete", "unknown")


def test_retry_only_invalid_b_decision(client, auth, queue, clock, worker):
    draft = checked(client, auth, queue, clock, worker)
    regenerate(client, auth, draft, stage="source-selection")
    bad = {"recipes": [{"title": 5, "ingredients": [8, 9], "steps": [99]}]}
    answer(queue, clock, worker, bad)
    answer(queue, clock, worker, {"recipes": [{"steps": [99]}]})
    failed = stage_of(client, auth, draft)
    assert (failed["state"], failed["problem"]) == ("failed", "invalid_result")
    assert failed["result"]["recipes"][0]["ingredients"] == [
        {"locator": 8, "text": "20 g sugar"}, {"locator": 9, "text": "1 egg"}]

    check_post(client, auth, draft, failed["job_id"], "retry")
    # A kept line named again invalidates only the retried field.
    answer(queue, clock, worker, {"recipes": [{"steps": [8]}]})
    again = stage_of(client, auth, draft)
    locators, system = sent(queue)
    assert locators == GLAZE_EXCERPT
    assert '"steps": [ids]' in system and '"ingredients"' not in system
    assert "referred to text that is not in the source" in system
    assert {f: s["state"] for f, s in again["decisions"].items()} == {
        "title": "selected", "ingredients": "selected", "steps": "invalid"}

    check_post(client, auth, draft, again["job_id"], "retry-2")
    answer(queue, clock, worker, {"recipes": [{"steps": [11]}]})
    done = stage_of(client, auth, draft)
    assert done["state"] == "complete"
    assert done["result"] == {"abstained": False, "recipes": [{
        "title": {"locator": 5, "text": "Glaze"},
        "ingredients": [{"locator": 8, "text": "20 g sugar"}, {"locator": 9, "text": "1 egg"}],
        "steps": [{"locator": 11, "text": "Whisk"}]}]}


def test_failed_page_check_retries_the_card_fields_it_missed(client, auth, queue, clock, worker):
    draft = card(client, auth)
    for _ in range(2):
        drain(worker, clock)
    mixed = {"recipes": [{"title": 5, "ingredients": [8, 9], "steps": [99]}]}
    queue.complete(mixed, number=-1)
    for _ in range(3):
        drain(worker, clock)
    queue.complete(mixed)
    for _ in range(2):
        drain(worker, clock)
    failed = stage_of(client, auth, draft)
    assert (failed["state"], failed["card"]) == ("failed", None)

    check_post(client, auth, draft, failed["job_id"], "retry")
    drain(worker, clock)

    locators, system = sent(queue)
    assert locators == GLAZE_EXCERPT
    assert '"steps": [ids]' in system and '"ingredients"' not in system


def test_card_comparison_ignores_other_cards(client, auth, queue, clock, worker):
    draft = checked(client, auth, queue, clock, worker)
    regenerate(client, auth, draft, stage="source-selection")
    answer(queue, clock, worker, {"recipes": [{"title": 5, "ingredients": [8], "steps": [11]}]})

    stage = stage_of(client, auth, draft)

    assert stage["comparison"]["ingredients"] == {"agreed": [8], "model_only": [], "baseline_only": [9]}
    assert stage["comparison"]["steps"] == {"agreed": [11], "model_only": [], "baseline_only": []}
    assert {item["locator"]: item["text"] for item in stage["comparison_spans"]} == {
        8: "20 g sugar", 9: "1 egg", 11: "Whisk"}


def test_notes_regeneration_keeps_core(client, auth, queue, clock, worker):
    draft = checked(client, auth, queue, clock, worker)
    check_post(client, auth, draft, None, "notes", task="supplemental-notes")
    answer(queue, clock, worker, {"notes": [6]})
    before = check(client, auth, draft)

    result = regenerate(client, auth, draft, stage="supplemental-notes")
    answer(queue, clock, worker, {"notes": [12]})

    after = check(client, auth, draft)
    assert sent(queue)[0] == GLAZE_EXCERPT
    assert after["notes"]["job_id"] == result["job_id"]
    assert after["notes"]["result"] == {"notes": [{"locator": 12, "text": "Keeps two days."}]}
    assert (after["check"], after["attempts"]) == (before["check"], before["attempts"])
    assert client.get(f"/api/imports/{draft['id']}", headers=auth).json()["document"] == draft["document"]


def test_only_changed_stage_inputs_become_stale(monkeypatch, client, auth, queue, clock, worker):
    draft = checked(client, auth, queue, clock, worker)
    check_post(client, auth, draft, None, "notes", task="supplemental-notes")
    answer(queue, clock, worker, {"notes": [6]})
    view = check(client, auth, draft)
    assert (view["check"]["input_changed"], view["notes"]["input_changed"]) == (False, False)

    monkeypatch.setitem(stages.TASKS[selection.NOTES_TASK], "versions",
                        {**selection.NOTES_VERSIONS, "prompt": "2"})

    view = check(client, auth, draft)
    assert (view["check"]["input_changed"], view["notes"]["input_changed"]) == (False, True)


def test_metadata_only_card_sends_nothing(app, client, auth, queue):
    page = (b'<script type="application/ld+json">{"@type": "Recipe", "name": "Syrup", '
            b'"recipeIngredient": ["1 cup sugar"], "recipeInstructions": ["Boil"]}</script><p>Elsewhere</p>')
    draft = capture(client, auth, body=page)
    before = snapshot(app, "import_stages")
    for stage in ("source-selection", "supplemental-notes"):
        view = preview(client, auth, draft, stage)
        assert view["blocked_reason"] == "This card has no visible text to check"
        regenerate(client, auth, draft, stage=stage, key=stage, view=view, status=409)
    assert snapshot(app, "import_stages") == before


def test_missing_excerpt_stays_unknown(client, auth, queue, clock, worker):
    # The one card of this page already holds every block, so there is no wider excerpt.
    draft = capture(client, auth)
    answer(queue, clock, worker, {"recipes": [{"title": 0, "ingredients": [2, 3], "steps": [5]}]})
    regenerate(client, auth, draft, stage="source-selection")
    answer(queue, clock, worker, {"recipes": [{"title": 0, "ingredients": [2, 3], "steps": []}]})
    submissions = len(queue.submissions)
    drain(worker, clock, ticks=3)

    stage = latest(client, auth, draft)

    assert (stage["state"], stage["decisions"]["steps"]["state"]) == ("complete", "unknown")
    assert len(queue.submissions) == submissions


def test_cancelled_attempt_ignores_late_reply(client, auth, queue, clock, worker):
    draft = checked(client, auth, queue, clock, worker)
    result = regenerate(client, auth, draft, stage="source-selection")
    drain(worker, clock)
    assert post(client, auth, f"/api/imports/{draft['id']}/check/cancel",
                job_id=result["job_id"]).status_code == 200
    queue.complete(GLAZE_ANSWER)
    for _ in range(3):
        drain(worker, clock)

    stage = stage_of(client, auth, draft)
    assert (stage["state"], stage["result"]) == ("cancelled", None)
    assert client.get(f"/api/imports/{draft['id']}", headers=auth).json()["document"] == draft["document"]


def test_late_result_keeps_corrected_draft(client, auth, queue, clock, worker):
    draft = card(client, auth)
    for _ in range(2):
        drain(worker, clock)
    edited = correct(client, auth, draft, "20 g sugar", "25 g sugar")
    queue.complete(GLAZE_ANSWER)
    drain(worker, clock)

    assert stage_of(client, auth, draft)["stale"] is True
    assert client.get(f"/api/imports/{draft['id']}", headers=auth).json()["document"] == edited["document"]


def test_late_result_after_restart_keeps_corrected_draft(tmp_path, queue, clock):
    path = tmp_path / "restart.sqlite"

    def boot():
        app = create_app(path, "fixture-code", inference=Provider(queue.url))
        return app, TestClient(app), Worker(app.state.engine, Provider(queue.url), clock=clock)

    app, client, worker = boot()
    auth = register(client)
    draft = card(client, auth)
    for _ in range(2):
        drain(worker, clock)
    edited = correct(client, auth, draft, "20 g sugar", "25 g sugar")
    app.state.engine.dispose()

    app, client, worker = boot()
    try:
        assert stage_of(client, auth, draft)["state"] == "submitted"
        queue.complete(GLAZE_ANSWER)
        for _ in range(2):  # The first card's request is still open and may be polled first.
            drain(worker, clock)
        stage = stage_of(client, auth, draft)
        assert (stage["state"], stage["stale"]) == ("complete", True)
        document = client.get(f"/api/imports/{draft['id']}", headers=auth).json()["document"]
        assert document == edited["document"]
        assert "25 g sugar" in lines(document)
    finally:
        app.state.engine.dispose()


def test_late_notes_keep_corrected_draft(client, auth, queue, clock, worker):
    draft = checked(client, auth, queue, clock, worker)
    check_post(client, auth, draft, None, "notes", task="supplemental-notes")
    drain(worker, clock)
    edited = correct(client, auth, draft, "20 g sugar", "25 g sugar")

    queue.complete({"notes": [6]})
    drain(worker, clock)

    notes = latest(client, auth, draft, "notes")
    assert (notes["state"], notes["stale"]) == ("complete", True)
    assert client.get(f"/api/imports/{draft['id']}", headers=auth).json()["document"] == edited["document"]


def test_regeneration_without_provider(tmp_path, monkeypatch):
    application = create_app(tmp_path / "plain.sqlite", "fixture-code")
    try:
        with TestClient(application) as client:
            auth = register(client)
            saved = approve(client, auth, card(client, auth))
            view = preview(client, auth, saved, "source-selection")
            assert view["blocked_reason"] == "Local AI is not configured."
            # Editing and approval of an open draft need no provider either.
            other = correct(client, auth, card(client, auth, key="open"), "20 g sugar", "22 g sugar")
            assert lines(approve(client, auth, other, key="approve-open")["document"])[0] == "22 g sugar"
            newer_extractor(monkeypatch)
            assert regenerate(client, auth, saved)["outcome"] == "proposed"
    finally:
        application.state.engine.dispose()


def test_queued_request_is_cancelled_after_checks_are_turned_off(tmp_path, app, client, auth, queue):
    draft = capture(client, auth)
    queued = latest(client, auth, draft)
    off = create_app(tmp_path / "platform.sqlite", "fixture-code",
                     inference=Provider(queue.url, verification="disabled"))
    try:
        with TestClient(off) as again:
            session = again.post("/api/login", json={"username": "alice", "password": "password123"})
            headers = {"Authorization": "Bearer " + session.json()["token"]}
            seen = check(again, headers, draft)
            assert (seen["verification"], seen["check"]["state"]) == ("disabled", "queued")

            cancelled = post(again, headers, f"/api/imports/{draft['id']}/check/cancel", job_id=queued["job_id"])

            assert cancelled.status_code == 200, cancelled.text
            assert cancelled.json()["check"]["state"] == "cancelled"
    finally:
        off.state.engine.dispose()


def test_check_explains_policy_skip(tmp_path, queue):
    application = create_app(tmp_path / "policy.sqlite", "fixture-code",
                             inference=Provider(queue.url, verification="uncertain"))
    try:
        with TestClient(application) as client:
            auth = register(client)
            view = check(client, auth, capture(client, auth, body=TWO_CARDS))
            assert (view["check"], view["skip_reason"]) == (None, "confident_draft")
    finally:
        application.state.engine.dispose()


# --- Limits -------------------------------------------------------------------

def failed_check(client, auth, queue, clock, worker, key="capture", **job):
    """A one-card review whose automatic check answered with nothing usable."""
    draft = capture(client, auth, key=key)
    answer(queue, clock, worker, "not json", **job)
    return draft


def latest(client, auth, draft, task="check"):
    return check(client, auth, draft)[task]


def retry(client, auth, queue, clock, worker, draft, key, **job):
    check_post(client, auth, draft, latest(client, auth, draft)["job_id"], key)
    answer(queue, clock, worker, "not json", **job)


def ran(*intervals):
    """The broker's attempt history. Only closed intervals are active time."""
    return [{"id": number, "attempt_number": number, "started_at": start, "ended_at": end}
            for number, (start, end) in enumerate(intervals, 1)]


def test_retry_and_regeneration_share_call_100(monkeypatch, client, auth, queue, clock, worker):
    saved_draft = checked(client, auth, queue, clock, worker)
    saved = approve(client, auth, saved_draft)
    newer_extractor(monkeypatch)
    proposal_id = regenerate(client, auth, saved)["proposal_import_id"]
    proposal = client.get(f"/api/imports/{proposal_id}", headers=auth).json()
    used = check(client, auth, saved)["guards"]["calls"]["used"]
    monkeypatch.setattr(stages, "MAX_CALLS", used + 2)

    check_post(client, auth, proposal, None, "on-proposal")
    answer(queue, clock, worker, "not json")
    answer(queue, clock, worker, "not json")

    assert check(client, auth, saved)["guards"]["calls"] == {"used": used + 2, "limit": used + 2}
    view = preview(client, auth, saved, "source-selection")
    assert f"{used + 2} queue calls" in view["blocked_reason"]
    assert client.request("DELETE", f"/api/imports/{proposal_id}", headers=auth,
                          json={"operation_id": "drop"}).status_code == 200
    assert check(client, auth, saved)["guards"]["calls"]["used"] == used + 2


def test_what_counts_as_a_call(app, client, auth, queue, clock, worker):
    draft = capture(client, auth)
    queue.submit_status = 503  # Acknowledges nothing: it may or may not hold the job.
    drain(worker, clock)
    assert check(client, auth, draft)["guards"]["calls"]["used"] == 1
    queue.submit_status = None
    uncertain = latest(client, auth, draft)
    check_post(client, auth, draft, uncertain["job_id"], "again")
    drain(worker, clock)
    view = check(client, auth, draft)
    assert (view["guards"]["calls"]["used"], view["guards"]["attempts"]["used"]) == (2, 1)
    drain(worker, clock, ticks=3)
    assert check(client, auth, draft)["guards"]["calls"]["used"] == 2


def test_unsent_request_costs_no_call(client, auth, clock, app):
    draft = capture(client, auth)
    unreachable = Worker(app.state.engine, Provider("http://127.0.0.1:9"), clock=clock)
    drain(unreachable, clock, ticks=2)
    assert latest(client, auth, draft)["state"] == "queued"
    assert check(client, auth, draft)["guards"]["calls"]["used"] == 0


def test_submission_cancelled_in_flight_costs_one(client, auth, queue, clock, worker):
    draft = capture(client, auth)
    stage = latest(client, auth, draft)
    queue.on_submit = lambda job: post(client, auth, f"/api/imports/{draft['id']}/check/cancel",
                                       job_id=stage["job_id"])
    queue.lose_acknowledgement = True
    drain(worker, clock)

    view = check(client, auth, draft)
    assert (view["check"]["state"], view["guards"]["calls"]["used"]) == ("cancelled", 1)


def test_call_limit_keeps_partial_result(monkeypatch, client, auth, queue, clock, worker):
    draft = checked(client, auth, queue, clock, worker)
    used = check(client, auth, draft)["guards"]["calls"]["used"]
    monkeypatch.setattr(stages, "MAX_CALLS", used + 1)
    regenerate(client, auth, draft, stage="source-selection")
    answer(queue, clock, worker, {"recipes": [{"title": 5, "ingredients": [8, 9], "steps": []}]})
    drain(worker, clock)

    view = check(client, auth, draft)
    assert (view["check"]["state"], view["check"]["problem"]) == ("needs_attention", "limit_reached")
    assert [line["locator"] for line in view["check"]["result"]["recipes"][0]["ingredients"]] == [8, 9]
    assert view["guards"]["exhausted"] == ["calls"]

    check_post(client, auth, draft, view["check"]["job_id"], "more", **{"continue": True})
    answer(queue, clock, worker, {"recipes": [{"steps": [11]}]})
    done = latest(client, auth, draft)
    assert (done["state"], done["attempt"]) == ("complete", view["check"]["attempt"])
    assert [line["locator"] for line in done["result"]["recipes"][0]["ingredients"]] == [8, 9]
    keys = [body["idempotency_key"] for body in queue.submissions]
    assert keys[-1].endswith(":1") and len(keys) == len(set(keys))


def test_premature_extension_grants_nothing(app, client, auth, queue, clock, worker):
    draft = failed_check(client, auth, queue, clock, worker)
    before = snapshot(app, "import_stages", "import_stage_grants", "observations")
    after = latest(client, auth, draft)["job_id"]

    for extra in ({}, {"budget": "calls"}, {"budget": "active_seconds"}):
        check_post(client, auth, draft, after, "early", status=409, **{"continue": True, **extra})

    assert snapshot(app, "import_stages", "import_stage_grants", "observations") == before


def test_extension_never_restores_retries(monkeypatch, app, client, auth, queue, clock, worker):
    draft = failed_check(client, auth, queue, clock, worker)
    for number in range(3):
        retry(client, auth, queue, clock, worker, draft, f"retry-{number}")
    after = latest(client, auth, draft)["job_id"]
    refused = check_post(client, auth, draft, after, "fourth", status=409)
    assert "attempts" in refused["detail"]["message"]

    monkeypatch.setattr(stages, "MAX_CALLS", 4)
    view = check_post(client, auth, draft, after, "extend", **{"continue": True})

    assert view["check"]["job_id"] == after
    assert view["guards"]["calls"] == {"used": 4, "limit": 8}
    assert view["guards"]["attempts"] == {"used": 4, "limit": 4}
    refused = check_post(client, auth, draft, after, "still", status=409)
    assert "cannot be extended" in refused["detail"]["message"]
    assert len(queue.submissions) == 4


def test_time_extension_permits_no_fourth_retry(client, auth, queue, clock, worker):
    draft = failed_check(client, auth, queue, clock, worker, attempt_history=ran((0, 3600)))
    check_post(client, auth, draft, latest(client, auth, draft)["job_id"], "time",
               budget="active_seconds", **{"continue": True})
    answer(queue, clock, worker, "not json", attempt_history=ran((0, 1)))
    for number in range(2):
        retry(client, auth, queue, clock, worker, draft, f"retry-{number}", attempt_history=ran((0, 1800)))
    after = latest(client, auth, draft)["job_id"]
    assert check(client, auth, draft)["guards"]["exhausted"] == ["active_seconds"]

    view = check_post(client, auth, draft, after, "more-time", budget="active_seconds", **{"continue": True})

    assert view["check"]["job_id"] == after
    check_post(client, auth, draft, after, "fourth", status=409)
    drain(worker, clock, ticks=3)
    assert len(queue.submissions) == 4


def test_retry_at_call_99_counts_as_100(monkeypatch, client, auth, queue, clock, worker):
    draft = failed_check(client, auth, queue, clock, worker)
    monkeypatch.setattr(stages, "MAX_CALLS", 2)

    retry(client, auth, queue, clock, worker, draft, "last")

    assert check(client, auth, draft)["guards"]["calls"] == {"used": 2, "limit": 2}
    refused = check_post(client, auth, draft, latest(client, auth, draft)["job_id"], "over", status=409)
    assert "queue calls" in refused["detail"]["message"]


@pytest.mark.parametrize("cancelled", [False, True])
def test_refused_submission_costs_one_call(client, auth, queue, clock, worker, cancelled):
    draft = capture(client, auth)
    stage = latest(client, auth, draft)
    if cancelled:
        queue.on_submit = lambda job: None
        queue.gate = Event()
        queue.submit_status = 400
        thread = Thread(target=drain, args=(worker, clock))
        thread.start()
        assert queue.entered.wait(5)
        response = post(client, auth, f"/api/imports/{draft['id']}/check/cancel", job_id=stage["job_id"])
        assert response.status_code == 200, response.text
        queue.gate.set()
        thread.join(10)
    else:
        queue.submit_status = 400
        drain(worker, clock)

    view = check(client, auth, draft)

    assert view["check"]["state"] == ("cancelled" if cancelled else "failed")
    assert (view["guards"]["calls"]["used"], view["guards"]["active_seconds"]) == (1, 0)


@pytest.mark.parametrize("ending", ["cancelled", "provider_failed"])
def test_retry_keeps_feedback_past_a_row_that_judged_nothing(client, auth, queue, clock, worker, ending):
    draft = failed_steps(client, auth, queue, clock, worker)
    queued = check_post(client, auth, draft, latest(client, auth, draft)["job_id"], "retry")["check"]
    if ending == "cancelled":
        response = post(client, auth, f"/api/imports/{draft['id']}/check/cancel", job_id=queued["job_id"])
        assert response.status_code == 200, response.text
    else:
        drain(worker, clock)
        queue.job().update(status="failed", error="boom")
        drain(worker, clock)

    check_post(client, auth, draft, queued["job_id"], "again")
    drain(worker, clock)

    assert "previous answer was rejected" in system_prompt(queue)


def test_notes_grant_replay_preserves_core_limits(monkeypatch, app, client, auth, queue, clock, worker):
    draft = checked(client, auth, queue, clock, worker)
    used = check(client, auth, draft)["guards"]["calls"]["used"]
    monkeypatch.setattr(stages, "MAX_CALLS", used)
    check_post(client, auth, draft, None, "notes", status=409, task="supplemental-notes")
    core = check(client, auth, draft)

    for _ in range(2):
        view = check_post(client, auth, draft, None, "more", task="supplemental-notes", **{"continue": True})

    assert view["notes_guards"]["calls"] == {"used": used, "limit": used * 2}
    assert view["guards"] == core["guards"]
    assert rows(app, "SELECT task, budget FROM import_stage_grants") == [
        {"task": "supplemental-notes", "budget": "calls"}]
    assert rows(app, "SELECT COUNT(*) AS n FROM import_stages WHERE task = 'supplemental-notes'") == [{"n": 1}]
    refused = check_post(client, auth, draft, core["check"]["job_id"], "core", status=409)
    assert f"{used} queue calls" in refused["detail"]["message"]
    changed = check_post(client, auth, draft, None, "more", status=409, task="supplemental-notes",
                         budget="calls", **{"continue": True})
    assert "different input" in changed["detail"]["message"]


def test_active_time_sums_attempts_once(client, auth, queue, clock, worker):
    # Five active minutes, ten preempted and two more active.
    draft = failed_check(client, auth, queue, clock, worker, attempt_history=ran((0, 300), (900, 1020)))
    assert check(client, auth, draft)["guards"]["active_seconds"] == 420.0


def test_a_job_seen_by_two_rows_counts_once(app, client, auth, queue, clock, worker):
    draft = failed_check(client, auth, queue, clock, worker, attempt_history=ran((0, 100)))
    retry(client, auth, queue, clock, worker, draft, "retry", attempt_history=ran((0, 100), (200, 250)))
    assert check(client, auth, draft)["guards"]["active_seconds"] == 250.0
    with app.state.engine.begin() as connection:
        connection.exec_driver_sql("UPDATE import_stages SET external_id = 'job-1'")
    assert check(client, auth, draft)["guards"]["active_seconds"] == 150.0


@pytest.mark.parametrize("job", [
    {"started_at": 0, "finished_at": 100},
    {"attempt_history": []},
    {"attempt_history": ran((100, 0))},
    {"attempt_history": ran((0, float("1e999")))},
])
def test_unknown_active_time_keeps_caps(monkeypatch, client, auth, queue, clock, worker, job):
    monkeypatch.setattr(stages, "MAX_CALLS", 2)
    draft = failed_check(client, auth, queue, clock, worker, **job)
    assert check(client, auth, draft)["guards"]["active_seconds"] is None
    retry(client, auth, queue, clock, worker, draft, "retry")
    refused = check_post(client, auth, draft, latest(client, auth, draft)["job_id"], "more", status=409)
    assert "queue calls" in refused["detail"]["message"]


def test_unknown_active_time_keeps_the_retry_cap(client, auth, queue, clock, worker):
    draft = failed_check(client, auth, queue, clock, worker)
    for number in range(3):
        retry(client, auth, queue, clock, worker, draft, f"retry-{number}")
    refused = check_post(client, auth, draft, latest(client, auth, draft)["job_id"], "more", status=409)
    assert "attempts" in refused["detail"]["message"]


def test_missing_end_is_unknown_and_the_measured_part_still_stops(client, auth, queue, clock, worker):
    history = [*ran((0, 3600)), {"id": 2, "attempt_number": 2, "started_at": 4000, "ended_at": None}]
    draft = failed_check(client, auth, queue, clock, worker, attempt_history=history)
    guards = check(client, auth, draft)["guards"]
    assert (guards["active_seconds"], guards["measured_seconds"]) == (None, 3600.0)
    refused = check_post(client, auth, draft, latest(client, auth, draft)["job_id"], "more", status=409)
    assert "60 minutes" in refused["detail"]["message"]


def test_extension_reopens_only_named_budget(client, auth, queue, clock, worker):
    draft = failed_check(client, auth, queue, clock, worker, attempt_history=ran((0, 3600)))
    after = latest(client, auth, draft)["job_id"]
    check_post(client, auth, draft, after, "stopped", status=409)

    view = check_post(client, auth, draft, after, "more", budget="active_seconds", **{"continue": True})

    assert view["check"]["state"] == "queued"
    assert view["guards"]["active_limit_seconds"] == 7200
    assert view["guards"]["calls"] == {"used": 1, "limit": 100}
    assert view["notes_guards"]["active_limit_seconds"] == 3600


def test_call_extension_keeps_active_time(monkeypatch, client, auth, queue, clock, worker):
    draft = failed_check(client, auth, queue, clock, worker, attempt_history=ran((0, 90)))
    monkeypatch.setattr(stages, "MAX_CALLS", 1)
    view = check_post(client, auth, draft, None, "more", task="supplemental-notes", budget="calls",
                      **{"continue": True})
    assert (view["notes_guards"]["calls"]["limit"], view["notes_guards"]["active_seconds"]) == (2, 90.0)


def test_extension_budget_choice(monkeypatch, app, client, auth, queue, clock, worker):
    draft = failed_check(client, auth, queue, clock, worker, attempt_history=ran((0, 3600)))
    monkeypatch.setattr(stages, "MAX_CALLS", 1)
    after = latest(client, auth, draft)["job_id"]
    both = check_post(client, auth, draft, after, "which", status=409, **{"continue": True})
    assert "queue calls" in both["detail"]["message"] and "active inference" in both["detail"]["message"]

    view = check_post(client, auth, draft, after, "calls", budget="calls", **{"continue": True})

    assert view["check"]["job_id"] == after and view["guards"]["exhausted"] == ["active_seconds"]
    assert rows(app, "SELECT budget, allowance FROM import_stage_grants") == [{"budget": "calls", "allowance": 2.0}]
    check_post(client, auth, draft, after, "calls", budget="calls", **{"continue": True})
    assert len(queue.submissions) == 1
    # Only one budget is now used up, so none has to be named.
    last = check_post(client, auth, draft, after, "time", **{"continue": True})
    assert last["check"]["state"] == "queued" and last["guards"]["exhausted"] == []


def test_complete_result_starts_new_lineage(client, auth, queue, clock, worker):
    draft = checked(client, auth, queue, clock, worker)
    for number in range(2):
        regenerate(client, auth, draft, stage="source-selection", key=f"regenerate-{number}")
        answer(queue, clock, worker, GLAZE_ANSWER)
    view = check(client, auth, draft)
    assert (view["check"]["attempt"], view["guards"]["attempts"]["used"]) == (3, 1)
    assert len({body["idempotency_key"] for body in queue.submissions}) == len(queue.submissions)

    regenerate(client, auth, draft, stage="source-selection", key="failing")
    answer(queue, clock, worker, BAD_STEPS)
    answer(queue, clock, worker, BAD_STEPS)
    for number in range(3):
        retry(client, auth, queue, clock, worker, draft, f"retry-{number}")
    assert check(client, auth, draft)["guards"]["attempts"] == {"used": 4, "limit": 4}
    check_post(client, auth, draft, latest(client, auth, draft)["job_id"], "fifth", status=409)


def test_restart_and_restore_keep_limits(tmp_path, app, client, auth, queue, clock, worker, monkeypatch):
    other = checked(client, auth, queue, clock, worker)
    saved = approve(client, auth, other)
    draft = failed_check(client, auth, queue, clock, worker, key="limited", attempt_history=ran((0, 3600)))
    check_post(client, auth, draft, latest(client, auth, draft)["job_id"], "more", **{"continue": True})
    drain(worker, clock)
    newer_extractor(monkeypatch)
    proposal = regenerate(client, auth, saved)["proposal_import_id"]
    # A card-scoped regeneration that the queue has accepted and not yet answered.
    regenerate(client, auth, saved, stage="source-selection", key="rerun")
    drain(worker, clock)
    submitted = latest(client, auth, saved)
    assert (submitted["state"], submitted["card"]) == ("submitted", 1)
    before = check(client, auth, draft)
    tables = ("imports", "import_runs", "import_stages", "import_stage_grants", "operations")
    stored = snapshot(app, *tables)

    path = tmp_path / "platform.sqlite"
    restored = tmp_path / "restored.sqlite"
    restore_backup(path, restored)
    for database in (path, restored):
        application = create_app(database, "fixture-code", inference=Provider(queue.url))
        try:
            with TestClient(application) as again:
                session = again.post("/api/login", json={"username": "alice", "password": "password123"})
                headers = {"Authorization": "Bearer " + session.json()["token"]}
                assert snapshot(application, *tables) == stored
                assert check(again, headers, draft)["guards"] == before["guards"]
                assert again.get(f"/api/imports/{proposal}", headers=headers).status_code == 200
                # The extension replays without a second grant.
                check_post(again, headers, draft, before["attempts"][-1]["job_id"], "more", **{"continue": True})
                assert len(rows(application, "SELECT id FROM import_stage_grants")) == 1
                resumed = Worker(application.state.engine, Provider(queue.url), clock=clock)
                sent = [body["task"] for body in queue.submissions].count("source-selection")
                for number, job in enumerate(list(queue.jobs.values())):
                    if job["status"] == "queued":
                        queue.complete(GLAZE_ANSWER, number=number, attempt_history=ran((0, 5)))
                drain(resumed, clock, ticks=4)
                done = latest(again, headers, saved)
                assert (done["state"], done["external_id"]) == ("complete", submitted["external_id"])
                assert [body["task"] for body in queue.submissions].count("source-selection") == sent
        finally:
            application.state.engine.dispose()


# --- Sources that moved, and shared rules -------------------------------------

def test_older_regeneration_cannot_merge_after_a_newer_refresh(tmp_path, monkeypatch):
    remote = Remote()
    remote.body = page(minutes="30 minutes")
    monkeypatch.setattr(import_routes, "fetch_public", remote.fetch)
    application = create_app(tmp_path / "url.sqlite", "fixture-code")
    try:
        with TestClient(application) as client:
            auth = register(client)
            draft = post(client, auth, "/api/imports/url", operation_id="url", url=URL).json()
            saved = approve(client, auth, draft)
            newer_extractor(monkeypatch, old=draft["document"]["ingredients"][0]["text"], new="other flour")
            first = regenerate(client, auth, saved)["proposal_import_id"]
            remote.body = page(minutes="40 minutes")
            refreshed = post(client, auth, f"/api/recipes/{saved['recipe_id']}/refresh", operation_id="r").json()
            both = refreshes(client, auth, saved["recipe_id"])
            assert (both["proposal"]["import"]["id"], both["regenerated"]["import"]["id"]) == (
                refreshed["import"]["id"], first)

            # A second regeneration leaves the open refresh alone.
            second = regenerate(client, auth, saved, key="again")["proposal_import_id"]
            both = refreshes(client, auth, saved["recipe_id"])
            assert (both["proposal"]["import"]["id"], both["regenerated"]["import"]["id"]) == (
                refreshed["import"]["id"], second)

            merge(client, auth, both["proposal"], {}, key="take-refresh")
            current = recipe(client, auth, saved["recipe_id"])
            stale = refreshes(client, auth, saved["recipe_id"])["regenerated"]
            assert "newer source" in stale["blocked_reason"]
            refused = merge(client, auth, stale, {"ingredients": "household"}, key="old", status=409)
            assert "newer source" in refused["detail"]["message"]
            assert recipe(client, auth, saved["recipe_id"]) == current
            assert current["source_import_id"] == refreshed["import"]["id"]
            assert "newer source" in preview(client, auth, saved)["blocked_reason"]
    finally:
        application.state.engine.dispose()


def test_removed_recipe_and_deleted_original(app, client, auth, monkeypatch):
    glaze = approve(client, auth, card(client, auth))
    newer_extractor(monkeypatch)
    result = regenerate(client, auth, glaze)
    proposal = refreshes(client, auth, glaze["recipe_id"])["regenerated"]

    assert client.request("DELETE", f"/api/imports/{glaze['id']}", headers=auth,
                          json={"operation_id": "drop"}).status_code == 200

    assert client.get(f"/api/imports/{result['proposal_import_id']}/source", headers=auth).content == TWO_CARDS
    orphaned = refreshes(client, auth, glaze["recipe_id"])["regenerated"]
    assert "removed" in orphaned["blocked_reason"]
    merge(client, auth, proposal, {"ingredients": "incoming"}, status=409)


def purge(client, auth, recipe_id):
    current = recipe(client, auth, recipe_id)
    archived = post(client, auth, f"/api/recipes/{recipe_id}/archive", operation_id="archive",
                    base_revision=current["revision_id"])
    assert archived.status_code == 200, archived.text
    review = purge_preview(client, f"/api/recipes/{recipe_id}", headers=auth)
    removed = post(client, auth, f"/api/recipes/{recipe_id}/purge", operation_id="purge",
                   base_revision=recipe(client, auth, recipe_id)["revision_id"], preview_digest=review["preview_digest"])
    assert removed.status_code == 200, removed.text


def test_purged_recipe_blocks_its_regeneration(client, auth, monkeypatch):
    glaze = approve(client, auth, card(client, auth))
    newer_extractor(monkeypatch)
    regenerate(client, auth, glaze)
    proposal = refreshes(client, auth, glaze["recipe_id"])["regenerated"]

    purge(client, auth, glaze["recipe_id"])

    merge(client, auth, proposal, {"ingredients": "incoming"}, status=404)
    original = client.get(f"/api/imports/{glaze['id']}", headers=auth).json()
    assert preview(client, auth, original)["blocked_reason"] == "The recipe was removed."


def test_merge_and_proposal_deletion_keep_the_first_evidence(client, auth, monkeypatch):
    glaze = approve(client, auth, card(client, auth))
    newer_extractor(monkeypatch)
    view = preview(client, auth, glaze)
    first = regenerate(client, auth, glaze, view=view)
    merge(client, auth, refreshes(client, auth, glaze["recipe_id"])["regenerated"], {})

    # The recipe moved on, and the same request still returns its first result.
    assert regenerate(client, auth, glaze, view=view) == first
    deleted = client.request("DELETE", f"/api/imports/{first['proposal_import_id']}", headers=auth,
                             json={"operation_id": "drop-proposal"})

    assert deleted.status_code == 200, deleted.text
    assert client.get(f"/api/imports/{glaze['id']}/source", headers=auth).content == TWO_CARDS
    original = client.get(f"/api/imports/{glaze['id']}", headers=auth).json()["original_document"]
    assert lines(original)[0] == "20 g sugar"


def test_regeneration_keeps_recipe_and_evidence(app, client, auth, monkeypatch):
    glaze = approve(client, auth, card(client, auth))
    newer_extractor(monkeypatch)
    before = snapshot(app, "recipes", "revisions", "source_blobs")
    first_run = rows(app, "SELECT * FROM import_runs WHERE import_id = :id", id=glaze["id"])

    result = regenerate(client, auth, glaze)
    proposal = client.get(f"/api/imports/{result['proposal_import_id']}", headers=auth).json()
    assert post(client, auth, f"/api/imports/{proposal['id']}/reject", operation_id="cancel",
                draft_id=proposal["draft_id"]).status_code == 200

    assert snapshot(app, "recipes", "revisions", "source_blobs") == before
    assert client.request("DELETE", f"/api/imports/{proposal['id']}", headers=auth,
                          json={"operation_id": "drop"}).status_code == 200
    assert client.get(f"/api/imports/{glaze['id']}/source", headers=auth).content == TWO_CARDS
    assert rows(app, "SELECT * FROM import_runs WHERE import_id = :id", id=glaze["id"]) == first_run


def test_result_names_frozen_inputs(client, auth, queue, clock, worker):
    draft = checked(client, auth, queue, clock, worker)
    view = preview(client, auth, draft, "source-selection")
    regenerate(client, auth, draft, stage="source-selection", view=view)
    answer(queue, clock, worker, GLAZE_ANSWER)

    stage = stage_of(client, auth, draft)

    assert (stage["input_digest"], stage["task_digest"]) == (draft["source"]["digest"], view["input_digest"])
    assert (stage["card"], stage["attempt"]) == (1, 2)
    assert stage["versions"] == view["current_version"]


def test_regeneration_requires_household(app, client, auth, queue, clock, worker, monkeypatch):
    glaze = approve(client, auth, checked(client, auth, queue, clock, worker))
    newer_extractor(monkeypatch)
    view = preview(client, auth, glaze)
    bob = register(client, name="bob")
    before = snapshot(app, "imports", "import_stages", "operations", "observations")
    base = f"/api/imports/{glaze['id']}"
    body = submission(glaze, view)

    for who, status in (({}, 401), (bob, 404)):
        responses = [
            post(client, who, base + "/regenerate/preview", draft_id=glaze["draft_id"], task="extraction"),
            post(client, who, base + "/regenerate", **body),
            post(client, who, base + "/check", operation_id="x", job_id=view["previous_id"]),
        ]
        assert [r.status_code for r in responses] == [status] * 3
        assert not any("sugar" in r.text or "Glaze" in r.text for r in responses)
    assert snapshot(app, "imports", "import_stages", "operations", "observations") == before


@pytest.mark.parametrize("url, body", [
    ("/regenerate/preview", {"draft_id": "r"}),
    ("/regenerate/preview", {"draft_id": "r", "task": "cards"}),
    ("/regenerate/preview", {"draft_id": "r", "task": "extraction", "force": True}),
    ("/regenerate", {"draft_id": "r", "task": "extraction", "operation_id": "k"}),
    ("/regenerate", {"draft_id": "r", "task": "extraction", "operation_id": "internal:k",
                     "preview_digest": "d"}),
    ("/check", {"operation_id": "k", "job_id": None, "budget": "attempts", "continue": True}),
    ("/check", {"operation_id": "internal:k", "job_id": None}),
])
def test_invalid_requests_write_nothing(app, client, auth, url, body):
    draft = capture(client, auth)
    before = snapshot(app, "imports", "import_stages", "operations", "observations")

    response = post(client, auth, f"/api/imports/{draft['id']}{url}", **body)

    assert response.status_code == 422, response.text
    assert snapshot(app, "imports", "import_stages", "operations", "observations") == before


def events(app, key):
    """Recorded observations of one kind, with whether a person asked for it."""
    return [json.loads(row["envelope"])["choice"]
            for row in rows(app, "SELECT envelope FROM observations WHERE event_key = :key ORDER BY rowid", key=key)]


def deliberate(app):
    return [row["event_key"] for row in rows(app, "SELECT event_key, envelope FROM observations ORDER BY rowid")
            if json.loads(row["envelope"])["choice"] == "deliberate"]


def test_observations_recorded_once(monkeypatch, app, client, auth, queue, clock, worker):
    glaze = approve(client, auth, checked(client, auth, queue, clock, worker))
    newer_extractor(monkeypatch)
    before = len(deliberate(app))
    view = preview(client, auth, glaze)
    for _ in range(2):
        regenerate(client, auth, glaze, view=view)
    queued = preview(client, auth, glaze, "source-selection")
    for _ in range(2):
        regenerate(client, auth, glaze, stage="source-selection", key="queued", view=queued)
    # A first pass that resolves nothing widens and is polled without a person asking.
    answer(queue, clock, worker, {"recipes": []})
    answer(queue, clock, worker, {"recipes": []})
    monkeypatch.setattr(stages, "MAX_CALLS", 1)
    after = stage_of(client, auth, glaze)["job_id"]
    for _ in range(2):
        check_post(client, auth, glaze, after, "extend", budget="calls", **{"continue": True})

    assert deliberate(app)[before:] == ["import.regenerated", "inference.requested", "inference.extended"]
    assert "automatic" in events(app, "inference.requested")


def test_two_devices_commit_once(monkeypatch, app, client, auth, queue, clock, worker):
    glaze = approve(client, auth, checked(client, auth, queue, clock, worker))
    newer_extractor(monkeypatch)
    view = preview(client, auth, glaze)
    runs = race_writes(app.state.engine, *[lambda: regenerate(client, auth, glaze, view=view)] * 2)
    assert runs[0] == runs[1]
    assert rows(app, "SELECT COUNT(*) AS n FROM imports WHERE state = 'review' AND recipe_id IS NULL "
                     "AND id = :id", id=runs[0]["proposal_import_id"]) == [{"n": 1}]

    monkeypatch.setattr(stages, "MAX_CALLS", 1)
    after = stage_of(client, auth, glaze)["job_id"]
    race_writes(app.state.engine, *[lambda: check_post(
        client, auth, glaze, after, "extend", budget="calls", **{"continue": True})] * 2)
    assert rows(app, "SELECT COUNT(*) AS n FROM import_stage_grants") == [{"n": 1}]
    assert rows(app, "SELECT COUNT(*) AS n FROM import_stages WHERE request_key = 'extend'") == [{"n": 1}]


def test_failed_write_rolls_back(monkeypatch, app, client, auth, queue, clock, worker):
    glaze = approve(client, auth, checked(client, auth, queue, clock, worker))
    newer_extractor(monkeypatch)
    view = preview(client, auth, glaze)
    tables = ("imports", "import_drafts", "import_runs", "import_stages", "import_stage_grants", "operations",
              "observations")
    before = snapshot(app, *tables)
    with fail_after_write(app.state.engine), pytest.raises(IntegrityError):
        regenerate(client, auth, glaze, view=view)
    assert snapshot(app, *tables) == before

    monkeypatch.setattr(stages, "MAX_CALLS", 1)
    after = stage_of(client, auth, glaze)["job_id"]
    with app.state.engine.begin() as connection:
        connection.exec_driver_sql("""CREATE TRIGGER fixture_failure AFTER INSERT ON observations
            WHEN NEW.event_key = 'inference.requested' BEGIN SELECT RAISE(ABORT, 'fixture failure'); END""")
    with pytest.raises(IntegrityError):
        check_post(client, auth, glaze, after, "extend", budget="calls", **{"continue": True})
    assert snapshot(app, *tables) == before


def test_selection_replay_covers_single_decision():
    corpus = json.loads((Path(__file__).parent / "fixtures" / "selection_p07b.json").read_text(encoding="utf-8"))

    first, second = replay(corpus), replay(corpus)

    assert first == second
    assert (first["as_expected"], first["total"]) == (4, 4)
    assert [case["outcome"] for case in first["cases"]] == ["selected", "rejected", "abstained", "rejected"]


# --- Found by the attack review -----------------------------------------------

TWO_SAUCES = (
    b"<h2>Sauce</h2><h3>Ingredients</h3><ul><li>2 tomatoes</li><li>1 onion</li><li>salt</li></ul>"
    b"<h3>Steps</h3><ol><li>Simmer</li></ol>"
    b"<h2>Sauce</h2><h3>Ingredients</h3><ul><li>100 g chocolate</li><li>cream</li></ul>"
    b"<h3>Steps</h3><ol><li>Melt</li></ol>")
BAD_STEPS = {"recipes": [{"title": 5, "ingredients": [8, 9], "steps": [99]}]}


def test_card_match_follows_wording_before_title(monkeypatch, client, auth, queue):
    saved = approve(client, auth, card(client, auth, 0, body=TWO_SAUCES))
    current = imports.extract_cards

    def newer(raw, media_type, origin=None, **options):
        document, evidence = current(raw, media_type, origin, **options)
        first = evidence["candidates"][0]
        first["title"] = first["document"]["title"] = "Tomato sauce"
        return document, evidence

    monkeypatch.setattr(imports, "extract_cards", newer)

    result = regenerate(client, auth, saved)

    proposal = client.get(f"/api/imports/{result['proposal_import_id']}", headers=auth).json()
    assert lines(proposal["document"]) == ["2 tomatoes", "1 onion", "salt"]


def failed_steps(client, auth, queue, clock, worker):
    """A card regeneration whose title and ingredients are validated and whose steps stay invalid."""
    draft = checked(client, auth, queue, clock, worker)
    regenerate(client, auth, draft, stage="source-selection")
    answer(queue, clock, worker, BAD_STEPS)
    answer(queue, clock, worker, {"recipes": [{"steps": [99]}]})
    return draft


def test_unreadable_retry_keeps_the_validated_siblings(client, auth, queue, clock, worker):
    draft = failed_steps(client, auth, queue, clock, worker)
    check_post(client, auth, draft, latest(client, auth, draft)["job_id"], "retry")
    drain(worker, clock)
    queue.job().update(status="completed", result={"choices": [{"message": {"content": None}}]})
    drain(worker, clock)

    check_post(client, auth, draft, latest(client, auth, draft)["job_id"], "again")
    answer(queue, clock, worker, {"recipes": [{"steps": [11]}]})

    done = latest(client, auth, draft)
    recipe = done["result"]["recipes"][0]
    assert (done["state"], recipe["title"]["locator"]) == ("complete", 5)
    assert [line["locator"] for line in recipe["ingredients"]] == [8, 9]


def test_extension_after_a_card_check_stays_in_the_card(monkeypatch, client, auth, queue, clock, worker):
    draft = checked(client, auth, queue, clock, worker)
    regenerate(client, auth, draft, stage="source-selection")
    answer(queue, clock, worker, GLAZE_ANSWER)
    done = latest(client, auth, draft)
    first_request = sent(queue)[0]
    monkeypatch.setattr(stages, "MAX_CALLS", check(client, auth, draft)["guards"]["calls"]["used"])

    check_post(client, auth, draft, done["job_id"], "extend", **{"continue": True})
    drain(worker, clock)

    assert sent(queue)[0] == first_request
    assert latest(client, auth, draft)["card"] == 1


def system_prompt(queue):
    return queue.submissions[-1]["payload"]["messages"][0]["content"]


def test_resent_retry_keeps_its_request(client, auth, queue, clock, worker):
    draft = failed_steps(client, auth, queue, clock, worker)
    check_post(client, auth, draft, latest(client, auth, draft)["job_id"], "retry")
    queue.lose_acknowledgement = True
    drain(worker, clock)
    queue.lose_acknowledgement = False
    first = queue.submissions[-1]

    check_post(client, auth, draft, latest(client, auth, draft)["job_id"], "resend")
    drain(worker, clock)

    # The broker refuses one key with other content.
    second = queue.submissions[-1]
    assert (second["idempotency_key"], second["payload"]) == (first["idempotency_key"], first["payload"])


def test_resumed_retry_keeps_its_feedback(monkeypatch, client, auth, queue, clock, worker):
    draft = failed_steps(client, auth, queue, clock, worker)
    used = check(client, auth, draft)["guards"]["calls"]["used"]
    check_post(client, auth, draft, latest(client, auth, draft)["job_id"], "retry")
    monkeypatch.setattr(stages, "MAX_CALLS", used)
    drain(worker, clock)
    stopped = latest(client, auth, draft)
    assert stopped["problem"] == "limit_reached"

    check_post(client, auth, draft, stopped["job_id"], "extend", **{"continue": True})
    drain(worker, clock)

    assert "previous answer was rejected" in system_prompt(queue)


def test_regeneration_carries_no_earlier_feedback(client, auth, queue, clock, worker):
    draft = failed_steps(client, auth, queue, clock, worker)

    regenerate(client, auth, draft, stage="source-selection", key="fresh")
    drain(worker, clock)

    assert system_prompt(queue) == selection.SYSTEM
