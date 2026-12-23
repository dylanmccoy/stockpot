"""Authenticated catalog HTTP boundary."""
from fastapi import Depends, Query

from platform_app import catalog, food_merge_commit, food_merge_undo, food_redirects, food_split, merge_preview, preferences, stock
from platform_app.database import read_transaction
from platform_app.groceries import defaults
from platform_app.lists import capped
from platform_app.measurement_evidence import list_evidence
from platform_app.recipes import execute
import json


def install(app, authenticate, engine):
    @app.get("/api/catalog/search")
    def search(q: str = Query(min_length=1, max_length=300), actor=Depends(authenticate)):
        with read_transaction(engine) as c:
            found = catalog.search(c, actor["household_id"], q, catalog.SEARCH_LIMIT + 1)
        return capped("foods", found, catalog.SEARCH_LIMIT)

    @app.get("/api/catalog/categories")
    def categories(actor=Depends(authenticate)):
        with read_transaction(engine) as c:
            return {"categories": [dict(r) for r in execute(c, """SELECT * FROM food_categories
                WHERE household_id IS NULL OR household_id=:h ORDER BY name""",
                h=actor["household_id"]).mappings()]}

    @app.post("/api/catalog/categories", status_code=201)
    def category(payload: catalog.CategoryCreate, actor=Depends(authenticate)):
        return catalog.mutate(engine, actor, payload, "catalog.category.created",
                              lambda c: catalog.create_category(c, actor, payload))

    @app.post("/api/catalog/foods", status_code=201)
    def food(payload: catalog.FoodCreate, actor=Depends(authenticate)):
        return catalog.mutate(engine, actor, payload, "catalog.food.drafted",
                              lambda c: catalog.create_food(c, actor, payload))

    @app.get("/api/catalog/foods/{identity}")
    def food_detail(identity: str, actor=Depends(authenticate)):
        with read_transaction(engine) as c:
            food = catalog.detail(c, actor["household_id"], identity)
            foods = food_redirects.alike(food_redirects.saved(c, actor["household_id"]), identity)
            food["knowledge"] = dict(
                **stock.recent(c, actor["household_id"], food["id"]),
                evidence=[e for e in list_evidence(c, actor) if e.get("food_id") in foods and not e.get("unassigned")],
                accounting=[r for r in preferences.accounting_units(c, actor) if r["food_key"] == "id:" + food["id"]],
                purchase_defaults=[r for r in defaults(c, actor["household_id"]).values() if r["food_id"] == food["id"]])
            return food

    @app.post("/api/catalog/foods/{identity}/approve")
    def approve(identity: str, payload: catalog.Mutation, actor=Depends(authenticate)):
        return catalog.mutate(engine, actor, payload, "catalog.food.approved:" + identity,
                              lambda c: catalog.approve_food(c, actor, identity))

    @app.post("/api/catalog/foods/{identity}/aliases", status_code=201)
    def alias(identity: str, payload: catalog.AliasCreate, actor=Depends(authenticate)):
        return catalog.mutate(engine, actor, payload, "catalog.alias.approved:" + identity,
                              lambda c: catalog.create_alias(c, actor, identity, payload))

    @app.post("/api/catalog/foods/{identity}/relations", status_code=201)
    def relation(identity: str, payload: catalog.RelationCreate, actor=Depends(authenticate)):
        return catalog.mutate(engine, actor, payload, "catalog.relationship.approved:" + identity,
                              lambda c: catalog.create_relation(c, actor, identity, payload))

    @app.post("/api/foods/merges/preview")
    def preview_merge(payload: merge_preview.Preview, actor=Depends(authenticate)):
        with read_transaction(engine) as c:
            return merge_preview.preview(c, actor, payload)

    @app.post("/api/foods/merges", status_code=201)
    def merge(payload: food_merge_commit.Commit, actor=Depends(authenticate)):
        return catalog.mutate(engine, actor, payload, "catalog.food.merged",
                              lambda c: food_merge_commit.commit(c, actor, payload))

    @app.get("/api/foods/merges")
    def merges(food_id: str = Query(min_length=1, max_length=128), actor=Depends(authenticate)):
        with read_transaction(engine) as c:
            return food_merge_undo.listed(c, actor, food_id)

    @app.post("/api/foods/merges/{merge_id}/undo/preview")
    def preview_undo(merge_id: str, payload: food_merge_undo.Preview, actor=Depends(authenticate)):
        with read_transaction(engine) as c:
            return food_merge_undo.preview(c, actor, merge_id)

    @app.post("/api/foods/merges/{merge_id}/undo")
    def undo_merge(merge_id: str, payload: food_merge_undo.Undo, actor=Depends(authenticate)):
        return catalog.mutate(engine, actor, payload, "catalog.food.merge_undone",
                              lambda c: food_merge_undo.undo(c, actor, merge_id, payload), merge_id=merge_id)

    @app.post("/api/foods/merges/{merge_id}/split/preview")
    def preview_split(merge_id: str, payload: food_split.Preview, actor=Depends(authenticate)):
        with read_transaction(engine) as c:
            return food_split.preview(c, actor, merge_id, payload)

    @app.post("/api/foods/merges/{merge_id}/split")
    def split_merge(merge_id: str, payload: food_split.Commit, actor=Depends(authenticate)):
        return catalog.mutate(engine, actor, payload, "catalog.food.merge_split",
                              lambda c: food_split.split(c, actor, merge_id, payload), merge_id=merge_id)

    @app.get("/api/catalog/attention")
    def attention(actor=Depends(authenticate)):
        with read_transaction(engine) as c:
            rows = execute(c, """SELECT r.id,v.document FROM recipes r JOIN revisions v ON v.id=r.head_id
                WHERE r.household_id=:h AND r.archived=0 ORDER BY r.id""", h=actor["household_id"]).mappings()
            result = []
            for row in rows:
                doc = json.loads(row["document"])
                lines = []
                for line in doc.get("ingredients", []):
                    interpretation = line.get("interpretation") or {}
                    choices = [ch for req in interpretation.get("requirements", []) for ch in req["choices"]]
                    if (not choices or any(not ch.get("food_id") for ch in choices)
                            or interpretation.get("needs_review") or interpretation.get("unresolved") or line.get("unresolved")):
                        lines.append({"id": line["id"], "text": line["text"]})
                if lines:
                    result.append({"id": row["id"], "title": doc["title"], "lines": lines})
            return {"recipes": result}
