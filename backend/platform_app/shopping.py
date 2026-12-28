"""The household's one shopping list. Anyone in the household can change any item on it.

Each item has its own version, so two people working on different items never meet. An item keeps the
food ID it was stored with. After a merge it is shown with the food in use, and undoing the merge gives
its own food back.

`requirement_ids` holds one object for each thing the item covers in its recipe's revision. `path` lists
the linked uses that lead there, and is empty for the recipe's own lines:

    {"path": [], "requirement_id": "r"}   one need of an ingredient
    {"path": [], "ingredient_id": "i"}    an ingredient line that nobody could read
    {"path": ["use"]}                     what a linked recipe makes

`shopping_recipes` adds more to them. `revision_id` is the revision at the end of a path, which the cook
may have chosen, and `output_id` is what it makes. An item without a food keeps the `words` it was named
by, or the `substitute` that the cook typed, and names the ingredient line beside its need if it is the whole line.
`estimated` says that the amount of the item is an estimate, as from what a cup typically weighs. Every entry of the item has it then.
`one` says what a cup or spoon of the line weighed when the item was added, in the unit of the item, if stock counts the food by weight.
A cut food, such as chopped onion, or one without a known weight has none.

A bought item is a record of the past. It cannot change until its purchase is undone, and no food merge asks
about it. `shopping_purchases` buys items and undoes that.
"""
from datetime import datetime, timezone
import json
from typing import Annotated, Literal, NotRequired, Self, TypedDict, get_args

from fastapi import Depends, HTTPException
from fastapi.responses import JSONResponse
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints, model_validator

from platform_app import food_redirects, groceries, line_remarks, operations, shopping_words, stocked_food
from platform_app.catalog import visible
from platform_app.catalog_values import key, same_but_for_number
from platform_app.database import one, read_transaction
from platform_app.food_matching import Foods
from platform_app.food_uses import EDITABLE, PINNED, Pick, Use
from platform_app.ingredient_backup import read_line
from platform_app.ingredient_models import needs_in
from platform_app.ingredient_parser import FURTHER
from platform_app.line_foods import asks_for
from platform_app.lists import capped
from platform_app.observations import Observation, record
from platform_app.persistence import encode, execute, uid
from platform_app.refusals import refuse
from platform_app.stale import stale_edit

# Why an item is on the list. Saved items keep these words, so only add to them.
Reason = Literal["typed", "recipe", "ran_out", "buy_soon", "usual", "buy_too"]
# `added_from` of an item with an estimated amount whose recipe is gone. The table allows it no `requirement_ids` then.
_ROUGHLY = "recipe_estimate"
BOUGHT_LIMIT = 100
# What to buy, apart from its name. Changing any of it by hand marks the item as edited.
HOW_MUCH = ("amount", "unit", "package_size", "packages")
WANTED = ("food_id", *HOW_MUCH)

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
Unit = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Operation(Model):
    operation_id: str = Field(min_length=1, max_length=128)


class Buy(Model):
    """What to buy. The amounts are checked by `_settled`."""
    food_id: str | None = Field(default=None, min_length=1, max_length=128)
    amount: str | None = Field(default=None, max_length=200)
    unit: Unit | None = None
    package_size: str | None = Field(default=None, max_length=200)
    packages: int | None = Field(default=None, ge=1, le=1000000)


class Item(Buy):
    """Without a `food_id` the app looks for one in the name. Null says that the cook wants none."""
    name: Name
    # A client can say which offer of `buy_soon` an item came from. The server gives the other reasons itself.
    added_from: Literal["typed", "buy_soon", "usual", "buy_too"] = "typed"

    @model_validator(mode="after")
    def offered_foods_are_known(self) -> Self:
        if self.added_from != "typed" and self.food_id is None:
            raise ValueError("An item from an offer needs its food")
        return self


class Add(Operation):
    items: list[Item] = Field(min_length=1, max_length=100)


class Versioned(Operation):
    version: int = Field(ge=1)


class Change(Versioned, Buy):
    """Only the fields that are sent change. A null clears one, but an item always has a name."""
    name: Name = ""


