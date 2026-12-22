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
from platform_app.evaluation import _block_network
from platform_app.interchange import parse_interchange, validate_for_edit
from platform_app.main import create_app
from platform_app.prompt_exchange import build_prompt_preview
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import fail_after_write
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
    return response.json()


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
    pinned = {key_: shown.json()[key_] for key_ in ("base_revision", "prompt_sha256")}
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
    return client.post(f"/api/recipes/{recipe['id']}/conversions", headers=auth, json={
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
    assert client.get(f"/api/recipes/{recipe['id']}/conversions", headers=auth).json() == []


def test_split_private_key_blocks_preview(client):
    auth = register(client)
    recipe = save(client, auth, butter_document(
        ("-----BEGIN PRIVATE KEY----- MIIE", "c2VjcmV0 -----END PRIVATE KEY-----")))
    refused = preview(client, auth, recipe)
    assert refused.status_code == 422
    assert "steps[0].text" in refused.json()["detail"]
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
    assert client.get(url, headers=auth).json() == []

    exchange = export(client, auth, recipe, instructions="Call 555-123-4567.")
    assert exchange["redacted_prompt"] == shown["redacted_prompt"]
    assert exchange["prompt_sha256"] == shown["prompt_sha256"]
    assert exchange["purpose"] == "engineering"
    assert export(client, auth, recipe, instructions="Call 555-123-4567.") == exchange
    [listed] = client.get(url, headers=auth).json()
    assert listed["id"] == exchange["id"] and listed["draft_response"] is None

    unpinned = client.post(url, headers=auth, json={"operation_id": "bare", "purpose": "engineering"})
    assert unpinned.status_code == 422
    drifted = client.post(url, headers=auth, json={
        "operation_id": "drift", "purpose": "engineering", "base_revision": recipe["revision_id"],
        "prompt_sha256": "0" * 64})
    assert drifted.status_code == 409 and "butter" not in drifted.text.lower()

    edited = client.put("/api/recipes/" + recipe["id"], headers=auth, json={
        "operation_id": "elsewhere", "base_revision": recipe["revision_id"],
        "document": {**recipe["document"], "title": "Brown butter"}})
    assert edited.status_code == 200
    stale = client.post(url, headers=auth, json={
        "operation_id": "stale", "purpose": "engineering",
        "base_revision": shown["base_revision"], "prompt_sha256": shown["prompt_sha256"]})
    assert stale.status_code == 409
    assert stale.json()["detail"]["current_revision"] == edited.json()["revision_id"]
    assert "redacted_prompt" not in stale.text and "butter" not in stale.text.lower()
    assert [item["id"] for item in client.get(url, headers=auth).json()] == [exchange["id"]]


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
    return client.patch(f"/api/conversions/{review['id']}", headers=auth, json={
        "operation_id": key, "version": version or review["version"], "document": document,
        **({"passages": passages} if passages is not None else {}),
        **({"resolutions": resolutions} if resolutions is not None else {})})


def decide(client, auth, review, decision="approve", key="decide", version=None):
    return client.post(f"/api/conversions/{review['id']}/decision", headers=auth, json={
        "operation_id": key, "version": version or review["version"], "decision": decision})


def read_exchange(client, auth, exchange):
    return client.get("/api/prompt-exchanges/" + exchange["id"], headers=auth).json()


def recipe_now(client, auth, recipe):
    return client.get("/api/recipes/" + recipe["id"], headers=auth).json()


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
    assert read_exchange(client, auth, exchange)["conversion_id"] == review["id"]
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
    return (client.get("/api/conversions/" + review["id"], headers=auth).json(),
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
        assert refused.json()["detail"]["conversion_id"] == review["id"]
    second = open_review(client, auth, recipe, exchange["id"], read_exchange(client, auth, exchange)["response_digest"], "again")
    assert second.status_code == 409 and second.json()["detail"]["conversion_id"] == review["id"]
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
    assert refused.status_code == 409
    assert client.get(f"/api/recipes/{recipe['id']}/conversions", headers=auth).json() == []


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
        assert client.get("/api/conversions/" + review["id"], headers=auth).json()["passages"] == [passage]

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
