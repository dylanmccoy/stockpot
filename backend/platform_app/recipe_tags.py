"""The words that a household puts on its recipes, such as “Weeknight”.

A tag belongs to the household and to its recipes, not to a revision. It goes with the last recipe that has it. Two
people can tag one recipe at once, so tags are added by name and taken off by ID, one at a time and without a version.
Only what changes a tag on every recipe asks for the version of its name.

A name is written by hand and private. So a saved reply holds IDs, and `rebuild` adds the names there are by then. An
observation holds IDs too.
"""
from datetime import datetime, timezone
import json
import re
from typing import Annotated, TypedDict
import unicodedata

from fastapi import Depends, HTTPException
from pydantic import AfterValidator, Field

from platform_app import operations
from platform_app.contracts import StrictModel
from platform_app.database import one, read_transaction
from platform_app.observations import Observation, record
from platform_app.persistence import execute, new_version, uid
from platform_app.recipes import read_recipe
from platform_app.refusals import refuse
from platform_app.stale import stale_edit

LONGEST_NAME = 40
MOST_TAGS = 20

# Signs without a look of their own that Unicode does not count as format or control characters, besides variation selectors.
_BLANK = "\u034f\u115f\u1160\u17b4\u17b5\u180b\u180c\u180d\u180f\u3164\uffa0"
_JOINER, _AS_EMOJI = "\u200d", "\ufe0f"
_FLAG = re.compile("\U0001f3f4[\U000e0020-\U000e007e]+\U000e007f")  # Of a part of a country, spelled in unseen letters.


def clean(text):
    """A name as it is saved: without unseen signs, except those that hold an emoji together, and with single spaces."""
    text = unicodedata.normalize("NFC", text)
    flags = {at for flag in _FLAG.finditer(text) for at in range(*flag.span())}
    kept = [" " if sign.isspace() else sign for at, sign in enumerate(text)
            if at in flags or not _unseen(sign) or _holds_an_emoji(text, at)]
    return " ".join("".join(kept).split())


def _unseen(sign):
    return (sign in _BLANK or "\ufe00" <= sign <= "\ufe0f" or "\U000e0100" <= sign <= "\U000e01ef"
            or unicodedata.category(sign) in ("Cc", "Cf", "Cs") and not sign.isspace())


def _holds_an_emoji(text, at):
    before, after = text[at - 1:at], text[at + 1:at + 2]
    if text[at] == _AS_EMOJI:
        # A digit is only an emoji in a key cap.
        return _is_symbol(before) or after == "\u20e3"
    return text[at] == _JOINER and (_is_symbol(before) or before == _AS_EMOJI) and _is_symbol(after)


def _is_symbol(sign):
    """An emoji that is newer than this Python has no category yet."""
    return bool(sign) and unicodedata.category(sign) in ("So", "Sk", "Sm", "Cn", "Po")


def normalize(name):
    """What a cleaned name shares with every other way to write the same tag. Accents count."""
    folded = re.sub("[\u2018\u2019\u02bc]", "'", name).replace(_AS_EMOJI, "").casefold()
    return unicodedata.normalize("NFC", folded)


def _name(text):
    name = clean(text)
    if not name:
        raise ValueError("Type a tag first.")
    if len(name) > LONGEST_NAME:
        raise ValueError(f"A tag can have up to {LONGEST_NAME} characters. This one has {len(name)}.")
    return name


class _Write(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)


class TagRecipe(_Write):
    name: Annotated[str, AfterValidator(_name)]


class UntagRecipe(_Write):
    pass


class RenameTag(_Write):
    version: int = Field(ge=1)
    name: Annotated[str, AfterValidator(_name)]


class JoinTags(_Write):
    version: int = Field(ge=1)
    into_id: str = Field(min_length=1, max_length=128)
    into_version: int = Field(ge=1)


class DeleteTag(_Write):
    version: int = Field(ge=1)
    recipe_count: int = Field(ge=0, description="How many recipes the question said would lose it.")


# What the routes reply. These only document, as in measurement_evidence.py.
class RecipeTag(TypedDict):
    id: str
    name: str


class TagsOfRecipe(TypedDict):
    """Every tag that the recipe has now."""
    tags: list[RecipeTag]


class HouseholdTag(RecipeTag):
    """`recipe_count` includes archived recipes. `version` changes with the name."""
    version: int
    recipe_count: int


class HouseholdTags(TypedDict):
    tags: list[HouseholdTag]


# Reading


def _in_order(rows):
    """By name, with “Crème” beside “Creme”."""
    def plain(name):
        return "".join(sign for sign in unicodedata.normalize("NFD", name) if not unicodedata.combining(sign))
    return sorted(rows, key=lambda row: (plain(row["normalized"]), row["normalized"]))


def of_household(connection, household):
    rows = execute(connection, """SELECT t.id, t.name, t.normalized, t.version, COUNT(*) AS recipe_count FROM recipe_tags t
        JOIN tagged_recipes r ON r.tag_id = t.id WHERE t.household_id = :household GROUP BY t.id""", household=household).mappings()
    return [{name: row[name] for name in ("id", "name", "version", "recipe_count")} for row in _in_order(rows)]


