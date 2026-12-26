"""Received purchases, retry-safe credits, purchase observations and fractional recalibration."""
import json
import sqlite3
import threading
import uuid
from contextlib import ExitStack

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

import platform_app.stock as stock_module
from platform_app.main import create_app
from tests.platform_fixtures import unkeyed


def op():
    return uuid.uuid4().hex


def register(client, name):
    response = client.post("/api/register", json={"username": name, "password": "password123"},
                           headers={"X-Registration-Code": "fixture"})
    assert response.status_code == 201
    return {"Authorization": "Bearer " + response.json()["token"]}


def quantity(client, auth, food, value, unit="g"):
    response = client.post("/api/stock/change", headers=auth, json={
        "operation_id": op(), "food_id": food, "action": "recalibrate", "version": latest_version(client, auth, food, unit),
        "amount": value, "unit": unit, "reason": "Count"})
    assert response.status_code == 200, response.text


def latest_version(client, auth, food, unit="g"):
    row = latest(client, auth, food, unit)
    return row["version"] if row else 0


def latest(client, auth, food, unit="g"):
    for row in client.get("/api/stock/history/" + food, headers=auth).json()["changes"]:
        if row["unit"] == unit:
            return row
    return None


def balance(client, auth, food, unit="g"):
    row = latest(client, auth, food, unit)
    return row["after_value"] if row else None


def purchase_size(client, auth, food, unit, size, version=0):
    response = client.post("/api/groceries/purchase-defaults", headers=auth, json={
        "operation_id": op(), "food_id": food, "unit": unit, "size": size, "version": version})
    assert response.status_code == 200, response.text
    return response.json()


def choice(food, food_id, value="100", unit="g", **extra):
    return {"food": food, "food_id": "food:" + food_id, "amount": {"value": value, "unit": unit}, **extra}


def recipe(client, auth, lines, title="Receipt check"):
    response = client.post("/api/recipes", headers=auth, json={"operation_id": op(),
        "document": {"title": title, "ingredients": [
            {"text": text, "interpretation": {"requirements": [{"choices": choices, "optional": optional}]}}
            for text, choices, optional in lines], "steps": [{"text": "Cook."}]}})
    assert response.status_code == 201, response.text
    return response.json()


def draft(client, auth, r):
    url = "/api/recipes/" + r["id"] + "/cooking-plan"
    plan = client.get(url, headers=auth).json()
    saved = client.put(url, headers=auth, json={"operation_id": op(), "base_revision": plan["revision_id"],
        "version": 0, "scale": "1", "checked": [], "component_choices": [], "selections": plan["selections"]})
    assert saved.status_code == 200, saved.text
    created = client.post(url + "/groceries", headers=auth, json={"operation_id": op(), "version": saved.json()["version"]})
    assert created.status_code == 201, created.text
    return created.json()


def check(line):
    """Mark one suggested line for purchase, keeping its saved package or amount."""
    base = {"id": line["id"], "selected": True,
        "package_size": None, "packages": None, "purchase_amount": None, "unit": line["unit"]}
    if line["package_size"]:
        return {**base, "package_size": line["package_size"], "packages": line["packages"]}
    if line["purchase_amount"]:
        return {**base, "purchase_amount": line["purchase_amount"]}
    return base


def mark(client, auth, current, ids=None):
    lines = [check(line) if ids is None or line["id"] in ids else {"id": line["id"], "selected": False,
        "unit": None, "package_size": None, "packages": None, "purchase_amount": None}
             for line in current["lines"]]
    response = client.put("/api/groceries/" + current["id"], headers=auth,
                          json={"operation_id": op(), "version": current["version"], "lines": lines})
    assert response.status_code == 200, response.text
    return response.json()


def receive(client, auth, current, lines, version=None, operation=None):
    return client.post("/api/groceries/" + current["id"] + "/receive", headers=auth, json={
        "operation_id": operation or op(), "version": current["version"] if version is None else version,
        "lines": lines})


def line_for(current, food_id):
    return next(line for line in current["lines"] if line["food_id"] == food_id)


def observations(path, action):
    with sqlite3.connect(path) as c:
        rows = c.execute("SELECT envelope FROM observations").fetchall()
    return [json.loads(row[0]) for row in rows if json.loads(row[0])["action"] == action]


def test_receive_credits_only_checked_lines(tmp_path):
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "0")
        purchase_size(client, auth, "food:flour", "g", "500")
        r = recipe(client, auth, [
            ("800 g flour", [choice("Wheat flour", "flour", "800")], False),
            ("100 g butter", [choice("Butter", "butter", "100")], False),
        ])
        current = draft(client, auth, r)
        current = mark(client, auth, current, ids=[line_for(current, "food:flour")["id"]])
        flour = line_for(current, "food:flour")
        response = receive(client, auth, current, [{"id": flour["id"], "packages": 2}])
        assert response.status_code == 200, response.text
        assert balance(client, auth, "food:flour") == "1000"
        assert balance(client, auth, "food:butter") is None


