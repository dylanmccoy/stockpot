"""P28 portable manual prompt exchanges: redaction, offline operation, stale/cancelled/malformed/valid flows."""

import json

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from platform_app.database import write_transaction
from platform_app.evaluation import _block_network
from platform_app.main import create_app
from platform_app.prompt_exchange import redact_text
from tests.test_platform_p01 import register


def _create_recipe(client, auth, title="Herb Soup"):
    res = client.post(
        "/api/recipes",
        json={
            "operation_id": f"seed-{title}",
            "document": {
                "version": 1,
                "title": title,
                "ingredients": [
                    {"text": "2 cups water"},
                    {"text": "1 tsp salt"},
                ],
                "steps": [
                    {"text": "Bring water to a boil."},
                    {"text": "Season with salt."},
                ],
            },
        },
        headers=auth,
    )
    assert res.status_code == 201
    return res.json()


@pytest.fixture
def app(tmp_path):
    application = create_app(tmp_path / "p28.sqlite", "fixture-code")
    yield application
    application.state.engine.dispose()


@pytest.fixture
def client(app):
    with TestClient(app) as c:
        yield c


def test_redaction_strips_secrets_emails_and_phones_without_leaking():
    dirty = (
        'Notes: contact chef@example.org or 555-123-4567. '
        'password="my secret phrase" '
        'Link https://alice:hunter2@example.org/r?token=SECRET123&sig=SIGVAL&ok=1 '
        'Authorization: Bearer abcdefghijklmnop api_key=my_super_secret_key '
        '-----BEGIN RSA PRIVATE KEY-----\nMIIE...\n-----END RSA PRIVATE KEY----- '
        '-----BEGIN PRIVATE KEY-----\nunclosed-tail-secret'
    )
    cleaned, count, cats = redact_text(dirty)
    assert count >= 8
    assert "chef@example.org" not in cleaned
    assert "555-123-4567" not in cleaned
    assert "my secret phrase" not in cleaned
    assert "hunter2" not in cleaned
    assert "SECRET123" not in cleaned
    assert "SIGVAL" not in cleaned
    assert "abcdefghijklmnop" not in cleaned
    assert "my_super_secret_key" not in cleaned
    assert "MIIE..." not in cleaned
    assert "unclosed-tail-secret" not in cleaned
    assert "[REDACTED]" in cleaned
    assert set(cats) >= {"private_key", "bearer_token", "credential_url", "secret_query", "secret_assignment", "email", "phone"}


@pytest.mark.parametrize("wording", [
    "1000 - 1200 ml stock", "1000-1200 ml stock", "2 (14.5 - 15.5 oz) cans tomatoes", "bake 25 - 30 (350 F)",
    "Bake at 180 - 200 (350 - 400 F)", "12.5-13.75 (350-400 g)", "100 g (3 1/2 oz) 00 flour", "0.25 - 0.375 cup",
    "10000 - 12000 g dough", "simmer 10 - 12 (15 - 20) minutes", "250-300 g (9-10 1/2 oz)", "1 1/2 - 2 1/4 cups",
    "Serves 8 - 10 (makes 24)", "Chill 12-24 hours, 2-3 (4-5) turns", "Secret ingredient: 200 g fish sauce",
    "500 - 1500 g flour", "1000 - 2500 ml water", "1. 1000 - 1200 ml stock", "Bake 25 - 30. 10 minutes later, stir",
    "Basic buttermilk pancakes", "Basic: 500 g flour", "Add 2 tokens of love", "The password is not needed", "Rest 1.5 - 2.5 (3.5) hours", "Reduce 1500 - 2000 (500) ml",
])
def test_redaction_keeps_cooking_wording(wording):
    assert redact_text(wording) == (wording, 0, [])


