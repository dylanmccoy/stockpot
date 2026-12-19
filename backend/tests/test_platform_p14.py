"""Food-specific measurement evidence, without inventory effects."""
from fractions import Fraction as F
from fastapi.testclient import TestClient
from platform_app.ingredient_models import Choice
from platform_app.measurement_evidence import choice_conversion, resolve
from platform_app.measurements import Presentation, present
from platform_app.main import create_app
from platform_app.backup import create_platform_backup, stage_restore
from platform_app.interchange import export_document, parse_interchange, remap_for_import


def amount(value, unit, **kw):
    return {"value": str(value), "unit": unit, **kw}


def choice(**kw):
    return Choice.model_validate({"id": "c", "food": "Flour", "amount": amount(1, "cup"), **kw}).model_dump()


def value(result):
    return F(result["amount"]["value"])


def test_packages_equivalents_and_scaling():
    c = choice(amount=amount(2, "box"), package={**amount(6, "bar"), "package": amount(50, "g")})
    r = choice_conversion(c, "g", "us_customary", [])
    assert r["status"] == "exact" and value(r) == 600
    c = choice(amount=amount("1/2", "block"), package=amount(200, "g"))
    assert value(choice_conversion(c, "g", "metric", [])) == 100
    c = choice(amount=amount(3, "unit"), per_item=amount(200, "g", approximate=True))
    r = choice_conversion(c, "g", "metric", [])
    assert value(r) == 600 and r["status"] == "estimated"
    c = choice(equivalents=[{"amount": amount(120, "g"), "source": "author"}])
    r = choice_conversion(c, "g", "us_customary", [])
    assert value(r) == 120 and r["evidence"][0]["source"] == "author"
    doc = {"ingredients": [{"id": "i", "text": "1 cup flour", "interpretation": {"requirements": [
        {"id": "r", "choices": [c]}]}}]}
    out = present(doc, Presentation(units={"c": "g"}, scale="2"))
    assert out["lines"]["i"][0]["text"] == "240 g"
    assert doc["ingredients"][0]["interpretation"]["requirements"][0]["choices"][0] == c


def test_yield_state_ranges_and_opaque_units():
    c = choice(amount=amount(1, "can"), package=amount(400, "g"),
               **{"yield": {"amount": amount(240, "g"), "state": "drained"}})
    assert value(choice_conversion(c, "g", "metric", [])) == 400
    r = choice_conversion(c, "g", "metric", [], "usable")
    assert value(r) == 240 and r["state"] == "drained"
    assert choice_conversion(choice(), "g", "metric", [], "usable")["status"] == "unavailable"
    assert value(choice_conversion(choice(amount=amount(240, "g"), basis="usable"), "g", "metric", [], "usable")) == 240
    assert choice_conversion(choice(amount=amount(1, "small wineglass")), "ml", "metric", [])["status"] == "unavailable"
    ranged = choice(amount={"min": "2", "max": "3", "unit": "clove"}, per_item=amount(5, "g"))
    r = choice_conversion(ranged, "g", "metric", [])
    assert (r["amount"]["min"], r["amount"]["max"]) == ("10", "15")
    c = choice(amount=amount(1, "can"), package=amount(400, "g", approximate=True))
    assert choice_conversion(c, "g", "metric", [])["status"] == "estimated"


def test_scoped_evidence_conflicts_cycles_and_estimates():
    def record(a, b, **kw):
        return {"id": "x", "food": "Flour", "state": "chopped before", "basis": "consumption",
                "convention": "metric", "context": "level", "source": "scale",
                "from_amount": a, "to_amount": b, "certainty": "exact", "provenance": "measured", **kw}
    c = choice(state="chopped before")
    records = [record(amount(1, "cup"), amount(120, "g"))]
    assert value(choice_conversion(c, "g", "metric", records, context="level")) == 120
    assert choice_conversion(c, "g", "metric", records, context="heaped")["status"] == "unavailable"
    assert choice_conversion(choice(state="chopped after"), "g", "metric", records, context="level")["status"] == "unavailable"
    assert choice_conversion(choice(state="chopped before", form_constraint="whole"), "g", "metric", records, context="level")["status"] == "unavailable"
    records.append(record(amount(1, "cup"), amount(500, "g"), id="y"))
    assert choice_conversion(c, "g", "metric", records, context="level")["status"] == "conflict"
    records = [record(amount(1, "cup"), amount(120, "g"), provenance="accepted_estimate", certainty="estimated")]
    assert choice_conversion(c, "g", "metric", records, context="level")["status"] == "unavailable"
    records[0].update(provenance="derived")
    assert choice_conversion(c, "g", "metric", records, context="level")["status"] == "estimated"
    edges = [{"id": str(i), "from_amount": amount(1, a), "to_amount": amount(2, b)}
             for i, (a, b) in enumerate([("box", "bag"), ("bag", "bar"), ("bar", "box")])]
    assert resolve(amount(1, "box"), "bar", "metric", edges)["status"] == "conflict"
    assert resolve(amount(1, "box"), "ml", "metric", edges)["status"] == "unavailable"