def test_one_kilogram_for_350_gram_shortfall(tmp_path):
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "0")
        purchase_size(client, auth, "food:flour", "g", "1000")
        r = recipe(client, auth, [("350 g flour", [choice("Wheat flour", "flour", "350")], False)])
        current = draft(client, auth, r)
        line = line_for(current, "food:flour")
        assert (line["shortfall"], line["packages"], line["purchase_amount"]) == ("350", 1, "1000")
        current = mark(client, auth, current)
        response = receive(client, auth, current, [{"id": line["id"], "packages": 1}])
        assert response.status_code == 200, response.text
        assert balance(client, auth, "food:flour") == "1000"
        assert latest(client, auth, "food:flour")["action"] == "add"


def test_two_packs_of_six_by_fifty_grams_credit_600(tmp_path):
    # Two boxes of six 50 g bars: each box is a 300 g remembered purchase size.
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "0")
        purchase_size(client, auth, "food:flour", "g", "300")
        r = recipe(client, auth, [("600 g flour", [choice("Wheat flour", "flour", "600")], False)])
        current = mark(client, auth, draft(client, auth, r))
        line = line_for(current, "food:flour")
        assert line["packages"] == 2
        assert receive(client, auth, current, [{"id": line["id"], "packages": 2}]).status_code == 200
        assert balance(client, auth, "food:flour") == "600"


def test_two_500g_packs_credit_once_as_1000g(tmp_path):
    db = tmp_path / "p18.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "0")
        purchase_size(client, auth, "food:flour", "g", "500")
        r = recipe(client, auth, [("800 g flour", [choice("Wheat flour", "flour", "800")], False)])
        current = mark(client, auth, draft(client, auth, r))
        line = line_for(current, "food:flour")
        before = len(client.get("/api/stock/history/food:flour", headers=auth).json()["changes"])
        response = receive(client, auth, current, [{"id": line["id"], "packages": 2}])
        assert response.status_code == 200, response.text
        history = client.get("/api/stock/history/food:flour", headers=auth).json()["changes"]
        assert len(history) == before + 1
        assert history[0]["after_value"] == "1000"
        assert history[0]["action"] == "add"
        # The remembered size observation from the earlier default save is preserved.
        assert [o["action"] for o in observations(db, "purchase.size")] == ["purchase.size"]
        assert len(observations(db, "purchase.receive")) == 1


def test_partial_purchase_leaves_outstanding_remainder(tmp_path):
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "0")
        purchase_size(client, auth, "food:flour", "g", "500")
        r = recipe(client, auth, [("800 g flour", [choice("Wheat flour", "flour", "800")], False)])
        current = mark(client, auth, draft(client, auth, r))
        line = line_for(current, "food:flour")
        response = receive(client, auth, current, [{"id": line["id"], "packages": 1}])
        assert response.status_code == 200, response.text
        assert balance(client, auth, "food:flour") == "500"
        after = response.json()
        outstanding = line_for(after, "food:flour")
        assert (outstanding["received_packages"], outstanding["outstanding_packages"],
                outstanding["outstanding_amount"], outstanding["selected"]) == (1, 1, "500", False)
        current = mark(client, auth, after)
        second = receive(client, auth, current, [{"id": line["id"], "packages": 1}])
        assert second.status_code == 200, second.text
        assert balance(client, auth, "food:flour") == "1000"
        done = line_for(second.json(), "food:flour")
        assert (done["outstanding_packages"], done["outstanding_amount"]) == (0, "0")


def test_unknown_can_size_credits_opaque_count(tmp_path):
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "500")
        r = recipe(client, auth, [("2 cans flour", [choice("Wheat flour", "flour", "2", "can")], False)])
        current = draft(client, auth, r)
        line = line_for(current, "food:flour")
        assert line["unit"] == "can" and line["package_size"] is None
        current = client.put("/api/groceries/" + current["id"], headers=auth, json={"operation_id": op(),
            "version": current["version"], "lines": [{"id": line["id"], "selected": True,
                "package_size": None, "packages": None, "unit": "can",
            "purchase_amount": "2"}]}).json()
        response = receive(client, auth, current, [{"id": line["id"], "amount": "2"}])
        assert response.status_code == 200, response.text
        assert balance(client, auth, "food:flour", "can") == "2"
        assert balance(client, auth, "food:flour", "g") == "500"


def test_presence_receipt_sets_available_without_quantity(tmp_path):
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        response = client.post("/api/stock/change", headers=auth, json={"operation_id": op(),
            "food_id": "food:salt", "action": "recalibrate", "version": 0,
            "presence": "out", "reason": "Shelf check"})
        assert response.status_code == 200, response.text
        r = recipe(client, auth, [("Salt to taste", [{"food": "Salt", "food_id": "food:salt",
            "amount": {"kind": "to_taste"}}], False)])
        current = draft(client, auth, r)
        line = line_for(current, "food:salt")
        assert line["tracking"] == "presence" and line["unit"] is None
        current = mark(client, auth, current)
        response = receive(client, auth, current, [{"id": line["id"]}])
        assert response.status_code == 200, response.text
        salt = next(f for f in client.get("/api/stock?view=all", headers=auth).json()["foods"] if f["id"] == "food:salt")
        assert salt["states"] == ["available"]
        assert latest(client, auth, "food:salt", "presence")["after_value"] == "available"
        assert latest(client, auth, "food:salt", "presence")["reason"].startswith("Received purchase")


