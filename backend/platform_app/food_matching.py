"""Finds the catalog food that the wording of a line asks for, and the amount that its name still holds.

It reads the household's foods and writes nothing. The comparisons that use it are in `food_resolution`,
whose `VERSIONS` names the version of `shortlist`.
"""
from functools import cached_property
import re

from platform_app import catalog, food_redirects
from platform_app.catalog_values import counted, key, plurals, same_but_for_number
from platform_app.ingredient_parser import (COUNTED, DESCRIPTIONS, INFORMAL, JOINED_NAMES, MEASURES, NUMBER_WORDS,
                                            SAYS_AMOUNT, names_food)
from platform_app.line_foods import CANNED, PARTS_OF_A_FOOD
from platform_app.persistence import execute

MISSPELLED = 0.55  # What `catalog.search` gives "brocoli" for Broccoli, and nothing that is another food.
ELIGIBLE = ("exact", "satisfies", "similar")
HOLDERS = {*COUNTED, *COUNTED.values(), *INFORMAL}
# A second amount after the one the parser read, as in "1 lb 2 oz". One after a slash restates the first.
SECOND_AMOUNT = re.compile(
    rf"(?!\s*/).*?(?:\d|(?<!\w)(?:{NUMBER_WORDS}))[\s-]*(?:fl(?:uid)?\s+)?(?:{MEASURES})(?!\w)")
# An amount for each person or piece, as in "1 cup rice per person". Nobody knows the whole amount.
FOR_EACH = re.compile(r"(?<!\w)(?:per|apiece|each)(?!\w)")
# A piece of a food. "2 celery stalks" are not 2 celery, though "celery stalk" is another name for celery.
PIECE = re.compile("|".join(counted(piece) for piece in (
    "clove", "fillet", "floret", "kernel", "leaf", "rib", "spear", "sprig", "stalk", "stick")))
FORM_LIMIT = 80  # `Choice.form_constraint`
GONE = "This food is no longer available."


# --- Eligibility -------------------------------------------------------------

def _whole(name):
    """A pattern for `name` as whole words, allowing a final "s" or "es"."""
    return rf"(?<!\w){re.escape(name)}(?:es|s)?(?!\w)"


# These name a food only by themselves. "Water chestnuts" are not water, nor is "pepper jack" pepper.
ALONE = {"water", "pepper", "peppers"}
# A jar of anything else is not the fresh food of that name, as a can is not.
SOLD_IN_JARS = {"category:pantry", "category:sauces", "category:baking", "category:oils", "category:dairy"}
# A food with one of these around its name is no whole one, as Cinnamon is also "ground cinnamon".
GROUND = (("ground ", ""), ("", " powder"), ("", " extract"), ("granulated ", ""), ("powdered ", ""))
# The starter foods here are dry or bottled, so a line that asks for a fresh one means another food.
CUPBOARD = SOLD_IN_JARS - {"category:dairy"} | {"category:herbs"}


def _ends_with(name, food):
    """Whether `name` is a kind of `food`, as "canned diced tomatoes" is of "tomatoes"."""
    return same_but_for_number(" ".join(name.split()[-len(food.split()):]), food)


def _named(name, wording):
    # Most names are nowhere in the wording, and a pattern for each is slow.
    return name in wording and re.search(_whole(name), wording) is not None


def _by_name(pairs):
    found = {}
    for name, food in pairs:
        found.setdefault(name, set()).add(food)
    return found


