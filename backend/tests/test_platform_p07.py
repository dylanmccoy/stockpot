"""Explicit source refresh: fetch on request, per-field three-way merge, controlled HTTP fixtures."""

import json

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from platform_app import public_url
from platform_app.main import create_app
from tests.test_platform_p01 import register

URL = "https://example.org/cake"


def page(sugar="200 g sugar", minutes="30 minutes", extra=""):
    return (f"<h1>Cake</h1><h2>Ingredients</h2><ul><li>{sugar}</li><li>2 eggs</li></ul>"
            f"<h2>Steps</h2><ol><li>Bake for {minutes}</li></ol>{extra}").encode()


class Remote:
    """Controlled upstream: the body or error served on each fetch, and a call counter."""

    def __init__(self):
        self.body = page()
        self.error = None
        self.calls = 0

    def fetch(self, url):
        self.calls += 1
        if self.error:
            raise public_url.FetchError(self.error)
        return self.body, "text/html", url


@pytest.fixture
def world(tmp_path, monkeypatch):
    remote = Remote()
    monkeypatch.setattr("platform_app.import_routes.fetch_public", remote.fetch)
    app = create_app(tmp_path / "refresh.sqlite", "fixture-code")
    try:
        with TestClient(app) as client:
            yield client, app, remote, {"alice": register(client), "bob": register(client, "bob")}
    finally:
        app.state.engine.dispose()


def approved_recipe(client, auth, remote):
    """Import the remote page, approve it, and return the saved recipe."""
    draft = client.post("/api/imports/url", headers=auth,
                        json={"operation_id": "first", "url": URL}).json()
    approved = client.post(f"/api/imports/{draft['id']}/approve", headers=auth,
                           json={"operation_id": "approve", "draft_id": draft["draft_id"]})
    assert approved.status_code == 200, approved.text
    return client.get(f"/api/recipes/{approved.json()['recipe_id']}", headers=auth).json()


def household_edit(client, auth, recipe, mutate, key="edit"):
    document = recipe["document"]
    mutate(document)
    response = client.put("/api/recipes/" + recipe["id"], headers=auth, json={
        "operation_id": key, "base_revision": recipe["revision_id"], "document": document})
    assert response.status_code == 200, response.text
    return client.get("/api/recipes/" + recipe["id"], headers=auth).json()


def set_text(old, new):
    def mutate(document):
        for line in document["ingredients"] + document["steps"]:
            if line["text"] == old:
                line["text"] = new
    return mutate


def refresh(client, auth, recipe, key="refresh"):
    return client.post(f"/api/recipes/{recipe['id']}/refresh", headers=auth, json={"operation_id": key})


def merge(client, auth, proposal, choices=None, key="merge", base=None):
    return client.post(f"/api/imports/{proposal['import']['id']}/merge", headers=auth, json={
        "operation_id": key, "draft_id": proposal["import"]["draft_id"],
        "base_revision": base or proposal["preview"]["base_revision"], "choices": choices or {}})


def observations(app, event_key):
    with app.state.engine.connect() as connection:
        return connection.execute(text("SELECT COUNT(*) FROM observations WHERE event_key = :event"),
                                  {"event": event_key}).scalar_one()


def test_refresh_fetches_only_on_request(world):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = approved_recipe(client, alice, remote)
    assert remote.calls == 1
    assert client.get(f"/api/recipes/{recipe['id']}/refresh", headers=alice).json() == {"proposal": None}
    assert remote.calls == 1
    remote.body = page(minutes="40 minutes")
    assert refresh(client, alice, recipe).status_code == 200
    assert remote.calls == 2


def test_a_fetched_page_may_hold_the_keys_that_its_site_shows_everyone(world):
    """A key on such a page belongs to the site. In a page that someone saved it may be theirs."""
    client, _, remote, people = world
    alice = people["alice"]
    keys = ('<meta name="csrf-token" content="Zk3v9QxT7b"><script>apiKey: "0123456789abcdef"</script>'
            '<form><input type="password" name="password" value="hunter2hunter2"></form>'
            '<a href="https://user:secret@example.org/?token=abc">x</a>')
    remote.body = page(extra=keys)
    recipe = approved_recipe(client, alice, remote)
    assert [line["text"] for line in recipe["document"]["ingredients"]] == ["200 g sugar", "2 eggs"]
    for method in ("upload", "paste"):
        refused = client.post("/api/imports", content=remote.body, headers={
            **alice, "Content-Type": "text/html", "X-Operation-Key": method, "X-Source-Method": method})
        assert refused.status_code == 422 and "credential" in refused.json()["detail"]["message"]
    path = f"/api/imports/{recipe['source_import_id']}"
    draft = client.get(path, headers=alice).json()["draft_id"]
    again = client.post(path + "/regenerate/preview", headers=alice, json={"draft_id": draft, "task": "extraction"})
    assert again.status_code == 200, again.text
    remote.body = page(minutes="40 minutes", extra=keys)
    assert refresh(client, alice, recipe).json()["outcome"] == "proposed"