def test_purchase_size_and_receipt_leave_recipe_unchanged(tmp_path):
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "0")
        r = recipe(client, auth, [("800 g flour", [choice("Wheat flour", "flour", "800")], False)])
        before = client.get("/api/recipes/" + r["id"], headers=auth).json()
        purchase_size(client, auth, "food:flour", "g", "500")
        current = mark(client, auth, draft(client, auth, r))
        line = line_for(current, "food:flour")
        assert receive(client, auth, current, [{"id": line["id"], "packages": 2}]).status_code == 200
        purchase_size(client, auth, "food:flour", "g", "1000", version=1)
        assert client.get("/api/recipes/" + r["id"], headers=auth).json() == before


def test_receipt_history_names_originating_purchase(tmp_path):
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "0")
        purchase_size(client, auth, "food:flour", "g", "500")
        r = recipe(client, auth, [("800 g flour", [choice("Wheat flour", "flour", "800")], False)])
        current = mark(client, auth, draft(client, auth, r))
        line = line_for(current, "food:flour")
        response = receive(client, auth, current, [{"id": line["id"], "packages": 2}])
        assert response.status_code == 200, response.text
        receipt = response.json()["received_purchase_id"]
        assert latest(client, auth, "food:flour")["reason"] == "Received purchase " + receipt
        entry = line_for(response.json(), "food:flour")["received_purchases"][-1]
        assert (entry["received_purchase_id"], entry["stock_change_id"]) == (receipt, latest(client, auth, "food:flour")["id"])


def test_failed_second_credit_rolls_back_everything(tmp_path, monkeypatch):
    db = tmp_path / "p18.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "0")
        quantity(client, auth, "food:butter", "0")
        purchase_size(client, auth, "food:flour", "g", "500")
        purchase_size(client, auth, "food:butter", "g", "250")
        r = recipe(client, auth, [
            ("800 g flour", [choice("Wheat flour", "flour", "800")], False),
            ("250 g butter", [choice("Butter", "butter", "250")], False),
        ])
        current = mark(client, auth, draft(client, auth, r))
        flour, butter = line_for(current, "food:flour"), line_for(current, "food:butter")
        stock_before = len(client.get("/api/stock/history/food:flour", headers=auth).json()["changes"])
        original = stock_module.write
        calls = []

        def fail_second(c, actor, p, *more):
            calls.append(p.food_id)
            if len(calls) == 2:
                raise HTTPException(409, "Count this stock before using it again")
            return original(c, actor, p, *more)

        operation = op()
        monkeypatch.setattr(stock_module, "write", fail_second)
        failed = receive(client, auth, current, [{"id": flour["id"], "packages": 2},
                                                 {"id": butter["id"], "packages": 1}], operation=operation)
        monkeypatch.setattr(stock_module, "write", original)
        assert failed.status_code == 409
        assert len(client.get("/api/stock/history/food:flour", headers=auth).json()["changes"]) == stock_before
        assert balance(client, auth, "food:flour") == "0"
        assert balance(client, auth, "food:butter") == "0"
        unchanged = client.get("/api/groceries/" + current["id"], headers=auth).json()
        assert unchanged["version"] == current["version"]
        assert all(not row.get("received_purchases") for row in unchanged["lines"])
        assert observations(db, "purchase.receive") == []
        # The failed key was never remembered, so the same retry succeeds once.
        retry = receive(client, auth, current, [{"id": flour["id"], "packages": 2},
                                                {"id": butter["id"], "packages": 1}], operation=operation)
        assert retry.status_code == 200, retry.text
        assert balance(client, auth, "food:flour") == "1000"
        assert balance(client, auth, "food:butter") == "250"


def test_tracking_change_leaves_line_outstanding_while_others_credit(tmp_path):
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "0")
        quantity(client, auth, "food:butter", "0")
        purchase_size(client, auth, "food:flour", "g", "500")
        purchase_size(client, auth, "food:butter", "g", "250")
        r = recipe(client, auth, [
            ("800 g flour", [choice("Wheat flour", "flour", "800")], False),
            ("250 g butter", [choice("Butter", "butter", "250")], False),
        ])
        current = mark(client, auth, draft(client, auth, r))
        flour, butter = line_for(current, "food:flour"), line_for(current, "food:butter")
        body = {"operation_id": op(), "scope": "food", "target": "food:flour", "mode": "presence"}
        preview = client.post("/api/stock/settings/preview", headers=auth, json=unkeyed(body))
        assert client.post("/api/stock/settings", headers=auth,
                           json={**body, "preview_digest": preview.json()["preview_digest"]}).status_code == 200
        response = receive(client, auth, current, [{"id": flour["id"], "packages": 2}, {"id": butter["id"], "packages": 1}])
        assert response.status_code == 200, response.text
        assert response.json()["skipped"] == [{"id": flour["id"], "food": "Wheat flour",
                                               "reason": "Tracking changed; reload the grocery list"}]
        assert balance(client, auth, "food:butter") == "250"
        assert latest(client, auth, "food:flour", "g")["after_value"] == "0"
        kept = line_for(response.json(), "food:flour")
        assert kept["selected"] is True and kept["received_purchases"] == []


