"""Recipe CRUD contract (spec.md §5.2, §7).

Everything goes through HTTP on `auth_client`. The two places that reach into
the engine directly are checking for rows the API deliberately cannot show —
orphaned ingredient children after a PUT or a DELETE.
"""

import inspect
import json
from datetime import datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.engine import Engine

from app.config import Settings
from app.database import Base, make_engine
from app.main import create_app
from app.models import RecipeIdentitySequence, RecipeStep
from app.routers import recipes as recipes_router


def _ingredient_row_count(engine: Engine, recipe_id: int | None = None) -> int:
    sql = "SELECT count(*) FROM recipe_ingredients"
    params: dict = {}
    if recipe_id is not None:
        sql += " WHERE recipe_id = :rid"
        params["rid"] = recipe_id
    with engine.connect() as conn:
        return conn.execute(text(sql), params).scalar_one()


def test_health(client: TestClient) -> None:
    assert client.get("/api/health").json() == {"status": "ok"}


def test_recipes_without_auth_returns_401(client: TestClient) -> None:
    """Recipe routes are gated by authentication."""
    assert client.get("/api/recipes").status_code == 401
    assert (
        client.post("/api/recipes", json={"title": "Test"}).status_code == 401
    )


def test_create_and_list_recipe(auth_client: TestClient) -> None:
    payload = {
        "title": "Pancakes",
        "notes": "Weekend breakfast.",
        "prep_time": 10,
        "cook_time": 15,
        "servings": 4,
        "cuisine": "American",
        "source_url": "grandma's index card",
        "tags": ["breakfast", "quick"],
        "steps": ["Mix.", "Fry."],
        "ingredients": ["1 1/2 cups flour", "3 large eggs", "salt to taste"],
    }
    created = auth_client.post("/api/recipes", json=payload)
    assert created.status_code == 201, created.text
    body = created.json()

    assert body["id"] > 0
    assert body["title"] == "Pancakes"
    assert body["notes"] == "Weekend breakfast."
    assert body["prep_time"] == 10
    assert body["cook_time"] == 15
    assert body["servings"] == 4
    assert body["cuisine"] == "American"
    assert body["source_url"] == "grandma's index card"
    assert body["tags"] == ["breakfast", "quick"]
    assert body["steps"] == ["Mix.", "Fry."]
    assert body["photo_path"] is None
    assert body["created_by"]["username"] == "tester"

    listed = auth_client.get("/api/recipes")
    assert listed.status_code == 200
    assert [r["title"] for r in listed.json()] == ["Pancakes"]


def test_list_orders_newest_first(auth_client: TestClient) -> None:
    """`created_at DESC, id DESC` — the id tiebreak matters because three
    same-request-fast creates can share a timestamp."""
    for title in ("first", "second", "third"):
        assert (
            auth_client.post("/api/recipes", json={"title": title}).status_code
            == 201
        )

    assert [r["title"] for r in auth_client.get("/api/recipes").json()] == [
        "third",
        "second",
        "first",
    ]


def test_string_ingredients_are_parsed_and_keep_raw_text(
    auth_client: TestClient,
) -> None:
    body = auth_client.post(
        "/api/recipes",
        json={
            "title": "Parsed",
            "ingredients": [
                "2 tbsp olive oil",
                "1 (14 oz) can tomatoes",
                "salt to taste",
            ],
        },
    ).json()
    oil, tomatoes, salt = body["ingredients"]

    assert [i["position"] for i in body["ingredients"]] == [0, 1, 2]

    assert oil["quantity"] == 2.0
    assert oil["unit"] == "tbsp"
    assert oil["item"] == "olive oil"
    assert oil["note"] is None
    assert oil["normalized_name"] == "olive oil"
    assert oil["raw_text"] == "2 tbsp olive oil"

    assert tomatoes["quantity"] == 1.0
    assert tomatoes["unit"] == "can"
    assert tomatoes["item"] == "tomatoes"
    assert tomatoes["note"] == "14 oz"
    assert tomatoes["normalized_name"] == "tomato"
    assert tomatoes["raw_text"] == "1 (14 oz) can tomatoes"

    # A to-taste line: no quantity, and the note records why.
    assert salt["quantity"] is None
    assert salt["note"] == "to taste"
    assert salt["item"] == "salt"


def test_object_ingredients_store_no_raw_text(auth_client: TestClient) -> None:
    body = auth_client.post(
        "/api/recipes",
        json={
            "title": "Structured",
            "ingredients": [
                {
                    "quantity": 500,
                    "unit": "g",
                    "item": "Plain Flour",
                    "note": "sifted",
                }
            ],
        },
    ).json()
    (flour,) = body["ingredients"]

    assert flour["position"] == 0
    assert flour["quantity"] == 500
    assert flour["unit"] == "g"
    assert flour["item"] == "Plain Flour"
    assert flour["note"] == "sifted"
    assert flour["normalized_name"] == "plain flour"
    assert flour["raw_text"] is None


def test_blank_string_ingredients_are_skipped(auth_client: TestClient) -> None:
    """Positions stay contiguous across the skipped elements."""
    body = auth_client.post(
        "/api/recipes",
        json={
            "title": "Sparse",
            "ingredients": ["", "  ", "2 eggs", "\t\n", "1 cup milk"],
        },
    ).json()

    assert [i["item"] for i in body["ingredients"]] == ["eggs", "milk"]
    assert [i["position"] for i in body["ingredients"]] == [0, 1]


def test_mixed_string_and_object_elements_share_one_position_sequence(
    auth_client: TestClient,
) -> None:
    body = auth_client.post(
        "/api/recipes",
        json={
            "title": "Mixed",
            "ingredients": [
                "2 tbsp olive oil",
                {"quantity": 3, "unit": "cloves", "item": "garlic"},
                "salt to taste",
            ],
        },
    ).json()

    assert [i["position"] for i in body["ingredients"]] == [0, 1, 2]
    assert [i["raw_text"] for i in body["ingredients"]] == [
        "2 tbsp olive oil",
        None,
        "salt to taste",
    ]


def test_author_unit_normalizes_identically_on_both_input_paths(
    auth_client: TestClient,
) -> None:
    """`{"unit": "Tbsp."}` and the pasted line `2 Tbsp. butter` persist the same
    author's unit — lower-cased, one trailing `.` stripped, never singularized.
    """
    body = auth_client.post(
        "/api/recipes",
        json={
            "title": "Butter",
            "ingredients": [
                {"quantity": 2, "unit": "Tbsp.", "item": "butter"},
                "2 Tbsp. butter",
                {"quantity": 1, "unit": "cups", "item": "milk"},
            ],
        },
    ).json()
    structured, pasted, plural = body["ingredients"]

    assert structured["unit"] == "tbsp"
    assert pasted["unit"] == "tbsp"
    assert structured["unit"] == pasted["unit"]
    # No singularization: the stored unit is display text.
    assert plural["unit"] == "cups"


