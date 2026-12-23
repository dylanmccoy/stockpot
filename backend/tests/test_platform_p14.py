"""Food-specific measurement evidence, without inventory effects."""
from fractions import Fraction as F
from fastapi.testclient import TestClient
from platform_app.ingredient_models import Choice
from platform_app.measurement_evidence import choice_conversion, resolve
from platform_app.measurements import Presentation, present
from platform_app.main import create_app
from platform_app.backup import create_platform_backup, stage_restore
from platform_app.interchange import export_document, parse_interchange, remap_for_import
from tests.platform_fixtures import purge_preview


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
        assert client.get(url, headers=other).json() == {"evidence": []}
        correction = {**data, "operation_id": "correct", "supersedes": saved.json()["id"],
                      "to_amount": amount(125, "g")}
        assert client.post(url, headers=other, json=correction).status_code == 409
        assert client.post(url, headers=auth, json=correction).status_code == 200
        assert client.get(url, headers=auth).json()["evidence"][0]["to_amount"]["value"] == "125"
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
        assert client.get("/api/measurements/accounting", headers=other).json()["preferences"] == []
        assert client.post(endpoint, headers=auth, json={"accounting": True, "context": "level"}).status_code == 200
        for fmt in ("yaml", "json"):
            doc = parse_interchange(fmt, export_document(recipe["document"], fmt))
            imported, _ = remap_for_import(doc)
            assert imported["ingredients"][0]["interpretation"]["requirements"][0]["choices"][0]["state"] == "sifted"
    backup = create_platform_backup(tmp_path / "platform.sqlite", tmp_path / "backups")
    restored = stage_restore(backup["manifest_path"], tmp_path / "restored.sqlite")
    assert restored["platform_db_version"] == backup["manifest"]["platform_db_version"]
    app.state.engine.dispose()


def test_documented_flat_contract_basis_and_package_identity():
    c = choice(equivalents=[{"value": 120, "unit": "g", "source": "author"}])
    assert value(choice_conversion(c, "g", "metric", [])) == 120
    c = choice(amount=amount(1, "can"), package=amount(400, "g"), **{
        "yield": {"value": 240, "unit": "g", "state": "drained", "source": "author"}})
    r = choice_conversion(c, "g", "metric", [], "usable")
    assert value(r) == 240 and r["evidence"][0]["source"] == "author"
    drained = choice(amount=amount(240, "g"), basis="usable", state="drained")
    for basis in ("purchase", "consumption"):
        assert choice_conversion(drained, "g", "metric", [], basis)["status"] == "unavailable"
    record = {"id": "r", "food": "Flour", "state": "", "form": "", "basis": "consumption",
        "convention": "metric", "context": "", "source": "scale", "from_amount": amount(1, "can"),
        "to_amount": amount(500, "g"), "certainty": "exact", "provenance": "measured",
        "package_size": amount(500, "g")}
    c = choice(amount=amount(1, "can"), package=amount(400, "g"))
    assert value(choice_conversion(c, "g", "metric", [record])) == 400
    assert choice_conversion(choice(amount=amount(1, "can")), "g", "metric", [record])["status"] == "unavailable"
    assert choice_conversion(c, "g", "metric", [{**record, "package_size": None}])["status"] == "exact"


def test_required_arithmetic_and_source_fallback():
    c = choice(amount=amount(2, "can"), package=amount(400, "g"))
    assert value(choice_conversion(c, "g", "metric", [])) == 800
    c = choice(amount=amount(2, "box"), package={**amount(6, "bar"), "package": amount(50, "g")})
    assert value(choice_conversion(c, "bar", "metric", [])) == 12
    c = choice(amount={"sum": [amount(1, "cup"), amount(2, "tbsp")]})
    r = choice_conversion(c, "ml", "metric", [])
    assert value(r) == 280
    c = choice(amount=amount(3, "unit"), per_item=amount(200, "g", approximate=True), form_constraint="whole")
    assert value(choice_conversion(c, "g", "metric", [])) == 600
    assert c["form_constraint"] == "whole"
    c = choice(equivalents=[{"value": 120, "unit": "g"}, {"value": 500, "unit": "g"}])
    assert choice_conversion(c, "g", "metric", [])["status"] == "conflict"
    c = choice(amount={"min": 2, "max": 3, "unit": "clove"}, per_item=amount(5, "g", approximate=True))
    r = choice_conversion(c, "g", "metric", [])
    assert r["status"] == "estimated" and r["amount"]["min"] == "10" and r["amount"]["max"] == "15"
    oil = choice(amount=amount(2, "tbsp"), additional=[{"kind": "as_needed", "purpose": "greasing"}])
    spice = [choice(id="c" + str(i), food=f, amount=amount(1, "tsp")) for i, f in enumerate(("Cumin", "Coriander"))]
    doc = {"ingredients": [{"id": "i", "text": "Oil", "interpretation": {"requirements": [
        {"choices": [oil]}, *({"choices": [s]} for s in spice)]}}]}
    lines = present(doc, Presentation())["lines"]["i"]
    assert lines[0]["additional"][0]["text"] == "as needed"
    assert [r["food"] for r in lines[1:]] == ["Cumin", "Coriander"]
    butter = choice(amount=amount(100, "g"))
    assert value(choice_conversion(butter, "g", "metric", [])) - 60 == 40
    invalid = present({"ingredients": [{"id": "i", "text": "wineglass", "interpretation": {"requirements": [
        {"choices": [choice(amount=amount(1, "small wineglass"))]}]}}]}, Presentation(units={"c": "ml"}))
    shown = invalid["lines"]["i"][0]
    assert shown["text"] == "1 small wineglass" and shown["resolution"]["status"] == "unavailable"