def of_recipes(connection, household, recipe_id=None):
    """The tags of each recipe that has some, or of one recipe: `{recipe_id: [{id, name}]}`."""
    found = {}
    only = "" if recipe_id is None else "AND r.recipe_id = :recipe"
    # One row for each tag, because each row that Python takes lets other work go first.
    for row in _in_order(execute(connection, f"""SELECT t.id, t.name, t.normalized, json_group_array(r.recipe_id) AS recipes
            FROM recipe_tags t JOIN tagged_recipes r ON r.tag_id = t.id
            WHERE t.household_id = :household {only} GROUP BY t.id""",
            household=household, **({} if recipe_id is None else {"recipe": recipe_id})).mappings()):
        tag = {"id": row["id"], "name": row["name"]}
        for recipe in json.loads(row["recipes"]):
            found.setdefault(recipe, []).append(tag)
    return found


def of_recipe(connection, household, recipe_id):
    return of_recipes(connection, household, recipe_id).get(recipe_id, [])


# Changing the tags of one recipe


def _check_open(connection, actor, recipe_id):
    if read_recipe(connection, actor, recipe_id).get("archived"):
        raise refuse(409, "recipe_archived", "Unarchive the recipe before changing its tags")


def _tag(connection, actor, tag_id):
    tag = one(connection, """SELECT t.*, (SELECT COUNT(*) FROM tagged_recipes r WHERE r.tag_id = t.id) AS recipe_count
        FROM recipe_tags t WHERE t.id = :id AND t.household_id = :household""", id=tag_id, household=actor["household_id"])
    if not tag:
        raise refuse(404, "tag_gone", "This tag is gone.")
    return tag


def _named(connection, actor, name):
    return one(connection, "SELECT * FROM recipe_tags WHERE household_id = :household AND normalized = :normalized",
               household=actor["household_id"], normalized=normalize(name))


def _drop_unused(connection, actor):
    execute(connection, """DELETE FROM recipe_tags WHERE household_id = :household
        AND NOT EXISTS (SELECT 1 FROM tagged_recipes r WHERE r.tag_id = recipe_tags.id)""", household=actor["household_id"])


def copy(connection, recipe_id, variant_id):
    """Start a variant with the tags that the recipe has now. Both then change on their own."""
    execute(connection, "INSERT INTO tagged_recipes (recipe_id, tag_id) SELECT :variant, tag_id FROM tagged_recipes WHERE recipe_id = :id",
            variant=variant_id, id=recipe_id)


def remove(connection, actor, recipe_id):
    """Take every tag off a recipe that goes for good."""
    execute(connection, "DELETE FROM tagged_recipes WHERE recipe_id = :id", id=recipe_id)
    _drop_unused(connection, actor)


def _observe(connection, actor, operation_id, action, source, result):
    record(connection, operation_id, action, Observation(
        actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc), action=action,
        source=source, revision=None, result=result, choice="deliberate"))


def _on_recipe(engine, actor, recipe_id, action, payload, change, **target):
    """Run a change of the tags of one recipe and reply with all that it has."""
    def checked(connection):
        _check_open(connection, actor, recipe_id)
        change(connection)
        return {"recipe_id": recipe_id}
    return operations.run(
        engine, actor, payload.operation_id, action, operations.sent(payload, recipe_id=recipe_id, **target), checked, about=[recipe_id],
        rebuild=lambda connection, _: {"tags": of_recipe(connection, actor["household_id"], recipe_id)})


def add(engine, actor, recipe_id, payload):
    def change(connection):
        tag = _named(connection, actor, payload.name)
        there = execute(connection, "SELECT tag_id FROM tagged_recipes WHERE recipe_id = :id", id=recipe_id).scalars().all()
        if tag and tag["id"] in there:
            return
        if len(there) >= MOST_TAGS:
            raise refuse(409, "too_many_tags", f"A recipe can have up to {MOST_TAGS} tags. Take one off first.")
        tag_id = tag["id"] if tag else uid()
        if not tag:
            execute(connection, """INSERT INTO recipe_tags (id, household_id, name, normalized, version)
                VALUES (:id, :household, :name, :normalized, :version)""", id=tag_id, household=actor["household_id"],
                name=payload.name, normalized=normalize(payload.name), version=new_version())
        execute(connection, "INSERT INTO tagged_recipes (recipe_id, tag_id) VALUES (:recipe, :tag)", recipe=recipe_id, tag=tag_id)
        _observe(connection, actor, payload.operation_id, "recipe.tag_added", recipe_id, "tag:" + tag_id)
    return _on_recipe(engine, actor, recipe_id, "recipe.add_tag", payload, change)