def test_half_an_emoji_in_page_data_stops_no_second_look(world):
    client, _, remote, people = world
    alice = people["alice"]
    remote.body = metadata("Bread \ud83c", "2 cups flour \ud83c", step="Bake for 30 minutes.").encode()
    recipe = approved_recipe(client, alice, remote)
    path = f"/api/imports/{recipe['source_import_id']}"
    about = {"draft_id": client.get(path, headers=alice).json()["draft_id"], "task": "extraction"}
    again = client.post(path + "/regenerate/preview", headers=alice, json=about)
    assert again.status_code == 200, again.text
    made = client.post(path + "/regenerate", headers=alice, json={
        **about, "operation_id": "again", "preview_digest": again.json()["preview_digest"]})
    assert made.status_code == 200, made.text
    remote.body = metadata("Bread \ud83c", "2 cups flour \ud83c", step="Bake for 40 minutes.").encode()
    proposal = refresh(client, alice, recipe)
    assert (proposal.status_code, proposal.json()["outcome"]) == (200, "proposed")
    incoming = {field["field"]: field["incoming"] for field in proposal.json()["preview"]["fields"] if field["status"] != "unchanged"}
    assert list(incoming) == ["steps"] and "Bake for 40 minutes." in str(incoming)


def test_household_edit_survives_upstream_time_change(world):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = approved_recipe(client, alice, remote)
    recipe = household_edit(client, alice, recipe, set_text("200 g sugar", "150 g sugar"))
    remote.body = page(minutes="40 minutes")
    proposal = refresh(client, alice, recipe).json()
    assert proposal["outcome"] == "proposed"
    fields = {field["field"]: field["status"] for field in proposal["preview"]["fields"]}
    assert fields == {"title": "unchanged", "servings": "unchanged", "total_minutes": "unchanged",
                      "convention": "unchanged", "ingredients": "household",
                      "steps": "incoming", "engineering": "unchanged"}
    assert proposal["preview"]["conflicts"] == []

    applied = merge(client, alice, proposal)
    assert applied.status_code == 200, applied.text
    saved = client.get("/api/recipes/" + recipe["id"], headers=alice).json()
    assert [line["text"] for line in saved["document"]["ingredients"]] == ["150 g sugar", "2 eggs"]
    assert [line["text"] for line in saved["document"]["steps"]] == ["Bake for 40 minutes"]


def test_competing_field_requires_resolution(world):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = approved_recipe(client, alice, remote)
    recipe = household_edit(client, alice, recipe, set_text("200 g sugar", "150 g sugar"))
    remote.body = page(sugar="120 g sugar")
    proposal = refresh(client, alice, recipe).json()
    assert proposal["preview"]["conflicts"] == ["ingredients"]
    assert merge(client, alice, proposal).status_code == 422
    assert merge(client, alice, proposal, {"ingredients": "household"}, key="keep").status_code == 200
    saved = client.get("/api/recipes/" + recipe["id"], headers=alice).json()
    assert saved["document"]["ingredients"][0]["text"] == "150 g sugar"


def corrected_import(client, auth, remote):
    """Import 20 g sugar, correct it to 25 g during review, then approve."""
    remote.body = page(sugar="20 g sugar")
    draft = client.post("/api/imports/url", headers=auth, json={"operation_id": "first", "url": URL}).json()
    document = draft["document"]
    set_text("20 g sugar", "25 g sugar")(document)
    corrected = client.put(f"/api/imports/{draft['id']}", headers=auth, json={
        "operation_id": "correct", "draft_id": draft["draft_id"], "document": document})
    assert corrected.status_code == 200, corrected.text
    approved = client.post(f"/api/imports/{draft['id']}/approve", headers=auth, json={
        "operation_id": "approve", "draft_id": corrected.json()["draft_id"]})
    assert approved.status_code == 200, approved.text
    return client.get(f"/api/recipes/{approved.json()['recipe_id']}", headers=auth).json()


def test_review_correction_conflicts_with_a_changed_line(world):
    """P07B-G2. The household never saw 30 g, so it must not replace 25 g by default."""
    client, _, remote, people = world
    recipe = corrected_import(client, people["alice"], remote)
    remote.body = page(sugar="30 g sugar")
    proposal = refresh(client, people["alice"], recipe).json()
    field = next(f for f in proposal["preview"]["fields"] if f["field"] == "ingredients")
    assert (field["status"], field["default"]) == ("conflict", None)
    assert field["previous"][0] == "20 g sugar"
    assert merge(client, people["alice"], proposal).status_code == 422
    assert merge(client, people["alice"], proposal, {"ingredients": "household"}, key="keep").status_code == 200
    saved = client.get("/api/recipes/" + recipe["id"], headers=people["alice"]).json()
    assert saved["document"]["ingredients"][0]["text"] == "25 g sugar"
    # The declined value is the baseline now, so the same page does not ask again.
    remote.body = page(sugar="30 g sugar", minutes="40 minutes")
    again = refresh(client, people["alice"], saved, key="again").json()
    assert {f["field"]: f["status"] for f in again["preview"]["fields"]}["ingredients"] == "household"


