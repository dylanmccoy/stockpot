"""Recipe, revision history, link review and ingredient reading routes."""
import json
from typing import Annotated, Any, NotRequired, TypedDict

from fastapi import Depends, Query, Response
from pydantic import Field

from platform_app import automatic_foods, catalog, components, recipe_cards, recipe_list, recipe_pictures, recipe_summaries, recipe_tags, recipe_words, step_details
from platform_app import history as lifecycle
from platform_app.contracts import StrictModel
from platform_app.database import read_transaction
from platform_app.turns import read_every_recipe, read_in_pieces, read_in_turn
from platform_app.ingredient_backup import read_line
from platform_app.recipes import Replace, Save, execute, read_recipe, save_recipe


class IngredientPreview(StrictModel):
    text: str = Field(min_length=1, max_length=4000)
    # Also finds the foods, as a save of this new line would.
    match: bool = Field(default=False, strict=True)


# What reading one line replies. It only documents, as in measurement_evidence.py.
class ReadRequirement(TypedDict):
    id: str | None
    choices: list[dict[str, Any]]
    optional: bool
    divided: bool


class ReadLine(TypedDict):
    """`automatic` says that the app found a food, which only `match` asks for."""
    parser_version: str | None
    needs_review: bool
    source_text: str | None
    requirements: list[ReadRequirement]
    unresolved: list[str]
    automatic: NotRequired[bool]


# What one recipe replies. It only documents, as in measurement_evidence.py. The replies to a save lack the last five.
class ShownRecipe(TypedDict):
    id: str
    revision_id: str
    number: int
    document: dict[str, Any]
    archived: NotRequired[bool]
    source_revision_id: NotRequired[str]
    source_import_id: NotRequired[str]
    source_image_id: NotRequired[str]
    last_rating: int | None
    last_note: str | None
    scale: str
    step_details: list[step_details.StepDetails]
    tags: list[recipe_tags.RecipeTag]


# What any write of a recipe replies.
class RevisedRecipe(TypedDict):
    id: str
    revision_id: str
    number: int
    document: dict[str, Any]
    archived: NotRequired[bool]
    source_revision_id: NotRequired[str]
    source_import_id: NotRequired[str]
    source_image_id: NotRequired[str]


# What a save replies. An edit that changes nothing replies the same.
class SavedRecipe(RevisedRecipe):
    unmatched_food_count: int


# What the list replies. It only documents, as in measurement_evidence.py.
class ListedRecipe(TypedDict):
    id: str
    archived: bool
    source_revision_id: str | None
    revision_id: str
    number: int
    family_id: str
    title: str
    outputs: list[dict[str, Any]]
    family_title: str
    picture: recipe_pictures.RecipePicture
    tags: list[recipe_tags.RecipeTag]


class RecipeList(TypedDict):
    recipes: list[ListedRecipe]


def _written(begin):
    """The reply of a read of all recipes as JSON. FastAPI would go through every value first, which takes longer than the read."""
    def begun(connection):
        work = begin(connection)

        def steps():
            recipes = yield from work
            return Response(json.dumps({"recipes": recipes}, ensure_ascii=False, separators=(",", ":")), media_type="application/json")
        return steps()
    return begun