def test_untracked_line_is_skipped_and_nothing_credited_is_rejected(tmp_path):
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "0")
        purchase_size(client, auth, "food:flour", "g", "500")
        r = recipe(client, auth, [("800 g flour", [choice("Wheat flour", "flour", "800")], False)])
        current = mark(client, auth, draft(client, auth, r))
        flour = line_for(current, "food:flour")
        body = {"operation_id": op(), "scope": "food", "target": "food:flour", "mode": "untracked"}
        preview = client.post("/api/stock/settings/preview", headers=auth, json=unkeyed(body))
        assert client.post("/api/stock/settings", headers=auth,
                           json={**body, "preview_digest": preview.json()["preview_digest"]}).status_code == 200
        response = receive(client, auth, current, [{"id": flour["id"], "packages": 2}])
        assert response.status_code == 422
        assert "Not stock-tracked" in response.json()["detail"]["message"]
        assert balance(client, auth, "food:flour") == "0"
        assert client.get("/api/groceries/" + current["id"], headers=auth).json()["version"] == current["version"]



def test_stale_version_and_reused_key_are_rejected(tmp_path):
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "0")
        purchase_size(client, auth, "food:flour", "g", "500")
        r = recipe(client, auth, [("800 g flour", [choice("Wheat flour", "flour", "800")], False)])
        current = mark(client, auth, draft(client, auth, r))
        line = line_for(current, "food:flour")
        assert receive(client, auth, current, [{"id": line["id"], "packages": 2}],
                       version=current["version"] + 5).status_code == 409
        key = op()
        assert receive(client, auth, current, [{"id": line["id"], "packages": 1}], operation=key).status_code == 200
        assert receive(client, auth, current, [{"id": line["id"], "packages": 2}], operation=key).status_code == 409
        assert balance(client, auth, "food:flour") == "500"


def test_receive_rejects_unchecked_unresolved_and_excess_lines(tmp_path):
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "0")
        quantity(client, auth, "food:butter", "0")
        purchase_size(client, auth, "food:flour", "g", "500")
        r = recipe(client, auth, [
            ("800 g flour", [choice("Wheat flour", "flour", "800")], False),
            ("100 g butter", [choice("Butter", "butter", "100")], False),
        ])
        current = draft(client, auth, r)
        flour = line_for(current, "food:flour")
        current = mark(client, auth, current, ids=[flour["id"]])
        butter = line_for(current, "food:butter")
        assert receive(client, auth, current, [{"id": butter["id"], "amount": "100"}]).status_code == 422
        assert receive(client, auth, current, [{"id": flour["id"], "packages": 3}]).status_code == 422
        assert receive(client, auth, current, [{"id": "missing", "packages": 1}]).status_code == 422
        assert receive(client, auth, current, [{"id": flour["id"], "packages": 1},
                                               {"id": flour["id"], "packages": 1}]).status_code == 422
        assert balance(client, auth, "food:flour") == "0"


def test_edits_cannot_undercut_received_packages(tmp_path):
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "0")
        purchase_size(client, auth, "food:flour", "g", "500")
        r = recipe(client, auth, [("800 g flour", [choice("Wheat flour", "flour", "800")], False)])
        current = mark(client, auth, draft(client, auth, r))
        line = line_for(current, "food:flour")
        received = receive(client, auth, current, [{"id": line["id"], "packages": 2}]).json()
        url = "/api/groceries/" + received["id"]
        assert client.put(url, headers=auth, json={"operation_id": op(), "version": received["version"], "lines": [
            {"id": line["id"], "selected": False,
                "unit": None, "purchase_amount": None, "package_size": "500", "packages": 1}]}).status_code == 422
        assert client.put(url, headers=auth, json={"operation_id": op(), "version": received["version"], "lines": [
            {"id": line["id"], "selected": False,
                "unit": None, "purchase_amount": None, "package_size": "250", "packages": 4}]}).status_code == 422


def test_repeated_receipt_returns_original_outcome_once(tmp_path):
    db = tmp_path / "p18.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "0")
        purchase_size(client, auth, "food:flour", "g", "500")
        r = recipe(client, auth, [("800 g flour", [choice("Wheat flour", "flour", "800")], False)])
        current = mark(client, auth, draft(client, auth, r))
        line = line_for(current, "food:flour")
        key = op()
        first = receive(client, auth, current, [{"id": line["id"], "packages": 2}], operation=key)
        history_count = len(client.get("/api/stock/history/food:flour", headers=auth).json()["changes"])
        again = receive(client, auth, current, [{"id": line["id"], "packages": 2}], operation=key)
        assert again.status_code == 200 and again.json() == first.json()
        assert len(client.get("/api/stock/history/food:flour", headers=auth).json()["changes"]) == history_count
        assert len(observations(db, "purchase.receive")) == 1