class Which(Model):
    id: str = Field(min_length=1, max_length=128)
    version: int = Field(ge=1)


def each_item_once(items):
    if len({item.id for item in items}) < len(items):
        raise ValueError("Send each item once")
    return items


class Tick(Operation):
    items: Annotated[list[Which], Field(min_length=1, max_length=500), AfterValidator(each_item_once)]


def _settled(wanted, shown=None):
    """What to buy as it is stored, or a refusal of values that do not fit together. The exact amounts `shown` can be sent back."""
    if wanted["packages"] is not None and wanted["package_size"] is None:
        raise HTTPException(422, "A package count requires a package size")
    if wanted["package_size"] is not None and not wanted["unit"]:
        raise HTTPException(422, "A package size requires a unit")
    return {**wanted, **{name: str(groceries.positive(wanted[name], shown and shown[name])) for name in ("amount", "package_size")
                         if wanted[name] is not None}}


def _food_in_use(c, household, redirects, food):
    """The food that a sent ID stands for now. Another household's food does not exist here."""
    if food is None:
        return None
    visible(c, "foods", food, household)
    return food_redirects.resolve(redirects, food)


def _show(c, household, rows):
    """Items as every route shows them, each with the food in use now."""
    redirects = food_redirects.saved(c, household)
    recipes = shopping_words.Recipes(c, household, rows, redirects)
    live = {row["food_id"]: food_redirects.resolve(redirects, row["food_id"]) for row in rows if row["food_id"]}
    foods = {row["id"]: {"id": row["id"], "name": row["name"], "category": {
        "id": row["category_id"], "name": row["category"]} if row["category_id"] else None} for row in execute(
        c, """SELECT f.id,f.name,f.category_id,k.name AS category FROM foods f LEFT JOIN food_categories k ON k.id=f.category_id
            WHERE f.id IN (SELECT value FROM json_each(:ids))""", ids=encode(sorted({*live.values()}))).mappings()}
    return [{
        "id": row["id"], "version": row["version"], "name": row["name"], "food": food,
        "amount": row["amount"], **place._asdict(), "state": stocked_food.beside_name(place.state, place.unit, food["name"] if food else ""),
        **{name: row[name] for name in ("package_size", "packages")},
        **{name: bool(row[name]) for name in ("amount_edited", "food_edited", "uncertain", "optional")},
        **({"estimated": True} if is_estimated(row) and row["received_amount"] in (None, row["amount"]) else {}),
        "recipe": {"id": row["recipe_id"], "revision_id": row["revision_id"], "title": recipes.title(row)} if row["recipe_id"] else None,
        "recipe_lines": recipes.lines(row),
        "added_from": reason_of(row),
        **{name: row[name] for name in ("added_by", "added_at", "ticked_by", "ticked_at", "received_purchase_id",
                                        "received_by", "received_at", "received_amount", "received_unit")}} for row in rows
        for food in (foods[live[row["food_id"]]] if row["food_id"] else None,)
        for place in (stocked_food.place(row["unit"], row["state"], row["basis"]),)]


def is_estimated(row):
    """Whether the amount to buy is an estimate of the app. One that someone changed by hand is none."""
    return bool(row["amount"] and not row["amount_edited"] and (
        row["added_from"] == _ROUGHLY or any(each.get("estimated") for each in json.loads(row["requirement_ids"] or "[]"))))


def reason_of(row) -> Reason:
    """Why an item is on the list."""
    return "recipe" if row["added_from"] == _ROUGHLY else row["added_from"]


def _rows(c, household, narrowed, **values):
    """Stored items with the names of people. `narrowed` is always a constant from this module."""
    return execute(c, """SELECT i.*, a.username AS added_by, t.username AS ticked_by, b.username AS received_by
        FROM shopping_items i JOIN users a ON a.id=i.added_by LEFT JOIN users t ON t.id=i.ticked_by LEFT JOIN users b ON b.id=i.received_by
        WHERE i.household_id=:h AND """ + narrowed, h=household, **values).mappings().all()


