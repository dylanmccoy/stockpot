"""Cross-feature acceptance for independently scaled dishes and shared stock."""
from math import isclose


def test_nested_defaults_scaled_dishes_and_shared_stock_agree(auth_client):
    c = auth_client

    def create(title, **fields):
        response = c.post("/api/recipes", json={"title": title, **fields})
        assert response.status_code == 201, response.text
        return response.json()

    sauce = create("Tomato sauce", yield_quantity=400, yield_unit="g", ingredients=[
        {"item": "Tomato", "quantity": 200, "unit": "g"},
        {"item": "Salt", "quantity": 2, "unit": "g", "scaling": {"mode": "fixed"},
         "alternatives": [{"item": "Sea salt", "quantity": 3, "unit": "g"}]},
    ])
    salt = sauce["ingredients"][1]
    saved = c.patch(f"/api/recipes/{sauce['id']}/ingredient-defaults", json={
        "updated_at": sauce["updated_at"],
        "selections": {str(salt["id"]): salt["alternatives"][0]["id"]},
    })
    assert saved.status_code == 200, saved.text
    pasta = create("Pasta", servings=2, ingredients=[
        {"item": "Butter", "quantity": 10, "unit": "g",
         "alternatives": [{"item": "Olive oil", "quantity": 15, "unit": "ml"}]},
    ], components=[{"recipe_id": sauce["id"], "recipe_created_at": sauce["created_at"],
                    "amount": 200, "unit": "g", "batch": "Sauce"}])
    oil = pasta["ingredients"][0]["alternatives"][0]["id"]
    credited = c.post("/api/prepared-stock/yield", json={
        "request_key": "acceptance-yield", "recipe_id": sauce["id"],
        "recipe_created_at": sauce["created_at"], "actual": 200,
        "used_now": 50, "retained": 150, "unit": "g",
    })
    assert credited.status_code == 201, credited.text
    dish = {"recipe_id": pasta["id"], "recipe_created_at": pasta["created_at"]}
    plan = {"dishes": [
        {**dish, "portions": 2},
        {**dish, "portions": 4, "selections": {str(pasta["ingredients"][0]["id"]): oil}},
    ]}
    response = c.post("/api/meals/requirements", json=plan)
    assert response.status_code == 200, response.text
    report = response.json()
    assert [row["used"] for row in report["components"]] == [150, 0]
    assert [row["make"] for row in report["components"]] == [50, 400]
    needs = {row["normalized_name"]: row["need"] for row in report["requirements"]}
    assert isclose(needs["tomato"], 225)
    assert isclose(needs["sea salt"], 6)
    assert needs["butter"] == 10 and needs["olive oil"] == 30
    grocery = c.post("/api/meals/grocery", json=plan)
    assert grocery.status_code == 201, grocery.text
    assert {r["normalized_name"]: r["quantity"] for r in grocery.json()["items"]} == needs
    session = c.post("/api/cooking-sessions", json=plan)
    assert session.status_code == 201, session.text
    snapshot = session.json()["snapshot"]
    assert [row["used"] for row in snapshot["components"]] == [150, 0]
    assert any(i["item"] == "Sea salt" for d in snapshot["dishes"] for i in d["ingredients"])
    # Planning and opening a session must leave prepared stock untouched.
    assert c.get("/api/prepared-stock").json()[0]["quantity"] == 150



def test_ready_by_schedule_rolls_over_midnight():
    from datetime import datetime, timezone

    from app.services.cooking_schedule import plan_schedule

    anchor = datetime(2026, 12, 17, 23, 35, tzinfo=timezone.utc)
    target = datetime(2026, 12, 18, 0, 15, tzinfo=timezone.utc)
    dishes = [{"title": "Soup", "steps": [{"id": 1, "text": "Simmer", "action": {
        "label": "Simmer", "active_minutes": 5, "passive_minutes": 15,
        "prerequisite_step_ids": [], "input_step_ids": [],
    }}]}]
    plan = plan_schedule(dishes, {
        "mode": "ready_by", "anchor": anchor.isoformat(), "target": target.isoformat(),
    })
    assert datetime.fromisoformat(plan["start"]) == datetime(2026, 12, 17, 23, 55, tzinfo=timezone.utc)
    assert datetime.fromisoformat(plan["finish"]) == target
    assert datetime.fromisoformat(plan["tasks"][0]["end"]).date() == target.date()