def test_degenerate_object_unit_becomes_null(auth_client: TestClient) -> None:
    """`""` and `"."` carry no unit once normalized."""
    body = auth_client.post(
        "/api/recipes",
        json={
            "title": "Unitless",
            "ingredients": [
                {"quantity": 1, "unit": "", "item": "egg"},
                {"quantity": 1, "unit": ".", "item": "lemon"},
            ],
        },
    ).json()

    assert [i["unit"] for i in body["ingredients"]] == [None, None]


def test_object_ingredient_requires_a_non_empty_item(
    auth_client: TestClient,
) -> None:
    whitespace = auth_client.post(
        "/api/recipes",
        json={
            "title": "Blank item",
            "ingredients": [{"quantity": 1, "item": "   "}],
        },
    )
    assert whitespace.status_code == 422
    assert (
        whitespace.json()["detail"]
        == "ingredient object requires a non-empty item"
    )

    missing = auth_client.post(
        "/api/recipes",
        json={"title": "No item", "ingredients": [{"quantity": 1}]},
    )
    assert missing.status_code == 422


def test_unknown_ingredient_key_is_rejected_by_name(
    auth_client: TestClient,
) -> None:
    """`extra="forbid"` on `RecipeIngredientIn`: a mistyped key must not return
    201 with a silently to-taste row (spec.md §5.2)."""
    response = auth_client.post(
        "/api/recipes",
        json={"title": "Typo", "ingredients": [{"item": "flour", "qty": 500}]},
    )
    assert response.status_code == 422, response.text
    assert "qty" in response.text
    assert auth_client.get("/api/recipes").json() == []


def test_pasted_line_over_200_chars_is_truncated_before_parsing(
    auth_client: TestClient,
) -> None:
    """R-4: the single length guard. The recipe still creates, and every stored
    string field fits its column."""
    line = "2 cups " + ("x" * 400)
    response = auth_client.post(
        "/api/recipes", json={"title": "Long", "ingredients": [line]}
    )
    assert response.status_code == 201, response.text
    (row,) = response.json()["ingredients"]

    assert row["raw_text"] == line[:200]
    assert len(row["raw_text"]) == 200
    assert row["quantity"] == 2.0
    assert row["unit"] == "cups"
    assert len(row["item"]) <= 200
    assert row["note"] is None or len(row["note"]) <= 200
    assert len(row["normalized_name"]) <= 200


def test_object_item_over_200_chars_is_rejected_not_truncated(
    auth_client: TestClient,
) -> None:
    """Only pasted lines are truncated; object elements are Pydantic-bounded."""
    response = auth_client.post(
        "/api/recipes",
        json={"title": "Long item", "ingredients": [{"item": "x" * 201}]},
    )
    assert response.status_code == 422


def test_title_only_recipe_is_legal(auth_client: TestClient) -> None:
    """Zero-content recipes are legal, permanently — capture now, fill later."""
    response = auth_client.post("/api/recipes", json={"title": "Someday"})
    assert response.status_code == 201, response.text
    body = response.json()

    assert body["ingredients"] == []
    assert body["steps"] == []
    assert body["tags"] == []
    assert body["notes"] == ""


def test_get_update_delete_recipe(auth_client: TestClient) -> None:
    recipe_id = auth_client.post("/api/recipes", json={"title": "Soup"}).json()[
        "id"
    ]

    assert (
        auth_client.get(f"/api/recipes/{recipe_id}").json()["title"] == "Soup"
    )

    updated = auth_client.put(
        f"/api/recipes/{recipe_id}",
        json={
            "title": "Tomato Soup",
            "steps": ["boil"],
            "ingredients": ["3 cans tomatoes"],
        },
    )
    assert updated.status_code == 200
    assert updated.json()["title"] == "Tomato Soup"
    assert updated.json()["steps"] == ["boil"]

    assert auth_client.delete(f"/api/recipes/{recipe_id}").status_code == 204
    assert auth_client.get(f"/api/recipes/{recipe_id}").status_code == 404


def test_put_replaces_ingredients_without_leaving_orphans(
    auth_client: TestClient, test_engine: Engine
) -> None:
    recipe_id = auth_client.post(
        "/api/recipes",
        json={
            "title": "Stew",
            "ingredients": ["1 onion", "2 carrots", "3 cans tomatoes"],
        },
    ).json()["id"]
    assert _ingredient_row_count(test_engine) == 3

    replaced = auth_client.put(
        f"/api/recipes/{recipe_id}",
        json={"title": "Stew", "ingredients": ["1 potato"]},
    )
    assert replaced.status_code == 200
    assert [i["item"] for i in replaced.json()["ingredients"]] == ["potato"]
    assert [i["position"] for i in replaced.json()["ingredients"]] == [0]

    # No orphans: the whole table holds exactly the one surviving row.
    assert _ingredient_row_count(test_engine) == 1
    assert auth_client.get(f"/api/recipes/{recipe_id}").json()[
        "ingredients"
    ] == (replaced.json()["ingredients"])


def test_put_to_an_empty_ingredient_list_clears_the_children(
    auth_client: TestClient, test_engine: Engine
) -> None:
    recipe_id = auth_client.post(
        "/api/recipes", json={"title": "Stew", "ingredients": ["1 onion"]}
    ).json()["id"]

    cleared = auth_client.put(
        f"/api/recipes/{recipe_id}", json={"title": "Stew"}
    )
    assert cleared.status_code == 200
    assert cleared.json()["ingredients"] == []
    assert _ingredient_row_count(test_engine) == 0


def test_ingredient_ids_may_churn_on_put(auth_client: TestClient) -> None:
    """No API contract depends on ingredient ID stability; positions are the
    stable handle."""
    created = auth_client.post(
        "/api/recipes",
        json={"title": "Churn", "ingredients": ["1 onion", "2 carrots"]},
    ).json()

    recipe_id = created["id"]
    replaced = auth_client.put(
        f"/api/recipes/{recipe_id}",
        json={"title": "Churn", "ingredients": ["1 onion", "2 carrots"]},
    ).json()

    assert [i["item"] for i in replaced["ingredients"]] == ["onion", "carrots"]
    assert [i["position"] for i in replaced["ingredients"]] == [0, 1]


def test_delete_cascades_ingredients(
    auth_client: TestClient, test_engine: Engine
) -> None:
    recipe_id = auth_client.post(
        "/api/recipes",
        json={"title": "Doomed", "ingredients": ["1 onion", "2 carrots"]},
    ).json()["id"]
    assert _ingredient_row_count(test_engine, recipe_id) == 2

    assert auth_client.delete(f"/api/recipes/{recipe_id}").status_code == 204
    assert _ingredient_row_count(test_engine) == 0


def test_delete_missing_recipe_is_404(auth_client: TestClient) -> None:
    assert auth_client.delete("/api/recipes/9999").status_code == 404
    assert (
        auth_client.put(
            "/api/recipes/9999", json={"title": "Ghost"}
        ).status_code
        == 404
    )