def read(c, actor):
    """Everything still to buy in the order it was added, and what was bought last."""
    household = actor["household_id"]
    # Items added together share a time, and the row number keeps the order they were sent in.
    still = _rows(c, household, "i.received_at IS NULL ORDER BY i.added_at,i.rowid")
    bought = _rows(c, household, "i.received_at IS NOT NULL ORDER BY i.received_at DESC,i.rowid DESC LIMIT :limit", limit=BOUGHT_LIMIT + 1)
    return {"items": _show(c, household, still), **capped("bought_items", _show(c, household, bought), BOUGHT_LIMIT)}


# What the routes reply. These only document, as in measurement_evidence.py.
class FoodCategory(TypedDict):
    id: str
    name: str


class ListedFood(TypedDict):
    id: str
    name: str
    category: FoodCategory | None


class ItemRecipe(TypedDict):
    id: str
    revision_id: str
    title: str


class ListedItem(TypedDict):
    id: str
    version: int
    name: str
    food: ListedFood | None
    amount: str | None
    unit: str | None
    state: str
    basis: str
    package_size: str | None
    packages: int | None
    amount_edited: bool
    food_edited: bool
    uncertain: Annotated[bool, Field(description="Nobody knows whether there is enough, or how much is needed.")]
    optional: Annotated[bool, Field(description="The recipe can do without it, or it is only running low.")]
    estimated: NotRequired[Annotated[Literal[True], Field(
        description="The amount is an estimate, as from what a cup typically weighs. An item with a sure amount lacks this.")]]
    recipe: Annotated[ItemRecipe | None, Field(description="Null for a removed recipe too. `added_from` then still says `recipe`.")]
    recipe_lines: NotRequired[Annotated[list[shopping_words.RecipeLine], Field(
        description="What its recipe says, in the revision it was added with. A reply saved before U27 lacks it.")]]
    added_from: Reason
    added_by: str
    added_at: str
    ticked_by: str | None
    ticked_at: str | None
    received_purchase_id: str | None
    received_by: str | None
    received_at: str | None
    received_amount: str | None
    received_unit: str | None


class ShoppingList(TypedDict):
    items: list[ListedItem]
    bought_items: list[ListedItem]
    bought_items_truncated: bool


class ListedItems(TypedDict):
    items: list[ListedItem]


class RemovedItem(TypedDict):
    id: str
    deleted: Literal[True]


def listed(c, actor, redirects):
    """A check whether a food is still to be bought."""
    of_food = _by_food(c, actor["household_id"], redirects, _to_buy_still(c, actor["household_id"]))
    return lambda food_id: bool(of_food(food_id))


def items(c, actor, identities):
    """These items as shown, in the order they were added."""
    household = actor["household_id"]
    return _show(c, household, _rows(c, household, "i.id IN (SELECT value FROM json_each(:ids)) ORDER BY i.rowid", ids=encode(identities)))


def add(c, actor, wanted, operation_id, *, added_from: Reason = "typed"):
    """Put items on the list, in this order, and return them as shown.

    An item can have an `added_from` of its own, and in `found` what the app read in its name.
    """
    if not {added_from, *(each.get("added_from", added_from) for each in wanted)} <= {*get_args(Reason)}:
        raise HTTPException(422, "Unknown reason for adding an item")
    household, now, added = actor["household_id"], datetime.now(timezone.utc).isoformat(), []
    redirects = food_redirects.saved(c, household)
    for each in wanted:
        sent = _settled({name: each[name] for name in ("name", *WANTED)})
        sent["food_id"] = _food_in_use(c, household, redirects, sent["food_id"])
        added.append(_insert(c, actor, sent, operation_id, each.get("added_from", added_from), now, found=each.get("found")))
    return items(c, actor, added)


def add_ran_out(c, actor, foods, operation_id):
    """Put foods that ran out on the list, given as IDs in use and names. Returns the new item of each, or None if it was listed."""
    household, now = actor["household_id"], datetime.now(timezone.utc).isoformat()
    of_food = _by_food(c, household, food_redirects.saved(c, household), _to_buy_still(c, household))
    return [None if of_food(food) else _insert(
        c, actor, {**dict.fromkeys(WANTED), "food_id": food, "name": name}, operation_id, "ran_out", now) for food, name in foods]