def take_off(engine, actor, recipe_id, tag_id, payload):
    def change(connection):
        _tag(connection, actor, tag_id)
        if execute(connection, "DELETE FROM tagged_recipes WHERE recipe_id = :recipe AND tag_id = :tag",
                   recipe=recipe_id, tag=tag_id).rowcount:
            _drop_unused(connection, actor)
            _observe(connection, actor, payload.operation_id, "recipe.tag_taken_off", recipe_id, "tag:" + tag_id)
    return _on_recipe(engine, actor, recipe_id, "recipe.take_off_tag", payload, change, tag_id=tag_id)


# Changing a tag on every recipe


def _everywhere(engine, actor, tag_id, action, payload, change):
    """Run a change of one tag and reply with every tag of the household. The stored reply names nothing, so no removal erases it."""
    def stored(connection):
        change(connection)
        return {"tag_id": tag_id}
    return operations.run(engine, actor, payload.operation_id, action, operations.sent(payload, tag_id=tag_id), stored, about=[],
                          rebuild=lambda connection, _: {"tags": of_household(connection, actor["household_id"])})


def _changed(**current):
    return stale_edit("tag_changed", "This tag changed. Look at it again before you change it.", **current)


def rename(engine, actor, tag_id, payload):
    def change(connection):
        tag = _tag(connection, actor, tag_id)
        if payload.version != tag["version"]:
            raise _changed(version=tag["version"])
        if payload.name == tag["name"]:
            return
        other = _named(connection, actor, payload.name)
        if other and other["id"] != tag_id:
            raise refuse(409, "tag_name_taken", "Another tag has this name.", other={name: other[name] for name in ("id", "name", "version")})
        execute(connection, "UPDATE recipe_tags SET name = :name, normalized = :normalized, version = :version WHERE id = :id",
                name=payload.name, normalized=normalize(payload.name), version=new_version(), id=tag_id)
        _observe(connection, actor, payload.operation_id, "tag.renamed", tag_id, "renamed")
    return _everywhere(engine, actor, tag_id, "tag.rename", payload, change)


def join(engine, actor, tag_id, payload):
    """Make two tags one. The one it joins keeps its name."""
    if payload.into_id == tag_id:
        raise HTTPException(422, "A tag cannot join itself.")

    def change(connection):
        tag, into = _tag(connection, actor, tag_id), _tag(connection, actor, payload.into_id)
        if (payload.version, payload.into_version) != (tag["version"], into["version"]):
            raise _changed(version=tag["version"], into_version=into["version"])
        execute(connection, """INSERT INTO tagged_recipes (recipe_id, tag_id) SELECT recipe_id, :into FROM tagged_recipes
            WHERE tag_id = :id ON CONFLICT DO NOTHING""", into=into["id"], id=tag_id)
        _delete(connection, tag_id)
        _observe(connection, actor, payload.operation_id, "tag.joined", tag_id, "tag:" + into["id"])
    return _everywhere(engine, actor, tag_id, "tag.join", payload, change)


def delete(engine, actor, tag_id, payload):
    def change(connection):
        tag = _tag(connection, actor, tag_id)
        if (payload.version, payload.recipe_count) != (tag["version"], tag["recipe_count"]):
            raise _changed(version=tag["version"], recipe_count=tag["recipe_count"])
        _delete(connection, tag_id)
        _observe(connection, actor, payload.operation_id, "tag.deleted", tag_id, "deleted")
    return _everywhere(engine, actor, tag_id, "tag.delete", payload, change)


def _delete(connection, tag_id):
    execute(connection, "DELETE FROM tagged_recipes WHERE tag_id = :id", id=tag_id)
    execute(connection, "DELETE FROM recipe_tags WHERE id = :id", id=tag_id)


def install(app, authenticate, engine):
    @app.get("/api/tags", responses={200: {"model": HouseholdTags}})
    def list_tags(actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return {"tags": of_household(connection, actor["household_id"])}

    @app.post("/api/recipes/{recipe_id}/tags", responses={200: {"model": TagsOfRecipe}})
    def add_tag(recipe_id: str, payload: TagRecipe, actor=Depends(authenticate)):
        return add(engine, actor, recipe_id, payload)

    @app.delete("/api/recipes/{recipe_id}/tags/{tag_id}", responses={200: {"model": TagsOfRecipe}})
    def take_off_tag(recipe_id: str, tag_id: str, payload: UntagRecipe, actor=Depends(authenticate)):
        return take_off(engine, actor, recipe_id, tag_id, payload)

    @app.patch("/api/tags/{tag_id}", responses={200: {"model": HouseholdTags}})
    def rename_tag(tag_id: str, payload: RenameTag, actor=Depends(authenticate)):
        return rename(engine, actor, tag_id, payload)

    @app.post("/api/tags/{tag_id}/join", responses={200: {"model": HouseholdTags}})
    def join_tags(tag_id: str, payload: JoinTags, actor=Depends(authenticate)):
        return join(engine, actor, tag_id, payload)

    @app.delete("/api/tags/{tag_id}", responses={200: {"model": HouseholdTags}})
    def delete_tag(tag_id: str, payload: DeleteTag, actor=Depends(authenticate)):
        return delete(engine, actor, tag_id, payload)
