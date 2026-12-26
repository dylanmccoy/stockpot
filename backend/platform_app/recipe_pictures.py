"""The picture a recipe keeps: one uploaded photo or one chosen drawing.

It belongs to the recipe, not to a revision, and has its own version. With neither, no row is
stored and the app draws the dish itself.
"""
from datetime import datetime, timezone
import hashlib
import json
from typing import Annotated, Literal, TypedDict
import zlib

from fastapi import Depends, Header, HTTPException, Request
from pydantic import AfterValidator, Field
from starlette.concurrency import run_in_threadpool

from platform_app import operations
from platform_app.contracts import StrictModel
from platform_app.database import one, read_transaction
from platform_app.image_copy import ImageRefused, sanitize
from platform_app.image_http import image_response, image_type, receive_image
from platform_app.observations import Observation, record
from platform_app.persistence import encode, execute, new_version
from platform_app.recipes import read_recipe
from platform_app.refusals import refuse
from platform_app.source_blobs import keep_bytes, release_bytes, stored_bytes
from platform_app.stale import stale_edit

MAX_SIDE = 1600
MAX_INGREDIENTS = 6

# The words a drawing can use. Saved drawings keep them, so only add to these lists.
DishType = Literal[
    "soup", "stew", "curry", "stir_fry", "salad", "pasta", "noodles", "rice", "bowl", "plate", "roast", "casserole",
    "skewers", "sandwich", "burger", "taco", "wrap", "pizza", "dumplings", "eggs", "vegetables", "pie", "bread",
    "flatbread", "pancakes", "muffins", "cake", "cookies", "bars", "pudding", "ice_cream", "porridge", "dip", "sauce",
    "jar", "drink",
]
Color = Literal[
    "white", "cream", "yellow", "golden", "orange", "red", "pink", "purple", "green", "brown", "dark_brown", "black",
]
Ingredient = Literal[
    "beef", "pork", "chicken", "bacon", "sausage", "fish", "salmon", "shrimp", "shellfish", "tofu", "egg",
    "tomato", "onion", "scallion", "garlic", "carrot", "potato", "sweet_potato", "squash", "beet", "bell_pepper",
    "chili", "cucumber", "zucchini", "eggplant", "broccoli", "cauliflower", "cabbage", "leafy_greens", "asparagus",
    "celery", "radish", "mushroom", "corn", "peas", "green_beans", "beans", "chickpeas", "lentils", "avocado", "olives",
    "rice", "pasta", "noodles", "bread", "cheese", "cream", "butter",
    "apple", "banana", "orange", "lemon", "lime", "strawberry", "blueberry", "raspberry", "cherry", "peach", "pear",
    "pineapple", "mango", "grapes", "coconut", "raisins",
    "herbs", "seeds", "nuts", "chocolate", "syrup",
]


def _different(ingredients):
    if len(set(ingredients)) < len(ingredients):
        raise ValueError("Send each ingredient once.")
    return ingredients