def install(app, authenticate, engine, kept):
    @app.post("/api/ingredients/interpret", responses={200: {"model": ReadLine}})
    def ingredient_preview(payload: IngredientPreview, actor=Depends(authenticate)):
        if payload.match:
            return automatic_foods.read_new(engine, actor, payload.text)
        return read_line(payload.text).model_copy(update={"source_text": payload.text}).model_dump()

    @app.get("/api/recipes", responses={200: {"model": RecipeList}})
    def list_recipes(include_archived: bool = False, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            rows = execute(connection, """WITH RECURSIVE family(id, root) AS (
                SELECT id, id FROM recipes WHERE household_id = :household AND source_revision_id IS NULL
                UNION ALL SELECT r.id, f.root FROM family f JOIN revisions v ON v.recipe_id = f.id
                JOIN recipes r ON r.source_revision_id = v.id WHERE r.household_id = :household
            ) SELECT r.id, r.archived, r.source_revision_id, v.id AS revision_id, v.number, f.root AS family_id,
                json_extract(v.document, '$.title') AS title, json_extract(v.document, '$.outputs') AS outputs
                FROM recipes r JOIN revisions v ON v.id = r.head_id JOIN family f ON f.id = r.id
                ORDER BY r.id""", household=actor["household_id"]).mappings().all()
            pictures = recipe_pictures.pictures(connection, actor["household_id"], [row["id"] for row in rows])
            tags = recipe_tags.of_recipes(connection, actor["household_id"])
        titles = {row["id"]: row["title"] for row in rows}
        return {"recipes": [{**row, "archived": bool(row["archived"]), "outputs": json.loads(row["outputs"] or "[]"),
                             "family_title": titles[row["family_id"]], "picture": pictures[row["id"]],
                             "tags": tags.get(row["id"], [])}
                            for row in rows if include_archived or not row["archived"]]}

    @app.get("/api/recipe-summaries", responses={200: {"model": recipe_summaries.SummaryList}})
    async def list_summaries(actor=Depends(authenticate)):
        return await read_every_recipe(engine, _written(lambda connection: recipe_list.begin(connection, actor, kept)))

    @app.get("/api/recipe-cards", responses={200: {"model": recipe_cards.CardList}})
    async def list_cards(actor=Depends(authenticate)):
        """What `/api/recipe-summaries` says of each recipe apart from its stock. It never waits for all of them to be judged."""
        return await read_in_pieces(engine, _written(lambda connection: recipe_cards.begin(connection, actor, kept)))

    @app.get("/api/recipe-foods", responses={200: {"model": catalog.RecipesWithFoods}})
    async def list_recipes_with_foods(food_id: Annotated[list[str], Query(min_length=1, max_length=catalog.PICK_LIMIT)],
                                      actor=Depends(authenticate)):
        """The recipes that use all of these foods."""
        return await read_in_turn(engine, lambda connection: catalog.recipes_with(connection, actor["household_id"], food_id))

    @app.get("/api/recipe-words", responses={200: {"model": recipe_words.RecipesWithWords}})
    async def list_recipes_with_words(q: Annotated[str, Query(min_length=1, max_length=recipe_words.LONGEST_SEARCH)],
                                      actor=Depends(authenticate)):
        """The recipes with every typed word in their title, ingredients or steps, and the lines that have it."""
        return await read_in_turn(engine, lambda connection: recipe_words.search(connection, actor["household_id"], q))

    @app.get("/api/recipe-summaries/{recipe_id}", responses={200: {"model": recipe_summaries.ScaledSummary}})
    async def get_summary(recipe_id: str, scale: Annotated[str, Query(max_length=20)] = "1",
                    plan: Annotated[bool, Query(description="Judge it with the saved choices of this cook.")] = False,
                    cook_session_id: Annotated[str | None, Query(
                        min_length=1, max_length=128, description="Judge it with the foods of a cook that is on.")] = None,
                    actor=Depends(authenticate)):
        return {**await read_in_turn(engine, lambda connection: recipe_summaries.read_one(
            connection, actor, recipe_id, scale, plan=plan, cook_session_id=cook_session_id)), "scale": scale}

    @app.get("/api/recipes/{recipe_id}", responses={200: {"model": ShownRecipe}})
    def get_recipe(recipe_id: str, scale: Annotated[str, Query(max_length=20)] = "1", actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            recipe = read_recipe(connection, actor, recipe_id)
            said = recipe_cards.last_said(connection, actor["household_id"], recipe_id)
            tags = recipe_tags.of_recipe(connection, actor["household_id"], recipe_id)
        return {**recipe, **said, "scale": scale, "step_details": step_details.read(recipe["document"], scale), "tags": tags}

    @app.post("/api/recipes", status_code=201, responses={201: {"model": SavedRecipe}})
    def create_recipe(payload: Save, actor=Depends(authenticate)):
        return save_recipe(engine, actor, payload)

    @app.put("/api/recipes/{recipe_id}", responses={200: {"model": SavedRecipe}})
    def edit_recipe(recipe_id: str, payload: Replace, actor=Depends(authenticate)):
        return save_recipe(engine, actor, payload, recipe_id)

    @app.get("/api/recipes/{recipe_id}/history", responses={200: {"model": lifecycle.RecipeHistory}})
    def recipe_history(recipe_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return lifecycle.history(connection, actor, recipe_id)

    @app.get("/api/recipes/{recipe_id}/compare", responses={200: {"model": lifecycle.RecipeChanges}})
    def compare_revisions(recipe_id: str, before: str, after: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            read_recipe(connection, actor, recipe_id)
            a = lifecycle.revision(connection, recipe_id, before)
            b = lifecycle.revision(connection, recipe_id, after)
            return {"changes": lifecycle.compare(a["document"], b["document"])}

    @app.get("/api/recipes/{recipe_id}/dependencies", responses={200: {"model": lifecycle.RecipeDependencies}})
    def recipe_dependencies(recipe_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return lifecycle.dependencies(connection, actor, recipe_id)

    @app.post("/api/recipes/{recipe_id}/archive")
    def archive_recipe(recipe_id: str, payload: lifecycle.Action, actor=Depends(authenticate)):
        return lifecycle.operation(engine, actor, recipe_id, "archive", payload)

    @app.post("/api/recipes/{recipe_id}/unarchive")
    def unarchive_recipe(recipe_id: str, payload: lifecycle.Action, actor=Depends(authenticate)):
        return lifecycle.operation(engine, actor, recipe_id, "unarchive", payload)

    @app.post("/api/recipes/{recipe_id}/restore", responses={200: {"model": RevisedRecipe}})
    def restore_revision(recipe_id: str, payload: lifecycle.Restore, actor=Depends(authenticate)):
        return lifecycle.operation(engine, actor, recipe_id, "restore", payload)

    @app.post("/api/recipes/{recipe_id}/variants", status_code=201)
    def fork_revision(recipe_id: str, payload: lifecycle.Fork, actor=Depends(authenticate)):
        return lifecycle.operation(engine, actor, recipe_id, "fork", payload)

    @app.post("/api/recipes/{recipe_id}/purge/preview", responses={200: {"model": lifecycle.RemovalPreview}})
    def preview_purge(recipe_id: str, payload: lifecycle.PurgePreview, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return lifecycle.purge_preview(connection, actor, recipe_id, payload)

    @app.post("/api/recipes/{recipe_id}/purge")
    def purge_recipe(recipe_id: str, payload: lifecycle.Purge, actor=Depends(authenticate)):
        return lifecycle.operation(engine, actor, recipe_id, "purge", payload)

    @app.post("/api/components/review", responses={200: {"model": components.ReviewedLinks}})
    def review_components(payload: components.Review, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return {"links": components.review(connection, actor["household_id"], payload.components)}
