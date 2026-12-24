"""Manual engineering exchanges: redacted prompt, one linked review, one approval writer."""
from concurrent.futures import ThreadPoolExecutor
import copy
import json
from pathlib import Path

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
import yaml

from platform_app.conversion_benchmark import replay
from platform_app.conversion_transfer import merge
from platform_app.evaluation import _block_network
from platform_app.interchange import parse_interchange, validate_for_edit
from platform_app.main import create_app
from platform_app.prompt_exchange import build_prompt_preview
from platform_app.recipes import Document, normalize
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import as_saved, fail_after_write, purge_preview, race_writes
from tests.test_platform_p01 import register

SECRET_STEP = 'Text chef@example.org or 555-123-4567 with password: "abc 123". Then stir.'
LINE_ID = "0f3a2b1c-1234-4567-8901-abcdefabcdef"


@pytest.fixture
def app(tmp_path):
    application = create_app(tmp_path / "platform.sqlite", "fixture-code")
    yield application
    application.state.engine.dispose()


@pytest.fixture
def client(app):
    with TestClient(app) as test_client:
        yield test_client


def save(client, auth, document, key="seed"):
    response = client.post("/api/recipes", headers=auth, json={"operation_id": key, "document": document})
    assert response.status_code == 201, response.text
    return fixtures.recipe_of(response.json())


def butter_document(steps=("Melt 60 g butter.", "Stir in the rest.")):
    return {"title": "Butter sauce", "ingredients": [{"text": "100 g butter"}],
            "steps": [{"text": step} for step in steps]}


def preview(client, auth, recipe, purpose="engineering", instructions=""):
    return client.post(f"/api/recipes/{recipe['id']}/prompt-exchanges/preview", headers=auth,
                       json={"instructions": instructions, **({"purpose": purpose} if purpose else {})})


def export(client, auth, recipe, key="export", purpose="engineering", instructions=""):
    """Preview, then release exactly the previewed prompt."""
    shown = preview(client, auth, recipe, purpose, instructions)
    assert shown.status_code == 200, shown.text
    pinned = {key_: shown.json()[key_] for key_ in ("base_revision", "preview_digest")}
    response = client.post(f"/api/recipes/{recipe['id']}/prompt-exchanges", headers=auth, json={
        "operation_id": key, "instructions": instructions,
        **({"purpose": purpose, **pinned} if purpose else {})})
    assert response.status_code == 201, response.text
    return response.json()


def answer(recipe, change=None):
    """A well-behaved chat answer: the exported document, edited by `change`."""
    document = {"version": 1, "title": recipe["document"]["title"],
                "ingredients": [{"id": line["id"], "original": line["text"]}
                                for line in recipe["document"]["ingredients"]],
                "steps": [{"id": line["id"], "text": line["text"]} for line in recipe["document"]["steps"]],
                "engineering": {"complete": False, "totals": [], "actions": []}}
    if change:
        change(document)
    return document


def exported_answer(exchange, change=None):
    """The recipe as the prompt showed it, redactions included."""
    block = exchange["redacted_prompt"].split("## Current recipe (Interchange v1 YAML, redacted)\n```yaml\n")[1]
    document = yaml.safe_load(block.split("\n```")[0])
    document.setdefault("engineering", {"complete": False, "totals": [], "actions": []})
    if change:
        change(document)
    return document


def validate(client, auth, exchange, document, fmt="json"):
    text = document if isinstance(document, str) else json.dumps(document)
    return client.post(f"/api/prompt-exchanges/{exchange['id']}/validate", headers=auth,
                       json={"format": fmt, "response": text, "prompt_sha256": exchange["prompt_sha256"]})


def open_review(client, auth, recipe, exchange_id, digest, key="open"):
    return client.post(f"/api/recipes/{recipe['id']}/engineering-conversions", headers=auth, json={
        "operation_id": key, "base_revision": recipe["revision_id"],
        "exchange_id": exchange_id, "response_digest": digest})


def test_redacted_recipe_binds_without_wording_change(client):
    auth = register(client)
    recipe = save(client, auth, butter_document((SECRET_STEP, "Stir in the rest.")))
    exchange = export(client, auth, recipe)
    for secret in ("chef@example.org", "555-123-4567", "abc 123"):
        assert secret not in exchange["redacted_prompt"]

    checked = validate(client, auth, exchange, exported_answer(exchange))
    assert checked.status_code == 200, checked.text
    assert checked.json()["valid"] is True, checked.json()["errors"]
    step = recipe["document"]["steps"][0]["id"]
    assert checked.json()["restored"] == ["steps[0].text"]

    opened = open_review(client, auth, recipe, exchange["id"], checked.json()["exchange"]["response_digest"])
    assert opened.status_code == 201, opened.text
    assert opened.json()["document"]["steps"][0] == {**recipe["document"]["steps"][0], "id": step,
                                                     "text": SECRET_STEP}
    assert opened.json()["exchange_id"] == exchange["id"]


def test_optional_ingredient_keeps_its_mark_through_a_response(client):
    """Interchange must carry the mark, or the answer reads as a changed source line."""
    auth = register(client)
    document = butter_document()
    document["ingredients"].append({"text": "1 pinch salt", "optional": True})
    recipe = save(client, auth, document)
    exchange = export(client, auth, recipe)
    checked = validate(client, auth, exchange, exported_answer(exchange)).json()
    assert checked["valid"] is True, checked["errors"]
    opened = open_review(client, auth, recipe, exchange["id"], checked["exchange"]["response_digest"])
    assert opened.status_code == 201, opened.text
    assert opened.json()["document"]["ingredients"][1]["optional"] is True


def test_identity_survives_redaction():
    document = {"version": 1, "title": "Bread", "ingredient_groups": [], "instruction_groups": [],
                "ingredients": [{"id": LINE_ID, "text": "100 g butter", "group": None}],
                "steps": [{"id": "0f3a2b1c-1234-4567-8901-abcdefabcde0", "text": SECRET_STEP}]}
    built = build_prompt_preview(document, "revision", purpose="engineering")
    assert f"id: {LINE_ID}" in built["redacted_prompt"]
    for secret in ("chef@example.org", "555-123-4567", "abc 123"):
        assert secret not in built["redacted_prompt"]
    assert built["redactions"] == [{"path": "steps[0].text", "categories": ["email", "phone", "secret_assignment"],
                                    "count": 3}]


def test_new_reference_keeps_redacted_wording(client):
    auth = register(client)
    text_ = "Ask chef@example.org, then melt 60 g butter; call 555-123-4567 after."
    recipe = save(client, auth, butter_document((text_, "Stir in the rest.")))
    exchange = export(client, auth, recipe)
    document = exported_answer(exchange)
    shown = document["steps"][0]["text"]
    assert shown == "Ask [REDACTED], then melt 60 g butter; call [REDACTED] after."
    document["steps"][0]["text"] = shown.replace("60 g butter", "60 g butter [A]")
    butter, step = document["ingredients"][0]["id"], document["steps"][0]["id"]
    document["engineering"]["actions"] = [{"id": "melt", "step_id": step, "label": "Melt", "inputs": [
        {"source": "ingredient", "source_id": butter, "reference": "A"}]}]

    checked = validate(client, auth, exchange, document).json()
    assert checked["valid"] is True, checked["errors"]
    opened = open_review(client, auth, recipe, exchange["id"], checked["exchange"]["response_digest"])
    assert opened.status_code == 201, opened.text
    assert opened.json()["document"]["steps"][0]["text"] == (
        "Ask chef@example.org, then melt 60 g butter [A]; call 555-123-4567 after.")


def test_changed_redacted_value_names_its_path(client):
    auth = register(client)
    recipe = save(client, auth, butter_document((SECRET_STEP, "Stir in the rest.")))
    exchange = export(client, auth, recipe)

    def rewrite(document):
        document["steps"][0]["text"] = "Email [REDACTED] first."
    checked = validate(client, auth, exchange, exported_answer(exchange, rewrite)).json()
    assert checked["valid"] is False
    assert [error["path"] for error in checked["errors"]] == ["steps[0].text"]
    assert "[REDACTED]" in checked["errors"][0]["message"]
    assert checked["exchange"]["state"] == "exported"
    refused = open_review(client, auth, recipe, exchange["id"], checked["exchange"]["response_digest"])
    assert refused.status_code == 409
    assert client.get(f"/api/recipes/{recipe['id']}/engineering-conversions", headers=auth).json()["engineering_conversions"] == []


@pytest.mark.parametrize("note", ["Wifi password:\thunter2", "Wifi password: \nhunter2", 'Set "password": "hunter2"'])
def test_redacted_whitespace_is_not_read_as_a_leak(client, note):
    auth = register(client)
    recipe = save(client, auth, butter_document((note, "Stir in the rest.")))
    shown = preview(client, auth, recipe)
    assert shown.status_code == 200, shown.text
    assert "hunter2" not in shown.json()["redacted_prompt"]


def test_cooking_quantities_reach_the_prompt(client):
    auth = register(client)
    recipe = save(client, auth, butter_document(("Bake 25 - 30 (350 F) in 1000 - 1200 ml stock.", "Stir in the rest.")))
    shown = preview(client, auth, recipe).json()
    assert "Bake 25 - 30 (350 F) in 1000 - 1200 ml stock." in shown["redacted_prompt"]
    assert shown["redactions"] == []


def test_split_private_key_blocks_preview(client):
    auth = register(client)
    recipe = save(client, auth, butter_document(
        ("-----BEGIN PRIVATE KEY----- MIIE", "c2VjcmV0 -----END PRIVATE KEY-----")))
    refused = preview(client, auth, recipe)
    assert refused.status_code == 422
    assert "steps[0].text" in refused.json()["detail"]["message"]
    assert "MIIE" not in refused.text and "c2VjcmV0" not in refused.text


def test_engineering_prompt_example_parses(client):
    auth = register(client)
    recipe = save(client, auth, butter_document())
    shown = preview(client, auth, recipe).json()
    assert shown["prompt_version"] == "engineering-exchange/1"
    prompt = shown["redacted_prompt"]
    for word in ("complete", "totals", "actions", "inputs", "outputs", "prerequisites", "remainder", "reference"):
        assert f"`{word}" in prompt
    assert "unresolved: true" not in prompt
    example = prompt.split("## Example (a different recipe)\n```yaml\n")[1].split("\n```")[0]
    parsed = parse_interchange("yaml", example)
    previous = {"title": parsed.title, "ingredients": [{"id": "line-butter", "text": "100 g butter"}],
                "steps": [{"id": "step-melt", "text": "Melt 60 g butter [A]."},
                          {"id": "step-stir", "text": "Stir in the rest."}]}
    # The example is a graph a review would accept as complete.
    normalized, _ = validate_for_edit(parsed, previous)
    assert normalized["engineering"]["complete"] is True

    manual = preview(client, auth, recipe, purpose=None).json()
    assert manual["prompt_version"] == "manual-exchange/1"
    assert "unresolved: true" in manual["redacted_prompt"]