def test_ingredient_positions_are_stable_across_reads(
    auth_client: TestClient,
) -> None:
    items = [
        "1 onion",
        "2 carrots",
        "3 cans tomatoes",
        "salt to taste",
        "1 bay leaf",
    ]
    recipe_id = auth_client.post(
        "/api/recipes", json={"title": "Stew", "ingredients": items}
    ).json()["id"]

    detail = auth_client.get(f"/api/recipes/{recipe_id}").json()["ingredients"]
    listed = auth_client.get("/api/recipes").json()[0]["ingredients"]

    assert [i["position"] for i in detail] == [0, 1, 2, 3, 4]
    assert detail == listed


def test_create_recipe_rejects_blank_title(auth_client: TestClient) -> None:
    assert (
        auth_client.post("/api/recipes", json={"title": ""}).status_code == 422
    )


def test_recipe_write_handlers_never_commit() -> None:
    """spec.md §6: routers never call `commit()` — `get_db` owns the single
    unit of work and its rollback is what makes a failed request leave nothing
    persisted. A handler that commits (or `refresh()`es, reopening a second
    `BEGIN IMMEDIATE`) breaks that guarantee. Lock the rule at the source so a
    regression fails here rather than silently in production."""
    for name in ("create_recipe", "update_recipe", "delete_recipe"):
        src = inspect.getsource(getattr(recipes_router, name))
        assert ".commit(" not in src, f"{name} must not call commit()"
        assert ".refresh(" not in src, f"{name} must not call refresh()"


def test_update_is_atomic_with_the_request_transaction(
    auth_client: TestClient,
) -> None:
    """A recipe update and any same-request failure resolve together: the client
    sees the write only after the request transaction commits, and the row
    round-trips through a fresh request unchanged."""
    recipe_id = auth_client.post(
        "/api/recipes", json={"title": "Draft"}
    ).json()["id"]

    updated = auth_client.put(
        f"/api/recipes/{recipe_id}",
        json={
            "title": "Final",
            "ingredients": ["1 tsp salt"],
            "steps": ["stir"],
        },
    )
    assert updated.status_code == 200

    # New request == new session == reads only committed state.
    roundtrip = auth_client.get(f"/api/recipes/{recipe_id}").json()
    assert roundtrip["title"] == "Final"
    assert roundtrip["steps"] == ["stir"]
    assert [i["item"] for i in roundtrip["ingredients"]] == ["salt"]


def _assert_explicit_utc(value: str) -> datetime:
    assert value.endswith("+00:00") or value.endswith("Z"), value
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    assert parsed.tzinfo is not None
    assert parsed.utcoffset() == timedelta(0)
    return parsed


def test_recipe_timestamps_carry_an_explicit_utc_offset(
    auth_client: TestClient,
) -> None:
    """`created_at` / `updated_at` round-trip through SQLite with their offset
    intact (spec.md §Mechanical defaults, §3.2 `UtcDateTime`)."""
    created = auth_client.post("/api/recipes", json={"title": "Timestamped"})
    assert created.status_code == 201, created.text
    body = created.json()

    _assert_explicit_utc(body["created_at"])
    _assert_explicit_utc(body["updated_at"])

    # Same value on a re-read through a fresh session.
    recipe_id = body["id"]
    reread = auth_client.get(f"/api/recipes/{recipe_id}").json()
    assert reread["created_at"] == body["created_at"]
    assert reread["updated_at"] == body["updated_at"]


def test_created_at_equals_updated_at_on_create_and_a_put_advances_it(
    auth_client: TestClient,
) -> None:
    created = auth_client.post("/api/recipes", json={"title": "Fresh"}).json()
    assert created["created_at"] == created["updated_at"]

    recipe_id = created["id"]
    updated = auth_client.put(
        f"/api/recipes/{recipe_id}", json={"title": "Revised"}
    ).json()

    assert updated["created_at"] == created["created_at"]
    assert _assert_explicit_utc(updated["updated_at"]) > _assert_explicit_utc(
        updated["created_at"]
    )


def test_put_that_only_changes_ingredients_still_advances_updated_at(
    auth_client: TestClient,
) -> None:
    """The `recipes` row itself stays clean here, so a bare `onupdate` would not
    fire."""
    created = auth_client.post(
        "/api/recipes", json={"title": "Same title", "ingredients": ["1 onion"]}
    ).json()

    recipe_id = created["id"]
    updated = auth_client.put(
        f"/api/recipes/{recipe_id}",
        json={"title": "Same title", "ingredients": ["2 onions"]},
    ).json()

    assert _assert_explicit_utc(updated["updated_at"]) > _assert_explicit_utc(
        created["updated_at"]
    )


def test_created_by_is_not_reassigned_on_update(
    auth_client: TestClient,
) -> None:
    created = auth_client.post(
        "/api/recipes", json={"title": "Attributed"}
    ).json()
    recipe_id = created["id"]
    updated = auth_client.put(
        f"/api/recipes/{recipe_id}", json={"title": "Still attributed"}
    ).json()

    assert updated["created_by"] == created["created_by"]
    assert updated["created_by"]["username"] == "tester"


def test_tags_and_steps_round_trip_as_sent(auth_client: TestClient) -> None:
    """Verify tags and steps are stored without dedupe or case-folding."""
    tags = ["Dinner", "dinner", "quick"]
    steps = ["Preheat.", "Bake.", "Preheat."]
    body = auth_client.post(
        "/api/recipes", json={"title": "Bake", "tags": tags, "steps": steps}
    ).json()

    assert body["tags"] == tags
    assert body["steps"] == steps
    recipe_id = body["id"]
    assert auth_client.get(f"/api/recipes/{recipe_id}").json()["tags"] == tags


# --------------------------------------------------------------------------- #
# Availability — GET /api/recipes/{id}/availability (spec.md §5.3, §7).
# --------------------------------------------------------------------------- #


def _availability_recipe(auth_client: TestClient) -> int:
    """A recipe with a canonical-unit line, a to-taste line, and a second
    quantified line whose stock is driven to zero — one recipe covering the
    `ok` / `to_taste` / `missing` branches under `multiplier=2`."""
    return auth_client.post(
        "/api/recipes",
        json={
            "title": "Availability fixture",
            "ingredients": [
                {"item": "Flour", "quantity": 1, "unit": "kg"},
                "salt to taste",
                {"item": "Sugar", "quantity": 200, "unit": "g"},
            ],
        },
    ).json()["id"]