def test_candidates_deduplicate_and_remain_private_after_purge(tmp_path):
    from tests.test_platform_p06 import action
    from tests.test_platform_p01 import register, save
    app = create_app(tmp_path / "platform.sqlite", "fixture-code")
    with TestClient(app) as client:
        alice, bob = register(client), register(client, "bob")
        c = choice(equivalents=[{"value": 120, "unit": "g", "source_family": "publisher-A"}])
        c.pop("id")
        doc = {"title": "Bread", "convention": "metric", "ingredients": [{"text": "1 cup flour",
            "interpretation": {"requirements": [{"choices": [c]}]}}]}
        first = save(client, alice, "first", doc).json()
        save(client, alice, "second", doc)
        candidates = client.get("/api/measurements/candidates", headers=alice).json()["candidates"]
        assert len(candidates) == 1 and len(candidates[0]["sources"]) == 2
        assert candidates[0]["provenance"] == "candidate"
        assert client.get("/api/measurements/candidates", headers=bob).json()["candidates"] == []
        assert client.get("/api/measurements/evidence", headers=alice).json()["evidence"] == []
        evidence = {"operation_id": "measure", "food": "Flour", "convention": "metric", "context": "level",
            "source": "scale", "from_amount": amount(1, "cup"), "to_amount": amount(121, "g"),
            "certainty": "exact", "provenance": "measured"}
        assert client.post("/api/measurements/evidence", headers=alice, json=evidence).status_code == 200
        exported = client.get(f"/api/recipes/{first['id']}/export?format=json", headers=alice).json()
        assert '"value": "121"' not in exported["content"] and '"source": "scale"' not in exported["content"]
        archived = action(client, alice, first, "archive", "archive").json()
        preview = purge_preview(client, f"/api/recipes/{first['id']}", headers=alice)
        assert action(client, alice, archived, "purge", "purge", preview_digest=preview["preview_digest"]).status_code == 200
        assert len(client.get("/api/measurements/evidence", headers=alice).json()["evidence"]) == 1
        assert len(client.get("/api/measurements/candidates", headers=alice).json()["candidates"][0]["sources"]) == 1
    app.state.engine.dispose()