def test_simultaneous_receipts_credit_once(tmp_path):
    db = tmp_path / "p18.sqlite"
    with ExitStack() as stack:
        first = stack.enter_context(TestClient(create_app(db, "fixture")))
        second = stack.enter_context(TestClient(create_app(db, "fixture")))
        auth = register(first, "alice")
        quantity(first, auth, "food:flour", "0")
        purchase_size(first, auth, "food:flour", "g", "500")
        r = recipe(first, auth, [("800 g flour", [choice("Wheat flour", "flour", "800")], False)])
        current = mark(first, auth, draft(first, auth, r))
        line = line_for(current, "food:flour")
        barrier = threading.Barrier(2)
        results = []

        def submit(client):
            barrier.wait()
            results.append(receive(client, auth, current, [{"id": line["id"], "packages": 2}]).status_code)

        threads = [threading.Thread(target=submit, args=(client,)) for client in (first, second)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        assert sorted(results) == [200, 409]
        assert balance(first, auth, "food:flour") == "1000"
        assert len([row for row in first.get("/api/stock/history/food:flour", headers=auth).json()["changes"]
                    if row["reason"].startswith("Received purchase")]) == 1


def test_retry_does_not_undo_later_physical_count(tmp_path):
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "0")
        purchase_size(client, auth, "food:flour", "g", "500")
        r = recipe(client, auth, [("800 g flour", [choice("Wheat flour", "flour", "800")], False)])
        current = mark(client, auth, draft(client, auth, r))
        line = line_for(current, "food:flour")
        key = op()
        first = receive(client, auth, current, [{"id": line["id"], "packages": 2}], operation=key)
        assert first.status_code == 200
        quantity(client, auth, "food:flour", "700")
        retry = receive(client, auth, current, [{"id": line["id"], "packages": 2}], operation=key)
        assert retry.json() == first.json()
        assert latest(client, auth, "food:flour")["action"] == "recalibrate"
        assert balance(client, auth, "food:flour") == "700"


def test_receipt_observation_recorded_once_per_line(tmp_path):
    db = tmp_path / "p18.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "0")
        purchase_size(client, auth, "food:flour", "g", "500")
        r = recipe(client, auth, [("800 g flour", [choice("Wheat flour", "flour", "800")], False)])
        current = mark(client, auth, draft(client, auth, r))
        line = line_for(current, "food:flour")
        key = op()
        assert receive(client, auth, current, [{"id": line["id"], "packages": 2}], operation=key).status_code == 200
        assert receive(client, auth, current, [{"id": line["id"], "packages": 2}], operation=key).status_code == 200
        rows = observations(db, "purchase.receive")
        assert len(rows) == 1
        assert rows[0]["choice"] == "passive"            # accepted the planned count
        assert rows[0]["suggestion"] == "1000" and rows[0]["alternatives"] == []  # no other remembered sizes
        assert rows[0]["source"] == "food:flour"
        assert json.loads(rows[0]["result"])["packages"] == 2


def test_edited_receipt_count_is_a_deliberate_choice(tmp_path):
    db = tmp_path / "p18.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "0")
        purchase_size(client, auth, "food:flour", "g", "500")
        r = recipe(client, auth, [("800 g flour", [choice("Wheat flour", "flour", "800")], False)])
        current = mark(client, auth, draft(client, auth, r))
        line = line_for(current, "food:flour")
        assert receive(client, auth, current, [{"id": line["id"], "packages": 1}]).status_code == 200
        rows = observations(db, "purchase.receive")
        assert [(row["choice"], row["suggestion"]) for row in rows] == [("deliberate", "1000")]



def test_fraction_recalibration_uses_known_package_size(tmp_path):
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        purchase_size(client, auth, "food:flour", "g", "500")
        quantity(client, auth, "food:flour", "500")
        expected = {"1": "500", "3/4": "375", "1/2": "250", "1/4": "125", "0": "0"}
        for fraction, amount in expected.items():
            response = client.post("/api/stock/recalibrate-package", headers=auth, json={
                "operation_id": op(), "food_id": "food:flour", "unit": "g", "state": "", "basis": "",
                "fraction": fraction, "version": latest_version(client, auth, "food:flour")})
            assert response.status_code == 200, response.text
            assert balance(client, auth, "food:flour") == amount
            row = latest(client, auth, "food:flour")
            assert (row["action"], row["estimated"]) == ("recalibrate", False)