def test_export_matches_reviewed_prompt(client, app):
    auth = register(client)
    recipe = save(client, auth, butter_document())
    save(client, auth, {"title": "Secret stew", "ingredients": [{"text": "1 heron"}], "steps": []}, "other")
    shown = preview(client, auth, recipe, instructions="Call 555-123-4567.").json()
    assert shown["providers_enabled"] is False
    assert shown["redactions"] == [{"path": "instructions", "categories": ["phone"], "count": 1}]
    assert "555-123-4567" not in json.dumps(shown)
    assert "Secret stew" not in shown["redacted_prompt"] and "heron" not in shown["redacted_prompt"]
    url = f"/api/recipes/{recipe['id']}/prompt-exchanges"
    assert client.get(url, headers=auth).json() == {"prompt_exchanges": []}

    exchange = export(client, auth, recipe, instructions="Call 555-123-4567.")
    assert exchange["redacted_prompt"] == shown["redacted_prompt"]
    assert exchange["prompt_sha256"] == shown["preview_digest"]
    assert exchange["purpose"] == "engineering"
    assert export(client, auth, recipe, instructions="Call 555-123-4567.") == exchange
    [listed] = client.get(url, headers=auth).json()["prompt_exchanges"]
    assert listed["id"] == exchange["id"] and "draft_response" not in listed
    assert client.get("/api/prompt-exchanges/" + listed["id"], headers=auth).json()["draft_response"] is None

    unpinned = client.post(url, headers=auth, json={"operation_id": "bare", "purpose": "engineering"})
    assert unpinned.status_code == 422
    drifted = client.post(url, headers=auth, json={
        "operation_id": "drift", "purpose": "engineering", "base_revision": recipe["revision_id"],
        "preview_digest": "0" * 64})
    assert drifted.status_code == 409 and drifted.json()["detail"]["code"] == "preview_changed"
    assert "butter" not in drifted.text.lower()

    edited = client.put("/api/recipes/" + recipe["id"], headers=auth, json={
        "operation_id": "elsewhere", "base_revision": recipe["revision_id"],
        "document": {**recipe["document"], "title": "Brown butter"}})
    assert edited.status_code == 200
    stale = client.post(url, headers=auth, json={
        "operation_id": "stale", "purpose": "engineering",
        "base_revision": shown["base_revision"], "preview_digest": shown["preview_digest"]})
    assert stale.status_code == 409
    assert stale.json()["detail"]["code"] == "recipe_changed"
    assert stale.json()["detail"]["current_revision"] == edited.json()["revision_id"]
    assert "redacted_prompt" not in stale.text and "butter" not in stale.text.lower()
    assert [item["id"] for item in client.get(url, headers=auth).json()["prompt_exchanges"]] == [exchange["id"]]


def split(first="60", second=None, total="100", complete=True):
    """An answer's graph sharing one butter total across the first two steps."""
    def change(document):
        butter = document["ingredients"][0]["id"]
        one, two = (step["id"] for step in document["steps"][:2])
        rest = {"remainder": True} if second is None else {"quantity": second}
        head = {} if first is None else {"quantity": first}
        document["engineering"] = {
            "complete": complete,
            "totals": [{"ingredient_id": butter, "quantity": total, "unit": "g"}] if total else [],
            "actions": [
                {"id": "melt", "step_id": one, "label": "Melt",
                 "inputs": [{"source": "ingredient", "source_id": butter, **head}],
                 "outputs": [{"id": "melted", "label": "Melted butter"}]},
                {"id": "stir", "step_id": two, "label": "Stir", "prerequisites": ["melt"],
                 "inputs": [{"source": "ingredient", "source_id": butter, **rest}]},
            ],
        }
    return change


def answered(client, auth, recipe, change=None, key="export", fmt="json"):
    """An engineering exchange with a validated answer, and the digest a review opens on."""
    exchange = export(client, auth, recipe, key)
    document = answer(recipe, change)
    text_ = yaml.safe_dump(document, sort_keys=False) if fmt == "yaml" else json.dumps(document)
    checked = validate(client, auth, exchange, text_, fmt).json()
    assert checked["valid"] is True, checked["errors"]
    return exchange, checked["exchange"]["response_digest"]


def reviewing(client, auth, recipe, change=None, key="first"):
    exchange, digest = answered(client, auth, recipe, change, "export-" + key)
    opened = open_review(client, auth, recipe, exchange["id"], digest, "open-" + key)
    assert opened.status_code == 201, opened.text
    return exchange, opened.json()


def edit_review(client, auth, review, document, key="edit", passages=None, resolutions=None, version=None):
    return client.patch(f"/api/engineering-conversions/{review['id']}", headers=auth, json={
        "operation_id": key, "version": version or review["version"], "document": document,
        **({"passages": passages} if passages is not None else {}),
        **({"resolutions": resolutions} if resolutions is not None else {})})


def decide(client, auth, review, decision="approve", key="decide", version=None):
    return client.post(f"/api/engineering-conversions/{review['id']}/{decision}", headers=auth, json={
        "operation_id": key, "version": version or review["version"]})


def read_exchange(client, auth, exchange):
    return client.get("/api/prompt-exchanges/" + exchange["id"], headers=auth).json()


def recipe_now(client, auth, recipe):
    return as_saved(client.get("/api/recipes/" + recipe["id"], headers=auth).json())


def revisions(app, recipe):
    with app.state.engine.connect() as db:
        return db.execute(text("SELECT COUNT(*) FROM revisions WHERE recipe_id=:id"), {"id": recipe["id"]}).scalar()


@pytest.mark.parametrize("fmt", ["yaml", "json"])
def test_response_opens_pinned_review(client, app, fmt):
    auth = register(client)
    recipe = save(client, auth, butter_document())
    exchange, digest = answered(client, auth, recipe, split(), fmt=fmt)
    opened = open_review(client, auth, recipe, exchange["id"], digest)
    assert opened.status_code == 201, opened.text
    review = opened.json()
    assert review["base_revision"] == recipe["revision_id"] and review["source"] == recipe["document"]
    assert review["state"] == "review" and review["version"] == 1 and review["blockers"] == []
    assert {k: review["provenance"][k] for k in (
        "method", "exchange_id", "prompt_version", "prompt_sha256", "response_digest", "source_revision_id")} == {
        "method": "manual_exchange", "exchange_id": exchange["id"], "prompt_version": "engineering-exchange/1",
        "prompt_sha256": exchange["prompt_sha256"], "response_digest": digest,
        "source_revision_id": recipe["revision_id"]}
    assert open_review(client, auth, recipe, exchange["id"], digest).json() == review
    assert read_exchange(client, auth, exchange)["engineering_conversion_id"] == review["id"]
    assert revisions(app, recipe) == 1


@pytest.mark.parametrize("fmt,response,path", [
    ("yaml", "version: 1\ntitle: !!int abc\n", "line 2, col 8"),
    ("json", '{"version": 1, "title": "A", "title": "B"}', "$"),
    ("json", '{"version": 1, "title": NaN}', "$"),
    ("yaml", "version: 1\ntitle: Butter sauce\nsteps:\n  - id: nope\n    text: Melt.\n", "steps[0].id"),
])
def test_invalid_response_keeps_text_and_path(client, fmt, response, path):
    auth = register(client)
    recipe = save(client, auth, butter_document())
    exchange = export(client, auth, recipe)
    checked = validate(client, auth, exchange, response, fmt)
    assert checked.status_code == 200
    assert checked.json()["valid"] is False
    assert checked.json()["errors"][0]["path"] == path
    assert checked.json()["errors"][0]["message"]
    kept = read_exchange(client, auth, exchange)
    assert kept["draft_response"] == response and kept["state"] == "exported"


def test_rewritten_wording_names_its_path(client):
    auth = register(client)
    recipe = save(client, auth, butter_document())
    exchange = export(client, auth, recipe)

    def rewrite(document):
        document["title"] = "Better sauce"
        document["steps"][1]["text"] = "Whisk in the rest."
    checked = validate(client, auth, exchange, answer(recipe, rewrite)).json()
    assert checked["valid"] is False
    assert [error["path"] for error in checked["errors"]] == ["steps[1].text", "title"]

    def foreign(document):
        split()(document)
        document["engineering"]["complete"] = False
        document["engineering"]["actions"][0]["inputs"][0]["source_id"] = "nowhere"
    checked = validate(client, auth, exchange, answer(recipe, foreign)).json()
    assert [error["path"] for error in checked["errors"]] == ["engineering.actions[0].inputs[0].source_id"]


def imported_copy(client, auth, fmt="yaml"):
    """A recipe with one plain, one substituted and one satisfying choice, exported and imported again."""
    grams = {"value": "100", "unit": "g"}
    choices = [{"food": "butter", "amount": grams},
               {"food": "margarine", "amount": grams, "substitution": {
                   "requested_food": "butter", "requested_amount": grams, "quantity_factor": "1"}},
               {"food": "salted butter", "amount": grams, "satisfaction": {"requested_food": "butter"}}]
    recipe = save(client, auth, {
        "title": "Butter sauce", "steps": [{"text": "Melt 60 g butter."}, {"text": "Stir in the rest."}],
        "ingredients": [{"text": "100 g butter", "interpretation": {"requirements": [{"choices": choices}]}}]}, "original")
    content = client.get(f"/api/recipes/{recipe['id']}/export", params={"format": fmt}, headers=auth).json()["content"]
    response = client.post("/api/interchange/import", headers=auth, json={
        "operation_id": "import", "format": fmt, "content": content})
    assert response.status_code == 201, response.text
    return fixtures.recipe_of(response.json())


@pytest.mark.parametrize("fmt", ["yaml", "json"])
def test_an_imported_recipe_takes_the_unchanged_answer(client, app, fmt):
    auth = register(client)
    recipe = imported_copy(client, auth, fmt)
    exchange = export(client, auth, recipe)
    checked = validate(client, auth, exchange, exported_answer(exchange)).json()
    assert checked["valid"] is True, checked["errors"]
    opened = open_review(client, auth, recipe, exchange["id"], checked["exchange"]["response_digest"])
    assert opened.status_code == 201, opened.text
    edited = edit_review(client, auth, opened.json(), opened.json()["document"])
    assert edited.status_code == 200, edited.text
    assert recipe_now(client, auth, recipe) == recipe and revisions(app, recipe) == 1