def test_review_correction_survives_another_change_on_the_page(world):
    client, _, remote, people = world
    recipe = corrected_import(client, people["alice"], remote)
    remote.body = page(sugar="20 g sugar", extra="<p>New comment</p>")
    assert refresh(client, people["alice"], recipe, key="comment").json() == {"outcome": "no_source_change"}
    remote.body = page(sugar="20 g sugar", minutes="40 minutes")
    proposal = refresh(client, people["alice"], recipe).json()
    statuses = {f["field"]: f["status"] for f in proposal["preview"]["fields"]}
    assert (statuses["ingredients"], statuses["steps"]) == ("household", "incoming")
    assert merge(client, people["alice"], proposal).status_code == 200
    saved = client.get("/api/recipes/" + recipe["id"], headers=people["alice"]).json()
    assert saved["document"]["ingredients"][0]["text"] == "25 g sugar"
    assert saved["document"]["steps"][0]["text"] == "Bake for 40 minutes"


def test_incoming_choice_refused_without_upstream_change(world):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = approved_recipe(client, alice, remote)
    recipe = household_edit(client, alice, recipe, set_text("200 g sugar", "150 g sugar"))
    remote.body = page(minutes="40 minutes")
    proposal = refresh(client, alice, recipe).json()
    assert merge(client, alice, proposal, {"ingredients": "incoming"}).status_code == 422


def test_merge_appends_one_revision_and_keeps_history(world):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = approved_recipe(client, alice, remote)
    original, origin = recipe["revision_id"], recipe["source_import_id"]
    original_steps = recipe["document"]["steps"]
    remote.body = page(minutes="40 minutes")
    proposal = refresh(client, alice, recipe).json()
    assert merge(client, alice, proposal, {"steps": "household"}, key="noop").status_code == 200
    history = client.get(f"/api/recipes/{recipe['id']}/history", headers=alice).json()
    assert history["current"] == original and len(history["revisions"]) == 1

    proposal = client.get(f"/api/recipes/{recipe['id']}/refresh", headers=alice).json()
    assert proposal["proposal"] is None
    remote.body = page(minutes="45 minutes")
    proposal = refresh(client, alice, recipe, key="refresh-2").json()
    applied = merge(client, alice, proposal, {"steps": "incoming"})
    assert applied.status_code == 200
    history = client.get(f"/api/recipes/{recipe['id']}/history", headers=alice).json()
    assert len(history["revisions"]) == 2
    assert original in [item["id"] for item in history["revisions"]]
    # The source link now names the reviewed proposal; the earlier import stays readable.
    saved = client.get("/api/recipes/" + recipe["id"], headers=alice).json()
    assert saved["source_import_id"] == proposal["import"]["id"]
    assert client.get(f"/api/imports/{origin}", headers=alice).status_code == 200
    # The earlier head is recoverable by restore, appending a new head.
    restored = client.post(f"/api/recipes/{recipe['id']}/restore", headers=alice, json={
        "operation_id": "undo", "base_revision": saved["revision_id"], "revision_id": original})
    assert restored.status_code == 200, restored.text
    assert client.get("/api/recipes/" + recipe["id"], headers=alice).json()["document"]["steps"] == original_steps


def test_cancel_keeps_saved_head(world):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = approved_recipe(client, alice, remote)
    remote.body = page(minutes="40 minutes")
    proposal = refresh(client, alice, recipe).json()
    rejected = client.post(f"/api/imports/{proposal['import']['id']}/reject", headers=alice,
                           json={"operation_id": "cancel", "draft_id": proposal["import"]["draft_id"]})
    assert rejected.status_code == 200
    assert client.get(f"/api/recipes/{recipe['id']}/refresh", headers=alice).json() == {"proposal": None}
    assert client.get("/api/recipes/" + recipe["id"], headers=alice).json()["revision_id"] == recipe["revision_id"]


def test_unchanged_response_creates_nothing(world):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = approved_recipe(client, alice, remote)
    imports = len(client.get("/api/imports", headers=alice).json()["imports"])
    assert refresh(client, alice, recipe).json()["outcome"] == "unchanged"
    assert len(client.get("/api/imports", headers=alice).json()["imports"]) == imports


def test_check_observation_recorded_once_per_request(world):
    client, app, remote, people = world
    alice = people["alice"]
    recipe = approved_recipe(client, alice, remote)
    for _ in range(2):
        assert refresh(client, alice, recipe, key="check-once").json()["outcome"] == "unchanged"
    assert observations(app, "recipe.refresh_checked") == 1