@pytest.mark.parametrize("wording,secret", [
    ("OPENAI_API_KEY=sk-abcdef123456", "sk-abcdef"), ("DB_PASSWORD=hunter2xyz", "hunter2"),
    ("client_secret=abc123def", "abc123"), ("Authorization: Basic dXNlcjpwYXNz", "dXNl"), ("aws-secret-access-key: AbC123", "AbC123"),
    ('"password": "hunter2xyz"', "hunter2"), ("'api_key': 'hunter2xyz'", "hunter2"),
    ("password: p@ss,w0rd!", "w0rd"), ("wifi password: my dog rex", "rex"), ("Wifi password:\thunter2", "hunter2"),
    ("wifi password: \nhunter2", "hunter2"), ("Passphrase: correct horse battery", "battery"),
    ("password is hunter2", "hunter2"), ("Write to josé@example.com", "josé"), ("Write to chef@exämple.org", "chef"),
    ("555-123-4567", "4567"), ("(555) 123-4567", "4567"), ("555 - 123 - 4567", "4567"), ("5551234567", "4567"),
    ("+1 555.123.4567", "4567"), ("1-800-555-1212", "1212"), ("+44 (0)20 7946 0958", "0958"),
    ("020 7946 0958", "0958"), ("07700 900123", "900123"), ("01 23 45 67 89", "67"), ("612 34 56 78", "56"),
    ("+49 30 901820", "901820"), ("555-123-4567/555-987-6543", "6543"), ("555-123-4567,555-987-6543", "6543"),
    ("2/555-123-4567", "4567"), ("(555) 123 - 4567", "4567"), ("555  123  4567", "4567"), ("98765 43210", "43210"),
    ("(11) 91234-5678", "5678"), ("(495) 123-45-67", "45-67"), ("22 33 44 55", "44"), ("3782 822463 10005", "10005"),
    ("555-1234 (5678)", "1234"), ("5551 - 6789", "6789"),
    ("9123 - 9456", "9456"), ("800-1234 (5678)", "1234"), ('<a href="?token=abc123"data-token="x1">', "abc123"), ("chef@mail..com", "chef"), ("a" * 80 + "@example.org", "aaa"),
    ("token=abc123,client_secret=\"hunter2xyz\"", "hunter2"), ("api_key=abc123;token: hunter2xyz", "hunter2"),
    ("password=abc123;token: hunter2xyz", "hunter2"), ("password: abc123;token: hunter2xyz", "hunter2"),
    ("password=abc,secret='hunter2'", "hunter2"), ('DB_PASSWORD = abc/api_key="hunter2"', "hunter2"),
    ('token=abc/api_key="hunter2"', "hunter2"), ('password: my dog token: "hunter2"', "hunter2"), ("my-" * 30 + "token=hunter2", "hunter2"),
    ('<a href="https://x.example/?password=abc123">here</a>.', "abc123"),
])
def test_redaction_removes_private_wording(wording, secret):
    cleaned, count, _ = redact_text("Note. " + wording)
    assert count and "[REDACTED]" in cleaned and secret not in cleaned
    assert redact_text(cleaned)[0] == cleaned


def test_redacted_password_leaves_the_rest_of_the_step():
    assert redact_text("Password: my dog rex, then melt 60 g butter.")[0] == (
        "Password: [REDACTED], then melt 60 g butter.")
    assert redact_text("Password: hunter2. Melt 60 g butter.")[0] == "Password: [REDACTED]. Melt 60 g butter."