def test_an_imported_recipe_keeps_its_wording(client):
    auth = register(client)
    exchange = export(client, auth, imported_copy(client, auth))

    def choices(document):
        return document["ingredients"][0]["requirements"][0]["choices"]

    def refused(change):
        checked = validate(client, auth, exchange, exported_answer(exchange, change)).json()
        assert checked["valid"] is False
        return [error["path"] for error in checked["errors"]]

    reading = ["ingredients[0].interpretation"]
    assert refused(lambda d: choices(d)[0].update(food="ghee")) == reading
    assert refused(lambda d: choices(d)[0]["amount"].update(value="90")) == reading
    assert refused(lambda d: choices(d)[1]["substitution"].update(requested_food="lard")) == reading
    assert refused(lambda d: choices(d)[2].pop("satisfaction")) == reading
    assert refused(lambda d: d["steps"][0].update(text="Brown 60 g butter.")) == ["steps[0].text"]


def test_an_imported_recipe_keeps_its_amounts_in_a_transfer(client):
    auth = register(client)
    recipe = imported_copy(client, auth)
    exchange = export(client, auth, recipe)
    checked = validate(client, auth, exchange, exported_answer(exchange, split())).json()
    review = open_review(client, auth, recipe, exchange["id"], checked["exchange"]["response_digest"]).json()
    target = save_revision(client, auth, recipe, lambda document: document.update(title="Brown butter"))
    _, after = transferred(client, auth, review, target)
    assert after["conflicts"] == []
    assert [total["quantity"] for total in after["document"]["engineering"]["totals"]] == ["100"]


def test_an_unchanged_export_reads_as_unchanged(client):
    """Both for a copy and for a recipe that was never imported."""
    auth = register(client)
    copied = imported_copy(client, auth)
    listed = client.get("/api/recipes", headers=auth).json()["recipes"]
    assert len(listed) == 2 and copied["id"] in [recipe["id"] for recipe in listed]
    for recipe in listed:
        now = recipe_now(client, auth, recipe)
        content = client.get(f"/api/recipes/{recipe['id']}/export", headers=auth).json()["content"]
        shown = client.post("/api/interchange/preview", headers=auth, json={
            "mode": "edit", "format": "yaml", "content": content, "recipe_id": recipe["id"], "base_revision": now["revision_id"]})
        assert shown.status_code == 200, shown.text
        assert shown.json()["summary"]["unchanged"] is True


def test_saving_an_imported_recipe_unchanged_adds_no_revision(client, app):
    auth = register(client)
    recipe = imported_copy(client, auth)
    saved = client.put(f"/api/recipes/{recipe['id']}", headers=auth, json={
        "operation_id": "same", "base_revision": recipe["revision_id"], "document": recipe["document"]})
    assert saved.status_code == 200, saved.text
    assert saved.json()["revision_id"] == recipe["revision_id"] and revisions(app, recipe) == 1


def test_excess_response_opens_with_blockers(client, app):
    auth = register(client)
    recipe = save(client, auth, butter_document(("Melt 60 g butter.", "Add 50 g butter.")))
    _, review = reviewing(client, auth, recipe, split(second="50"))
    assert review["document"]["engineering"]["complete"] is True
    assert review["blockers"]
    refused = decide(client, auth, review)
    assert refused.status_code == 422 and refused.json()["detail"]["blockers"]
    assert revisions(app, recipe) == 1


def both_records(client, auth, review, exchange):
    return (client.get("/api/engineering-conversions/" + review["id"], headers=auth).json(),
            read_exchange(client, auth, exchange))


def events(app, prefix):
    with app.state.engine.connect() as db:
        return sorted(db.execute(text("""SELECT event_key FROM observations
            WHERE event_key LIKE :prefix"""), {"prefix": prefix + "%"}).scalars())


def stored(app):
    """Every row of the records an opening, decision or transfer touches."""
    with app.state.engine.connect() as db:
        return {name: sorted(map(repr, db.exec_driver_sql(f"SELECT * FROM {name}").all()))
                for name in ("recipes", "revisions", "conversions", "prompt_exchanges", "observations", "operations")}


def test_linked_approval_writes_one_revision(client, app):
    auth = register(client)
    recipe = save(client, auth, butter_document())
    exchange, review = reviewing(client, auth, recipe, split())
    with ThreadPoolExecutor(max_workers=3) as pool:
        replies = list(pool.map(lambda key: decide(client, auth, review, key=key), ["one", "two", "one"]))
    assert [reply.status_code for reply in replies if reply.status_code == 200], [r.text for r in replies]
    assert revisions(app, recipe) == 2
    saved = recipe_now(client, auth, recipe)
    conversion, linked = both_records(client, auth, review, exchange)
    assert (conversion["state"], linked["state"]) == ("approved", "approved")
    assert conversion["applied_revision"] == linked["applied_revision"] == saved["revision_id"]
    assert conversion["provenance"]["exchange_id"] == exchange["id"]
    assert conversion["source"] == recipe["document"]
    for key in ("one", "one", "three"):
        again = decide(client, auth, review, key=key)
        assert again.json()["applied_revision"] == saved["revision_id"], again.text
    assert revisions(app, recipe) == 2
    assert len([key for key in events(app, "") if "conversion.approved" in key]) == 1
    assert len([key for key in events(app, "") if "prompt_exchange.approved" in key]) == 1


@pytest.mark.parametrize("step", ["opening", "approval"])
def test_linked_write_rolls_back(client, app, step):
    auth = register(client)
    recipe = save(client, auth, butter_document())
    exchange, digest = answered(client, auth, recipe, split())
    if step == "approval":
        review = open_review(client, auth, recipe, exchange["id"], digest).json()
    before = stored(app)
    with fail_after_write(app.state.engine), pytest.raises(IntegrityError):
        if step == "opening":
            open_review(client, auth, recipe, exchange["id"], digest)
        else:
            decide(client, auth, review)
    assert stored(app) == before
    retried = (open_review(client, auth, recipe, exchange["id"], digest) if step == "opening"
               else decide(client, auth, review))
    assert retried.is_success, retried.text


def test_held_exchange_is_frozen(client, app):
    auth = register(client)
    recipe = save(client, auth, butter_document())
    exchange, review = reviewing(client, auth, recipe, split())
    before = stored(app)
    url = "/api/prompt-exchanges/" + exchange["id"]
    attempts = {
        "validate": {"format": "json", "response": json.dumps(answer(recipe))},
        "approve": {"operation_id": "p28-approve"},
        "reject": {"operation_id": "p28-reject", "response": "other"},
        "cancel": {"operation_id": "p28-cancel"},
    }
    for action, body in attempts.items():
        refused = client.post(f"{url}/{action}", headers=auth, json=body)
        assert refused.status_code == 409, (action, refused.text)
        assert refused.json()["detail"]["engineering_conversion_id"] == review["id"]
    second = open_review(client, auth, recipe, exchange["id"], read_exchange(client, auth, exchange)["response_digest"], "again")
    assert second.status_code == 409 and second.json()["detail"]["engineering_conversion_id"] == review["id"]
    assert stored(app) == before


def test_standalone_route_refuses_engineering(client, app):
    auth = register(client)
    recipe = save(client, auth, butter_document())
    exchange, _ = answered(client, auth, recipe, split())
    refused = client.post(f"/api/prompt-exchanges/{exchange['id']}/approve", headers=auth,
                          json={"operation_id": "p28"})
    assert refused.status_code == 409
    assert revisions(app, recipe) == 1
    manual = export(client, auth, recipe, "manual", purpose=None)
    assert validate(client, auth, manual, answer(recipe)).json()["valid"] is True
    digest = read_exchange(client, auth, manual)["response_digest"]
    assert open_review(client, auth, recipe, manual["id"], digest, "open-manual").status_code == 422


def test_changed_response_cannot_open(client):
    auth = register(client)
    recipe = save(client, auth, butter_document())
    exchange, digest = answered(client, auth, recipe, split())
    replaced = validate(client, auth, exchange, answer(recipe, split(first="70"))).json()
    assert replaced["valid"] is True
    refused = open_review(client, auth, recipe, exchange["id"], digest)
    assert refused.status_code == 409 and refused.json()["detail"]["code"] == "response_changed"
    assert client.get(f"/api/recipes/{recipe['id']}/engineering-conversions", headers=auth).json()["engineering_conversions"] == []


def test_stale_approval_keeps_proposal(client, app):
    auth = register(client)
    recipe = save(client, auth, butter_document())
    exchange, review = reviewing(client, auth, recipe, split())
    other = client.put("/api/recipes/" + recipe["id"], headers=auth, json={
        "operation_id": "elsewhere", "base_revision": recipe["revision_id"],
        "document": {**recipe["document"], "title": "Brown butter"}})
    assert other.status_code == 200
    refused = decide(client, auth, review)
    assert refused.status_code == 409
    assert refused.json()["detail"]["current_revision"] == other.json()["revision_id"]
    conversion, linked = both_records(client, auth, review, exchange)
    assert conversion["state"] == "review" and conversion["stale"] is True
    assert conversion["document"] == review["document"]
    assert linked["draft_response"] and linked["applied_revision"] is None
    assert revisions(app, recipe) == 2
    unopened = export(client, auth, other.json(), "later")
    assert validate(client, auth, unopened, answer(other.json())).json()["valid"] is True


@pytest.mark.parametrize("decision,state", [("reject", "rejected"), ("cancel", "cancelled")])
def test_decisions_update_both_records(client, app, decision, state):
    auth = register(client)
    recipe = save(client, auth, butter_document())
    exchange, review = reviewing(client, auth, recipe, split())
    text_ = read_exchange(client, auth, exchange)["draft_response"]
    assert decide(client, auth, review, decision).status_code == 200
    conversion, linked = both_records(client, auth, review, exchange)
    assert (conversion["state"], linked["state"]) == (state, state)
    assert linked["draft_response"] == text_ and linked["applied_revision"] is None
    assert conversion["source"] == recipe["document"]
    assert recipe_now(client, auth, recipe) == recipe and revisions(app, recipe) == 1
    assert len([key for key in events(app, "") if "prompt_exchange." + state in key]) == 1


def test_foreign_exchange_cannot_be_attached(client, app):
    alice, bob = register(client, "alice"), register(client, "bob")
    mine = save(client, alice, butter_document())
    other = save(client, alice, butter_document(), "other")
    theirs = save(client, bob, butter_document(), "bob")
    exchange, digest = answered(client, alice, mine, split())
    before = stored(app)
    assert open_review(client, alice, other, exchange["id"], digest).status_code == 404
    assert open_review(client, bob, theirs, exchange["id"], digest).status_code == 404
    assert open_review(client, alice, mine, "nowhere", digest).status_code == 404
    assert stored(app) == before