class Drawing(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(ge=0)
    dish_type: DishType
    color: Color
    ingredients: Annotated[list[Ingredient], Field(max_length=MAX_INGREDIENTS), AfterValidator(_different)]


class Clear(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(ge=1)


# What the routes reply. These only document, as in measurement_evidence.py.
class DrawnDish(TypedDict):
    dish_type: DishType
    color: Color
    ingredients: list[Ingredient]


class RecipePhoto(TypedDict):
    media_type: str
    width: int
    height: int
    origin: str | None


class RecipePicture(TypedDict):
    kind: Literal["photo", "drawing"] | None
    version: int
    updated_at: str | None
    photo: RecipePhoto | None
    drawing: DrawnDish | None


def _view(row):
    """The picture as every route shows it. A recipe without one has version 0."""
    if not row:
        return {"kind": None, "version": 0, "updated_at": None, "photo": None, "drawing": None}
    photo = None if row["digest"] is None else {name: row[name] for name in ("media_type", "width", "height", "origin")}
    return {"kind": "photo" if photo else "drawing", "version": row["version"], "updated_at": row["updated_at"],
            "photo": photo, "drawing": None if photo else json.loads(row["drawing"])}


def _row(connection, recipe_id):
    return one(connection, "SELECT * FROM recipe_pictures WHERE recipe_id = :id", id=recipe_id)


def picture(connection, actor, recipe_id):
    read_recipe(connection, actor, recipe_id)
    return _view(_row(connection, recipe_id))


def pictures(connection, household, recipe_ids):
    """The picture of each recipe, for a list."""
    rows = {row["recipe_id"]: row for row in execute(
        connection, "SELECT * FROM recipe_pictures WHERE household_id = :household", household=household).mappings()}
    return {recipe_id: _view(rows.get(recipe_id)) for recipe_id in recipe_ids}


def summary(connection, recipe_id):
    """What a permanent removal takes along, or None. The version tells a later change apart."""
    row = _row(connection, recipe_id)
    return row and {"kind": _view(row)["kind"], "version": row["version"]}


def _photo(connection, actor, recipe_id):
    read_recipe(connection, actor, recipe_id)
    row = _row(connection, recipe_id)
    if not row or row["digest"] is None:
        raise HTTPException(404, "This recipe has no photo")
    return stored_bytes(connection, actor["household_id"], row["digest"]), row["media_type"]


def _check(connection, actor, recipe_id, version):
    """Refuse a change to a recipe that is gone or archived, or to a picture that has changed since."""
    if read_recipe(connection, actor, recipe_id).get("archived"):
        raise refuse(409, "recipe_archived", "Unarchive the recipe before changing its picture")
    current = _view(_row(connection, recipe_id))["version"]
    if version != current:
        raise stale_edit("picture_changed", "This picture changed. Reload it before you change it.", version=current)


def _save(connection, actor, recipe_id, *, digest=None, media_type=None, width=None, height=None, origin=None,
          drawing=None):
    """Make this the recipe's only picture. New bytes are already kept, so the old ones can go last."""
    before = _row(connection, recipe_id)
    execute(connection, """INSERT INTO recipe_pictures
        (recipe_id, household_id, version, digest, media_type, width, height, origin, drawing, actor_id, updated_at)
        VALUES (:recipe, :household, :version, :digest, :media, :width, :height, :origin, :drawing, :actor, :now)
        ON CONFLICT(recipe_id) DO UPDATE SET version = excluded.version, digest = excluded.digest,
            media_type = excluded.media_type, width = excluded.width, height = excluded.height,
            origin = excluded.origin, drawing = excluded.drawing, actor_id = excluded.actor_id,
            updated_at = excluded.updated_at""",
        recipe=recipe_id, household=actor["household_id"], version=new_version(), digest=digest, media=media_type,
        width=width, height=height, origin=origin, drawing=drawing, actor=actor["id"],
        now=datetime.now(timezone.utc).isoformat())
    _release(connection, before)


def _release(connection, row):
    if row and row["digest"] is not None:
        release_bytes(connection, row["household_id"], row["digest"])


def remove(connection, recipe_id):
    """Forget the picture, and its bytes with their last use."""
    row = _row(connection, recipe_id)
    execute(connection, "DELETE FROM recipe_pictures WHERE recipe_id = :id", id=recipe_id)
    _release(connection, row)


def copy(connection, actor, recipe_id, variant_id):
    """Start a variant with the recipe's current picture. Both then change on their own."""
    row = _row(connection, recipe_id)
    if row:
        _save(connection, actor, variant_id, **{name: row[name] for name in (
            "digest", "media_type", "width", "height", "origin", "drawing")})


def _observe(connection, actor, operation_id, action, recipe_id, result):
    record(connection, operation_id, action, Observation(
        actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc), action=action,
        source=recipe_id, revision=None, result=result, choice="deliberate"))


def save_photo(engine, actor, recipe_id, operation_id, version, raw, media_type):
    # The upload itself is the input. A decoder update may change the copy.
    action, sent = "recipe.save_photo", {"target": {"recipe_id": recipe_id}, "fields": {
        "version": version, "digest": hashlib.sha256(raw).hexdigest(), "media_type": media_type}}
    # Decoding is slow, so answer what needs none first, and hold no transaction during it.
    with read_transaction(engine) as connection:
        saved = operations.prior(connection, actor, operation_id, action, sent)
        if saved is not None:
            return saved
        _check(connection, actor, recipe_id, version)
    try:
        cleaned = sanitize(raw, media_type, MAX_SIDE)
    except ImageRefused as exc:
        raise HTTPException(exc.status, str(exc)) from exc
    compressed = zlib.compress(cleaned.data)

    def change(connection):
        _check(connection, actor, recipe_id, version)
        keep_bytes(connection, actor["household_id"], cleaned.digest, compressed, len(cleaned.data))
        _save(connection, actor, recipe_id, digest=cleaned.digest, media_type=cleaned.media_type,
              width=cleaned.width, height=cleaned.height)
        _observe(connection, actor, operation_id, "recipe.photo_saved", recipe_id, "photo")
        return _view(_row(connection, recipe_id))
    return operations.run(engine, actor, operation_id, action, sent, change, about=[recipe_id])


def choose_drawing(engine, actor, recipe_id, payload):
    def change(connection):
        _check(connection, actor, recipe_id, payload.version)
        _save(connection, actor, recipe_id,
              drawing=encode(payload.model_dump(include={"dish_type", "color", "ingredients"})))
        _observe(connection, actor, payload.operation_id, "recipe.drawing_chosen", recipe_id, "drawing")
        return _view(_row(connection, recipe_id))
    return operations.run(engine, actor, payload.operation_id, "recipe.choose_drawing",
                          operations.sent(payload, recipe_id=recipe_id), change, about=[recipe_id])


def clear(engine, actor, recipe_id, payload):
    def change(connection):
        _check(connection, actor, recipe_id, payload.version)
        remove(connection, recipe_id)
        _observe(connection, actor, payload.operation_id, "recipe.picture_cleared", recipe_id, "none")
        return _view(None)
    return operations.run(engine, actor, payload.operation_id, "recipe.clear_picture",
                          operations.sent(payload, recipe_id=recipe_id), change, about=[recipe_id])


def install(app, authenticate, engine):
    @app.get("/api/recipes/{recipe_id}/picture", responses={200: {"model": RecipePicture}})
    def read_picture(recipe_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return picture(connection, actor, recipe_id)

    @app.get("/api/recipes/{recipe_id}/picture/photo")
    def read_photo(recipe_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            data, media_type = _photo(connection, actor, recipe_id)
        return image_response(data, media_type, "photo")

    @app.put("/api/recipes/{recipe_id}/picture/photo", responses={200: {"model": RecipePicture}})
    async def upload_photo(recipe_id: str, request: Request,
                           x_operation_key: str = Header(min_length=1, max_length=128),
                           x_picture_version: int = Header(ge=0), actor=Depends(authenticate)):
        operations.client_key(x_operation_key)
        try:
            media_type, raw = image_type(request), await receive_image(request)
        except ImageRefused as exc:
            raise HTTPException(exc.status, str(exc)) from exc
        return await run_in_threadpool(save_photo, engine, actor, recipe_id, x_operation_key, x_picture_version, raw,
                                       media_type)

    @app.put("/api/recipes/{recipe_id}/picture/drawing", responses={200: {"model": RecipePicture}})
    def put_drawing(recipe_id: str, payload: Drawing, actor=Depends(authenticate)):
        return choose_drawing(engine, actor, recipe_id, payload)

    @app.delete("/api/recipes/{recipe_id}/picture", responses={200: {"model": RecipePicture}})
    def clear_picture(recipe_id: str, payload: Clear, actor=Depends(authenticate)):
        return clear(engine, actor, recipe_id, payload)