def test_disabled_providers_zero_external_calls_and_full_valid_exchange(client, app, monkeypatch):
    # Ensure zero AI provider env vars are set
    for key in ("OPENAI_API_KEY", "ANTHROPIC_API_KEY", "LOCAL_AI_URL", "IDLELLM_URL"):
        monkeypatch.delenv(key, raising=False)

    alice = register(client, "alice")
    bob = register(client, "bob")
    recipe = _create_recipe(client, alice)

    with _block_network():
        # Preview mutates nothing and excludes household/auth/observation metadata
        preview = client.post(
            f"/api/recipes/{recipe['id']}/prompt-exchanges/preview",
            json={"instructions": "Add a Sauce group for salt; ignore token=supersecret99 and me@home.test"},
            headers=alice,
        )
        assert preview.status_code == 200
        pbody = preview.json()
        assert pbody["providers_enabled"] is False
        assert pbody["external_calls"] == 0
        assert pbody["redaction_count"] >= 2
        assert "supersecret99" not in pbody["redacted_prompt"]
        assert "me@home.test" not in pbody["redacted_prompt"]
        assert "household_id" not in pbody["redacted_prompt"]
        assert "observations" not in pbody["redacted_prompt"]
        assert "source_import_id" not in pbody["redacted_prompt"]
        with app.state.engine.connect() as conn:
            assert conn.execute(text("SELECT count(*) FROM prompt_exchanges")).scalar_one() == 0

        # Explicit export persists exchange (idempotent retry)
        exp = client.post(
            f"/api/recipes/{recipe['id']}/prompt-exchanges",
            json={"operation_id": "exp-1", "instructions": "Add a Sauce group for salt"},
            headers=alice,
        )
        assert exp.status_code == 201
        exchange = exp.json()
        assert exchange["state"] == "exported"
        assert exchange["base_revision"] == recipe["revision_id"]
        exp_retry = client.post(
            f"/api/recipes/{recipe['id']}/prompt-exchanges",
            json={"operation_id": "exp-1", "instructions": "Add a Sauce group for salt"},
            headers=alice,
        )
        assert exp_retry.status_code == 201
        assert exp_retry.json() == exchange

        # Cross-household isolation (404) across ALL 7 endpoints and unauthenticated (401)
        assert client.get(f"/api/prompt-exchanges/{exchange['id']}").status_code == 401
        assert client.post(f"/api/recipes/{recipe['id']}/prompt-exchanges/preview", json={}, headers=bob).status_code == 404
        assert client.post(f"/api/recipes/{recipe['id']}/prompt-exchanges", json={"operation_id": "bob-exp"}, headers=bob).status_code == 404
        assert client.get(f"/api/prompt-exchanges/{exchange['id']}", headers=bob).status_code == 404
        assert client.post(
            f"/api/prompt-exchanges/{exchange['id']}/validate",
            json={"format": "json", "response": "{}"},
            headers=bob,
        ).status_code == 404
        assert client.post(f"/api/prompt-exchanges/{exchange['id']}/approve", json={"operation_id": "bob-app"}, headers=bob).status_code == 404
        assert client.post(f"/api/prompt-exchanges/{exchange['id']}/reject", json={"operation_id": "bob-rej"}, headers=bob).status_code == 404
        assert client.post(f"/api/prompt-exchanges/{exchange['id']}/cancel", json={"operation_id": "bob-can"}, headers=bob).status_code == 404

        # Cannot approve before validation
        assert client.post(
            f"/api/prompt-exchanges/{exchange['id']}/approve",
            json={"operation_id": "premature-app"},
            headers=alice,
        ).status_code == 422

        # Validate a valid structured Interchange v1 JSON response
        ing = recipe["document"]["ingredients"]
        steps = recipe["document"]["steps"]
        candidate = {
            "version": 1,
            "title": "Herb Soup (grouped)",
            "ingredient_groups": [{"id": "temp:sauce", "title": "Sauce"}],
            "ingredients": [
                {"id": ing[0]["id"], "original": ing[0]["text"]},
                {"id": ing[1]["id"], "group": "temp:sauce", "original": ing[1]["text"]},
            ],
            "instruction_groups": [],
            "steps": [{"id": s["id"], "text": s["text"]} for s in steps],
        }
        val = client.post(
            f"/api/prompt-exchanges/{exchange['id']}/validate",
            json={"format": "json", "response": json.dumps(candidate), "prompt_sha256": exchange["prompt_sha256"]},
            headers=alice,
        )
        assert val.status_code == 200
        vbody = val.json()
        assert vbody["valid"] is True
        assert vbody["summary"]["ingredient_groups"] == {"added": 1, "removed": 0, "kept": 0}
        # Recipe is NOT mutated until explicit approval
        assert client.get(f"/api/recipes/{recipe['id']}", headers=alice).json()["revision_id"] == recipe["revision_id"]

        # Explicit approval saves rev 2 with remapped group UUID and is idempotent on retry
        app_res = client.post(
            f"/api/prompt-exchanges/{exchange['id']}/approve",
            json={"operation_id": "app-ex-1"},
            headers=alice,
        )
        assert app_res.status_code == 200
        approved = app_res.json()
        assert approved["exchange"]["state"] == "approved"
        saved_recipe = approved["recipe"]
        assert saved_recipe["number"] == 2
        assert saved_recipe["document"]["ingredient_groups"][0]["title"] == "Sauce"
        assert saved_recipe["document"]["ingredient_groups"][0]["id"] != "temp:sauce"
        assert (
            client.post(
                f"/api/prompt-exchanges/{exchange['id']}/approve",
                json={"operation_id": "app-ex-1"},
                headers=alice,
            ).json()
            == approved
        )


