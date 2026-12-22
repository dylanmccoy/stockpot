"""P07B: regenerate one import stage from retained evidence.

Each test drives the public HTTP API and the worker against the loopback fake queue.
Nothing may be fetched: any attempt to reach a public URL fails the test.
"""

import json

import pytest

from platform_app import imports, import_routes, public_url
from tests.test_platform_p20 import (  # noqa: F401 - fixtures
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


def post(client, auth, url, **body):
    return client.post(url, headers=auth, json=body)


def card(client, auth, index=1, body=TWO_CARDS, key="capture"):
    """Capture a page and open the card at `index` as its own review."""
    draft = capture(client, auth, key=key, body=body)
    if index == 0:
        return draft
    response = post(client, auth, f"/api/imports/{draft['id']}/candidate",
                    operation_id=f"{key}-card", revision=draft["revision"], index=index)
    assert response.status_code == 200, response.text
    return response.json()


def correct(client, auth, draft, old, new):
    document = json.loads(json.dumps(draft["document"]))
    for line in document["ingredients"]:
        if line["text"] == old:
            line["text"], line["interpretation"] = new, None
    response = client.put(f"/api/imports/{draft['id']}", headers=auth, json={
        "operation_id": "correct", "revision": draft["revision"], "document": document})
    assert response.status_code == 200, response.text
    return response.json()


def approve(client, auth, draft, key="approve"):
    response = post(client, auth, f"/api/imports/{draft['id']}/approve",
                    operation_id=key, revision=draft["revision"], reviewed_conflicts=True)
    assert response.status_code == 200, response.text
    return response.json()


def recipe(client, auth, recipe_id):
    return client.get(f"/api/recipes/{recipe_id}", headers=auth).json()


def preview(client, auth, draft, stage="extraction", status=200):
    response = post(client, auth, f"/api/imports/{draft['id']}/regenerate/preview",
                    revision=draft["revision"], stage=stage)
    assert response.status_code == status, response.text
    return response.json()


def submission(draft, view, stage="extraction", key="regenerate"):
    return {"operation_id": key, "revision": draft["revision"], "stage": stage,
            **{name: view[name] for name in ("input_digest", "previous_id", "base_revision")}}


def regenerate(client, auth, draft, stage="extraction", key="regenerate", status=200, view=None):
    view = view or preview(client, auth, draft, stage)
    response = post(client, auth, f"/api/imports/{draft['id']}/regenerate",
                    **submission(draft, view, stage, key))
    assert response.status_code == status, response.text
    return response.json()


def newer_extractor(monkeypatch, old="20 g sugar", new="30 g sugar"):
    """A later code version that reads one retained line differently."""
    current = imports.extract_cards

    def extract(raw, media_type, origin=None):
        document, evidence = current(raw, media_type, origin)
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
    return response.json()


def merge(client, auth, proposal, choices, key="merge", status=200):
    response = post(client, auth, f"/api/imports/{proposal['import']['id']}/merge",
                    operation_id=key, revision=proposal["import"]["revision"],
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
    count = len(client.get("/api/imports", headers=auth).json())
    view = preview(client, auth, glaze)
    assert view["selected"] == {"index": 1, "title": "Glaze"}
    result = regenerate(client, auth, glaze, view=view)

    assert (result["outcome"], result["stage"]) == ("proposed", "extraction")
    listed = client.get("/api/imports", headers=auth).json()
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
                   **{**submission(glaze, view), "input_digest": "0" * 64})
    assert changed.status_code == 409

    assert client.delete(f"/api/imports/{first['proposal_import_id']}",
                         headers={**auth, "X-Operation-Key": "drop"}).status_code == 200
    regenerate(client, auth, glaze, view=view, status=404)


@pytest.mark.parametrize("field, value", [("revision", "old"), ("input_digest", "old"), ("previous_id", "old"),
                                          ("base_revision", None)])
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
    assert client.delete(f"/api/imports/{glaze['id']}",
                         headers={**auth, "X-Operation-Key": "drop"}).status_code == 200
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

    assert result == {"import_id": glaze["id"], "stage": "extraction", "outcome": "no_change", "run_id": None,
                      "proposal_import_id": None}
    assert snapshot(app, "imports", "import_runs") == before


def test_ambiguous_card_creates_nothing(app, client, auth, monkeypatch):
    glaze = approve(client, auth, card(client, auth))
    current = imports.extract_cards

    def doubled(raw, media_type, origin=None):
        document, evidence = current(raw, media_type, origin)
        return document, {**evidence, "candidates": [*evidence["candidates"], evidence["candidates"][1]]}

    view = preview(client, auth, glaze)
    monkeypatch.setattr(imports, "extract_cards", doubled)
    before = snapshot(app, "imports", "operations")

    refused = regenerate(client, auth, glaze, view=view, status=409)

    assert "which card" in refused["detail"]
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
                 operation_id="other", revision=proposal["revision"], index=0).json()

    assert other["document"]["title"] == "Cake"
    assert not {"regeneration", "refresh_of"} & set(other["evidence"])