def shares(total, unit, first, ingredient=0):
    """One ingredient shared by the first two steps: a typed first use and the remainder."""
    def change(document):
        identity = document["ingredients"][ingredient]["id"]
        one, two = (step["id"] for step in document["steps"][:2])
        document["engineering"] = {
            "complete": True, "totals": [{"ingredient_id": identity, "quantity": total, "unit": unit}],
            "actions": [
                {"id": "first", "step_id": one, "label": "First", "inputs": [
                    {"source": "ingredient", "source_id": identity, "quantity": first}]},
                {"id": "rest", "step_id": two, "label": "Rest", "prerequisites": ["first"], "inputs": [
                    {"source": "ingredient", "source_id": identity, "remainder": True}]},
            ]}
        # Other ingredients are used once, whole.
        for number, line in enumerate(document["ingredients"]):
            if number != ingredient:
                document["engineering"]["actions"][0]["inputs"].append(
                    {"source": "ingredient", "source_id": line["id"]})
    return change


# One row per allocation box: lines, steps, graph, marked (ingredient, step, words), remainder.
EVIDENCE = {
    "A26": (["100 g butter"], ["Use the butter (60 g), then the rest."], ("100", "g", "60"), None, "40"),
    "A27": (["2 tbsp oil"], ["Add a tablespoon of the oil, then the rest."], ("2", "tbsp", "1"), None, "1"),
    "A28": (["1 kg flour"], ["Use 500 g flour, then the rest."], ("1000", "g", "500"), None, "500"),
    "A29": (["100 g butter"], ["Cube the butter and use 60 g of it."], ("100", "g", "60"),
            (0, 0, "butter and use 60 g of it"), "40"),
    "A31": (["100 g butter"], ["Use some butter, then the rest."], ("100", "g", "60"), None, None),
    "A32": (["100 g butter"], ["Use some butter, then the rest."], ("100", "g", "60"), (0, 0, "some butter"), None),
    "A36": (["100 g butter", "4 butter cookies"], ["Crush 50 g butter cookies."], ("100", "g", "50"),
            (0, 0, "50 g butter cookies"), None),
    "A37": (["100 g butter"], ["Twenty grams of butter goes in the pan."], ("100", "g", "20"),
            (0, 0, "Twenty grams of butter"), "80"),
    "A38": (["100 g butter"], ["Melt 20-30 g butter."], ("100", "g", "25"), (0, 0, "20-30 g butter"), None),
    "A39": (["100 g butter", "200 g butter"], ["Melt 60 g butter."], ("100", "g", "60"),
            (0, 0, "60 g butter"), "40"),
}


@pytest.mark.parametrize("box", EVIDENCE)
def test_response_amount_evidence(client, app, box):
    lines, first_steps, graph, mark, remainder = EVIDENCE[box]
    auth = register(client)
    recipe = save(client, auth, {"title": "Sauce", "ingredients": [{"text": line} for line in lines],
                                 "steps": [{"text": step} for step in [*first_steps, "Stir in the rest."]]})
    _, review = reviewing(client, auth, recipe, shares(*graph))
    if mark:
        if box in ("A29", "A37", "A39"):
            assert any("not stated" in reason for reason in review["blockers"]), "unmarked wording is ambiguous"
        ingredient, step, words = mark
        passage = {"ingredient_id": recipe["document"]["ingredients"][ingredient]["id"],
                   "line_id": recipe["document"]["steps"][step]["id"], "text": words}
        marked = edit_review(client, auth, review, review["document"], passages=[passage])
        assert marked.status_code == 200, marked.text
        review = marked.json()
        assert client.get("/api/engineering-conversions/" + review["id"], headers=auth).json()["passages"] == [passage]

    approved = decide(client, auth, review)
    if remainder is None:
        assert approved.status_code == 422, approved.text
        assert any("not stated" in reason for reason in approved.json()["detail"]["blockers"])
        assert review["allocations"] == [] and revisions(app, recipe) == 1
    else:
        assert approved.status_code == 200, approved.text
        assert [item["quantity"] for item in approved.json()["allocations"] if item["remainder"]] == [remainder]
        assert approved.json()["source"].get("convention") == recipe["document"].get("convention")
        assert revisions(app, recipe) == 2


@pytest.mark.parametrize("graph,reason", [
    (split(total="100"), None),
    (split(first="120"), "excess"),
    (shares("100", "ml", "60"), "disagrees"),
])
def test_impossible_amounts_stay_unresolved(client, app, graph, reason):
    """A17, A33 and A34. An unsupported butter split stays blocked until corrected."""
    auth = register(client)
    recipe = save(client, auth, butter_document(("Melt some butter.", "Stir in the rest.")) if reason is None
                  else butter_document(("Melt 120 g butter.", "Stir in the rest.")) if reason == "excess"
                  else butter_document())
    _, review = reviewing(client, auth, recipe, graph)
    assert review["blockers"]
    if reason:
        assert any(reason in message for message in review["blockers"]), review["blockers"]
    assert decide(client, auth, review).status_code == 422
    assert revisions(app, recipe) == 1


def test_incomplete_and_corrected_retry(client, app):
    """A19 and A35. Unfinished work saves without touching the recipe, and corrections stay."""
    auth = register(client)
    recipe = save(client, auth, butter_document(("Melt 60 g butter.", "Stir in the rest.")))
    exchange, review = reviewing(client, auth, recipe, split(first=None, complete=False))
    assert review["blockers"]
    assert decide(client, auth, review).status_code == 422
    corrected = copy.deepcopy(review["document"])
    corrected["engineering"]["actions"][0]["inputs"][0]["quantity"] = "60"
    saved = edit_review(client, auth, review, corrected)
    assert saved.status_code == 200 and saved.json()["version"] == 2
    assert recipe_now(client, auth, recipe) == recipe
    refused = decide(client, auth, saved.json())
    assert refused.status_code == 422  # still marked incomplete
    corrected["engineering"]["complete"] = True
    finished = edit_review(client, auth, saved.json(), corrected, "finish").json()
    assert finished["document"]["engineering"]["actions"][0]["inputs"][0]["quantity"] == "60"
    assert decide(client, auth, finished, key="approve").status_code == 200
    assert revisions(app, recipe) == 2
    assert read_exchange(client, auth, exchange)["draft_response"] == json.dumps(answer(recipe, split(first=None, complete=False)))


def test_exchange_makes_no_outside_call(tmp_path):
    with _block_network(), fixtures.installation(tmp_path / "platform.sqlite") as instance:
        client = instance.register()
        auth = {}
        recipe = save(client, auth, butter_document())
        exchange, review = reviewing(client, auth, recipe, split())
        assert (exchange["providers_enabled"], exchange["external_calls"]) == (False, 0)
        assert decide(client, auth, review).status_code == 200
        assert client.get("/api/recipes/" + recipe["id"]).json()["number"] == 2


def test_replay(client, app):
    auth = register(client)
    save(client, auth, butter_document())
    before = stored(app)
    corpus = json.loads((Path(__file__).parent / "fixtures" / "conversion_e03a2.json").read_text(encoding="utf-8"))
    with _block_network():
        first, second = replay(corpus), replay(corpus)
    assert first == second and stored(app) == before
    print(json.dumps(first, indent=2, sort_keys=True))
    assert first["dataset"] == "e03a2-1"
    assert {case["id"]: case["failures"] for case in first["cases"]} == {
        "supported-split": [],
        "abstention": ["omissions"],
        "invented-split": ["invented_amounts"],
        "duplicate-key": ["malformed"],
        "rewritten-step": ["prose"],
    }
    assert (first["passed"], first["total"]) == (1, 5)


BUTTER = {"title": "Butter sauce", "ingredients": [{"text": "100 g butter"}],
          "steps": [{"text": "Melt 60 g butter."}, {"text": "Stir in the rest."}, {"text": "Rest the sauce 5 minutes."}]}


def corrections(document):
    """The reviewer's corrections: a 60/40 split and a five minute rest."""
    split()(document)
    document["engineering"]["actions"].append(
        {"id": "rest", "step_id": document["steps"][2]["id"], "label": "Rest", "prerequisites": ["stir"],
         "passive_minutes": "5", "inputs": [], "outputs": []})


def save_revision(client, auth, recipe, change, key="elsewhere"):
    """Another device edits the recipe."""
    document = copy.deepcopy(recipe["document"])
    change(document)
    response = client.put("/api/recipes/" + recipe["id"], headers=auth, json={
        "operation_id": key, "base_revision": recipe["revision_id"], "document": document})
    assert response.status_code == 200, response.text
    return response.json()


def compare(client, auth, review, target, version=None):
    return client.post(f"/api/engineering-conversions/{review['id']}/transfer/preview", headers=auth,
                       json={"version": version or review["version"], "target_revision": target["revision_id"]})


def carry(client, auth, review, target, digest, key="carry", version=None):
    return client.post(f"/api/engineering-conversions/{review['id']}/transfer", headers=auth, json={
        "operation_id": key, "version": version or review["version"],
        "target_revision": target["revision_id"], "preview_digest": digest})


def transferred(client, auth, review, target, key="carry"):
    shown = compare(client, auth, review, target)
    assert shown.status_code == 200, shown.text
    made = carry(client, auth, review, target, shown.json()["preview_digest"], key)
    assert made.status_code == 201, made.text
    return shown.json(), made.json()


def stale_review(client, auth, change, graph=corrections, document=BUTTER):
    recipe = save(client, auth, document)
    exchange, review = reviewing(client, auth, recipe, graph)
    return recipe, exchange, review, save_revision(client, auth, recipe, change)


def action(document, identity):
    return next((item for item in document["engineering"]["actions"] if item["id"] == identity), None)


def reorder(document):
    document["title"] = "Brown butter sauce"
    document["steps"] = [document["steps"][0], document["steps"][2], document["steps"][1]]