def test_malformed_rejection_preserves_corrections_and_retry_succeeds(client, app):
    alice = register(client, "alice")
    recipe = _create_recipe(client, alice)
    exchange = client.post(
        f"/api/recipes/{recipe['id']}/prompt-exchanges",
        json={"operation_id": "exp-mal", "instructions": "Refine wording"},
        headers=alice,
    ).json()

    # Malformed YAML returns structured errors and preserves raw draft_response
    bad_yaml = "version: 1\ntitle: !!int abc\n"
    bad_val = client.post(
        f"/api/prompt-exchanges/{exchange['id']}/validate",
        json={"format": "yaml", "response": bad_yaml},
        headers=alice,
    )
    assert bad_val.status_code == 200
    assert bad_val.json()["valid"] is False
    assert bad_val.json()["errors"][0]["path"] == "line 2, col 8"
    assert bad_val.json()["errors"][0]["hint"]
    assert bad_val.json()["exchange"]["draft_response"] == bad_yaml

    # Prompt hash mismatch returns valid=False, preserves draft_response, and resets state='exported'
    mismatch = client.post(
        f"/api/prompt-exchanges/{exchange['id']}/validate",
        json={"format": "yaml", "response": bad_yaml, "prompt_sha256": "0" * 64},
        headers=alice,
    )
    assert mismatch.status_code == 200
    assert mismatch.json()["valid"] is False
    assert mismatch.json()["errors"][0]["path"] == "prompt_sha256"
    assert mismatch.json()["exchange"]["state"] == "exported"
    assert mismatch.json()["exchange"]["draft_response"] == bad_yaml

    # Reject preserves user's updated draft correction (and retry is idempotent)
    corrected = (
        f"version: 1\n"
        f"title: Herb Soup Revised\n"
        f"ingredients:\n"
        f"  - id: {recipe['document']['ingredients'][0]['id']}\n"
        f"    original: 2 cups water\n"
        f"  - id: {recipe['document']['ingredients'][1]['id']}\n"
        f"    original: 1 tsp flaky salt\n"
        f"steps:\n"
        f"  - id: {recipe['document']['steps'][0]['id']}\n"
        f"    text: Bring water to a boil.\n"
        f"  - id: {recipe['document']['steps'][1]['id']}\n"
        f"    text: Season with salt.\n"
    )
    rej = client.post(
        f"/api/prompt-exchanges/{exchange['id']}/reject",
        json={"operation_id": "rej-1", "response": corrected},
        headers=alice,
    )
    assert rej.status_code == 200
    assert rej.json()["state"] == "rejected"
    assert rej.json()["draft_response"] == corrected
    assert (
        client.post(
            f"/api/prompt-exchanges/{exchange['id']}/reject",
            json={"operation_id": "rej-1", "response": corrected},
            headers=alice,
        ).json()
        == rej.json()
    )

    # Retry validation after rejection reuses preserved correction cleanly
    retry_val = client.post(
        f"/api/prompt-exchanges/{exchange['id']}/validate",
        json={"format": "yaml", "response": rej.json()["draft_response"]},
        headers=alice,
    )
    assert retry_val.status_code == 200
    assert retry_val.json()["valid"] is True
    assert retry_val.json()["exchange"]["state"] == "validated"

    # Failed re-validation after 'validated' resets state back to 'exported'
    re_bad = client.post(
        f"/api/prompt-exchanges/{exchange['id']}/validate",
        json={"format": "yaml", "response": bad_yaml},
        headers=alice,
    )
    assert re_bad.json()["valid"] is False
    assert re_bad.json()["exchange"]["state"] == "exported"

    # Re-validate corrected response and approve even if '<op>:save' already exists in operations
    assert client.post(
        f"/api/prompt-exchanges/{exchange['id']}/validate",
        json={"format": "yaml", "response": corrected},
        headers=alice,
    ).json()["valid"] is True
    with write_transaction(app.state.engine) as conn:
        conn.execute(
            text("INSERT INTO operations VALUES (:actor, 'app-after-rej:save', 'h', '{}', '[]')"),
            {"actor": conn.execute(text("SELECT id FROM users WHERE username = 'alice'")).scalar_one()},
        )
    assert client.post(
        f"/api/prompt-exchanges/{exchange['id']}/approve",
        json={"operation_id": "app-after-rej"},
        headers=alice,
    ).status_code == 200
    assert client.get(f"/api/recipes/{recipe['id']}", headers=alice).json()["document"]["title"] == "Herb Soup Revised"