def test_availability_scales_by_multiplier_and_reports_canonical_groups(
    auth_client: TestClient,
) -> None:
    recipe_id = _availability_recipe(auth_client)

    # Flour: 2000 g in stock — exactly covers 1 kg * 2.
    auth_client.post(
        "/api/inventory", json={"item": "Flour", "quantity": 2000, "unit": "g"}
    )
    # Sugar: added then driven to quantity_base = 0 (zero stock is absent, §7).
    sugar = auth_client.post(
        "/api/inventory", json={"item": "Sugar", "quantity": 500, "unit": "g"}
    ).json()
    sugar_id = sugar["id"]
    assert (
        auth_client.patch(
            f"/api/inventory/{sugar_id}", json={"quantity": 0, "unit": "g"}
        ).status_code
        == 200
    )

    report = auth_client.get(
        f"/api/recipes/{recipe_id}/availability?multiplier=2"
    )
    assert report.status_code == 200, report.text
    body = report.json()

    assert body["recipe_id"] == recipe_id
    assert body["multiplier"] == 2.0
    assert body["all_available"] is False  # Sugar is missing

    lines = {line["item"]: line for line in body["lines"]}

    flour = lines["Flour"]
    assert flour["status"] == "ok"
    assert flour["need"] == 2000.0  # 1 kg * 2, in the group's canonical unit
    assert flour["need_unit"] == "g"
    assert flour["group_unit"] == "g"
    assert flour["group_need"] == 2000.0
    assert flour["group_have"] == 2000.0
    assert flour["group_short"] == 0.0
    # Per-line shape has only `group_*` aggregates, never bare have/short.
    assert "have" not in flour
    assert "short" not in flour

    salt = lines["salt"]
    assert salt["status"] == "to_taste"  # survived `* 2` with no TypeError
    assert salt["need"] is None
    assert salt["group_need"] is None
    assert salt["group_have"] is None
    assert salt["group_short"] is None

    sugar_line = lines["Sugar"]
    assert sugar_line["status"] == "missing"  # quantity_base == 0 is absent
    assert sugar_line["need"] == 400.0  # 200 g * 2
    assert sugar_line["group_have"] == 0.0
    assert sugar_line["group_short"] == 400.0


def test_availability_of_a_title_only_recipe_is_empty_and_all_available(
    auth_client: TestClient,
) -> None:
    recipe_id = auth_client.post(
        "/api/recipes", json={"title": "Nothing yet"}
    ).json()["id"]

    body = auth_client.get(f"/api/recipes/{recipe_id}/availability").json()

    assert body["lines"] == []
    assert body["all_available"] is True
    assert body["multiplier"] == 1.0


def test_availability_of_a_missing_recipe_is_404(
    auth_client: TestClient,
) -> None:
    assert (
        auth_client.get("/api/recipes/999999/availability").status_code == 404
    )


# --------------------------------------------------------------------------- #
# Cook + per-recipe made-history — POST /api/recipes/{id}/cook,
# GET /api/recipes/{id}/cook-logs (spec.md §5.4, §4.5, §7).
#
# The locked R-7 oracle for this surface is `tests/test_cook_contract.py`; these
# cases add coverage through the primary `auth_client` fixture and guard the
# invariants this phase must not regress.
# --------------------------------------------------------------------------- #

_DEDUCTION_KEYS = {
    "item",
    "normalized_name",
    "requested",
    "requested_unit",
    "deducted",
    "deducted_unit",
    "inventory_unit",
    "before",
    "after",
    "applied",
    "reason",
}
_DEDUCTION_REASONS = {
    "ok",
    "clamped to 0",
    "to taste",
    "not in inventory",
    "have uncertain (incompatible unit)",
}


def _inventory_base(
    auth_client: TestClient, match_name: str, unit_bucket: str
) -> float:
    for row in auth_client.get("/api/inventory").json():
        if (
            row["match_name"] == match_name
            and row["unit_bucket"] == unit_bucket
        ):
            return row["quantity_base"]
    raise AssertionError(f"no {match_name!r}/{unit_bucket!r} inventory row")


def test_cook_writes_a_log_and_deducts_the_compatible_bucket(
    auth_client: TestClient,
) -> None:
    rid = auth_client.post(
        "/api/recipes",
        json={
            "title": "Sauce",
            "ingredients": [{"item": "Tomatoes", "quantity": 3, "unit": "can"}],
        },
    ).json()["id"]
    auth_client.post(
        "/api/inventory",
        json={"item": "Tomatoes", "quantity": 5, "unit": "can"},
    )

    resp = auth_client.post(f"/api/recipes/{rid}/cook", json={"multiplier": 1})
    assert resp.status_code == 201, resp.text
    body = resp.json()

    assert body["recipe_id"] == rid
    assert body["recipe_title"] == "Sauce"
    assert body["deducted"] is True
    assert body["cooked_by"]["username"] == "tester"
    assert body["cooked_at"].endswith("+00:00") or body["cooked_at"].endswith(
        "Z"
    )

    (entry,) = body["deductions"]
    assert set(entry) == _DEDUCTION_KEYS
    assert entry["reason"] == "ok"
    assert entry["applied"] is True
    assert (entry["before"], entry["deducted"], entry["after"]) == (
        5.0,
        3.0,
        2.0,
    )

    assert _inventory_base(auth_client, "tomato", "opaque:can") == 2.0


def test_cook_clamps_and_leaves_the_incompatible_bucket_untouched(
    auth_client: TestClient,
) -> None:
    rid = auth_client.post(
        "/api/recipes",
        json={
            "title": "Sauce",
            "ingredients": [{"item": "Tomatoes", "quantity": 3, "unit": "can"}],
        },
    ).json()["id"]
    auth_client.post(
        "/api/inventory",
        json={"item": "Tomatoes", "quantity": 2, "unit": "can"},
    )
    auth_client.post(
        "/api/inventory",
        json={"item": "Tomatoes", "quantity": 9, "unit": "jar"},
    )

    (entry,) = auth_client.post(f"/api/recipes/{rid}/cook", json={}).json()[
        "deductions"
    ]
    assert entry["reason"] == "clamped to 0"
    assert (entry["before"], entry["deducted"], entry["after"]) == (
        2.0,
        2.0,
        0.0,
    )

    assert _inventory_base(auth_client, "tomato", "opaque:can") == 0.0
    assert (
        _inventory_base(auth_client, "tomato", "opaque:jar") == 9.0
    )  # never spent


def test_cook_multiplier_scales_need_and_to_taste_line_never_hits_typeerror(
    auth_client: TestClient,
) -> None:
    """R-1 regression guard: a `salt to taste` line survives `* multiplier` and
    yields a vacuous, never-applied `"to taste"` deduction entry."""
    rid = auth_client.post(
        "/api/recipes",
        json={
            "title": "Sauce",
            "ingredients": [
                {"item": "Tomatoes", "quantity": 3, "unit": "can"},
                "salt to taste",
            ],
        },
    ).json()["id"]
    auth_client.post(
        "/api/inventory",
        json={"item": "Tomatoes", "quantity": 10, "unit": "can"},
    )

    resp = auth_client.post(f"/api/recipes/{rid}/cook", json={"multiplier": 2})
    assert resp.status_code == 201, resp.text
    tomato, salt = resp.json()["deductions"]

    assert (tomato["requested"], tomato["deducted"], tomato["after"]) == (
        6.0,
        6.0,
        4.0,
    )
    assert salt["item"] == "salt"
    assert salt["reason"] == "to taste"
    assert salt["applied"] is False
    for key in _DEDUCTION_KEYS - {"item", "applied", "reason"}:
        assert salt[key] is None, key

    assert _inventory_base(auth_client, "tomato", "opaque:can") == 4.0