def test_no_upstream_change_stores_nothing(world):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = approved_recipe(client, alice, remote)
    imports = len(client.get("/api/imports", headers=alice).json()["imports"])
    remote.body = page(extra="<!-- rotated ad slot -->")
    assert refresh(client, alice, recipe).json()["outcome"] == "no_source_change"
    assert len(client.get("/api/imports", headers=alice).json()["imports"]) == imports


def test_refresh_queues_only_proposal_stages(world):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = approved_recipe(client, alice, remote)
    origin = client.get("/api/imports", headers=alice).json()["imports"][0]["id"]
    before = client.get(f"/api/imports/{origin}/check", headers=alice).json()
    remote.body = page(minutes="40 minutes")
    proposal = refresh(client, alice, recipe).json()
    assert proposal["import"]["id"] != origin
    assert client.get(f"/api/imports/{origin}/check", headers=alice).json() == before
    assert proposal["import"]["state"] == "review"


def test_upstream_failure_keeps_head(world):
    client, app, remote, people = world
    alice = people["alice"]
    recipe = approved_recipe(client, alice, remote)
    imports = len(client.get("/api/imports", headers=alice).json()["imports"])
    remote.error = "The page is blocked. Paste it instead."
    for _ in range(2):
        failed = refresh(client, alice, recipe, key="blocked")
        assert failed.status_code == 422
        assert failed.json()["detail"]["fallback"] == "paste"
    assert observations(app, "import.url_failed") == 1
    assert len(client.get("/api/imports", headers=alice).json()["imports"]) == imports
    assert client.get("/api/recipes/" + recipe["id"], headers=alice).json()["revision_id"] == recipe["revision_id"]


def test_intervening_save_conflicts_and_head_recoverable(world):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = approved_recipe(client, alice, remote)
    remote.body = page(minutes="40 minutes")
    proposal = refresh(client, alice, recipe).json()
    recipe = household_edit(client, alice, recipe, set_text("2 eggs", "3 eggs"))
    stale = merge(client, alice, proposal, {"steps": "incoming"}, base=proposal["preview"]["base_revision"])
    assert stale.status_code == 409
    assert stale.json()["detail"]["current_revision"] == recipe["revision_id"]
    preview = client.get(f"/api/recipes/{recipe['id']}/refresh", headers=alice).json()["proposal"]
    assert preview["preview"]["base_revision"] == recipe["revision_id"]
    history = client.get(f"/api/recipes/{recipe['id']}/history", headers=alice).json()
    assert len(history["revisions"]) == 2


def test_merge_operation_key_idempotent(world):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = approved_recipe(client, alice, remote)
    remote.body = page(minutes="40 minutes")
    proposal = refresh(client, alice, recipe).json()
    first = merge(client, alice, proposal, {"steps": "incoming"}, key="same")
    again = merge(client, alice, proposal, {"steps": "incoming"}, key="same")
    assert first.status_code == again.status_code == 200
    assert again.json()["outcome"] == first.json()["outcome"] == "merged"
    assert again.json()["recipe"]["revision_id"] == first.json()["recipe"]["revision_id"]
    assert client.get("/api/recipes/" + recipe["id"], headers=alice).json()["revision_id"] == first.json()["recipe"]["revision_id"]
    assert merge(client, alice, proposal, {"steps": "household"}, key="same").status_code == 409


def test_merge_rolls_back_on_failure(world, monkeypatch):
    client, app, remote, people = world
    alice = people["alice"]
    recipe = approved_recipe(client, alice, remote)
    remote.body = page(minutes="40 minutes")
    proposal = refresh(client, alice, recipe).json()

    def broken(*args, **kwargs):
        raise RuntimeError("observation store unavailable")
    monkeypatch.setattr("platform_app.refresh.record", broken)
    with pytest.raises(RuntimeError):
        merge(client, alice, proposal, {"steps": "incoming"}, key="crash")
    monkeypatch.undo()
    assert client.get("/api/recipes/" + recipe["id"], headers=alice).json()["revision_id"] == recipe["revision_id"]
    history = client.get(f"/api/recipes/{recipe['id']}/history", headers=alice).json()
    assert len(history["revisions"]) == 1
    still_open = client.get(f"/api/recipes/{recipe['id']}/refresh", headers=alice).json()["proposal"]
    assert still_open["import"]["id"] == proposal["import"]["id"]


def test_merge_observation_recorded_once(world):
    client, app, remote, people = world
    alice = people["alice"]
    recipe = approved_recipe(client, alice, remote)
    remote.body = page(minutes="40 minutes")
    proposal = refresh(client, alice, recipe).json()
    merge(client, alice, proposal, {"steps": "incoming"}, key="observed")
    merge(client, alice, proposal, {"steps": "incoming"}, key="observed")
    assert observations(app, "recipe.refresh_merged") == 1


def test_refresh_household_isolation(world):
    client, _, remote, people = world
    alice, bob = people["alice"], people["bob"]
    recipe = approved_recipe(client, alice, remote)
    remote.body = page(minutes="40 minutes")
    proposal = refresh(client, alice, recipe).json()
    assert client.get(f"/api/recipes/{recipe['id']}/refresh", headers=bob).status_code == 404
    assert refresh(client, bob, recipe, key="bob").status_code == 404
    assert merge(client, bob, proposal, {"steps": "incoming"}).status_code == 404