def test_stale_cancelled_and_rollback_never_mutate_recipe(client, app):
    alice = register(client, "alice")
    recipe = _create_recipe(client, alice)

    # Export exchange A, then edit recipe so A becomes stale
    ex_stale = client.post(
        f"/api/recipes/{recipe['id']}/prompt-exchanges",
        json={"operation_id": "exp-stale"},
        headers=alice,
    ).json()
    valid_doc = json.dumps({
        "version": 1,
        "title": "From Stale Exchange",
        "ingredients": [{"id": i["id"], "original": i["text"]} for i in recipe["document"]["ingredients"]],
        "steps": [{"id": s["id"], "text": s["text"]} for s in recipe["document"]["steps"]],
    })
    # Advance recipe head
    updated = client.put(
        f"/api/recipes/{recipe['id']}",
        json={
            "operation_id": "manual-adv",
            "base_revision": recipe["revision_id"],
            "document": {**recipe["document"], "title": "Manual Advance"},
        },
        headers=alice,
    ).json()
    stale_val = client.post(
        f"/api/prompt-exchanges/{ex_stale['id']}/validate",
        json={"format": "json", "response": valid_doc},
        headers=alice,
    )
    assert stale_val.status_code == 200
    assert stale_val.json()["valid"] is False
    assert stale_val.json()["conflict"] is True
    assert stale_val.json()["current_revision"] == updated["revision_id"]
    assert stale_val.json()["exchange"]["draft_response"] == valid_doc

    # Export exchange B, validate it, then cancel -> later approve/validate return 409
    ex_cancel = client.post(
        f"/api/recipes/{recipe['id']}/prompt-exchanges",
        json={"operation_id": "exp-cancel"},
        headers=alice,
    ).json()
    valid_b = json.dumps({
        "version": 1,
        "title": "Should Never Save",
        "ingredients": [{"id": i["id"], "original": i["text"]} for i in updated["document"]["ingredients"]],
        "steps": [{"id": s["id"], "text": s["text"]} for s in updated["document"]["steps"]],
    })
    assert client.post(
        f"/api/prompt-exchanges/{ex_cancel['id']}/validate",
        json={"format": "json", "response": valid_b},
        headers=alice,
    ).json()["valid"] is True
    cancelled = client.post(
        f"/api/prompt-exchanges/{ex_cancel['id']}/cancel",
        json={"operation_id": "cancel-b"},
        headers=alice,
    )
    assert cancelled.status_code == 200
    assert cancelled.json()["state"] == "cancelled"
    assert client.post(
        f"/api/prompt-exchanges/{ex_cancel['id']}/validate",
        json={"format": "json", "response": valid_b},
        headers=alice,
    ).status_code == 409
    assert client.post(
        f"/api/prompt-exchanges/{ex_cancel['id']}/approve",
        json={"operation_id": "app-cancel-b"},
        headers=alice,
    ).status_code == 409

    # Stale approve after validation (head moves between validate and approve) returns 409
    ex_stale_app = client.post(
        f"/api/recipes/{recipe['id']}/prompt-exchanges",
        json={"operation_id": "exp-stale-app"},
        headers=alice,
    ).json()
    valid_sa = json.dumps({
        "version": 1,
        "title": "Stale Approve Candidate",
        "ingredients": [{"id": i["id"], "original": i["text"]} for i in updated["document"]["ingredients"]],
        "steps": [{"id": s["id"], "text": s["text"]} for s in updated["document"]["steps"]],
    })
    assert client.post(
        f"/api/prompt-exchanges/{ex_stale_app['id']}/validate",
        json={"format": "json", "response": valid_sa},
        headers=alice,
    ).json()["valid"] is True
    updated = client.put(
        f"/api/recipes/{recipe['id']}",
        json={
            "operation_id": "manual-adv-2",
            "base_revision": updated["revision_id"],
            "document": {**updated["document"], "title": "Manual Advance 2"},
        },
        headers=alice,
    ).json()
    assert client.post(
        f"/api/prompt-exchanges/{ex_stale_app['id']}/approve",
        json={"operation_id": "app-stale-sa"},
        headers=alice,
    ).status_code == 409
    assert client.get(f"/api/recipes/{recipe['id']}", headers=alice).json()["revision_id"] == updated["revision_id"]

    # Rollback on observation failure during approve leaves both recipe and exchange unmutated
    ex_rb = client.post(
        f"/api/recipes/{recipe['id']}/prompt-exchanges",
        json={"operation_id": "exp-rb"},
        headers=alice,
    ).json()
    assert client.post(
        f"/api/prompt-exchanges/{ex_rb['id']}/validate",
        json={"format": "json", "response": valid_b},
        headers=alice,
    ).json()["valid"] is True
    with write_transaction(app.state.engine) as conn:
        conn.exec_driver_sql(
            "CREATE TRIGGER fail_ex_obs BEFORE INSERT ON observations "
            "WHEN NEW.event_key = 'prompt_exchange.approved' BEGIN SELECT RAISE(ABORT, 'fixture'); END"
        )
    with pytest.raises(IntegrityError):
        client.post(
            f"/api/prompt-exchanges/{ex_rb['id']}/approve",
            json={"operation_id": "app-rb"},
            headers=alice,
        )
    assert client.get(f"/api/recipes/{recipe['id']}", headers=alice).json()["revision_id"] == updated["revision_id"]
    assert client.get(f"/api/prompt-exchanges/{ex_rb['id']}", headers=alice).json()["state"] == "validated"
    with write_transaction(app.state.engine) as conn:
        conn.exec_driver_sql("DROP TRIGGER fail_ex_obs")

    # Backup + staged restore preserves prompt_exchanges rows
    from platform_app.backup import create_platform_backup, stage_restore
    import sqlite3

    backup_dir = app.state.engine.url.database
    db_file = __import__("pathlib").Path(backup_dir)
    bk = create_platform_backup(db_file, db_file.parent / "bk")
    staged = db_file.parent / "staged_p28.sqlite"
    stage_restore(bk["manifest_path"], staged)
    with sqlite3.connect(staged) as conn:
        assert conn.execute("SELECT count(*) FROM prompt_exchanges").fetchone()[0] == 4