class Foods:
    """The household's visible foods, their names and their direct relations.

    A food merged into another is not listed. Its names belong to that one, and `live` finds it.
    Without `drafts`, foods that nobody approved yet are not listed either. A draft that took over a food in
    use is listed, by the names which that food brought and not by its own.
    """

    def __init__(self, connection, household, *, drafts=True):
        visible = "WHERE household_id IS NULL OR household_id = :h"
        self.redirects = food_redirects.saved(connection, household)
        everything = {row["id"]: dict(row) for row in execute(
            connection, f"SELECT * FROM foods {visible}", h=household).mappings()}
        self.foods = {identity: food for identity, food in everything.items() if identity not in self.redirects}
        self.names = {identity: set() for identity in self.foods}
        self.starters = set()  # The names that every installation starts with.
        aliases = execute(connection, f"SELECT food_id AS id, household_id, normalized FROM food_aliases {visible}",
                          h=household).mappings()
        for row in [*everything.values(), *(alias for alias in aliases if alias["id"] in everything)]:
            identity = self.live(row["id"])
            if row["household_id"] is None:
                self.starters.add(row["normalized"])
            if drafts or self.foods[identity]["state"] != "draft" or everything[row["id"]]["state"] != "draft":
                self.names[identity].add(row["normalized"])
        if not drafts:
            for identity in [identity for identity, names in self.names.items() if not names]:
                del self.foods[identity], self.names[identity]
        self.relations = catalog.live_relations(connection, household, self.redirects)
        self._understood = {}

    def live(self, identity):
        """The food that an ID, such as one a proposal froze, stands for now."""
        return food_redirects.resolve(self.redirects, identity)

    def relation(self, kind, source, targets):
        """The first direct relation of this kind from `source` into `targets`, by ID."""
        return next((r for r in self.relations
                     if r["kind"] == kind and r["source_id"] == source and r["target_id"] in targets), None)

    def meant(self, asked, exact):
        """The foods the wording names: by its exact name, or else by the names found inside it."""
        if exact:
            return exact
        if asked.may_mean:
            return set().union(*map(self.exact, asked.may_mean))
        canned = asked.canned and {identity for identity, names in self.names.items() if any(
            _ends_with(name, asked.name) and (name.split()[0] in CANNED or name not in self.starters) for name in names)}
        if canned:
            return canned
        named = {identity for identity, names in self.names.items()
                 if any(name not in ALONE and _named(name, asked.wanted) for name in names)}
        return {identity for identity in named
                if not any(self.relation("satisfies", other, {identity}) for other in named - {identity})}

    def unread(self, wanted):
        """The words beside the food's name that nothing explains, or "" when the wording is all food."""
        wanted = key(wanted)
        names = {name for found in self.names.values() for name in found if name[:-1] in wanted}
        if wanted in names:
            return ""
        # A longer name wins, so "green onion" is not read as "green" beside "onion".
        for name in sorted(names - ALONE, key=lambda name: (-len(name), name)):
            rest, found = re.subn(counted(name), " ", wanted, count=1)
            if found:
                return " ".join(word for word in rest.split() if word not in DESCRIPTIONS)
        return wanted  # No known food is named, so any of these words could be a unit.

    def pieces(self, wanted):
        """Whether the wording names pieces of a food, and no food is called that, as one is "Bay leaf"."""
        wanted = key(wanted)
        return bool(PIECE.search(wanted)) and not any(
            PIECE.search(name) and re.search(counted(name.removesuffix("s")), wanted)
            for name in (key(food["name"]) for food in self.foods.values()))

    def joined(self, wanted):
        """Whether "and" joins two foods in the wording, as in "carrots and celery"."""
        wanted = key(wanted)
        names = {name for found in self.names.values() for name in found if name[:-1] in wanted}
        if any(same_but_for_number(name, wanted) for name in names):
            return False
        for name in sorted(names - ALONE, key=lambda name: (-len(name), name)):
            rest, found = re.subn(counted(name), "\0", wanted, count=1)
            if found:
                break
        else:
            rest = wanted
        # "peeled and diced carrots" is one food, described twice.
        parts = re.split(r"\s(?:and|&)\s", JOINED_NAMES.sub("\0", rest))
        return sum("\0" in part or names_food(part) for part in parts) > 1

    def exact(self, wanted):
        """The foods the wording names in full. "onions" names Onion, unless a food is called "onions"."""
        return set(self._named.get(wanted) or set().union(
            self._in_plural.get(wanted, ()), *(self._named.get(name, ()) for name in plurals(wanted))))

    @cached_property
    def _named(self):
        """The foods by name, because a long recipe looks up thousands."""
        return _by_name((name, food) for food, names in self.names.items() for name in names)

    @cached_property
    def _in_plural(self):
        return _by_name((many, food) for food, names in self.names.items() for name in names for many in plurals(name))

    @cached_property
    def _starters_in_plural(self):
        return {many for name in self.starters for many in plurals(name)}

    def _starts_with(self, name):
        """Whether every installation starts with this name, in the singular or the plural."""
        return name in self.starters or name in self._starters_in_plural or not self.starters.isdisjoint(plurals(name))

    def _comes_in(self, piece, food, name):
        """Whether a cook counts this food in such pieces. Only its other names tell, as "ground cinnamon" and "basil leaf" do."""
        if piece in PARTS_OF_A_FOOD:
            return any(each.endswith(f" {piece}") for each in self.names[food])
        return self.names[food].isdisjoint(f"{before}{name}{after}" for before, after in GROUND)

    def on_line(self, asked):
        """The foods a line asks for. Use this for a recipe line, and `exact` only for a name by itself."""
        found = self._named_by(asked)
        # Beans from the cupboard are the same food, drained or not.
        fresh = all(self.foods[food]["category_id"] not in CUPBOARD for food in found)
        if found and fresh and asked.drained and not asked.canned and any(
                name.split()[0] in CANNED and _ends_with(name, asked.name) for food, names in self.names.items() if food not in found
                for name in names):
            return set()
        return set() if found and any(self.exact(other) - found for other in asked.unless) else found

    def _named_by(self, asked):
        for name, own, kept, piece, fresh in asked.names:
            if own and self._starts_with(name):
                continue
            found = self.exact(name)
            if kept:
                found = {food for food in found if self.foods[food]["category_id"] in SOLD_IN_JARS}
            if fresh and self._starts_with(name):
                found = {food for food in found if self.foods[food]["category_id"] not in CUPBOARD}
            if piece and self._starts_with(name):
                found = {food for food in found if self._comes_in(piece, food, name)}
            if found:
                return found
        if asked.names:
            return set()
        # Every meaning that the wording leaves open is the same food, as in "ground cumin or coriander".
        meanings = [self.exact(name) for name in asked.may_mean]
        return meanings[0] if meanings and all(each == meanings[0] for each in meanings) else set()

    def understood(self, asked):
        """What `on_line` and `meant` find, worked out once for a wording that many foods are held against."""
        if asked not in self._understood:
            exact = self.on_line(asked)
            self._understood[asked] = exact, self.meant(asked, exact)
        return self._understood[asked]

    def classify(self, asked, identity):
        """How one visible food answers the wording, and the relation that says so.

        Eligible: `exact`, `satisfies` (a more specific food) and `similar` (no relationship claimed).
        Refused: `substitutes`, `form`, `broader` and `different`.
        """
        exact, meant = self.understood(asked)
        satisfied = self.relation("satisfies", identity, exact)
        substitute = self.relation("substitute", identity, exact)
        if substitute and identity not in exact and not satisfied:
            return "substitutes", substitute
        form = self.foods[identity]["form"]
        if asked.form and form and key(asked.form) != form:
            return "form", None
        if identity in exact:
            return "exact", None
        if satisfied:
            return "satisfies", satisfied
        if any(self.relation("satisfies", other, {identity}) for other in meant):
            return "broader", None
        if not exact and (identity in meant or not meant or self.relation("satisfies", identity, meant)):
            return "similar", None
        return "different", None

    def refusal(self, kind, asked, identity):
        name, form = self.foods[identity]["name"], self.foods[identity]["form"]
        return {"form": f"{name} is {form}. This line needs {asked.form}.",
                "broader": f"{name} is broader than the food this line names.",
                "different": f"{name} is a different food from the one this line names.",
                "substitutes": f"{name} is a substitute, not a match."}[kind]

    def unavailable(self, frozen, asked):
        """Offered foods that can no longer be approved, with why."""
        result = {}
        for candidate in frozen["candidates"]:
            offered, identity = candidate["food_id"], self.live(candidate["food_id"])
            if identity not in self.foods:
                result[offered] = GONE
                continue
            kind, _ = self.classify(asked, identity)
            if kind not in ELIGIBLE:
                result[offered] = self.refusal(kind, asked, identity)
        return result