def test_cook_deduct_false_logs_without_touching_stock(
    auth_client: TestClient,
) -> None:
    rid = auth_client.post(
        "/api/recipes",
        json={
            "title": "Sauce",
            "ingredients": [{"item": "Tomatoes", "quantity": 3, "unit": "can"}],
        },
    ).json()["id"]
    auth_client.post(
        "/api/inventory",
        json={"item": "Tomatoes", "quantity": 5, "unit": "can"},
    )

    body = auth_client.post(
        f"/api/recipes/{rid}/cook", json={"deduct": False}
    ).json()
    assert body["deducted"] is False
    assert body["deductions"] == []
    assert (
        _inventory_base(auth_client, "tomato", "opaque:can") == 5.0
    )  # untouched

    logs = auth_client.get(f"/api/recipes/{rid}/cook-logs").json()
    assert len(logs) == 1 and logs[0]["deducted"] is False


def test_cook_logs_are_newest_first_across_both_modes(
    auth_client: TestClient,
) -> None:
    rid = auth_client.post(
        "/api/recipes",
        json={
            "title": "Sauce",
            "ingredients": [{"item": "Tomatoes", "quantity": 1, "unit": "can"}],
        },
    ).json()["id"]
    auth_client.post(
        "/api/inventory",
        json={"item": "Tomatoes", "quantity": 10, "unit": "can"},
    )

    assert (
        auth_client.post(
            f"/api/recipes/{rid}/cook", json={"deduct": False}
        ).status_code
        == 201
    )
    assert (
        auth_client.post(
            f"/api/recipes/{rid}/cook", json={"multiplier": 2}
        ).status_code
        == 201
    )
    assert (
        auth_client.post(
            f"/api/recipes/{rid}/cook", json={"multiplier": 3}
        ).status_code
        == 201
    )

    rows = auth_client.get(f"/api/recipes/{rid}/cook-logs").json()
    assert [r["id"] for r in rows] == sorted(
        (r["id"] for r in rows), reverse=True
    )
    assert [r["multiplier"] for r in rows] == [3.0, 2.0, 1.0]
    for row in rows:
        for entry in row["deductions"]:
            assert set(entry) == _DEDUCTION_KEYS


def test_cook_and_cook_logs_on_a_missing_recipe_are_404(
    auth_client: TestClient,
) -> None:
    assert (
        auth_client.post("/api/recipes/999999/cook", json={}).status_code == 404
    )
    assert auth_client.get("/api/recipes/999999/cook-logs").status_code == 404


def test_cook_requires_auth(client: TestClient) -> None:
    assert client.post("/api/recipes/1/cook", json={}).status_code == 401
    assert client.get("/api/recipes/1/cook-logs").status_code == 401


def test_cook_rejects_a_non_positive_or_non_finite_multiplier(
    auth_client: TestClient,
) -> None:
    rid = auth_client.post("/api/recipes", json={"title": "Sauce"}).json()["id"]
    for bad in (0, -1, "Infinity", "NaN"):
        assert (
            auth_client.post(
                f"/api/recipes/{rid}/cook", json={"multiplier": bad}
            ).status_code
            == 422
        )


def test_every_stored_deduction_entry_validates_against_the_read_model(
    auth_client: TestClient,
) -> None:
    """All five `reason` branches over one recipe; every entry the API returns
    has all 11 keys and a `reason` in the allowed set."""
    rid = auth_client.post(
        "/api/recipes",
        json={
            "title": "Everything",
            "ingredients": [
                {
                    "item": "Tomatoes",
                    "quantity": 3,
                    "unit": "can",
                },  # not in inventory
                {
                    "item": "Beans",
                    "quantity": 2,
                    "unit": "can",
                },  # incompatible bucket
                {"item": "Flour", "quantity": 100, "unit": "g"},  # ok
                {"item": "Sugar", "quantity": 500, "unit": "g"},  # clamped to 0
                "pepper to taste",  # to taste
            ],
        },
    ).json()["id"]
    auth_client.post(
        "/api/inventory", json={"item": "Beans", "quantity": 2, "unit": "jar"}
    )
    auth_client.post(
        "/api/inventory", json={"item": "Flour", "quantity": 1000, "unit": "g"}
    )
    auth_client.post(
        "/api/inventory", json={"item": "Sugar", "quantity": 100, "unit": "g"}
    )

    entries = auth_client.post(f"/api/recipes/{rid}/cook", json={}).json()[
        "deductions"
    ]
    seen = set()
    for entry in entries:
        assert set(entry) == _DEDUCTION_KEYS
        assert entry["reason"] in _DEDUCTION_REASONS
        seen.add(entry["reason"])
    assert seen == _DEDUCTION_REASONS


@pytest.mark.parametrize(
    "mutate",
    [
        pytest.param(lambda e: e.__setitem__("surprise", 1), id="stray-key"),
        pytest.param(
            lambda e: e.__setitem__("reason", "made up"), id="unlisted-reason"
        ),
    ],
)
def test_a_drifted_stored_deduction_entry_is_a_500_on_read(
    test_settings, test_engine, mutate
) -> None:
    """N7: a stored entry with a stray key *or* an unlisted `reason` fails the
    `CookLogRead` validation on read — a loud 500, never a silent shape change.
    """
    app = create_app(test_settings, test_engine)
    with TestClient(app, raise_server_exceptions=False) as c:
        reg = c.post(
            "/api/auth/register",
            json={
                "username": "n7user",
                "password": "correct horse battery",
                "code": test_settings.registration_code,
            },
        )
        assert reg.status_code == 201, reg.text
        token = reg.json()["token"]
        c.headers["Authorization"] = f"Bearer {token}"

        rid = c.post(
            "/api/recipes",
            json={
                "title": "N7",
                "ingredients": [
                    {"item": "Tomatoes", "quantity": 3, "unit": "can"}
                ],
            },
        ).json()["id"]
        c.post(
            "/api/inventory",
            json={"item": "Tomatoes", "quantity": 5, "unit": "can"},
        )
        assert c.post(f"/api/recipes/{rid}/cook", json={}).status_code == 201
        assert (
            c.get(f"/api/recipes/{rid}/cook-logs").status_code == 200
        )  # clean first

        with test_engine.begin() as conn:
            row = conn.execute(
                text("SELECT id, deductions FROM cook_logs ORDER BY id LIMIT 1")
            ).one()
            raw = row.deductions
            entries = json.loads(raw) if isinstance(raw, str) else list(raw)
            mutate(entries[0])
            conn.execute(
                text("UPDATE cook_logs SET deductions = :d WHERE id = :i"),
                {"d": json.dumps(entries), "i": row.id},
            )

        assert c.get(f"/api/recipes/{rid}/cook-logs").status_code == 500