def _to_buy_still(c, household):
    return execute(c, "SELECT name,food_id FROM shopping_items WHERE household_id=:h AND received_at IS NULL", h=household).mappings().all()


def _by_food(c, household, redirects, rows):
    """A function that gives the items among these rows that mean a food, by any ID of it.

    One that nobody matched to a food can still say the same by its name, apart from number. That is a name of the
    food or of one that was merged into it.
    """
    matched, unmatched, names = {}, [(key(row["name"]), row) for row in rows if not row["food_id"]], {}
    for row in rows:
        if row["food_id"]:
            matched.setdefault(food_redirects.resolve(redirects, row["food_id"]), []).append(row)
    if unmatched:
        for food in execute(c, "SELECT id,name FROM foods WHERE household_id IS NULL OR household_id=:h", h=household).mappings():
            names.setdefault(food_redirects.resolve(redirects, food["id"]), set()).add(key(food["name"]))

    def of_food(food):
        food = food_redirects.resolve(redirects, food)
        return matched.get(food, []) + [row for typed, row in unmatched if any(
            same_but_for_number(name, typed) for name in names.get(food, ()))]
    return of_food


def _insert(c, actor, stored, operation_id, added_from, now, found=None):
    """One new item with these columns, what the app found for it, and an empty value in the others."""
    identity = uid()
    kept = {**dict.fromkeys((*WANTED, "recipe_id", "revision_id", "requirement_ids")), "state": "", "basis": "",
            "uncertain": 0, "optional": 0, **stored}
    execute(c, """INSERT INTO shopping_items(id,household_id,version,added_by,added_at,added_from,name,food_id,amount,unit,state,basis,
            package_size,packages,uncertain,optional,recipe_id,revision_id,requirement_ids) VALUES (:id,:h,1,:actor,:now,:added_from,:name,
            :food_id,:amount,:unit,:state,:basis,:package_size,:packages,:uncertain,:optional,:recipe_id,:revision_id,:requirement_ids)""",
        id=identity, h=actor["household_id"], actor=actor["id"], now=now, added_from=added_from, **{**kept, **(found or {})})
    _observe(c, actor, operation_id, "added", identity, {**kept, "added_from": added_from}, found=found)
    return identity


def _observe(c, actor, operation_id, what, identity, item, changed=None, *, found=None,
             choice: Literal["passive", "deliberate"] = "deliberate"):
    """One event for each item, without its name. An observation outlives a recipe, so it holds none of its words.

    `found` is what the app read in a typed name. It stands apart, so that nobody takes it for the cook's choice.
    """
    action = "shopping.item_" + what
    kept = {**{name: item[name] for name in WANTED}, "added_from": reason_of(item)}
    record(c, operation_id, f"{action}.{identity}", Observation(
        actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc), action=action, source=identity,
        revision=None, result=encode(kept), context={
            **({"changed": encode(changed)} if changed else {}), **({"found": encode(found)} if found else {})} or None, choice=choice))


def _open(c, actor, identity, version):
    """One stored item that can still change, or a refusal."""
    row = one(c, "SELECT * FROM shopping_items WHERE id=:id AND household_id=:h", id=identity, h=actor["household_id"])
    if not row:
        raise HTTPException(404, "Shopping item not found")
    if row["version"] != version:
        raise stale_edit("shopping_item_changed", "This item changed. Reload the list before you change it.", version=row["version"])
    if row["received_at"] is not None:
        raise refuse(409, "already_bought", "This item was bought. Undo the purchase before you change it.")
    return row


def as_read(c, actor, versions, before="put them in stock"):
    """The stored items with these IDs in the order of the list, or one refusal for them all. `versions` has what was read of each."""
    found = execute(c, """SELECT * FROM shopping_items WHERE household_id=:h AND id IN (SELECT value FROM json_each(:ids))
        ORDER BY added_at,rowid""", h=actor["household_id"], ids=encode(list(versions))).mappings().all()
    if len(found) < len(versions):
        raise HTTPException(404, "Shopping item not found")
    if old := _versions([row for row in found if row["version"] != versions[row["id"]]]):
        raise stale_edit("shopping_item_changed", f"Some items changed. Reload the list before you {before}.", items=old)
    if gone := _versions([row for row in found if row["received_at"] is not None]):
        raise refuse(409, "already_bought", "Some of these items were already bought. Reload the list.", items=gone)
    return found