def test_transfer_carries_unchanged_corrections(client, app):
    """A40 to A43, A49, A50, A57, A58, A85."""
    auth = register(client)

    def harmless(document):
        document["title"] = "Brown butter sauce"
        document["ingredients"].append({"id": None, "text": "1 g salt"})
        document["steps"].append({"id": None, "text": "Season."})
        document["steps"].insert(0, document["steps"].pop(2))  # the rest moves first
    recipe, exchange, review, latest = stale_review(client, auth, harmless)
    before = stored(app)
    shown = compare(client, auth, review, latest).json()
    assert stored(app) == before, "a comparison writes nothing"
    assert shown["source"] == recipe["document"] and shown["corrected"] == review["document"]
    assert shown["latest"] == latest["document"] and shown["conflicts"] == []
    assert {item["id"] for item in shown["matches"]} >= {"melt", "stir", "rest"}

    made = carry(client, auth, review, latest, shown["preview_digest"]).json()
    assert made["id"] != review["id"] and made["origin_engineering_conversion_id"] == review["id"]
    assert made["base_revision"] == latest["revision_id"] and made["recipe_id"] == recipe["id"]
    assert made["version"] == 1 and made["exchange_id"] is None and made["source"] == latest["document"]
    assert made["document"]["title"] == "Brown butter sauce"
    assert action(made["document"], "rest")["passive_minutes"] == "5"
    assert action(made["document"], "rest")["step_id"] == recipe["document"]["steps"][2]["id"]
    assert made["document"]["engineering"]["complete"] is False
    assert revisions(app, recipe) == 2
    after = stored(app)
    assert after["revisions"] == before["revisions"] and after["prompt_exchanges"] == before["prompt_exchanges"]
    original = client.get("/api/engineering-conversions/" + review["id"], headers=auth).json()
    assert {k: original[k] for k in ("source", "document", "passages", "state", "version")} == {
        k: review[k] for k in ("source", "document", "passages", "state", "version")}
    assert len(client.get(f"/api/recipes/{recipe['id']}/engineering-conversions", headers=auth).json()["engineering_conversions"]) == 2


def less_butter(document):
    document["ingredients"][0]["text"] = "80 g butter"


def test_transfer_conflicts_block_approval(client, app):
    """A45, A47, A59, A60, A86."""
    auth = register(client)
    recipe, exchange, review, latest = stale_review(client, auth, less_butter)
    shown, made = transferred(client, auth, review, latest)
    butter = recipe["document"]["ingredients"][0]["id"]
    [conflict] = made["conflicts"]
    assert conflict["id"] == "allocation:" + butter and conflict["resolution"] is None
    assert conflict["previous"]["total"]["quantity"] == "100"
    assert [share.get("quantity") or share.get("remainder") for share in conflict["previous"]["shares"]] == ["60", True]
    assert conflict["current"] == "80 g butter"
    assert made["document"]["engineering"]["totals"] == []
    assert action(made["document"], "melt")["inputs"][0].get("quantity") is None
    assert action(made["document"], "stir")["inputs"][0]["remainder"] is False
    assert any("Resolve the conflict" in reason for reason in made["blockers"])

    fixed = copy.deepcopy(made["document"])
    fixed["engineering"].update(complete=True, totals=[{"ingredient_id": butter, "quantity": "80", "unit": "g"}])
    action(fixed, "melt")["inputs"][0]["quantity"] = "60"
    action(fixed, "stir")["inputs"][0]["remainder"] = True
    open_still = edit_review(client, auth, made, fixed).json()
    assert [r for r in open_still["blockers"] if "Resolve the conflict" in r]
    refused = decide(client, auth, open_still, key="early")
    assert refused.status_code == 422 and revisions(app, recipe) == 2
    assert edit_review(client, auth, open_still, fixed, "unknown", resolutions={"action:x": "repaired"}).status_code == 422

    settled = edit_review(client, auth, open_still, fixed, "settle",
                          resolutions={conflict["id"]: "repaired"}).json()
    assert edit_review(client, auth, open_still, fixed, "settle",
                       resolutions={conflict["id"]: "discarded"}).status_code == 409
    assert settled["version"] == open_still["version"] + 1 and settled["blockers"] == []
    assert settled["conflicts"][0]["resolution"] == "repaired"
    before = read_exchange(client, auth, exchange)
    approved = decide(client, auth, settled, key="approve")
    assert approved.status_code == 200, approved.text
    assert decide(client, auth, settled, key="approve").json() == approved.json()
    assert revisions(app, recipe) == 3
    saved = recipe_now(client, auth, recipe)["document"]
    assert saved["engineering"]["totals"][0]["quantity"] == "80"
    assert read_exchange(client, auth, exchange) == {**before, "current_revision": approved.json()["applied_revision"]}
    original = client.get("/api/engineering-conversions/" + review["id"], headers=auth).json()
    assert original["state"] == "review" and original["document"] == review["document"]


def test_transferred_draft_still_checks_the_whole_graph(client, app):
    """A59. Settling a conflict does not skip the amount checks against the latest revision."""
    auth = register(client)
    recipe, _, review, latest = stale_review(client, auth, less_butter)
    _, made = transferred(client, auth, review, latest)
    butter = recipe["document"]["ingredients"][0]["id"]
    wrong = copy.deepcopy(made["document"])
    wrong["engineering"].update(complete=True, totals=[{"ingredient_id": butter, "quantity": "100", "unit": "g"}])
    action(wrong, "melt")["inputs"][0]["quantity"] = "60"
    action(wrong, "stir")["inputs"][0]["remainder"] = True
    settled = edit_review(client, auth, made, wrong, resolutions={made["conflicts"][0]["id"]: "repaired"}).json()
    assert any("disagrees" in reason for reason in settled["blockers"])
    assert decide(client, auth, settled).status_code == 422 and revisions(app, recipe) == 2


def test_removed_and_renamed_occurrences_get_nothing(client):
    """A44, A46."""
    auth = register(client)

    def replace_line(document):
        document["ingredients"][0] = {"id": None, "text": "100 g butter"}
        document["steps"][2] = {"id": None, "text": "Rest the sauce 5 minutes."}
    recipe, _, review, latest = stale_review(client, auth, replace_line)
    _, made = transferred(client, auth, review, latest)
    ids = {conflict["id"] for conflict in made["conflicts"]}
    assert ids == {"action:rest", "allocation:" + recipe["document"]["ingredients"][0]["id"]}
    assert action(made["document"], "rest") is None
    assert action(made["document"], "melt")["inputs"] == []
    assert made["document"]["engineering"]["totals"] == []
    kept = next(c for c in made["conflicts"] if c["id"] == "action:rest")
    assert kept["previous"]["passive_minutes"] == "5"
    discarded = edit_review(client, auth, made, made["document"],
                            resolutions={conflict: "discarded" for conflict in ids}).json()
    assert not [reason for reason in discarded["blockers"] if "Resolve the conflict" in reason]


def test_changed_passage_needs_fresh_review(client, app):
    """A48."""
    auth = register(client)
    recipe = save(client, auth, butter_document(("Cube the butter and use 60 g of it.", "Stir in the rest.")))
    _, review = reviewing(client, auth, recipe, shares("100", "g", "60"))
    passage = {"ingredient_id": recipe["document"]["ingredients"][0]["id"],
               "line_id": recipe["document"]["steps"][0]["id"], "text": "butter and use 60 g of it"}
    review = edit_review(client, auth, review, review["document"], passages=[passage]).json()
    assert review["blockers"] == []

    def reword(document):
        document["steps"][0]["text"] = "Dice the butter and use 60 g of it."
    latest = save_revision(client, auth, recipe, reword)
    _, made = transferred(client, auth, review, latest)
    assert made["passages"] == []
    assert {c["kind"] for c in made["conflicts"]} == {"passage", "action"}
    original = client.get("/api/engineering-conversions/" + review["id"], headers=auth).json()
    assert original["passages"] == [passage]


def test_transfer_keeps_both_devices_edits(client, app):
    """A82, A83, A84."""
    auth = register(client)
    recipe = save(client, auth, BUTTER)
    _, seeded = reviewing(client, auth, recipe, corrections)
    assert decide(client, auth, seeded).status_code == 200
    base = recipe_now(client, auth, recipe)
    exchange, review = reviewing(client, auth, base, lambda d: d.update(
        engineering=copy.deepcopy(base["document"]["engineering"])), key="second")
    mine = copy.deepcopy(review["document"])
    action(mine, "melt")["active_minutes"] = None
    action(mine, "melt")["cue"] = "Foaming"
    action(mine, "rest")["cue"] = "Mine"
    review = edit_review(client, auth, review, mine).json()

    def theirs(document):
        action(document, "stir")["equipment"] = "Whisk"
        action(document, "rest")["cue"] = "Theirs"
    latest = save_revision(client, auth, base, theirs)
    _, made = transferred(client, auth, review, latest)
    assert action(made["document"], "stir")["equipment"] == "Whisk"
    assert action(made["document"], "melt")["cue"] == "Foaming"
    assert action(made["document"], "rest")["cue"] == "Theirs"
    assert [c["id"] for c in made["conflicts"]] == ["action:rest"]

    def later(document):
        document["title"] = "Later sauce"
    newest = save_revision(client, auth, latest, later, "later")
    _, again = transferred(client, auth, made, newest, "again")
    assert again["origin_engineering_conversion_id"] == made["id"]
    assert action(again["document"], "melt")["cue"] == "Foaming"
    assert [c["id"] for c in again["conflicts"]] == ["action:rest"], "an unsettled conflict stays open"


def test_second_transfer_keeps_an_unsettled_split(client):
    """A84. The ingredient changes again before the cook has dealt with the first conflict."""
    auth = register(client)
    recipe, _, review, latest = stale_review(client, auth, less_butter)
    _, made = transferred(client, auth, review, latest)
    newest = save_revision(client, auth, latest, lambda d: d["ingredients"][0].update(text="90 g butter"), "newest")
    _, again = transferred(client, auth, made, newest, "again")
    [conflict] = again["conflicts"]
    assert conflict["previous"] == made["conflicts"][0]["previous"]
    assert conflict["previous"]["total"]["quantity"] == "100"
    assert conflict["current"] == "90 g butter"


def test_transfer_with_a_shared_output_identity_opens_a_conflict(client):
    """A42 and A83. Both sides named a result "melted"."""
    auth = register(client)
    recipe, _, review, _ = stale_review(client, auth, lambda d: d.update(title="Brown butter"))
    current = client.get("/api/recipes/" + recipe["id"], headers=auth).json()

    def other_action(document):
        document["engineering"] = {"complete": False, "totals": [], "actions": [
            {"id": "melt-butter", "step_id": document["steps"][0]["id"], "label": "Melt butter",
             "inputs": [], "outputs": [{"id": "melted", "label": "Melted butter"}]}]}
    latest = save_revision(client, auth, current, other_action, "graph")
    _, made = transferred(client, auth, review, latest)
    [conflict] = [item for item in made["conflicts"] if item["id"] == "action:melt"]
    assert conflict["previous"]["outputs"][0]["id"] == "melted"
    assert action(made["document"], "melt") is None
    assert action(made["document"], "melt-butter")["outputs"][0]["id"] == "melted"