def test_removing_too_much_is_a_bad_entry_not_a_stale_balance(tmp_path):
    """P17-G2. The version matched, so the screen must not ask for a refresh."""
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "1", "lb")
        body = {"food_id": "food:flour", "action": "remove", "unit": "g", "reason": "Used",
                "version": latest_version(client, auth, "food:flour")}
        for amount, version, status in (("454", 0, 422), ("454", -1, 409), ("45359237/100000", 0, 200)):
            response = client.post("/api/stock/change", headers=auth, json={
                **body, "operation_id": op(), "amount": amount, "version": body["version"] + version})
            assert response.status_code == status, response.text
        assert balance(client, auth, "food:flour") == "0"


def test_removing_too_much_from_an_uncounted_balance_asks_for_a_count(tmp_path):
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "500")
        with client.app.state.engine.begin() as connection:
            connection.exec_driver_sql("UPDATE stock_balances SET stale = 1")
        response = client.post("/api/stock/change", headers=auth, json={
            "operation_id": op(), "food_id": "food:flour", "action": "remove", "unit": "g", "reason": "Used",
            "amount": "900", "version": latest_version(client, auth, "food:flour")})
        assert (response.status_code, response.json()["detail"]["message"]) == (409, "Count this stock before using it again")


def test_package_check_history_reads_as_a_number(tmp_path):
    """P17-G3. A one pound bag is stored as 45359237/100000 g."""
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        purchase_size(client, auth, "food:flour", "lb", "1")
        quantity(client, auth, "food:flour", "500")
        response = client.post("/api/stock/recalibrate-package", headers=auth, json={
            "operation_id": op(), "food_id": "food:flour", "unit": "g", "state": "", "basis": "",
            "fraction": "1/2", "version": latest_version(client, auth, "food:flour")})
        assert response.status_code == 200, response.text
        row = latest(client, auth, "food:flour")
        assert row["reason"] == "Physical check: 1/2 of a 453.5924 g package"
        assert row["after_value"] == "45359237/200000"


def test_fraction_requires_known_package_size(tmp_path):
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "500")
        body = {"operation_id": op(), "food_id": "food:flour", "unit": "g", "state": "", "basis": "",
                "fraction": "1/2", "version": latest_version(client, auth, "food:flour")}
        assert client.post("/api/stock/recalibrate-package", headers=auth, json=body).status_code == 422
        purchase_size(client, auth, "food:flour", "g", "500")
        assert client.post("/api/stock/recalibrate-package", headers=auth,
                           json={**body, "operation_id": op(), "fraction": "2/3"}).status_code == 422
        assert client.post("/api/stock/recalibrate-package", headers=auth,
                           json={**body, "operation_id": op(), "unit": "can"}).status_code == 422
        assert balance(client, auth, "food:flour") == "500"


def test_fraction_recalibration_retry_records_once(tmp_path):
    db = tmp_path / "p18.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        auth = register(client, "alice")
        purchase_size(client, auth, "food:flour", "g", "500")
        quantity(client, auth, "food:flour", "500")
        key = op()
        body = {"operation_id": key, "food_id": "food:flour", "unit": "g", "state": "", "basis": "",
                "fraction": "1/4", "version": latest_version(client, auth, "food:flour")}
        first = client.post("/api/stock/recalibrate-package", headers=auth, json=body)
        count = len(client.get("/api/stock/history/food:flour", headers=auth).json()["changes"])
        again = client.post("/api/stock/recalibrate-package", headers=auth, json=body)
        assert again.json() == first.json()
        assert len(client.get("/api/stock/history/food:flour", headers=auth).json()["changes"]) == count
        assert balance(client, auth, "food:flour") == "125"


def test_stock_lists_remembered_package_sizes_for_fraction_checks(tmp_path):
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "500")
        purchase_size(client, auth, "food:flour", "g", "500")
        flour = next(f for f in client.get("/api/stock?view=all", headers=auth).json()["foods"] if f["id"] == "food:flour")
        assert [(p["unit"], p["size"]) for p in flour["package_sizes"]] == [("g", "500")]


def test_other_user_cannot_receive(tmp_path):
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        other = register(client, "bob")
        quantity(client, auth, "food:flour", "0")
        purchase_size(client, auth, "food:flour", "g", "500")
        r = recipe(client, auth, [("800 g flour", [choice("Wheat flour", "flour", "800")], False)])
        current = mark(client, auth, draft(client, auth, r))
        line = line_for(current, "food:flour")
        assert receive(client, other, current, [{"id": line["id"], "packages": 2}]).status_code == 404
        assert client.get("/api/groceries/" + current["id"], headers=other).status_code == 404
        assert client.request("DELETE", "/api/groceries/" + current["id"], headers=other,
                             json={"operation_id": op(), "version": current["version"]}).status_code == 404
        # Bob has no remembered size, and his recalibration never touches Alice's balance.
        fraction = {"operation_id": op(), "food_id": "food:flour", "unit": "g", "state": "", "basis": "",
                    "fraction": "1/2", "version": 0}
        assert client.post("/api/stock/recalibrate-package", headers=other, json=fraction).status_code == 422
        assert balance(client, auth, "food:flour") == "0"