def test_paste_recipe_has_no_source_to_refresh(world):
    client, _, _, people = world
    alice = people["alice"]
    recipe = client.post("/api/recipes", headers=alice, json={
        "operation_id": "manual", "document": {"title": "Toast", "ingredients": [{"text": "Bread"}],
                                               "steps": [{"text": "Toast it"}]}}).json()
    assert refresh(client, alice, recipe).status_code == 422


def test_three_way_field_comparison_statuses():
    from platform_app.refresh import compare

    def document(sugar="200 g sugar", minutes="30 minutes"):
        return {"title": "Cake", "convention": None, "ingredient_groups": [], "instruction_groups": [],
                "ingredients": [{"id": "a", "text": sugar, "group": None}],
                "steps": [{"id": "s", "text": minutes, "group": None}], "engineering": None}

    baseline = document()
    view = compare(baseline, document(minutes="40 minutes"), document(sugar="150 g sugar"))
    statuses = {item["field"]: (item["status"], item["default"], item["choices"]) for item in view["fields"]}
    assert statuses["title"] == ("unchanged", "household", ["household"])
    assert statuses["ingredients"] == ("household", "household", ["household"])
    assert statuses["steps"] == ("incoming", "incoming", ["incoming", "household"])
    assert view["conflicts"] == []
    by_field = {item["field"]: item for item in view["fields"]}
    assert by_field["ingredients"]["choices"] == ["household"]
    assert compare(baseline, document(sugar="120 g sugar"), document(sugar="150 g sugar"))["conflicts"] == ["ingredients"]
    same = compare(baseline, document(sugar="150 g sugar"), document(sugar="150 g sugar"))
    same_field = {item["field"]: item for item in same["fields"]}["ingredients"]
    assert (same_field["status"], same_field["default"], same_field["choices"]) == ("same", "household", ["household"])
    conflict = {item["field"]: item for item in compare(baseline, document(sugar="120 g sugar"),
                                                        document(sugar="150 g sugar"))["fields"]}["ingredients"]
    assert (conflict["status"], conflict["default"], conflict["choices"]) == (
        "conflict", None, ["incoming", "household"])


def test_a_key_used_elsewhere_is_refused_when_the_source_is_unchanged(world):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = approved_recipe(client, alice, remote)
    refused = refresh(client, alice, recipe, key="approve")
    assert refused.status_code == 409
    assert refused.json()["detail"]["message"] == "Idempotency key was used for different input"


def test_reused_operation_key_is_a_conflict_not_an_upstream_failure(world):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = approved_recipe(client, alice, remote)
    remote.body = page(minutes="40 minutes")
    response = refresh(client, alice, recipe, key="first")
    assert response.status_code == 409
    assert "fallback" not in str(response.json())


def test_newer_proposal_supersedes_older(world):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = approved_recipe(client, alice, remote)
    remote.body = page(minutes="40 minutes")
    older = refresh(client, alice, recipe, key="older").json()
    remote.body = page(minutes="45 minutes")
    newer = refresh(client, alice, recipe, key="newer").json()
    assert newer["import"]["id"] != older["import"]["id"]
    assert client.get(f"/api/recipes/{recipe['id']}/refresh", headers=alice).json()["proposal"]["import"]["id"] == newer["import"]["id"]
    closed = merge(client, alice, older, {"steps": "incoming"})
    assert closed.status_code == 409


def test_proposal_queues_only_its_own_verification(tmp_path, monkeypatch):
    from tests.fake_queue import FakeQueue
    from platform_app.queue_client import Provider

    remote = Remote()
    monkeypatch.setattr("platform_app.import_routes.fetch_public", remote.fetch)
    queue = FakeQueue()
    app = create_app(tmp_path / "stages.sqlite", "fixture-code", inference=Provider(queue.url))
    try:
        with TestClient(app) as client:
            alice = register(client)
            recipe = approved_recipe(client, alice, remote)
            origin = recipe["source_import_id"]
            before = client.get(f"/api/imports/{origin}/check", headers=alice).json()
            assert len(before["attempts"]) == 1
            revision = recipe["revision_id"]
            remote.body = page(minutes="40 minutes")
            proposal = refresh(client, alice, recipe).json()
            check = client.get(f"/api/imports/{proposal['import']['id']}/check", headers=alice).json()
            assert check["check"] is not None
            assert len(check["attempts"]) == 1
            # Regeneration is per import: the saved recipe and its source's stages are untouched.
            assert client.get(f"/api/imports/{origin}/check", headers=alice).json() == before
            assert client.get("/api/recipes/" + recipe["id"], headers=alice).json()["revision_id"] == revision
    finally:
        app.state.engine.dispose()
        queue.close()