@pytest.mark.parametrize("amounts", [{"quantity": "40"}, {"quantity": "40", "scale_mode": "custom", "custom_factor": "2"}])
def test_transfer_keeps_an_unfinished_graph_saveable(client, amounts):
    """A42 and A45. A saved fraction or custom factor does not stop the new draft opening."""
    auth = register(client)

    def fractions(document):
        butter = document["ingredients"][0]["id"]
        step = document["steps"]
        document["engineering"] = {"complete": False,
            "totals": [{"ingredient_id": butter, "quantity": "100", "unit": "g"}], "actions": [
                {"id": "melt", "step_id": step[0]["id"], "label": "Melt",
                 "inputs": [{"source": "ingredient", "source_id": butter, "fraction": "3/5"}], "outputs": []},
                {"id": "stir", "step_id": step[1]["id"], "label": "Stir",
                 "inputs": [{"source": "ingredient", "source_id": butter, "remainder": True}], "outputs": []}]}
    seeded = save(client, auth, BUTTER)
    base = save_revision(client, auth, seeded, fractions, "graph")

    def correct(document):
        document["engineering"] = copy.deepcopy(base["document"]["engineering"])
        stir = action(document, "stir")["inputs"][0]
        stir.update(remainder=False, **amounts)
    _, review = reviewing(client, auth, base, correct)
    latest = save_revision(client, auth, base, less_butter, "less")
    _, made = transferred(client, auth, review, latest)
    assert made["document"]["engineering"]["totals"] == []
    for identity in ("melt", "stir"):
        [item] = action(made["document"], identity)["inputs"]
        assert item.get("quantity") is None and item.get("fraction") is None and item["remainder"] is False
    assert action(made["document"], "stir")["inputs"][0]["scale_mode"] == amounts.get("scale_mode", "proportional")
    assert [conflict["kind"] for conflict in made["conflicts"]] == ["allocation"]


def test_transfer_rechecks_both_versions(client, app):
    """A51, A53 to A56, A61."""
    auth = register(client)
    other = save(client, auth, butter_document(), "other")
    recipe, exchange, review, latest = stale_review(client, auth, less_butter)
    assert client.post(f"/api/prompt-exchanges/{exchange['id']}/approve", headers=auth,
                       json={"operation_id": "old"}).status_code == 409
    assert compare(client, auth, review, other).status_code == 404
    assert compare(client, auth, review, recipe).status_code == 409
    shown = compare(client, auth, review, latest).json()
    before = stored(app)

    assert carry(client, auth, review, latest, "0" * 64, "bad").status_code == 409
    assert stored(app) == before
    newest = save_revision(client, auth, latest, lambda d: d.update(title="Again"), "second-edit")
    refused = carry(client, auth, review, latest, shown["preview_digest"], "late")
    detail = refused.json()["detail"]
    assert refused.status_code == 409 and detail["code"] == "recipe_changed"
    assert detail["current_revision"] == newest["revision_id"]
    assert len(client.get(f"/api/recipes/{recipe['id']}/engineering-conversions", headers=auth).json()["engineering_conversions"]) == 1

    shown = compare(client, auth, review, newest).json()
    changed = copy.deepcopy(review["document"])
    action(changed, "melt")["label"] = "Melt gently"
    edited = edit_review(client, auth, review, changed).json()
    refused = carry(client, auth, review, newest, shown["preview_digest"], "edited")
    assert refused.status_code == 409 and refused.json()["detail"]["version"] == edited["version"]

    shown, made = transferred(client, auth, edited, newest)
    assert carry(client, auth, edited, newest, shown["preview_digest"]).json() == made
    assert carry(client, auth, edited, latest, shown["preview_digest"]).status_code == 409, "same key, other target"
    assert len(client.get(f"/api/recipes/{recipe['id']}/engineering-conversions", headers=auth).json()["engineering_conversions"]) == 2
    late = copy.deepcopy(edited["document"])
    action(late, "melt")["label"] = "Late result"
    assert edit_review(client, auth, edited, late, "late-edit").status_code == 200
    assert client.get("/api/engineering-conversions/" + made["id"], headers=auth).json() == made
    assert decide(client, auth, edited, "cancel", "close", version=edited["version"] + 1).status_code == 200
    assert compare(client, auth, edited, newest, version=edited["version"] + 1).status_code == 409


def test_inline_reference_follows_its_action(client):
    auth = register(client)

    def marked(document):
        corrections(document)
        document["steps"][0]["text"] = "Melt 60 g butter [A]."
        document["engineering"]["actions"][0]["inputs"][0]["reference"] = "A"

    def harmless(document):
        document["title"] = "Brown butter sauce"
    recipe, _, review, latest = stale_review(client, auth, harmless, graph=marked)
    _, made = transferred(client, auth, review, latest)
    assert made["document"]["steps"][0]["text"] == "Melt 60 g butter [A]."
    assert made["conflicts"] == []


def routes(recipe_id, exchange_id, engineering_conversion_id, revision, digest):
    exchanges = f"/api/recipes/{recipe_id}/prompt-exchanges"
    exchange, review = "/api/prompt-exchanges/" + exchange_id, "/api/engineering-conversions/" + engineering_conversion_id
    pinned = {"version": 1, "target_revision": revision}
    return [
        ("POST", exchanges + "/preview", {"purpose": "engineering"}),
        ("POST", exchanges, {"operation_id": "x"}),
        ("GET", exchanges, None),
        ("GET", exchange, None),
        ("POST", exchange + "/validate", {"format": "json", "response": "{}"}),
        ("POST", exchange + "/approve", {"operation_id": "x"}),
        ("POST", exchange + "/reject", {"operation_id": "x"}),
        ("POST", exchange + "/cancel", {"operation_id": "x"}),
        ("POST", f"/api/recipes/{recipe_id}/engineering-conversions", {
            "operation_id": "x", "base_revision": revision, "exchange_id": exchange_id, "response_digest": digest}),
        ("GET", f"/api/recipes/{recipe_id}/engineering-conversions", None),
        ("GET", review, None),
        ("PATCH", review, {"operation_id": "x", "version": 1, "document": {"title": "Taken"}}),
        ("POST", review + "/approve", {"operation_id": "x", "version": 1}),
        ("POST", review + "/reject", {"operation_id": "x", "version": 1}),
        ("POST", review + "/cancel", {"operation_id": "x", "version": 1}),
        ("POST", review + "/transfer/preview", pinned),
        ("POST", review + "/transfer", {**pinned, "operation_id": "x", "preview_digest": "0"}),
    ]


def test_household_access(client, app):
    """S1 and S2."""
    alice, bob = register(client, "alice"), register(client, "bob")
    recipe = save(client, alice, butter_document())
    exchange, review = reviewing(client, alice, recipe, split())
    theirs = save(client, bob, butter_document(), "bob")
    digest = read_exchange(client, alice, exchange)["response_digest"]
    before = stored(app)
    for method, url, body in routes(recipe["id"], exchange["id"], review["id"], recipe["revision_id"], digest):
        assert client.request(method, url, json=body).status_code == 401, url
        foreign = client.request(method, url, headers=bob, json=body)
        assert foreign.status_code == 404, (url, foreign.text)
        for private in ("Butter sauce", "Melt 60 g", exchange["prompt_sha256"]):
            assert private not in foreign.text
    # A foreign exchange or target inside one's own request.
    assert open_review(client, bob, theirs, exchange["id"], digest, "nested").status_code == 404
    _, own = reviewing(client, bob, theirs, split(), key="bob")
    before = stored(app)
    assert compare(client, bob, own, recipe).status_code == 404
    assert stored(app) == before


def test_refused_writes_store_nothing(client, app):
    """S3, S4 and S6."""
    auth = register(client)
    recipe = save(client, auth, butter_document())
    exchange, digest = answered(client, auth, recipe, split())
    opening = f"/api/recipes/{recipe['id']}/engineering-conversions"
    base = {"operation_id": "bad", "base_revision": recipe["revision_id"]}
    linked = {**base, "exchange_id": exchange["id"], "response_digest": digest}
    before = stored(app)
    for body in (base, {**linked, "document": recipe["document"]},
                 {**base, "exchange_id": exchange["id"]}, {**base, "response_digest": digest},
                 {**linked, "operation_id": "internal:x"}):
        assert client.post(opening, headers=auth, json=body).status_code == 422, body
    assert client.post(f"/api/recipes/{recipe['id']}/prompt-exchanges", headers=auth, json={
        "operation_id": "no-digest", "purpose": "engineering", "base_revision": recipe["revision_id"]}).status_code == 422
    assert stored(app) == before

    review = open_review(client, auth, recipe, exchange["id"], digest).json()
    assert client.post(opening, headers=auth, json={**linked, "operation_id": "open",
                                                    "response_digest": "0" * 64}).status_code == 409
    edited = edit_review(client, auth, review, review["document"] | {
        "engineering": {**review["document"]["engineering"], "complete": False}}).json()
    before = stored(app)
    # One operation key answers only the input it was first used with.
    export_body = {"operation_id": "export", "instructions": ""}
    assert client.post(f"/api/recipes/{recipe['id']}/prompt-exchanges", headers=auth, json=export_body).status_code == 409
    assert client.post(opening, headers=auth, json={
        **linked, "operation_id": "open", "exchange_id": "another"}).status_code == 409
    for reply in (edit_review(client, auth, review, review["document"], "stale"),
                  decide(client, auth, review, key="stale-decision")):
        assert reply.status_code == 409 and reply.json()["detail"]["version"] == edited["version"]
    stale = compare(client, auth, review, recipe)
    assert stale.status_code == 409 and stale.json()["detail"]["version"] == edited["version"]
    assert stored(app) == before


def test_one_event_per_action(client, app):
    """S5, S9, S10 and S33."""
    auth = register(client)
    recipe = save(client, auth, butter_document((SECRET_STEP, "Stir in the rest.")))
    mine = lambda: [key for key in events(app, "") if "conversion." in key or "prompt_exchange." in key]
    exchange = export(client, auth, recipe)
    assert export(client, auth, recipe) == exchange
    document = exported_answer(exchange)
    checked = validate(client, auth, exchange, document).json()
    digest = checked["exchange"]["response_digest"]
    review = open_review(client, auth, recipe, exchange["id"], digest).json()
    assert len(mine()) == 2, mine()  # exported and opened; redaction and restoring are not actions

    changed = copy.deepcopy(review["document"])
    changed["engineering"]["complete"] = True
    edited = edit_review(client, auth, review, changed).json()
    assert edit_review(client, auth, review, changed).json() == edited
    latest = save_revision(client, auth, recipe, lambda d: d.update(title="Brown butter"))
    replayed = open_review(client, auth, recipe, exchange["id"], digest).json()
    # `local` reports what holds now, outside the saved reply.
    assert {**replayed, "local": review["local"]} == review, "replayed after the head moved"
    shown, made = transferred(client, auth, edited, latest)
    assert carry(client, auth, edited, latest, shown["preview_digest"]).json() == made
    assert decide(client, auth, edited, "reject").status_code == 200
    assert decide(client, auth, edited, "reject").status_code == 200
    assert len(mine()) == 6, mine()
    with app.state.engine.connect() as db:
        recorded = db.execute(text("""SELECT envelope FROM observations""")).scalars().all()
    assert not [row for row in recorded if "stir." in row or "chef@" in row]
    assert revisions(app, recipe) == 2