def test_put_retains_ingredient_and_step_ids(auth_client: TestClient) -> None:
    created = auth_client.post("/api/recipes", json={
        "title": "Chili",
        "ingredients": [{"item": "pepper"}, {"item": "pepper"}],
        "steps": ["Slice", "Cook"],
    }).json()
    recipe_id = created["id"]
    first, second = created["ingredients"]
    step_a, step_b = created["step_ids"]
    saved = auth_client.put(f"/api/recipes/{recipe_id}", json={
        "identity_mode": "explicit",
        "title": "Chili",
        "ingredients": [
            {"id": second["id"], "item": "pepper"},
            {"id": first["id"], "item": "pepper", "quantity": 2},
            {"item": "pepper"},
        ],
        "steps": [
            {"id": step_b, "text": "Cook slowly"},
            {"id": step_a, "text": "Slice"},
            {"text": "Serve"},
        ],
    })
    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert [r["id"] for r in body["ingredients"][:2]] == [second["id"], first["id"]]
    assert body["ingredients"][1]["quantity"] == 2
    assert body["ingredients"][2]["id"] not in {first["id"], second["id"]}
    assert body["steps"] == ["Cook slowly", "Slice", "Serve"]
    assert body["step_ids"][:2] == [step_b, step_a]

    again = auth_client.put(f"/api/recipes/{recipe_id}", json={
        "identity_mode": "explicit",
        "title": "Chili",
        "ingredients": [
            {"id": r["id"], "item": r["item"], "quantity": r["quantity"]}
            for r in body["ingredients"]
        ],
        "steps": [
            {"id": step_id, "text": text}
            for step_id, text in zip(body["step_ids"], body["steps"])
        ],
    })
    assert again.status_code == 200, again.text
    reloaded = auth_client.get(f"/api/recipes/{recipe_id}").json()
    assert [r["id"] for r in reloaded["ingredients"]] == [r["id"] for r in body["ingredients"]]
    assert reloaded["step_ids"] == body["step_ids"]


def test_invalid_ingredient_identity_preserves_prior_revision(auth_client: TestClient) -> None:
    created = auth_client.post("/api/recipes", json={
        "title": "Stew", "ingredients": ["1 onion"], "steps": ["Chop"]
    }).json()
    response = auth_client.put(f"/api/recipes/{created['id']}", json={
        "title": "Changed", "ingredients": [{"id": 999999, "item": "garlic"}],
        "steps": ["Mince"],
    })
    assert response.status_code == 422
    current = auth_client.get(f"/api/recipes/{created['id']}").json()
    assert current["title"] == "Stew"
    assert [r["item"] for r in current["ingredients"]] == ["onion"]
    assert current["steps"] == ["Chop"]


def test_pre_feature_database_recipe_edits_keep_legacy_content_and_ids(
    tmp_path,
) -> None:
    """Opening a database without recipe_steps adds identities without rewriting prose."""
    db_path = tmp_path / "before-identities.db"
    url = f"sqlite:///{db_path}"
    engine = make_engine(url)
    old_tables = [
        table for table in Base.metadata.sorted_tables
        if table.name not in {
            RecipeStep.__tablename__,
            RecipeIdentitySequence.__tablename__,
        }
    ]
    Base.metadata.create_all(engine, tables=old_tables)
    now = datetime.now().astimezone().isoformat()
    with engine.begin() as conn:
        recipes = [
            (101, "Old title", [], []),
            (102, "Old prose", ["Mix gently", "Bake until set"], []),
            (103, "Old duplicates", ["Season"], ["pepper", "pepper"]),
            (104, "Delete highest", [], ["bay leaf"]),
        ]
        for recipe_id, title, steps, _ in recipes:
            conn.execute(text("""
                INSERT INTO recipes (
                    id, title, notes, prep_time, cook_time, servings, cuisine,
                    source_url, photo_path, tags, steps, created_at, updated_at,
                    created_by_id
                ) VALUES (
                    :id, :title, '', NULL, NULL, NULL, NULL, NULL, NULL, '[]',
                    :steps, :created_at, :updated_at, NULL
                )
            """), {
                "id": recipe_id,
                "title": title,
                "steps": json.dumps(steps),
                "created_at": now,
                "updated_at": now,
            })
        for position in range(2):
            conn.execute(text("""
                INSERT INTO recipe_ingredients (
                    id, recipe_id, position, quantity, unit, item, note,
                    normalized_name, raw_text
                ) VALUES (:id, 103, :position, 1, NULL, 'pepper', NULL, 'pepper', NULL)
            """), {"id": 500 + position, "position": position})
        conn.execute(text("""
            INSERT INTO recipe_ingredients (
                id, recipe_id, position, quantity, unit, item, note,
                normalized_name, raw_text
            ) VALUES (800, 104, 0, 1, NULL, 'bay leaf', NULL, 'bay leaf', NULL)
        """))

    code = "legacy-db-registration-code"
    settings = Settings(
        database_url=url,
        allow_registration=True,
        registration_code=code,
    )
    try:
        with TestClient(create_app(settings, engine)) as client:
            registered = client.post("/api/auth/register", json={
                "username": "legacy-editor", "password": "correct horse battery",
                "code": code,
            })
            assert registered.status_code == 201, registered.text
            login = client.post("/api/auth/login", json={
                "username": "legacy-editor", "password": "correct horse battery",
            })
            assert login.status_code == 200, login.text
            client.headers["Authorization"] = f"Bearer {login.json()['token']}"

            # Deleting the highest legacy ID must seed the durable sequence
            # before SQLite can reuse that integer for a future occurrence.
            assert client.delete("/api/recipes/104").status_code == 204
            allocated = client.post("/api/recipes", json={
                "title": "After legacy delete",
                "ingredients": [{"item": "bay leaf", "quantity": 1}],
            })
            assert allocated.status_code == 201, allocated.text
            assert allocated.json()["ingredients"][0]["id"] > 800

            old_title = client.put("/api/recipes/101", json={
                "title": "Edited title",
            })
            assert old_title.status_code == 200, old_title.text
            title_body = old_title.json()
            assert title_body["title"] == "Edited title"
            assert title_body["steps"] == []
            assert title_body["ingredients"] == []

            prose = client.get("/api/recipes/102").json()
            persisted_step_ids = prose["step_ids"]
            assert prose["steps"] == ["Mix gently", "Bake until set"]
            assert client.get("/api/recipes/102").json()["step_ids"] == persisted_step_ids
            prose_saved = client.put("/api/recipes/102", json={
                "title": "Edited prose",
                "steps": [
                    {"id": step_id, "text": text_value}
                    for step_id, text_value in zip(
                        persisted_step_ids, prose["steps"]
                    )
                ],
            })
            assert prose_saved.status_code == 200, prose_saved.text
            assert prose_saved.json()["step_ids"] == persisted_step_ids
            assert prose_saved.json()["steps"] == prose["steps"]

            duplicates = client.get("/api/recipes/103").json()
            first, second = duplicates["ingredients"]
            assert first["item"] == second["item"] == "pepper"
            third = None
            for _ in range(2):
                third_input = (
                    {"item": "pepper", "quantity": 1}
                    if third is None
                    else {
                        "id": third["id"],
                        "item": "pepper",
                        "quantity": 1,
                    }
                )
                saved = client.put("/api/recipes/103", json={
                    "identity_mode": "explicit",
                    "title": "Old duplicates",
                    "ingredients": [
                        {"id": second["id"], "item": "pepper", "quantity": 1},
                        {"id": first["id"], "item": "pepper", "quantity": 2},
                        third_input,
                    ],
                    "steps": ["Season"],
                })
                assert saved.status_code == 200, saved.text
                body = saved.json()
                assert [row["id"] for row in body["ingredients"][:2]] == [
                    second["id"], first["id"]
                ]
                assert body["ingredients"][1]["quantity"] == 2
                assert body["ingredients"][2]["id"] not in {first["id"], second["id"]}
                if third is not None:
                    assert body["ingredients"][2]["id"] == third["id"]
                third = body["ingredients"][2]
                assert body["steps"] == ["Season"]
                first, second = body["ingredients"][:2]
                # Every response remains consumable by a legacy reader: prose
                # stays strings and ingredient objects retain their old fields.
                assert all(isinstance(step, str) for step in body["steps"])
                assert all({"id", "position", "item"} <= row.keys()
                           for row in body["ingredients"])
    finally:
        engine.dispose()