def card(title, *lines, step="Mix"):
    items = "".join(f"<li>{line}</li>" for line in lines)
    return f"<h1>{title}</h1><h2>Ingredients</h2><ul>{items}</ul><h2>Steps</h2><ol><li>{step}</li></ol>"


CAKE = card("Cake", "200 g sugar", "2 eggs", "100 g butter", step="Bake for 30 minutes")
LONGER = CAKE.replace("30 minutes", "40 minutes")
SOUP = card("Soup", "1 l water", "2 leeks", step="Simmer")
VEGAN = card("Vegan cake", "200 g sugar", "2 bananas", "100 g butter", step="Bake for 30 minutes")
# The same cake with every line reworded.
METRIC = card("Cake", "1 cup sugar", "Two eggs", "Half a cup of butter", step="Bake until golden")


def saved_card(client, auth, remote, index, *cards):
    """Import a page of several cards and approve the one at `index`."""
    remote.body = "".join(cards).encode()
    draft = client.post("/api/imports/url", headers=auth, json={"operation_id": "first", "url": URL}).json()
    if index != draft["evidence"]["selected"]:
        draft = client.post(f"/api/imports/{draft['id']}/candidate", headers=auth, json={
            "operation_id": "card", "draft_id": draft["draft_id"], "index": index}).json()
    done = client.post(f"/api/imports/{draft['id']}/approve", headers=auth, json={
        "operation_id": "approve", "draft_id": draft["draft_id"]})
    assert done.status_code == 200, done.text
    return client.get(f"/api/recipes/{done.json()['recipe_id']}", headers=auth).json()


def checked(client, auth, remote, recipe, *cards, key="refresh"):
    """The outcome of a refresh and the title it would compare the recipe with."""
    remote.body = "".join(cards).encode()
    found = refresh(client, auth, recipe, key=key)
    assert found.status_code == 200, found.text
    titles = [f["incoming"] for f in found.json().get("preview", {}).get("fields", []) if f["field"] == "title"]
    return found.json(), titles[0][0] if titles else None


def test_refresh_follows_the_card_and_not_its_position(world):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = saved_card(client, alice, remote, 0, CAKE)
    assert checked(client, alice, remote, recipe, SOUP, CAKE)[0] == {"outcome": "no_source_change"}
    found, title = checked(client, alice, remote, recipe, SOUP, LONGER, key="changed")
    assert title == "Cake"
    assert merge(client, alice, found).status_code == 200
    document = client.get("/api/recipes/" + recipe["id"], headers=alice).json()["document"]
    assert document["title"] == "Cake"
    assert [line["text"] for line in document["steps"]] == ["Bake for 40 minutes"]
    # The proposal's own position is the start of the next refresh.
    assert checked(client, alice, remote, recipe, LONGER, SOUP, key="back")[0] == {"outcome": "no_source_change"}


@pytest.mark.parametrize("index, before, after, title", [
    (0, [CAKE], [METRIC], "Cake"),
    (0, [CAKE], [SOUP, METRIC], "Cake"),
    (0, [CAKE], [LONGER, SOUP], "Cake"),
    (0, [CAKE, SOUP], [METRIC, SOUP], "Cake"),
    (1, [SOUP, CAKE], [LONGER, SOUP], "Cake"),
    (1, [SOUP, CAKE], [LONGER], "Cake"),
    (1, [SOUP, CAKE], [SOUP, LONGER.replace("Cake", "Classic cake")], "Classic cake"),
    # The other cake is worded more like the saved one, but it was there before too.
    (0, [CAKE, VEGAN], [VEGAN, METRIC], "Cake"),
])
def test_refresh_compares_the_recipes_own_card(world, index, before, after, title):
    client, _, remote, people = world
    recipe = saved_card(client, people["alice"], remote, index, *before)
    found, compared = checked(client, people["alice"], remote, recipe, *after)
    assert (found["outcome"], compared) == ("proposed", title)


@pytest.mark.parametrize("before, after", [
    ([CAKE], [SOUP]),
    ([CAKE], [SOUP, card("Bread", "Flour")]),
    ([CAKE, SOUP], [SOUP]),
    ([CAKE, VEGAN], [VEGAN]),
    # The old wording and the old title are on different cards.
    ([CAKE], [METRIC, CAKE.replace("Cake", "Classic cake")]),
    # Without a heading the card has no title of its own to match.
    ([CAKE.replace("<h1>Cake</h1>", "")], [SOUP.replace("<h1>Soup</h1>", ""), SOUP]),
])
def test_refresh_refuses_when_no_card_is_clearly_the_recipe(world, before, after):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = saved_card(client, alice, remote, 0, *before)
    imports = client.get("/api/imports", headers=alice).json()
    remote.body = "".join(after).encode()
    refused = refresh(client, alice, recipe)
    assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "blocked")
    assert "import it again" in refused.json()["detail"]["message"]
    assert client.get("/api/imports", headers=alice).json() == imports
    assert client.get(f"/api/recipes/{recipe['id']}/refresh", headers=alice).json() == {"proposal": None}
    assert client.get("/api/recipes/" + recipe["id"], headers=alice).json() == recipe