def _versions(rows):
    return [{"id": row["id"], "version": row["version"]} for row in rows]


def recipes_of(items):
    """The recipes these items name, whose removal must erase the saved reply."""
    return list(dict.fromkeys(item["recipe"]["id"] for item in items if item["recipe"]))


def add_sent(engine, actor, payload):
    data = operations.sent(payload)
    with read_transaction(engine) as c:
        if (saved := operations.prior(c, actor, payload.operation_id, "shopping.add", data)) is not None:
            return saved
    # Reading takes a while, so it is done before the write holds the lock that every other save waits for.
    readings = {item.name: read_line(item.name).model_dump() for item in payload.items if "food_id" not in item.model_fields_set}

    def change(c):
        find = _finder(c, actor["household_id"]) if readings else None
        items = [{**item.model_dump(), "found": find(readings[item.name], item.model_fields_set)
                  if find and "food_id" not in item.model_fields_set else None} for item in payload.items]
        return {"items": add(c, actor, items, payload.operation_id)}

    return operations.run(engine, actor, payload.operation_id, "shopping.add", data, change,
                          about=lambda reply: recipes_of(reply["items"]))


def _finder(c, household):
    """A function that says what a typed name proves: one food in use, and how much of it unless the client said so."""
    foods = Foods(c, household, drafts=False)
    remarks = line_remarks.Remarks(foods)

    def find(reading, sent):
        needs = needs_in(reading)
        if [len(need["choices"]) for need in needs] != [1]:
            return None
        [choice], asked = needs[0]["choices"], foods.on_line(asks_for(reading, 0, 0))
        amount = choice["amount"]
        number = (amount["value"], amount["unit"]) if amount["value"] else None
        if len(asked) != 1 or remarks.read(reading.get("unresolved") or [], asked, number) != line_remarks.NOTHING:
            return None
        if amount.get("sum") and FURTHER.search(reading["source_text"]):  # "100 g butter, plus 200 g butter" may ask for two packs.
            return None
        how_much = {} if sent.intersection(HOW_MUCH) else _how_much(choice)
        return {"food_id": next(iter(asked)), **how_much}

    return find


def _how_much(choice) -> dict:
    """The amount to buy that a line names. One that the app would have to pick or work out is left to the cook."""
    amount, package = choice["amount"], choice.get("package")
    nothing = dict.fromkeys(HOW_MUCH)
    if choice.get("per_item") or any(each and (each.get("approximate") or not each.get("value")) for each in (amount, package)):
        return nothing
    if not package:
        found = {**nothing, "amount": amount["value"], "unit": amount["unit"] or "unit"}
    elif amount["value"].isdecimal() and package.get("unit"):
        found = {**nothing, "package_size": package["value"], "unit": package["unit"], "packages": int(amount["value"])}
    else:
        return nothing
    try:  # What nobody could send is not stored either.
        Buy.model_validate(found)
        return _settled(found)
    except (ValueError, HTTPException):
        return nothing


def _write(engine, actor, identity, payload, action, change):
    """Change one item that is still open and as the client read it."""
    def checked(c):
        return change(c, _open(c, actor, identity, payload.version))

    return operations.run(engine, actor, payload.operation_id, "shopping." + action, operations.sent(payload, item_id=identity),
                          checked, about=lambda reply: recipes_of([reply]) if "recipe" in reply else [])