def test_invalid_step_identity_rolls_back_other_child_edits(
    auth_client: TestClient,
) -> None:
    created = auth_client.post("/api/recipes", json={
        "title": "Soup",
        "ingredients": [{"item": "onion", "quantity": 1}],
        "steps": ["Chop"],
    }).json()
    ingredient = created["ingredients"][0]
    response = auth_client.put(f"/api/recipes/{created['id']}", json={
        "identity_mode": "explicit",
        "title": "Changed",
        "ingredients": [{
            "id": ingredient["id"], "item": "onion", "quantity": 2,
        }],
        "steps": [{"id": 999999, "text": "Mince"}],
    })
    assert response.status_code == 422
    current = auth_client.get(f"/api/recipes/{created['id']}").json()
    assert current["title"] == "Soup"
    assert current["ingredients"][0]["quantity"] == 1
    assert current["steps"] == ["Chop"]
    assert current["step_ids"] == created["step_ids"]


def test_explicit_reinsert_gets_fresh_ids_and_stale_ids_do_not_alias(
    auth_client: TestClient,
) -> None:
    created = auth_client.post("/api/recipes", json={
        "title": "Pepper",
        "ingredients": [{"item": "pepper", "quantity": 1}],
        "steps": ["Cook"],
    }).json()
    old_ingredient_id = created["ingredients"][0]["id"]
    old_step_id = created["step_ids"][0]

    replaced = auth_client.put(f"/api/recipes/{created['id']}", json={
        "identity_mode": "explicit",
        "title": "Pepper",
        "ingredients": [{"item": "pepper", "quantity": 1}],
        "steps": ["Cook"],
    })
    assert replaced.status_code == 200, replaced.text
    current = replaced.json()
    new_ingredient_id = current["ingredients"][0]["id"]
    new_step_id = current["step_ids"][0]
    assert new_ingredient_id != old_ingredient_id
    assert new_step_id != old_step_id

    stale_ingredient = auth_client.put(f"/api/recipes/{created['id']}", json={
        "identity_mode": "explicit",
        "title": "Stale ingredient",
        "ingredients": [{
            "id": old_ingredient_id, "item": "garlic", "quantity": 1,
        }],
        "steps": [{"id": new_step_id, "text": "Cook"}],
    })
    assert stale_ingredient.status_code == 422
    stale_step = auth_client.put(f"/api/recipes/{created['id']}", json={
        "identity_mode": "explicit",
        "title": "Stale step",
        "ingredients": [{
            "id": new_ingredient_id, "item": "pepper", "quantity": 1,
        }],
        "steps": [{"id": old_step_id, "text": "Season"}],
    })
    assert stale_step.status_code == 422

    unchanged = auth_client.get(f"/api/recipes/{created['id']}").json()
    assert unchanged["title"] == "Pepper"
    assert unchanged["ingredients"][0]["id"] == new_ingredient_id
    assert unchanged["step_ids"] == [new_step_id]


def test_explicit_ids_are_reserved_before_legacy_value_matching(
    auth_client: TestClient,
) -> None:
    created = auth_client.post("/api/recipes", json={
        "title": "Duplicate garlic",
        "ingredients": [
            {"item": "garlic", "quantity": 1},
            {"item": "garlic", "quantity": 1},
        ],
        "steps": ["Mix", "Mix"],
    }).json()
    first, second = created["ingredients"]
    first_step, second_step = created["step_ids"]

    saved = auth_client.put(f"/api/recipes/{created['id']}", json={
        "title": "Duplicate garlic",
        # Legacy exact-value matching must leave the first ID for the later
        # explicit row; both ingredient and step values are duplicates.
        "ingredients": [
            {"item": "garlic", "quantity": 1},
            {"id": first["id"], "item": "garlic", "quantity": 2},
        ],
        "steps": [
            "Mix",
            {"id": first_step, "text": "Mix gently"},
        ],
    })
    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert [row["id"] for row in body["ingredients"]] == [
        second["id"], first["id"],
    ]
    assert body["ingredients"][1]["quantity"] == 2
    assert body["step_ids"] == [second_step, first_step]
    assert body["steps"] == ["Mix", "Mix gently"]


def test_divided_ingredient_uses_one_total_and_reports_remaining(auth_client: TestClient) -> None:
    response = auth_client.post("/api/recipes", json={
        "title": "Butter sauce",
        "ingredients": [{"item": "butter", "quantity": 100, "unit": "g"}],
        "steps": [
            {"text": "Melt butter", "action": {
                "label": "Melt", "ingredient_positions": [0],
                "allocations": [{"source": "ingredient", "source_position": 0,
                                 "mode": "amount", "amount": 70, "unit": "g"}],
            }},
            {"text": "Finish with remaining butter", "action": {
                "label": "Finish", "ingredient_positions": [0],
                "allocations": [{"source": "ingredient", "source_position": 0, "mode": "remainder"}],
            }},
        ],
    })
    assert response.status_code == 201, response.text
    recipe = response.json()
    assert recipe["allocation_issues"] == []
    assert [b["remaining"] for b in recipe["allocation_balances"]] == [30, 0]
    reopened = auth_client.get(f"/api/recipes/{recipe['id']}").json()
    assert reopened["allocation_balances"] == recipe["allocation_balances"]
    assert len(reopened["ingredients"]) == 1
    availability = auth_client.get(f"/api/recipes/{recipe['id']}/availability").json()
    assert len(availability["lines"]) == 1
    assert availability["lines"][0]["need"] == 100