def test_received_draft_survives_staged_restore(tmp_path):
    from platform_app.backup import create_platform_backup, stage_restore

    db = tmp_path / "p18.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "0")
        purchase_size(client, auth, "food:flour", "g", "500")
        r = recipe(client, auth, [("800 g flour", [choice("Wheat flour", "flour", "800")], False)])
        current = mark(client, auth, draft(client, auth, r))
        line = line_for(current, "food:flour")
        assert receive(client, auth, current, [{"id": line["id"], "packages": 1}]).status_code == 200
        backup = create_platform_backup(db, tmp_path / "backups")
    restored = tmp_path / "restored.sqlite"
    stage_restore(backup["manifest_path"], restored)
    with TestClient(create_app(restored, "fixture")) as client:
        auth = {"Authorization": "Bearer " + client.post("/api/login", json={
            "username": "alice", "password": "password123"}).json()["token"]}
        drafts = client.get("/api/groceries", headers=auth).json()["grocery_lists"]
        restored_draft = client.get("/api/groceries/" + drafts[0]["id"], headers=auth).json()
        flour = line_for(restored_draft, "food:flour")
        assert flour["received_packages"] == 1 and len(flour["received_purchases"]) == 1
        assert balance(client, auth, "food:flour") == "500"


def test_nested_package_contents_multiply_into_the_purchase(tmp_path):
    # Two boxes of six 50 g bars: the nested package factors multiply to 300 g per box.
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "0")
        boxes = {"food": "Wheat flour", "food_id": "food:flour", "amount": {"value": "2", "unit": "box"},
                 "package": {"value": "6", "unit": "bar", "package": {"value": "50", "unit": "g"}}}
        r = recipe(client, auth, [("2 boxes of 6 bars of 50 g flour", [boxes], False)])
        current = draft(client, auth, r)
        line = line_for(current, "food:flour")
        assert (line["package_size"], line["packages"], line["purchase_amount"]) == ("300", 2, "600")
        current = mark(client, auth, current)
        assert receive(client, auth, current, [{"id": line["id"], "packages": 2}]).status_code == 200
        assert balance(client, auth, "food:flour") == "600"


def test_recalibration_retry_records_one_observation(tmp_path):
    db = tmp_path / "p18.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        auth = register(client, "alice")
        purchase_size(client, auth, "food:flour", "g", "500")
        quantity(client, auth, "food:flour", "500")
        key = op()
        body = {"operation_id": key, "food_id": "food:flour", "unit": "g", "state": "", "basis": "",
                "fraction": "1/2", "version": latest_version(client, auth, "food:flour")}
        assert client.post("/api/stock/recalibrate-package", headers=auth, json=body).status_code == 200
        assert client.post("/api/stock/recalibrate-package", headers=auth, json=body).status_code == 200
        assert len(observations(db, "stock.recalibrate-package")) == 1


def test_received_draft_cannot_be_removed(tmp_path):
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "0")
        purchase_size(client, auth, "food:flour", "g", "500")
        r = recipe(client, auth, [("800 g flour", [choice("Wheat flour", "flour", "800")], False)])
        current = mark(client, auth, draft(client, auth, r))
        line = line_for(current, "food:flour")
        received = receive(client, auth, current, [{"id": line["id"], "packages": 1}]).json()
        removed = client.request("DELETE", "/api/groceries/" + received["id"], headers=auth,
                                 json={"operation_id": op(), "version": received["version"]})
        assert removed.status_code == 409
        assert client.get("/api/groceries/" + received["id"], headers=auth).status_code == 200


def test_unresolved_line_is_skipped_with_a_reason_while_others_credit(tmp_path):
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "0")
        purchase_size(client, auth, "food:flour", "g", "500")
        r = recipe(client, auth, [
            ("800 g flour", [choice("Wheat flour", "flour", "800")], False),
            ("a pinch of mystery spice", [{"food": "Mystery spice", "amount": {"value": "1", "unit": "pinch"}}], False),
        ])
        current = draft(client, auth, r)
        spice = next(line for line in current["lines"] if not line["food_id"])
        flour = line_for(current, "food:flour")
        current = mark(client, auth, current, ids=[flour["id"], spice["id"]])
        response = receive(client, auth, current, [{"id": flour["id"], "packages": 1}, {"id": spice["id"], "packages": 1}])
        assert response.status_code == 200, response.text
        body = response.json()
        assert spice["food_id"] is None
        assert [(item["id"], item["reason"]) for item in body["skipped"]] == [
            (spice["id"], "Resolve the line before receiving it")]
        assert balance(client, auth, "food:flour") == "500"


def set_mode(client, auth, food, mode):
    body = {"operation_id": op(), "scope": "food", "target": food, "mode": mode}
    preview = client.post("/api/stock/settings/preview", headers=auth, json=unkeyed(body))
    response = client.post("/api/stock/settings", headers=auth, json={**body, "preview_digest": preview.json()["preview_digest"]})
    assert response.status_code == 200, response.text