def test_basis_sum_conflict_ranges_and_custom_unit_scope():
    from platform_app.ingredient_parser import interpret
    def document(c):
        return {"ingredients": [{"id": "i", "text": "example", "interpretation": {
            "requirements": [{"choices": [c]}]}}]}
    drained = choice(amount=amount(240, "g"), basis="usable", state="drained")
    for options in (Presentation(basis="purchase"), Presentation(basis="purchase", units={"c": "kg"})):
        result = present(document(drained), options)["lines"]["i"][0]
        assert result["text"] == "240 g" and result["resolution"]["status"] == "unavailable"
    summed = choice(amount={"sum": [amount(1, "cup"), amount(2, "tbsp")]},
                    equivalents=[{"value": 136, "unit": "g"}])
    result = present(document(summed), Presentation(units={"c": "g"}),)["lines"]["i"][0]
    assert result["resolution"]["status"] == "exact" and result["text"] == "136 g"
    bad = choice(equivalents=[{"value": 500, "unit": "ml", "source": "author A"}])
    result = present(document(bad), Presentation(units={"c": "ml"}))["lines"]["i"][0]
    assert result["resolution"]["status"] == "conflict"
    assert result["resolution"]["evidence"][0]["source"] == "author A"
    ranged = choice(amount=amount(2, "box"), package={"min": 4, "max": 6, "unit": "bar",
                    "package": amount(50, "g")})
    result = choice_conversion(ranged, "g", "metric", [])
    assert (result["amount"]["min"], result["amount"]["max"]) == ("400", "600")
    dozen = choice(amount=amount(1, "dozen"), per_item=amount(50, "g"))
    assert value(choice_conversion(dozen, "g", "metric", [])) == 600
    record = {"id": "x", "food": "Flour", "state": "", "form": "", "basis": "consumption",
        "convention": "metric", "context": "", "source": "scale", "from_amount": amount(1, "sachet"),
        "to_amount": amount(100, "g"), "certainty": "exact", "provenance": "measured", "unit_kind": "package"}
    assert choice_conversion(choice(amount=amount(1, "sachet")), "g", "metric", [record])["status"] == "unavailable"
    item = choice(amount=amount(2, "scoop"), unit_kind="item")
    record.update(from_amount=amount(1, "scoop"), unit_kind="item")
    assert value(choice_conversion(item, "g", "metric", [record])) == 200
    glass = choice(amount=amount(1, "small wineglass"), unit_kind="item")
    record.update(from_amount=amount(1, "small wineglass"), to_amount=amount(100, "ml"), provenance="derived", certainty="estimated")
    assert choice_conversion(glass, "ml", "metric", [record])["status"] == "unavailable"
    assert choice_conversion(glass, "ml", "metric", [{**record, "from_amount": amount(1, "wine glass")}])["status"] == "unavailable"
    reverse = {"id": "reverse", "food": "Flour", "state": "", "form": "", "basis": "consumption",
        "convention": "metric", "context": "", "source": "scale", "from_amount": amount(1, "sachet"),
        "to_amount": amount(100, "g"), "certainty": "exact", "provenance": "measured", "unit_kind": "package"}
    assert choice_conversion(choice(amount=amount(100, "g")), "sachet", "metric", [reverse])["status"] == "unavailable"
    bridge = {**reverse, "id": "bridge", "from_amount": amount(1, "cup"), "to_amount": amount(1, "sachet")}
    assert choice_conversion(choice(amount=amount(1, "cup")), "g", "metric", [bridge, reverse])["status"] == "unavailable"
    displayed = present(document(choice()), Presentation(units={"c": "ml"}, override="metric"))["lines"]["i"][0]
    assert displayed["text"] == "250 ml"
    rounded = present(document(choice()), Presentation(units={"c": "ml"}, override="us_customary"))["lines"]["i"][0]
    assert rounded["text"] == "236.5882 ml" and rounded["estimated"]
    before = interpret("1 cup chopped walnuts").requirements[0].choices[0]
    after = interpret("1 cup walnuts, chopped").requirements[0].choices[0]
    assert before.state != after.state and before.preparation == after.preparation


def test_catalog_identity_scopes_evidence_and_accounting(tmp_path):
    from tests.test_platform_p01 import register, save
    app = create_app(tmp_path / "platform.sqlite", "fixture-code")
    with TestClient(app) as client:
        alice, bob = register(client), register(client, "bob")
        def food(form):
            r = client.post("/api/catalog/foods", headers=alice,
                json={"operation_id": "food-" + form, "name": "Walnuts", "form": form})
            assert r.status_code == 201, r.text
            return r.json()["id"]
        fresh, dried = food("fresh"), food("dried")
        evidence = {"operation_id": "measure", "food": "Walnuts", "food_id": fresh, "convention": "metric",
            "context": "level", "source": "scale", "from_amount": amount(1, "cup"), "to_amount": amount(100, "g"),
            "certainty": "exact", "provenance": "measured"}
        assert client.post("/api/measurements/evidence", headers=alice, json=evidence).status_code == 200
        assert client.post("/api/measurements/evidence", headers=bob, json=evidence).status_code == 404
        c = choice(food="Walnuts", food_id=fresh)
        c.pop("id")
        d = {**c, "food_id": dried}
        doc = {"title": "Walnuts", "convention": "metric", "ingredients": [{"text": "Walnuts",
            "interpretation": {"requirements": [{"choices": [c, d]}]}}]}
        recipe = save(client, alice, "recipe", doc).json()
        choices = recipe["document"]["ingredients"][0]["interpretation"]["requirements"][0]["choices"]
        url = "/api/recipes/" + recipe["id"] + "/measurements"
        response = client.post(url, headers=alice, json={"units": {x["id"]: "g" for x in choices}, "context": "level"})
        assert response.status_code == 200
        results = next(iter(response.json()["lines"].values()))
        assert results[0]["text"] == "100 g" and results[1]["resolution"]["status"] == "unavailable"
        pref = {"operation_id": "pref", "food": "Walnuts", "food_id": fresh, "basis": "consumption", "unit": "g"}
        assert client.post("/api/measurements/accounting", headers=alice, json=pref).status_code == 200
        response = client.post(url, headers=alice, json={"accounting": True, "context": "level"})
        results = next(iter(response.json()["lines"].values()))
        assert results[0]["text"] == "100 g" and results[1]["text"] == "1 cup"
    app.state.engine.dispose()