def update(engine, actor, identity, payload):
    def change(c, row):
        household, sent = actor["household_id"], payload.model_dump(exclude_unset=True, include={"name", *WANTED})
        if "food_id" in sent:
            redirects = food_redirects.saved(c, household)
            food = _food_in_use(c, household, redirects, sent["food_id"])
            # The client sends the food it was shown. When that is still this item's food, the item keeps its own ID.
            sent["food_id"] = row["food_id"] if food and food == _food_in_use(c, household, redirects, row["food_id"]) else food
        stored = _settled({name: sent.get(name, row[name]) for name in ("name", *WANTED)}, shown=row)
        changed = [name for name in ("name", *WANTED) if stored[name] != row[name]]
        if changed:
            # What was said of the state and package belongs to the food that was there.
            kept = {name: "" if "food_id" in changed else row[name] for name in ("state", "basis")}
            by_hand = changed != ["name"]
            execute(c, """UPDATE shopping_items SET name=:name,food_id=:food_id,amount=:amount,unit=:unit,package_size=:package_size,
                    packages=:packages,state=:state,basis=:basis,amount_edited=:amount_edited,food_edited=:food_edited,uncertain=:uncertain,
                    version=version+1 WHERE id=:id""",
                id=identity, **stored, **kept, amount_edited=int(row["amount_edited"] or by_hand),
                # Whoever says what to buy has settled what the app was unsure of.
                uncertain=int(row["uncertain"] and not by_hand), food_edited=int(row["food_edited"] or "food_id" in changed))
            _observe(c, actor, payload.operation_id, "changed", identity, {**row, **stored}, changed)
        return items(c, actor, [identity])[0]

    return _write(engine, actor, identity, payload, "change", change)


def _tick(c, actor, row, ticked, operation_id):
    """Tick or untick one stored item. One that is already so keeps its version and who ticked it."""
    if ticked != (row["ticked_at"] is not None):
        execute(c, "UPDATE shopping_items SET ticked_by=:by,ticked_at=:at,version=version+1 WHERE id=:id", id=row["id"],
                by=actor["id"] if ticked else None, at=datetime.now(timezone.utc).isoformat() if ticked else None)
        _observe(c, actor, operation_id, "ticked" if ticked else "unticked", row["id"], row)


def tick(engine, actor, identity, payload, ticked):
    def change(c, row):
        _tick(c, actor, row, ticked, payload.operation_id)
        return items(c, actor, [identity])[0]

    return _write(engine, actor, identity, payload, "tick" if ticked else "untick", change)


def tick_all(engine, actor, payload, ticked):
    """Tick or untick these items together, or refuse and change none. A screen shows several of one food as one line."""
    def change(c):
        rows = as_read(c, actor, {item.id: item.version for item in payload.items}, before="change them")
        for row in rows:
            _tick(c, actor, row, ticked, payload.operation_id)
        shown = {item["id"]: item for item in items(c, actor, [row["id"] for row in rows])}
        return {"items": [shown[row["id"]] for row in rows]}

    return operations.run(engine, actor, payload.operation_id, "shopping.tick_all" if ticked else "shopping.untick_all",
                          operations.sent(payload), change, about=lambda reply: recipes_of(reply["items"]))


def remove(engine, actor, identity, payload):
    def change(c, row):
        take_off(c, actor, row, payload.operation_id)
        return {"id": identity, "deleted": True}

    return _write(engine, actor, identity, payload, "remove", change)


# Items that a recipe added. `shopping_recipes` decides what they hold

# What adding a recipe again can change on an item, and what undoing that puts back.
WORKED_OUT = ("name", "food_id", "amount", "unit", "state", "basis", "uncertain", "optional", "ticked_by", "ticked_at", "revision_id",
              "requirement_ids")


def still_to_buy(c, household, recipe_ids):
    """The stored items of these recipes that nobody bought, oldest first."""
    return [dict(row) for row in execute(c, """SELECT * FROM shopping_items WHERE household_id=:h AND received_at IS NULL
        AND recipe_id IN (SELECT value FROM json_each(:ids)) ORDER BY added_at,rowid""", h=household, ids=encode(recipe_ids)).mappings()]


def add_worked_out(c, actor, items, operation_id):
    """Put a recipe's items on the list as they are, in this order. Returns their IDs."""
    now = datetime.now(timezone.utc).isoformat()
    return [_insert(c, actor, item, operation_id, "recipe", now) for item in items]