def test_evidence_api_scoping_correction_backup_and_roundtrip(tmp_path):
    app = create_app(tmp_path / "platform.sqlite", "fixture")
    with TestClient(app) as client:
        def register(name):
            response = client.post("/api/register", json={"username": name, "password": "password123"},
                                   headers={"X-Registration-Code": "fixture"})
            return {"Authorization": "Bearer " + response.json()["token"]}
        auth, other = register("alice"), register("bob")
        data = {"operation_id": "measure", "food": "Flour", "state": "sifted", "convention": "metric",
                "context": "level", "source": "kitchen scale", "from_amount": amount(1, "cup"),
                "to_amount": amount(120, "g"), "certainty": "exact", "provenance": "measured"}
        url = "/api/measurements/evidence"
        assert client.post(url, json=data).status_code == 401
        saved = client.post(url, headers=auth, json=data)
        assert saved.status_code == 200, saved.text
        assert client.post(url, headers=auth, json=data).json() == saved.json()
        assert client.get(url, headers=other).json() == []
        correction = {**data, "operation_id": "correct", "supersedes": saved.json()["id"],
                      "to_amount": amount(125, "g")}
        assert client.post(url, headers=other, json=correction).status_code == 409
        assert client.post(url, headers=auth, json=correction).status_code == 200
        assert client.get(url, headers=auth).json()[0]["to_amount"]["value"] == "125"
        assert client.post(url, headers=auth, json={**data, "operation_id": "bad",
            "provenance": "accepted_estimate"}).status_code == 422
        c = choice(state="sifted")
        c.pop("id")
        created = client.post("/api/recipes", headers=auth, json={"operation_id": "recipe", "document": {
            "title": "Bread", "convention": "metric", "ingredients": [{"text": "1 cup flour",
            "interpretation": {"requirements": [{"choices": [c]}]}}], "steps": []}})
        assert created.status_code == 201, created.text
        recipe = created.json()
        cid = recipe["document"]["ingredients"][0]["interpretation"]["requirements"][0]["choices"][0]["id"]
        endpoint = "/api/recipes/" + recipe["id"] + "/measurements"
        response = client.post(endpoint, headers=auth, json={"units": {cid: "g"}, "context": "level", "scale": "2"})
        assert response.status_code == 200, response.text
        assert next(iter(response.json()["lines"].values()))[0]["text"] == "250 g"
        assert client.post(endpoint, headers=other, json={}).status_code == 404
        pref = {"operation_id": "pref", "food": "Flour", "state": "sifted", "basis": "consumption", "unit": "g"}
        assert client.post("/api/measurements/accounting", headers=auth, json=pref).status_code == 200
        assert client.get("/api/measurements/accounting", headers=other).json() == []
        assert client.post(endpoint, headers=auth, json={"accounting": True, "context": "level"}).status_code == 200
        for fmt in ("yaml", "json"):
            doc = parse_interchange(fmt, export_document(recipe["document"], fmt))
            imported, _ = remap_for_import(doc)
            assert imported["ingredients"][0]["interpretation"]["requirements"][0]["choices"][0]["state"] == "sifted"
    backup = create_platform_backup(tmp_path / "platform.sqlite", tmp_path / "backups")
    restored = stage_restore(backup["manifest_path"], tmp_path / "restored.sqlite")
    assert restored["platform_db_version"] == 7
    app.state.engine.dispose()