def shortlist(connection, household, asked, foods=None):
    """The foods worth offering for what a choice asks, the ones that cannot be used and why, and the substitutes."""
    foods = foods or Foods(connection, household)
    candidates, excluded, substitutes = [], [], []
    exact, meant = foods.understood(asked)
    words = set(asked.wanted.split())
    near = {found["id"]: found for wording in {asked.wanted, *([f"canned {asked.name}"] if asked.canned else [])}
            for found in catalog.search(connection, household, wording)}
    # A line can ask for a food by another name than it is written, as "1 can tomatoes" does.
    for identity in sorted(exact | meant | {r["source_id"] for r in foods.relations if r["target_id"] in exact}):
        near.setdefault(identity, {**foods.foods[identity], "score": 1.0})
    for found in sorted(near.values(), key=lambda food: food["id"] not in exact):
        identity = found["id"]
        # When the wording names no known food, only a shared word or a near-spelling makes one worth offering.
        # Otherwise "dragon fruit" would offer Salmon, and "coconut water" Tap water.
        if not exact and not meant:
            names = foods.names[identity]
            shared = (words - ALONE) & {word for name in names for word in name.split()}
            if not shared and (found["score"] < MISSPELLED or names & ALONE & words):
                continue
        kind, relation = foods.classify(asked, identity)
        food = {"food_id": identity, "name": found["name"], "form": found["form"]}
        if kind in ELIGIBLE:
            candidates.append({**food, "state": found["state"], "match": kind,
                               "relation_id": relation["id"] if relation else None})
        elif kind == "substitutes":
            substitutes.append({**food, "relation_id": relation["id"], **{
                name: relation[name] for name in ("quantity_factor", "requested_unit", "substitute_unit")}})
        else:
            excluded.append({**food, "reason": kind, "message": foods.refusal(kind, asked, identity)})
    return {"candidates": candidates, "excluded": excluded, "substitutes": substitutes}