def metadata(title, *lines, step):
    recipe = {"@type": "Recipe", "name": title, "recipeIngredient": lines, "recipeInstructions": step}
    return f'<script type="application/ld+json">{json.dumps(recipe)}</script>'


def twice(sugar, eggs, step):
    """One recipe that is read as two cards. A title in the page header is ignored, so the visible card has none.

    The page data words each line differently, so nothing shows that both are the same recipe.
    """
    lines = (sugar, eggs, "100 g butter", "150 g flour")
    return "<header><h1>Cake</h1></header>" + card("", *lines, step=step).replace("<h1></h1>", "") + metadata(
        "Cake", *(f"{line}, weighed" for line in lines), step=["Beat the eggs", step])


@pytest.mark.parametrize("index", [0, 1])
def test_refresh_of_one_recipe_read_as_two_cards(world, index):
    client, _, remote, people = world
    recipe = saved_card(client, people["alice"], remote, index, twice("200 g sugar", "2 eggs", "Bake for 30 minutes"))
    found, title = checked(client, people["alice"], remote, recipe,
                           twice("180 g sugar", "3 eggs", "Bake for 40 minutes"))
    assert (found["outcome"], title) == ("proposed", ["Untitled import", "Cake"][index])


def test_refresh_of_two_copies_in_another_order(world):
    client, _, remote, people = world

    def copies(sugar):
        return metadata("Cake", sugar, "2 eggs", step="Bake") + metadata("Cake", "2 eggs", sugar, step="Bake")
    recipe = saved_card(client, people["alice"], remote, 1, copies("200 g sugar"))
    found, _ = checked(client, people["alice"], remote, recipe, copies("180 g sugar"))
    lines = next(f["incoming"] for f in found["preview"]["fields"] if f["field"] == "ingredients")
    assert lines == ["2 eggs", "180 g sugar"]


def test_untitled_cards_that_swapped_and_changed_are_refused(world):
    """The place cannot decide when the card there is clearly another one."""
    client, _, remote, people = world
    cake, soup = (text.replace(f"<h1>{name}</h1>", "<h1>Untitled import</h1>")
                  for text, name in ((CAKE, "Cake"), (SOUP, "Soup")))
    recipe = saved_card(client, people["alice"], remote, 0, cake, soup)
    remote.body = (soup + METRIC.replace("<h1>Cake</h1>", "<h1>Untitled import</h1>")).encode()
    assert refresh(client, people["alice"], recipe).status_code == 409


def test_a_replaced_recipe_that_keeps_every_title_is_proposed(world):
    """Nothing on the page tells this from a rewrite, so the cook sees every line and decides."""
    client, _, remote, people = world
    recipe = saved_card(client, people["alice"], remote, 0, twice("200 g sugar", "2 eggs", "Bake for 30 minutes"))
    soup = card("", "1 l water", "2 leeks", step="Simmer").replace("<h1></h1>", "")
    found, _ = checked(client, people["alice"], remote, recipe,
                       soup + metadata("Cake", "1 l water", "2 leeks", step="Simmer"))
    assert found["outcome"] == "proposed"
    assert next(f["incoming"] for f in found["preview"]["fields"] if f["field"] == "steps") == ["Simmer"]


@pytest.mark.parametrize("index", [0, 1])
def test_a_page_with_no_recipe_left_is_a_failed_fetch(world, index):
    client, app, remote, people = world
    recipe = saved_card(client, people["alice"], remote, index, CAKE, SOUP)
    remote.body = b"<h1>Just a moment</h1><p>Verify you are human.</p>"
    for _ in range(2):
        failed = refresh(client, people["alice"], recipe)
        assert (failed.status_code, failed.json()["detail"]) == (422, {
            "code": "invalid_request", "message": "No recipe content was found. Paste the recipe instead.",
            "fallback": "paste"})
    assert observations(app, "import.url_failed") == 1


def test_a_refused_refresh_leaves_its_key_unused(world):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = saved_card(client, alice, remote, 0, CAKE, SOUP)
    remote.body = SOUP.encode()
    assert refresh(client, alice, recipe).status_code == 409
    assert checked(client, alice, remote, recipe, SOUP, LONGER)[1] == "Cake"


def test_refresh_retry_returns_its_proposal_though_the_page_moved_on(world):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = saved_card(client, alice, remote, 0, CAKE)
    first, _ = checked(client, alice, remote, recipe, SOUP, LONGER)
    again, _ = checked(client, alice, remote, recipe, SOUP, VEGAN.replace("Bake", "Chill"))
    assert again == first


@pytest.mark.parametrize("after, outcome", [([LONGER], "proposed"), ([SOUP, LONGER], "proposed"),
                                            ([SOUP, CAKE], "no_source_change")])