@pytest.mark.parametrize(("allocations", "message"), [
    ([{"mode": "amount", "amount": 120, "unit": "g"}], "exceed"),
    ([{"mode": "proportion", "amount": 0.5}], "unassigned"),
    ([{"mode": "amount", "amount": 10, "unit": "ml"}], "incompatible"),
    ([{"mode": "remainder"}, {"mode": "remainder"}], "one remainder"),
])
def test_incomplete_allocations_are_reported_on_saved_drafts(
    auth_client: TestClient, allocations: list[dict], message: str,
) -> None:
    response = auth_client.post("/api/recipes", json={
        "title": "Butter", "ingredients": [{"item": "butter", "quantity": 100, "unit": "g"}],
        "steps": [{"text": "Use butter", "action": {
            "label": "Use", "ingredient_positions": [0],
            "allocations": [{"source": "ingredient", "source_position": 0, **allocation}],
        }} for allocation in allocations],
    })
    assert response.status_code == 201, response.text
    assert any(message in issue for issue in response.json()["allocation_issues"])


def test_reserved_water_is_internal_and_reopens(auth_client: TestClient) -> None:
    response = auth_client.post("/api/recipes", json={
        "title": "Carbonara", "ingredients": [{"item": "water", "quantity": 500, "unit": "ml"}],
        "steps": [
            {"text": "Reserve water", "action": {
                "label": "Reserve", "ingredient_positions": [0], "output_name": "Pasta water",
                "output_quantity": 150, "output_unit": "ml",
            }},
            {"text": "Emulsify", "action": {
                "label": "Emulsify", "input_step_positions": [0],
                "allocations": [{"source": "result", "source_position": 0, "mode": "remainder"}],
            }},
        ],
    })
    assert response.status_code == 201, response.text
    recipe = response.json()
    assert recipe["allocation_issues"] == []
    assert recipe["step_actions"][1]["allocations"][0]["source_id"] == recipe["step_ids"][0]
    reopened = auth_client.get(f"/api/recipes/{recipe['id']}").json()
    assert reopened["step_actions"] == recipe["step_actions"]
    assert len(reopened["ingredients"]) == 1
    assert auth_client.get(f"/api/recipes/{recipe['id']}/availability").json()["lines"][0]["need"] == 500
    groceries = auth_client.post("/api/grocery", json={"recipe_ids": [recipe["id"]]})
    assert groceries.status_code == 201, groceries.text
    items = groceries.json()["items"]
    assert len(items) == 1
    assert items[0]["quantity"] == 500
    assert items[0]["unit"] == "ml"


def test_allocations_convert_units_and_preserve_to_taste(auth_client: TestClient) -> None:
    response = auth_client.post("/api/recipes", json={
        "title": "Seasoned butter",
        "ingredients": [
            {"item": "butter", "quantity": 100, "unit": "g"},
            {"item": "salt"},
        ],
        "steps": [
            {"text": "Melt", "action": {
                "label": "Melt", "ingredient_positions": [0, 1],
                "allocations": [
                    {"source": "ingredient", "source_position": 0, "mode": "amount",
                     "amount": 0.07, "unit": "kg"},
                    {"source": "ingredient", "source_position": 1, "mode": "to_taste"},
                ],
            }},
            {"text": "Finish", "action": {
                "label": "Finish", "ingredient_positions": [0],
                "allocations": [{"source": "ingredient", "source_position": 0,
                                 "mode": "proportion", "amount": 0.3}],
            }},
        ],
    })
    assert response.status_code == 201, response.text
    recipe = response.json()
    assert recipe["allocation_issues"] == []
    assert [b["remaining"] for b in recipe["allocation_balances"]] == [30, 0]
    assert recipe["step_actions"][0]["allocations"][1]["mode"] == "to_taste"


def test_remainder_can_precede_an_independent_portion(auth_client: TestClient) -> None:
    response = auth_client.post("/api/recipes", json={
        "title": "Butter",
        "ingredients": [{"item": "butter", "quantity": 100, "unit": "g"}],
        "steps": [
            {"text": "Use remainder", "action": {
                "label": "Use", "ingredient_positions": [0],
                "allocations": [{"source": "ingredient", "source_position": 0, "mode": "remainder"}],
            }},
            {"text": "Use more", "action": {
                "label": "Use", "ingredient_positions": [0],
                "allocations": [{"source": "ingredient", "source_position": 0,
                                 "mode": "amount", "amount": 20, "unit": "g"}],
            }},
        ],
    })
    assert response.status_code == 201, response.text
    assert response.json()["allocation_issues"] == []
    assert [b["remaining"] for b in response.json()["allocation_balances"]] == [20, 0]
def test_incomplete_structure_and_stale_edit_are_preserved(auth_client: TestClient) -> None:
    created = auth_client.post("/api/recipes", json={
        "title": "Bread",
        "ingredients": [{"item": "flour"}],
        "steps": [{"text": "Mix flour", "action": {
            "label": "Mix", "ingredient_positions": [0],
        }}],
    }).json()
    assert created["structure_complete"] is True
    path = f"/api/recipes/{created['id']}"
    repaired = auth_client.put(path, json={
        "identity_mode": "explicit",
        "expected_updated_at": created["updated_at"],
        "title": "Bread",
        "steps": [{"id": created["step_ids"][0], "text": "Mix flour", "action": {
            "label": "Mix", "repair_needs": ["Replace ingredient: flour"],
        }}],
    })
    assert repaired.status_code == 200, repaired.text
    body = repaired.json()
    assert body["structure_complete"] is False
    assert auth_client.get(path).json()["step_actions"][0]["repair_needs"] == [
        "Replace ingredient: flour"
    ]
    stale = auth_client.put(path, json={
        "expected_updated_at": created["updated_at"], "title": "Stale edit",
    })
    assert stale.status_code == 409
    assert auth_client.get(path).json()["title"] == "Bread"
    fixed = auth_client.put(path, json={
        "expected_updated_at": body["updated_at"], "identity_mode": "explicit",
        "title": "Bread", "ingredients": [{"item": "water"}],
        "steps": [{"id": body["step_ids"][0], "text": "Mix flour", "action": {
            "label": "Mix", "ingredient_positions": [0],
        }}],
    })
    assert fixed.status_code == 200, fixed.text
    assert fixed.json()["structure_complete"] is True