def rework(c, actor, row, changes, operation_id):
    """Change some of `WORKED_OUT` on one stored item."""
    after = {**{name: row[name] for name in WORKED_OUT}, **changes}
    execute(c, """UPDATE shopping_items SET name=:name,food_id=:food_id,amount=:amount,unit=:unit,state=:state,basis=:basis,uncertain=:uncertain,
        optional=:optional,ticked_by=:ticked_by,ticked_at=:ticked_at,revision_id=:revision_id,requirement_ids=:requirement_ids,
        version=version+1 WHERE id=:id""", id=row["id"], **after)
    _observe(c, actor, operation_id, "changed", row["id"], {**row, **after}, [name for name in WORKED_OUT if after[name] != row[name]])


def take_off(c, actor, row, operation_id):
    execute(c, "DELETE FROM shopping_items WHERE id=:id", id=row["id"])
    _observe(c, actor, operation_id, "removed", row["id"], row)


def as_stored(c, household, identities):
    """These items as stored, by ID, without those that are gone."""
    return {row["id"]: dict(row) for row in execute(c, """SELECT * FROM shopping_items WHERE household_id=:h
        AND id IN (SELECT value FROM json_each(:ids))""", h=household, ids=encode(identities)).mappings()}


def bought_since(c, household, redirects, food, moment, added=None):
    """Whether a food was bought since. An untracked food has no stock change that tells.

    An item counts for the food that `add_ran_out` would take it for now. The one it `added` counts whatever it says.
    """
    bought = execute(c, "SELECT id,name,food_id FROM shopping_items WHERE household_id=:h AND received_at>=:moment",
                     h=household, moment=moment).mappings().all()
    return any(row["id"] == added for row in bought) or bool(_by_food(c, household, redirects, bought)(food))


# Buying items. `shopping_purchases` decides what goes in stock


def buy(c, actor, row, purchase, operation_id, *, at, amount, unit, stock_change_id, choice):
    """Record what was bought for an open item. What it wanted and its tick stay. One that changed stock is observed with that."""
    execute(c, """UPDATE shopping_items SET received_purchase_id=:purchase,received_by=:by,received_at=:at,received_amount=:amount,
            received_unit=:unit,stock_change_id=:change,version=version+1 WHERE id=:id""",
        id=row["id"], purchase=purchase, by=actor["id"], at=at, amount=amount, unit=unit, change=stock_change_id)
    if stock_change_id is None:
        _observe(c, actor, operation_id, "bought", row["id"], row, choice=choice)


def purchased(c, household, purchase):
    """The stored items of one purchase, in the order of the list."""
    return execute(c, """SELECT * FROM shopping_items WHERE household_id=:h AND received_purchase_id=:purchase ORDER BY added_at,rowid""",
                   h=household, purchase=purchase).mappings().all()


def unbuy(c, actor, rows, operation_id):
    """Put bought items back on the list, each with the tick it had."""
    for row in rows:
        execute(c, """UPDATE shopping_items SET received_purchase_id=NULL,received_by=NULL,received_at=NULL,received_amount=NULL,
                received_unit=NULL,stock_change_id=NULL,version=version+1 WHERE id=:id""", id=row["id"])
        _observe(c, actor, operation_id, "unbought", row["id"], row)


def returned_since(c, actor, operation_id):
    """How often each item was put back on the list after one write of this person. Only the events say so."""
    return dict(execute(c, """SELECT json_extract(o.envelope,'$.source'),COUNT(*)
        FROM observations o JOIN learning_observation_order q ON q.observation_id=o.id
        WHERE o.household_id=:h AND json_extract(o.envelope,'$.action')='shopping.item_unbought' AND q.sequence>(
            SELECT MAX(p.sequence) FROM observations own JOIN learning_observation_order p ON p.observation_id=own.id
            WHERE own.actor_id=:actor AND own.operation_id=:operation)
        GROUP BY 1""", h=actor["household_id"], actor=actor["id"], operation=operation_id).all())


# The recipes and foods that items name


def of_recipe(c, recipe_id):
    """The items, also bought ones, that were added for this recipe."""
    return execute(c, "SELECT id FROM shopping_items WHERE recipe_id=:id ORDER BY id", id=recipe_id).scalars().all()