def test_line_needing_a_stock_count_is_skipped_while_others_credit(tmp_path):
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        for food, size in (("food:flour", "500"), ("food:butter", "250")):
            quantity(client, auth, food, "0")
            purchase_size(client, auth, food, "g", size)
        r = recipe(client, auth, [
            ("800 g flour", [choice("Wheat flour", "flour", "800")], False),
            ("250 g butter", [choice("Butter", "butter", "250")], False),
        ])
        current = mark(client, auth, draft(client, auth, r))
        flour, butter = line_for(current, "food:flour"), line_for(current, "food:butter")
        set_mode(client, auth, "food:flour", "presence")
        set_mode(client, auth, "food:flour", "quantity")

        response = receive(client, auth, current, [{"id": flour["id"], "packages": 2}, {"id": butter["id"], "packages": 1}])
        assert response.status_code == 200, response.text
        received = response.json()
        assert received["skipped"] == [{"id": flour["id"], "food": "Wheat flour",
                                        "reason": "Count this stock before receiving it"}]
        assert balance(client, auth, "food:butter") == "250"
        kept = line_for(received, "food:flour")
        assert kept["selected"] is True and kept["received_purchases"] == []

        # A tracking change moves the balance version without adding history, so read the live balance.
        stock = client.get("/api/stock?view=all", headers=auth).json()["foods"]
        item = next(food for food in stock if food["id"] == "food:flour")
        version = next(b["version"] for b in item["balances"] if b["unit"] == "g")
        counted = client.post("/api/stock/change", headers=auth, json={
            "operation_id": op(), "food_id": "food:flour", "action": "recalibrate", "version": version,
            "amount": "100", "unit": "g", "reason": "Count"})
        assert counted.status_code == 200, counted.text
        assert receive(client, auth, received, [{"id": flour["id"], "packages": 2}]).status_code == 200
        assert balance(client, auth, "food:flour") == "1100"


def test_presence_line_needing_a_check_is_skipped_while_others_credit(tmp_path):
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        checked = client.post("/api/stock/change", headers=auth, json={
            "operation_id": op(), "food_id": "food:salt", "action": "recalibrate", "version": 0,
            "presence": "out", "reason": "Check"})
        assert checked.status_code == 200, checked.text
        quantity(client, auth, "food:butter", "0")
        r = recipe(client, auth, [
            ("salt", [choice("Salt", "salt", "5")], False),
            ("250 g butter", [choice("Butter", "butter", "250")], False),
        ])
        current = mark(client, auth, draft(client, auth, r))
        salt, butter = line_for(current, "food:salt"), line_for(current, "food:butter")
        set_mode(client, auth, "food:salt", "quantity")
        set_mode(client, auth, "food:salt", "presence")

        response = receive(client, auth, current, [{"id": salt["id"]}, {"id": butter["id"], "amount": "250"}])
        assert response.status_code == 200, response.text
        assert [(s["id"], s["reason"]) for s in response.json()["skipped"]] == [
            (salt["id"], "Count this stock before receiving it")]
        assert balance(client, auth, "food:butter") == "250"


def test_draft_stays_editable_after_receiving_an_unplanned_amount(tmp_path):
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "0")
        r = recipe(client, auth, [("flour", [{"food": "Wheat flour", "food_id": "food:flour"}], False)])
        current = draft(client, auth, r)
        flour = line_for(current, "food:flour")
        assert flour["unit"] is None and flour["purchase_amount"] is None
        url = "/api/groceries/" + current["id"]

        def save(version, **fields):
            return client.put(url, headers=auth, json={"operation_id": op(), "version": version, "lines": [
                {"id": flour["id"], "selected": False,
                    "package_size": None, "packages": None, "purchase_amount": None, "unit": "g", **fields}]})

        current = save(current["version"], selected=True).json()
        current = receive(client, auth, current, [{"id": flour["id"], "amount": "500"}]).json()
        assert balance(client, auth, "food:flour") == "500"

        unchanged = save(current["version"])
        assert unchanged.status_code == 200, unchanged.text
        version = unchanged.json()["version"]
        assert save(version, purchase_amount="400").status_code == 422
        planned = save(version, purchase_amount="800")
        assert planned.status_code == 200, planned.text
        assert line_for(planned.json(), "food:flour")["outstanding_amount"] == "300"
        # Once an amount is planned, clearing it would hide what is still outstanding.
        assert save(planned.json()["version"]).status_code == 422


def test_an_edit_sends_every_line_whole(tmp_path):
    with TestClient(create_app(tmp_path / "p18.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        saved = recipe(client, auth, [("800 g flour", [choice("Wheat flour", "flour", "800")], False),
                                      ("250 g butter", [choice("Butter", "butter", "250")], False)])
        current = draft(client, auth, saved)
        url, lines = "/api/groceries/" + current["id"], [check(line) for line in current["lines"]]
        partial = [{name: value for name, value in lines[0].items() if name != "purchase_amount"}, lines[1]]
        for sent in (lines[:1], [lines[0], lines[0]], partial):
            refused = client.put(url, headers=auth, json={"operation_id": op(), "version": current["version"],
                                                          "lines": sent})
            assert refused.status_code == 422, refused.text
        assert client.get(url, headers=auth).json() == current