def test_refresh_of_an_older_import_without_cards(world, after, outcome):
    client, app, remote, people = world
    recipe = saved_card(client, people["alice"], remote, 0, CAKE)
    with app.state.engine.begin() as connection:
        connection.execute(text("UPDATE import_runs SET evidence = json_remove(evidence, '$.candidates', '$.selected')"))
    found, title = checked(client, people["alice"], remote, recipe, *after)
    assert (found["outcome"], title) == (outcome, "Cake" if outcome == "proposed" else None)


def test_a_retry_after_a_lost_reply_needs_no_page(world):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = approved_recipe(client, alice, remote)
    remote.body = page(minutes="40 minutes")
    first = refresh(client, alice, recipe).json()
    calls = remote.calls
    remote.error = "The page is blocked. Paste it instead."
    again = refresh(client, alice, recipe)
    assert (again.status_code, again.json()) == (200, first)
    # The page as it first was would read as unchanged.
    remote.error, remote.body = None, page()
    assert refresh(client, alice, recipe).json() == first
    assert remote.calls == calls


def test_a_key_belongs_to_the_refresh_of_one_recipe(world):
    """Two recipes can have the same saved address, because it leaves out the query."""
    client, _, remote, people = world
    alice = people["alice"]
    recipes = []
    for number, name in enumerate(("Cake", "Soup")):
        remote.body = page(sugar=f"{number + 1} cups sugar").replace(b"Cake", name.encode())
        draft = client.post("/api/imports/url", headers=alice, json={
            "operation_id": f"import-{name}", "url": f"{URL}?id={number}"}).json()
        saved = client.post(f"/api/imports/{draft['id']}/approve", headers=alice, json={
            "operation_id": f"approve-{name}", "draft_id": draft["draft_id"]}).json()
        recipes.append(client.get(f"/api/recipes/{saved['recipe_id']}", headers=alice).json())
    remote.body = page(sugar="3 cups sugar")
    assert refresh(client, alice, recipes[0], key="same").json()["outcome"] == "proposed"
    refused = refresh(client, alice, recipes[1], key="same")
    assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "key_reused")


def test_a_choice_for_an_unknown_part_is_refused(world):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = approved_recipe(client, alice, remote)
    remote.body = page(minutes="40 minutes")
    proposal = refresh(client, alice, recipe).json()
    refused = merge(client, alice, proposal, {"bogus": "incoming"})
    assert (refused.status_code, refused.json()["detail"]["code"]) == (422, "invalid_request")
    assert merge(client, alice, proposal, {"steps": "incoming"}).status_code == 200


def with_diagram(client, auth, import_id):
    """A correction that adds a finished diagram to an open import. No screen sends one."""
    imported = client.get(f"/api/imports/{import_id}", headers=auth).json()
    document = imported["document"]
    sugar, eggs = (line["id"] for line in document["ingredients"])
    document["engineering"] = {"complete": True, "totals": [], "actions": [{
        "id": "bake", "step_id": document["steps"][0]["id"], "label": "Bake", "outputs": [{"id": "cake", "label": "Cake"}],
        "inputs": [{"source": "ingredient", "source_id": each} for each in (sugar, eggs)]}]}
    corrected = client.put(f"/api/imports/{import_id}", headers=auth, json={
        "operation_id": "diagram-" + import_id, "draft_id": imported["draft_id"], "document": document})
    assert corrected.status_code == 200, corrected.text
    return corrected.json()


def names_its_own_lines(document):
    action, = document["engineering"]["actions"]
    return (action["step_id"] == document["steps"][0]["id"]
            and [each["source_id"] for each in action["inputs"]] == [line["id"] for line in document["ingredients"]])


def test_a_diagram_in_an_import_keeps_its_lines(world):
    """Approval and a merge give every line a new ID, so the diagram has to follow."""
    client, _, remote, people = world
    alice = people["alice"]
    draft = client.post("/api/imports/url", headers=alice, json={"operation_id": "first", "url": URL}).json()
    draft = with_diagram(client, alice, draft["id"])
    approved = client.post(f"/api/imports/{draft['id']}/approve", headers=alice, json={
        "operation_id": "approve", "draft_id": draft["draft_id"]})
    assert approved.status_code == 200, approved.text
    recipe = client.get(f"/api/recipes/{approved.json()['recipe_id']}", headers=alice).json()
    assert names_its_own_lines(recipe["document"])

    remote.body = page("120 g sugar", "40 minutes")
    with_diagram(client, alice, refresh(client, alice, recipe).json()["import"]["id"])
    proposal = client.get(f"/api/recipes/{recipe['id']}/refresh", headers=alice).json()["proposal"]
    applied = merge(client, alice, proposal, dict.fromkeys(("ingredients", "steps", "engineering"), "incoming"))
    assert applied.status_code == 200, applied.text
    saved = applied.json()["recipe"]["document"]
    assert saved["ingredients"][0]["text"] == "120 g sugar" and names_its_own_lines(saved)