def forget_recipe(c, recipe_id):
    """Keep the items of a recipe that is being removed, with their words, but not what they were for."""
    rows = execute(c, "SELECT * FROM shopping_items WHERE recipe_id=:id", id=recipe_id).mappings().all()
    execute(c, """UPDATE shopping_items SET recipe_id=NULL,revision_id=NULL,requirement_ids=NULL,version=version+1,
        added_from=CASE WHEN id IN (SELECT value FROM json_each(:roughly)) THEN :kept ELSE added_from END WHERE recipe_id=:id""",
        id=recipe_id, roughly=encode([row["id"] for row in rows if is_estimated(row)]), kept=_ROUGHLY)


def naming(c, household, wanted):
    """Every item with a wanted food. A bought one will not be bought again, so it picks nothing."""
    for row in execute(c, "SELECT * FROM shopping_items WHERE household_id=:h ORDER BY added_at DESC,id", h=household).mappings():
        if row["food_id"] in wanted:
            still = row["received_at"] is None
            yield Use("shopping_item", EDITABLE if still else PINNED, row["id"], row["name"], version=row["version"],
                      uses=[{"field": "food_id", "wording": row["name"], "id": row["food_id"]}], picks=_picks(row) if still else [])


def _picks(row):
    """What an item's recipe asked for. Nobody asked for a typed item, and an unread line names no food.

    A food chosen by hand need not fit the recipe, so it is not measured against it. A path that ends in a
    revision of its own starts there, as the cook may have chosen another one than the recipe links to.
    """
    if row["food_edited"]:
        return []
    return [Pick(row["food_id"], each.get("revision_id") or row["revision_id"], each.get("requirement_id"), output=each.get("output_id"),
                 path=() if each.get("revision_id") else tuple(each["path"]))
            for each in json.loads(row["requirement_ids"] or "[]") if "ingredient_id" not in each]


def assign(c, household, identity, food):
    """Make one item about the other food of a split."""
    execute(c, "UPDATE shopping_items SET food_id=:food,version=version+1 WHERE id=:id AND household_id=:h",
            food=food, id=identity, h=household)


def parted(c, household, foods):
    """These foods are their own again, so an open item with one shows another food than it did. Older reads are out of date."""
    execute(c, """UPDATE shopping_items SET version=version+1 WHERE household_id=:h AND received_at IS NULL
        AND food_id IN (SELECT value FROM json_each(:foods))""", h=household, foods=encode(foods))


def install(app, authenticate, engine):
    @app.get("/api/shopping-list", responses={200: {"model": ShoppingList}})
    def shopping_list(actor=Depends(authenticate)):
        with read_transaction(engine) as c:
            # It is plain JSON already. An open page asks every 3 s, and walking through it all again took as long as the read.
            return JSONResponse(read(c, actor))

    @app.post("/api/shopping-list/items", status_code=201, responses={201: {"model": ListedItems}})
    def add_items(payload: Add, actor=Depends(authenticate)):
        return add_sent(engine, actor, payload)

    @app.patch("/api/shopping-list/items/{item_id}", responses={200: {"model": ListedItem}})
    def change_item(item_id: str, payload: Change, actor=Depends(authenticate)):
        return update(engine, actor, item_id, payload)

    @app.post("/api/shopping-list/items/{item_id}/tick")
    def tick_item(item_id: str, payload: Versioned, actor=Depends(authenticate)):
        return tick(engine, actor, item_id, payload, True)

    @app.post("/api/shopping-list/items/{item_id}/untick")
    def untick_item(item_id: str, payload: Versioned, actor=Depends(authenticate)):
        return tick(engine, actor, item_id, payload, False)

    @app.post("/api/shopping-list/tick", responses={200: {"model": ListedItems}})
    def tick_items(payload: Tick, actor=Depends(authenticate)):
        return tick_all(engine, actor, payload, True)

    @app.post("/api/shopping-list/untick", responses={200: {"model": ListedItems}})
    def untick_items(payload: Tick, actor=Depends(authenticate)):
        return tick_all(engine, actor, payload, False)

    @app.delete("/api/shopping-list/items/{item_id}", responses={200: {"model": RemovedItem}})
    def remove_item(item_id: str, payload: Versioned, actor=Depends(authenticate)):
        return remove(engine, actor, item_id, payload)