# --- An amount left in the name ----------------------------------------------

def _written(amount):
    if amount.get("sum"):
        return " + ".join(map(_written, amount["sum"]))
    count = amount["value"] or f"{amount['min']}–{amount['max']}"
    return " ".join(filter(None, (count, amount.get("source_unit") or amount.get("unit"))))


def unread_amount(foods, reading, position):
    """An amount the parser left in the food name, as in "1 head" of "head garlic" or "two", or None.

    Replacing that name with a catalog food would drop the words. A bare count would then count the
    food itself, and an amount in words would disappear.
    """
    requirement, choice = position
    asked = reading["requirements"][requirement]["choices"][choice]
    amount, wanted = asked["amount"], asked["food"]
    words = foods.unread(wanted)
    if foods.joined(wanted):  # The amount may cover both foods, so the whole line needs a look.
        count = _written(amount) if amount["kind"] == "measured" else None
        return " ".join(filter(None, (count, wanted)))
    if amount["kind"] != "measured":
        first = next((word for word in key(wanted).split() if word not in DESCRIPTIONS), None)
        # "Sprig thyme" states an amount. "Cinnamon sticks" names what the food is.
        return words if SAYS_AMOUNT.search(words) or words and first in HOLDERS else None
    has_unit = amount.get("unit") or amount.get("sum")
    if not has_unit and foods.pieces(wanted):
        return f"{_written(amount)} {wanted}"
    if not words or has_unit and not SECOND_AMOUNT.match(words) and not FOR_EACH.search(words):
        return None
    return f"{_written(amount)} {words}"


def put_food(foods, choice, food_id):
    """Give a choice this food, and its name where the wording is none of its names."""
    food = foods.foods[food_id]
    choice["food_id"] = food_id
    # A catalog form may be longer than a line can hold. The food ID still carries it.
    if not choice.get("form_constraint") and food["form"] and len(food["form"]) <= FORM_LIMIT:
        choice["form_constraint"] = food["form"]
    if key(choice["food"]) not in foods.names[food_id]:
        choice["food"] = food["name"]


def leave_unread_amount(foods, reading, position, result):
    """Move an amount that `reading` left in a food's name to the unresolved wording of `result`."""
    unread = unread_amount(foods, reading, position)
    if unread:
        choice = result["requirements"][position[0]]["choices"][position[1]]
        if choice["amount"]["kind"] == "measured":
            choice["amount"] = {"kind": "unspecified"}
        result["unresolved"] = [unread, *(result.get("unresolved") or [])][:30]