def test_concurrent_writes(client, app):
    """S7."""
    auth = register(client)
    second = {"Authorization": "Bearer " + client.post("/api/login", json={
        "username": "alice", "password": "password123"}).json()["token"]}
    recipe = save(client, auth, butter_document())
    exchange, digest = answered(client, auth, recipe, split())
    opened = race_writes(app.state.engine,
                         lambda: open_review(client, auth, recipe, exchange["id"], digest),
                         lambda: open_review(client, second, recipe, exchange["id"], digest))
    assert opened[0].json() == opened[1].json() and opened[0].status_code == 201
    latest = save_revision(client, auth, recipe, lambda d: d.update(title="Brown butter"))
    review = opened[0].json()
    preview_ = compare(client, auth, review, latest).json()["preview_digest"]
    made = race_writes(app.state.engine, lambda: carry(client, auth, review, latest, preview_),
                       lambda: carry(client, second, review, latest, preview_))
    assert made[0].json() == made[1].json()
    assert len(client.get(f"/api/recipes/{recipe['id']}/engineering-conversions", headers=auth).json()["engineering_conversions"]) == 2
    draft = made[0].json()
    complete = copy.deepcopy(draft["document"])
    complete["engineering"]["complete"] = True
    draft = edit_review(client, auth, draft, complete).json()
    assert draft["blockers"] == []
    approved = race_writes(app.state.engine, lambda: decide(client, auth, draft),
                           lambda: decide(client, second, draft))
    assert approved[0].json() == approved[1].json() and approved[0].status_code == 200
    assert revisions(app, recipe) == 3


def test_transfer_rolls_back(client, app):
    """S8 for a transfer."""
    auth = register(client)
    recipe, _, review, latest = stale_review(client, auth, less_butter)
    shown = compare(client, auth, review, latest).json()
    before = stored(app)
    with fail_after_write(app.state.engine), pytest.raises(IntegrityError):
        carry(client, auth, review, latest, shown["preview_digest"])
    assert stored(app) == before
    assert carry(client, auth, review, latest, shown["preview_digest"]).status_code == 201


def test_restart_and_restore(tmp_path):
    """S15, S18, S19, S20, A24, A30, A80 and A81."""
    path = tmp_path / "platform.sqlite"
    pages = []
    with fixtures.installation(path) as instance:
        client = instance.register()
        draft = client.post("/api/imports", content=(
            b"<html><h1>Soup</h1><h2>Ingredients</h2><ul><li>100 g butter</li></ul>"
            b"<h2>Directions</h2><ol><li>Melt 60 g butter.</li><li>Stir in the rest.</li></ol></html>"),
            headers={"Content-Type": "text/html", "X-Operation-Key": "paste",
                     "X-Source-Origin": "https://example.org/soup"}).json()
        saved = client.post(f"/api/imports/{draft['id']}/approve", json={
            "operation_id": "approve-import", "draft_id": draft["draft_id"]}).json()
        recipe = client.get("/api/recipes/" + saved["recipe_id"]).json()
        exchange, review = reviewing(client, {}, recipe, split())
        assert review["provenance"]["origin"] == "https://example.org/soup"
        assert review["provenance"]["import_method"]
        latest = save_revision(client, {}, recipe, lambda d: d["ingredients"][0].update(text="80 g butter"))
        _, made = transferred(client, {}, review, latest)
        assert decide(client, {}, review, "approve", "stale").status_code == 409
        pending, _ = answered(client, {}, latest, split(total="80"), "pending")
        cake = save(client, {}, butter_document(), "cake")
        linked, approving = reviewing(client, {}, cake, split(), key="cake")
        approved = decide(client, {}, approving, key="cake-approve").json()
        assert approved["applied_revision"]
        assert read_exchange(client, {}, linked)["applied_revision"] == approved["applied_revision"]
        pages = ["/api/recipes/" + recipe["id"], f"/api/recipes/{recipe['id']}/engineering-conversions",
                 f"/api/recipes/{recipe['id']}/prompt-exchanges", "/api/recipes/" + cake["id"],
                 "/api/engineering-conversions/" + approving["id"], "/api/prompt-exchanges/" + linked["id"],
                 "/api/prompt-exchanges/" + pending["id"]]
        before = [client.get(url).json() for url in pages]
        assert before[2]["prompt_exchanges"][0]["id"] == pending["id"] and before[-1]["draft_response"]
    with fixtures.installation(path) as instance:
        assert [instance.login().get(url).json() for url in pages] == before
    manifest, result = fixtures.restore_backup(path, tmp_path / "restored.sqlite")
    assert result["platform_db_version"] == manifest["platform_db_version"]
    with fixtures.installation(tmp_path / "restored.sqlite") as instance:
        client = instance.login()
        assert [client.get(url).json() for url in pages] == before
        opened = client.get("/api/engineering-conversions/" + made["id"]).json()
        assert opened["origin_engineering_conversion_id"] == review["id"] and opened["conflicts"]
        assert client.get("/api/engineering-conversions/" + review["id"]).json()["source"] == recipe["document"]


def test_exchange_after_preview_blocks_purge(client, app):
    """S21."""
    auth = register(client)
    recipe = save(client, auth, butter_document())
    url = "/api/recipes/" + recipe["id"]
    archived = client.post(url + "/archive", headers=auth, json={
        "operation_id": "archive", "base_revision": recipe["revision_id"]})
    assert archived.status_code == 200, archived.text
    shown = purge_preview(client, url, headers=auth)
    client.post(url + "/unarchive", headers=auth, json={
        "operation_id": "unarchive", "base_revision": recipe["revision_id"]})
    export(client, auth, recipe)
    client.post(url + "/archive", headers=auth, json={
        "operation_id": "archive-again", "base_revision": recipe["revision_id"]})
    purged = client.post(url + "/purge", headers=auth, json={
        "operation_id": "purge", "base_revision": recipe["revision_id"], "preview_digest": shown["preview_digest"]})
    assert purged.status_code == 409, purged.text
    assert client.get(url, headers=auth).status_code == 200


def archive(client, auth, recipe):
    """Archive the recipe and return its head, which an approval may have moved."""
    head = recipe_now(client, auth, recipe)
    archived = client.post(f"/api/recipes/{recipe['id']}/archive", headers=auth, json={
        "operation_id": "archive-" + recipe["id"], "base_revision": head["revision_id"]})
    assert archived.status_code == 200, archived.text
    return archived.json()


def purge(client, auth, head, shown, key="purge"):
    return client.post(f"/api/recipes/{head['id']}/purge", headers=auth, json={
        "operation_id": key, "base_revision": head["revision_id"], "preview_digest": shown["preview_digest"]})


def close_exchange(client, auth, recipe, action, purpose):
    """Finish one exchange, by itself or through its review. Return each keyed request that did it."""
    if purpose:
        exchange, review = reviewing(client, auth, recipe, split(), key=action + recipe["id"])
        url = f"/api/engineering-conversions/{review['id']}/{action}"
        body = {"operation_id": "close-" + action + recipe["id"], "version": review["version"]}
    else:
        exchange = export(client, auth, recipe, "export-" + action + recipe["id"], purpose=None)
        document = answer(recipe, lambda d: d.pop("engineering"))
        assert validate(client, auth, exchange, document).json()["valid"] is True
        url, body = f"/api/prompt-exchanges/{exchange['id']}/{action}", {"operation_id": "close-" + action + recipe["id"]}
    closed = client.post(url, headers=auth, json=body)
    assert closed.status_code == 200, closed.text
    return exchange, (url, body)


def places(app, wanted):
    """Every `table.column` that still holds this text."""
    with app.state.engine.connect() as db:
        found = db.exec_driver_sql("""SELECT t.name, c.name FROM sqlite_schema t JOIN pragma_table_info(t.name) c
            WHERE t.type = 'table' AND t.name NOT GLOB 'sqlite_*'""").all()
        return {f"{table}.{column}" for table, column in found if db.exec_driver_sql(
            f'SELECT 1 FROM "{table}" WHERE instr("{column}", ?) LIMIT 1', (wanted,)).first()}


@pytest.mark.parametrize("purpose", [None, "engineering"])
@pytest.mark.parametrize("action,state", [("approve", "approved"), ("reject", "rejected"), ("cancel", "cancelled")])
def test_finished_exchange_goes_with_its_recipe(client, app, action, state, purpose):
    """E03A2-G1."""
    auth = register(client)
    recipe = save(client, auth, butter_document())
    exchange, (url, body) = close_exchange(client, auth, recipe, action, purpose)
    assert read_exchange(client, auth, exchange)["state"] == state
    head = archive(client, auth, recipe)
    shown = purge_preview(client, "/api/recipes/" + recipe["id"], headers=auth)
    assert shown["finished_prompt_exchange_count"] == 1
    assert (shown["dependent_prompt_exchanges"], shown["blocked_reason"]) == ([], None)

    removed = purge(client, auth, head, shown)
    assert (removed.status_code, removed.json()) == (200, {"removed": recipe["id"]}), removed.text
    after = stored(app)
    assert after["prompt_exchanges"] == after["conversions"] == after["revisions"] == []
    assert purge(client, auth, head, shown).json() == removed.json()
    assert client.post(url, headers=auth, json=body).status_code == 410
    exported = client.post(f"/api/recipes/{recipe['id']}/prompt-exchanges", headers=auth, json={
        "operation_id": "export-" + action + recipe["id"], "instructions": "", **({} if purpose is None else {
            "purpose": purpose, "base_revision": exchange["base_revision"], "preview_digest": exchange["prompt_sha256"]})})
    assert exported.status_code == 410, exported.text
    assert client.get("/api/prompt-exchanges/" + exchange["id"], headers=auth).status_code == 404
    assert stored(app) == after

    for wording in ("Butter sauce", "100 g butter", "Stir in the rest."):
        assert places(app, wording) == set()
    with app.state.engine.connect() as db:
        replies = db.execute(text("SELECT response FROM operations")).scalars().all()
    named = [reply for reply in replies for identity in (recipe["id"], exchange["id"], head["revision_id"])
             if identity in reply]
    assert named == [json.dumps({"removed": recipe["id"]}, separators=(",", ":"))]
    # The history of who did what keeps IDs only.
    assert places(app, exchange["id"]) <= {"observations.event_key", "observations.envelope"}


def test_open_exchange_still_blocks_beside_finished_ones(client, app):
    """Only an unfinished exchange blocks. A refused removal deletes none of them."""
    alice, bob = register(client, "alice"), register(client, "bob")
    recipe = save(client, alice, butter_document())
    other = save(client, alice, butter_document(), "other")
    theirs = save(client, bob, butter_document(), "theirs")
    for action in ("reject", "cancel", "approve"):
        close_exchange(client, alice, recipe, action, None)
    head = recipe_now(client, alice, recipe)
    exported = export(client, alice, head, "open", purpose=None)
    validated, _ = answered(client, alice, head, key="answered")
    kept = [(auth, close_exchange(client, auth, made, "cancel" if auth is alice else "reject", "engineering")[0])
            for auth, made in ((alice, other), (bob, theirs))]
    kept.append((bob, export(client, bob, theirs, "theirs-open")))
    kept = [(auth, read_exchange(client, auth, exchange)) for auth, exchange in kept]
    archive(client, alice, recipe)
    url = "/api/recipes/" + recipe["id"]

    for number, exchange in enumerate((exported, validated)):
        shown = purge_preview(client, url, headers=alice)
        assert shown["finished_prompt_exchange_count"] == 3 + number
        assert exchange["id"] in [item["id"] for item in shown["dependent_prompt_exchanges"]]
        assert {item["state"] for item in shown["dependent_prompt_exchanges"]} <= {"exported", "validated"}
        before = stored(app)
        refused = purge(client, alice, head, shown)
        assert refused.status_code == 409
        assert refused.json()["detail"]["message"] == "Prompt exchanges still depend on this recipe"
        assert stored(app) == before
        assert client.post(f"/api/prompt-exchanges/{exchange['id']}/cancel", headers=alice, json={
            "operation_id": f"finish-{number}"}).status_code == 200
        # The preview was read before this one was finished.
        assert purge(client, alice, head, shown).json()["detail"]["code"] == "preview_changed"

    shown = purge_preview(client, url, headers=alice)
    assert client.post(url + "/purge/preview", headers=bob, json={
        "base_revision": head["revision_id"]}).status_code == 404
    assert purge(client, bob, head, shown).status_code == 404
    assert purge(client, alice, head, shown).status_code == 200
    assert [read_exchange(client, auth, exchange) for auth, exchange in kept] == [exchange for _, exchange in kept]
    assert len(stored(app)["prompt_exchanges"]) == len(kept)


def test_held_exchange_blocks_through_its_draft(client, app):
    auth = register(client)
    recipe = save(client, auth, butter_document())
    exchange, review = reviewing(client, auth, recipe, split())
    head = archive(client, auth, recipe)
    url = "/api/recipes/" + recipe["id"]
    shown = purge_preview(client, url, headers=auth)
    assert shown["dependent_prompt_exchanges"] == [{"id": exchange["id"], "state": "validated"}]
    assert shown["blocked_reason"] == "Finish or cancel the conversion draft before permanent removal"
    before = stored(app)
    assert purge(client, auth, head, shown).json()["detail"]["message"] == shown["blocked_reason"]
    assert stored(app) == before
    assert decide(client, auth, review, "cancel").status_code == 200
    assert purge(client, auth, head, purge_preview(client, url, headers=auth)).status_code == 200


def test_removed_exchange_stays_gone_after_restart_and_restore(tmp_path):
    path, restored = tmp_path / "platform.sqlite", tmp_path / "restored.sqlite"
    with fixtures.installation(path) as instance:
        client = instance.register()
        recipe, other = save(client, {}, butter_document()), save(client, {}, butter_document(), "other")
        gone, _ = close_exchange(client, {}, recipe, "approve", None)
        kept, _ = close_exchange(client, {}, other, "cancel", None)
        kept = read_exchange(client, {}, kept)
        head = archive(client, {}, recipe)
        shown = purge_preview(client, "/api/recipes/" + recipe["id"])
        assert purge(client, {}, head, shown).status_code == 200

    def check(file):
        with fixtures.installation(file) as instance:
            client = instance.login()
            assert client.get("/api/prompt-exchanges/" + gone["id"]).status_code == 404
            assert read_exchange(client, {}, kept) == kept
            assert purge(client, {}, head, shown).json() == {"removed": recipe["id"]}
    check(path)
    fixtures.restore_backup(path, restored)
    check(restored)


def test_unlinked_uses_are_named(client):
    """A62 and A87."""
    auth = register(client)
    uses = [{"label": label, "amount": "100", "unit": "g"} for label in ("Sauce", "Dough")]
    imported = client.post("/api/interchange/preview", headers=auth, json={
        "format": "json", "mode": "import",
        "content": json.dumps({"version": 1, "title": "Pie", "steps": [{"text": "Bake."}], "components": uses})})
    assert imported.json()["valid"] is True, imported.text
    saved = client.post("/api/interchange/import", headers=auth, json={
        "operation_id": "import", "format": "json",
        "content": json.dumps({"version": 1, "title": "Pie", "steps": [{"text": "Bake."}], "components": uses})})
    assert saved.status_code == 201, saved.text
    recipe = saved.json()
    exchange = export(client, auth, recipe)
    checked = validate(client, auth, exchange, exported_answer(exchange)).json()
    assert checked["valid"] is True, checked["errors"]
    named = checked["summary"]["unlinked_components"]
    assert [use["label"] for use in named] == ["Sauce", "Dough"]
    review = open_review(client, auth, recipe, exchange["id"], checked["exchange"]["response_digest"]).json()
    assert review["unlinked_components"] == named
    assert client.get("/api/engineering-conversions/" + review["id"], headers=auth).json()["unlinked_components"] == named


def use(source="butter", **amount):
    return {"source": "output" if source == "melted" else "ingredient", "source_id": source, **amount}


def version(melt=None, stir=None, *, text="100 g butter", total="100", unit="g", result=None,
            label="Melt", extra=()):
    """One side of a merge: Melt takes butter and Stir follows it. None is a bare butter link."""
    totals = [] if total is None else [{"ingredient_id": "butter", "quantity": total, "unit": unit}]
    return Document.model_validate({"version": 1, "title": "Butter sauce", "ingredients": [{"id": "butter", "text": text}],
            "steps": [{"id": "one", "text": "Melt it."}, {"id": "two", "text": "Stir it."}],
            "engineering": {"complete": False, "totals": totals, "actions": [
                {"id": "melt", "step_id": "one", "label": label, "inputs": melt or [use()],
                 "outputs": [] if result is None else [{"id": "melted", "label": "Melted", **result}]},
                {"id": "stir", "step_id": "two", "label": "Stir", "inputs": stir or [use()]},
                *extra]}}).model_dump(exclude_none=True)


def merged(base, ours, theirs, unsettled=()):
    """Merge, and hold the draft to the rules for saving an unfinished graph."""
    document, _, _, conflicts = merge(base, ours, [], theirs, unsettled)
    normalize(Document.model_validate(document), theirs)
    found = {conflict["id"]: conflict for conflict in conflicts}
    assert len(found) == len(conflicts)
    graph = document["engineering"]
    return ({action["id"]: action for action in graph["actions"]},
            [(total["quantity"], total["unit"]) for total in graph["totals"]], found)


def amounts(action):
    return [{name: item[name] for name in ("quantity", "fraction", "remainder") if item.get(name)}
            for item in action["inputs"]]


MADE = {"quantity": "100", "unit": "g"}


@pytest.mark.parametrize("base,ours,theirs,stir,totals,conflicts", [
    pytest.param(version(total=None), version([use(quantity="60")], total=None),
                 version(stir=[use(quantity="20")], total=None, text="80 g butter"),
                 [{"quantity": "20"}], [], ["allocation:butter"], id="amount only they entered"),
    pytest.param(version([use(fraction="1/2")]), version([use(quantity="60")]),
                 version([use(fraction="1/4")], text="about 100 g butter"),
                 [], [("100", "g")], ["action:melt", "allocation:butter"], id="they changed only a fraction"),
    pytest.param(version(), version(total=None), version(stir=[use(fraction="1/4")]),
                 [{"fraction": "1/4"}], [("100", "g")], ["allocation:butter"], id="we dropped their total"),
    pytest.param(version(stir=[use("melted")], result=MADE), version(stir=[use("melted")], result={}),
                 version(stir=[use("melted", fraction="1/4")], result=MADE),
                 [{"fraction": "1/4"}], [("100", "g")], ["action:melt"], id="we dropped a result amount"),
    pytest.param(version(text="1 kg butter", total="1", unit="kg"),
                 version(stir=[use(quantity="0.4")], text="1 kg butter", total="1", unit="kg"),
                 version(text="1000 g butter", total="1000"),
                 [], [("1000", "g")], ["allocation:butter"], id="they rewrote the unit"),
    pytest.param(version(stir=[use("melted")], result={"quantity": "1", "unit": "kg"}),
                 version(stir=[use("melted", quantity="0.6")], result={"quantity": "1", "unit": "kg"}),
                 version(stir=[use("melted")], result={"quantity": "1000", "unit": "g"}),
                 [], [("100", "g")], ["action:stir"], id="they rewrote a result unit"),
    pytest.param(version(), version(label="Melt gently"), version(text="80 g butter"),
                 [], [("100", "g")], [], id="we only renamed an action"),
    pytest.param(version(), version([use(fraction="1/4"), use(fraction="1/4")]), version(total=None),
                 [], [], ["allocation:butter"], id="two fractions lose their total"),
])
def test_transfer_keeps_amounts_with_their_source(base, ours, theirs, stir, totals, conflicts):
    """A45 and A82. An amount stays only beside the total or result it was entered against."""
    actions, kept, found = merged(base, ours, theirs)
    assert [item for item in amounts(actions["stir"]) if item] == stir
    assert kept == totals
    assert sorted(found) == conflicts


def test_transfer_does_not_move_a_use_to_their_result_of_the_same_name():
    """A42. Only the other device's action makes "melted" in the latest revision."""
    ours = version(stir=[use("melted")], result={})
    other = {"id": "brown", "step_id": "one", "label": "Brown", "inputs": [],
             "outputs": [{"id": "melted", "label": "Brown butter"}]}
    actions, _, found = merged(version(), ours, version(extra=[other]))
    assert [item["source"] for item in actions["stir"]["inputs"]] == ["ingredient"] and actions["melt"]["outputs"] == []
    assert sorted(found) == ["action:melt", "action:stir"]


def test_an_older_conflict_on_an_action_with_a_colon_shows_that_action():
    """A84."""
    extra = {"id": "melt:butter", "step_id": "one", "label": "Melt butter", "inputs": []}
    [extra] = version(extra=[extra])["engineering"]["actions"][2:]
    old = {"id": "action:melt:butter", "kind": "action", "label": "Melt butter", "reason": "",
           "previous": extra, "current": None, "resolution": None}
    _, _, found = merged(version(extra=[extra]), version(extra=[extra]), version(extra=[extra]), [old])
    assert found[old["id"]]["current"] == extra
