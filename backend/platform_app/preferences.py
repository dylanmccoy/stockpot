"""What a household or a person prefers, and why.

Ask here for a setting's value. A reader never opens a preference table or decides which kind
of choice wins. The answer that takes effect and the explanation the cook reads are the same
answer: `explain` returns what `choose` returns, with the evidence behind it.

    sizes = preferences.read(connection, actor, "purchase.size")
    sizes.choose(subject)   # {"value", "origin", "reason", ...}
    sizes.known()           # every subject someone chose or the household taught
    sizes.explain(subject)  # the same choice with counts and confidence

For each subject, a saved setting wins over a manual preference, which wins over what was
learned. A food with none of these asks its category, and the setting's default comes last.

A subject about a food that was merged into another is about the survivor. What was saved or set by
hand for a merged food counts while the survivor has neither, and what it taught is counted there.
"""
from copy import copy
from functools import cached_property
from typing import Literal, NamedTuple, NotRequired, TypedDict

from fastapi import HTTPException

from platform_app import food_redirects, learning_evidence, stocked_food
from platform_app.catalog import live_relations, stands_in, visible
from platform_app.catalog_values import default_tracking
from platform_app.database import one
from platform_app.persistence import execute
from platform_app.preference_subjects import (
    PERSONAL_UNITS, DisplayMode, display_subjects, live, parse_subject, scope, split_subject, subject_key,
    validate_subject, with_food,
)

NOTHING = {"value": None, "origin": "insufficient", "reason": "Insufficient comparable evidence"}


def overrides(connection, household, owner, capability):
    """The manual preferences, by subject."""
    return dict(execute(connection, """SELECT subject,value FROM learning_overrides
        WHERE household_id=:h AND owner_id=:o AND capability=:c""",
        h=household, o=owner, c=capability).all())


class Manual(NamedTuple):
    """What someone set by hand, or where they told learning to start again."""
    owner: str
    capability: str
    subject: str
    # The value, or the reset's position in the order of observations.
    value: str | int
    # The food the subject is about, if any, and the rest of the subject.
    food: str | None
    rest: tuple

    def names(self, foods):
        return self.food in foods or self.capability == "food.choice" and self.value in foods


def _by_hand(connection, household, table, column):
    # Both names are constants supplied by this module.
    rows = execute(connection, f"""SELECT owner_id,capability,subject,{column} FROM {table} WHERE household_id=:h
        ORDER BY owner_id,capability,subject""", h=household)
    return [Manual(owner, capability, subject, value, *split_subject(capability, subject))
            for owner, capability, subject, value in rows]


def every_override(connection, household):
    """The manual preferences of the household and of each member. What another member may see of them is the caller's to decide."""
    return _by_hand(connection, household, "learning_overrides", "value")


def every_reset(connection, household):
    """Where the household or a member told learning to forget one subject. The same care applies."""
    return _by_hand(connection, household, "learning_resets", "cutoff")


class Preferences:
    """One setting for one reader. Tables are read once, on first need."""
    saved_by = "household"
    saved_reason = ""
    manual_reason = "Saved preference"
    learned_reason = "Previous comparable choices"
    # Some settings only suggest. Their value is never applied without a confirmation.
    suggests = None

    def __init__(self, connection, actor, capability):
        self.connection, self.actor, self.capability = connection, actor, capability
        self.household, self.owner = scope(actor, capability)

    @cached_property
    def redirects(self):
        return food_redirects.saved(self.connection, self.household)

    @cached_property
    def stored(self):
        """What a settings screen stored, as {subject: (value, version)}, also for a food that was merged away."""
        return {}

    @cached_property
    def saved(self):
        """The stored values by the food they count for now.

        One from a retired food is left out when a nearer food has a manual value. A version is the sum
        of those behind the value, so a change to any of them, or a redirect, makes an earlier one old.
        """
        found = self._carried(self.stored)
        if not self.redirects:
            return found
        versions = {}
        for subject, (_, version) in self.stored.items():
            versions[self._live(subject)] = versions.get(self._live(subject), 0) + version
        return {subject: (value, versions[subject]) for subject, (value, _) in found.items()
                if subject not in self._set_aside}

    @cached_property
    def manual(self):
        return self._carried(self._by_hand)

    @cached_property
    def _by_hand(self):
        return overrides(self.connection, self.household, self.owner, self.capability)

    def _food(self, subject):
        return split_subject(self.capability, subject)[0]

    def _carried(self, values):
        return food_redirects.carried(self.redirects, values, self._food,
                                      lambda subject, food: with_food(self.capability, subject, food))

    @cached_property
    def _set_aside(self):
        """The subjects whose saved value comes from a food merged away earlier than the one with a manual value."""
        either = self._carried({**dict.fromkeys(self.stored, "saved"), **{
            subject: "manual" for subject in self._by_hand if subject not in self.stored}})
        return frozenset(subject for subject, kind in either.items() if kind == "manual")

    def _live(self, subject):
        return live(self.redirects, self.capability, subject)

    @cached_property
    def learned(self):
        """Scored choices by subject. A value of None means there is too little evidence."""
        return learning_evidence.learned(self.connection, self.actor, self.capability)

    @cached_property
    def _categories(self):
        """The category of each food this household can see."""
        return dict(execute(self.connection, """SELECT id,category_id FROM foods
            WHERE household_id IS NULL OR household_id=:h""", h=self.household).all())

    def _chain(self, subject) -> tuple[str, ...]:
        """The subjects to ask, most specific first."""
        return (subject,)

    def _learns(self, subject) -> bool:
        """Whether past choices can decide this subject. Reading them is slow, so say no where possible."""
        return True

    def default(self, subject):
        return NOTHING

    def _suffix(self, asked, answered) -> str:
        """How an origin names a value that another subject supplied."""
        return "" if asked == answered else "_category"

    def _saved_origin(self, answered):
        return "explicit_" + self.saved_by

    def _why_manual(self, asked, answered):
        return self.manual_reason

    def choose(self, subject):
        """The value to use for one subject, with its origin and reason."""
        subject = self._live(subject)
        for place in self._chain(subject):
            value = self.saved_value(place)
            if value is not None:
                return {"value": value, "origin": self._saved_origin(place), "reason": self.saved_reason}
            suffix = self._suffix(subject, place)
            if place in self.manual:
                return {"value": self.manual[place], "origin": "manual" + suffix, "reason": self._why_manual(subject, place)}
            entry = self.learned.get(place) if self._learns(place) else None
            if entry and entry["value"] is not None:
                found = {**entry, "origin": "learned" + suffix, "reason": self.learned_reason}
                return {**found, "origin": "suggested", "requires_confirmation": True,
                        **self.suggests} if self.suggests is not None else found
        return self.default(subject)

    def known(self):
        """The value in effect for every subject that has one of its own. Suggestions are left out."""
        if self.suggests is not None:
            return {}
        own = {s for s, (value, _) in self.saved.items() if value is not None} | set(self.manual)
        own |= {s for s, entry in self.learned.items() if entry["value"] is not None and self._learns(s)}
        return {subject: self.choose(subject) for subject in sorted(own) if self._live(subject) == subject}

    def saved_value(self, subject):
        """What the setting's own screen stored, or None."""
        return self.saved.get(subject, (None, 0))[0]

    def saved_version(self, subject):
        """What a later save of this subject must name, or 0 before the first one."""
        return self.saved.get(subject, (None, 0))[1]

    def with_saved(self, subject, value):
        """These preferences as they would be after saving `value`, or clearing it with None."""
        changed = copy(self)
        changed.saved = {**self.saved, subject: (value, self.saved_version(subject))}
        return changed

    def explain(self, subject, available=None, explicit=None):
        """The choice for one subject with its counts, confidence and the state of learning.

        For a food, `available` names what is on hand and `explicit` a choice made for this cook.
        """
        validate_subject(self.connection, self.household, self.capability, subject)
        subject = self._live(subject)
        found = self._explained(subject, available, explicit)
        if found["origin"] in ("insufficient", "curated", "unknown") and subject in self.learned:
            # Show evidence that was not enough to decide.
            entry = self.learned[subject]
            found = {**found, "counts": entry["counts"], "confidence": entry["confidence"]}
        current = learning_evidence.state(self.connection, self.actor, self.capability)
        return {"counts": {"deliberate": 0, "passive": 0}, "confidence": 0, **found, "subject": subject,
                "capability": self.capability, "enabled": current["enabled"], "version": current["active_version"]}

    def _explained(self, subject, available, explicit):
        return self.choose(subject)


class FoodChoice(Preferences):
    manual_reason = "Saved personal preference"
    learned_reason = "Previous comparable personal choices"

    @cached_property
    def manual(self):
        """Both sides are foods, and either can have been merged into another."""
        return {subject: food_redirects.resolve(self.redirects, value) for subject, value in super().manual.items()}

    def default(self, subject):
        return {"value": subject, "origin": "curated", "reason": "Requested food"}

    def _explained(self, subject, available, explicit):
        """A manual choice stays when it is not on hand, and says so."""
        available = None if available is None else list(dict.fromkeys(
            food_redirects.resolve(self.redirects, food) for food in available))
        if explicit is not None:
            if not permitted_food(self.connection, self.household, subject, explicit):
                raise HTTPException(422, "The selected food does not satisfy this requirement")
            explicit = food_redirects.resolve(self.redirects, explicit)
            return {"value": explicit, "origin": "explicit", "reason": "Explicit choice",
                    "available": available is None or explicit in available}
        found = self.choose(subject)
        allowed = None if available is None else [
            food for food in available if permitted_food(self.connection, self.household, subject, food)]
        if found["origin"] == "manual":
            return {**found, "available": allowed is None or found["value"] in allowed}
        if found["origin"] == "learned" and (allowed is None or found["value"] not in allowed):
            found = self.default(subject)
        if found["origin"] == "curated" and allowed is not None and subject not in allowed:
            return NOTHING
        return found


class Suggestion(Preferences):
    suggests = {}
    learned_reason = "Previous approved choices in this context"


class Estimate(Suggestion):
    suggests = {"estimated": True}
    learned_reason = "Comparable measurements"


class Optional(Preferences):
    def default(self, subject):
        return {"value": "include", "origin": "curated", "reason": "Optional ingredients start selected"}


class Tracking(Preferences):
    saved_reason = "Household tracking setting"
    manual_reason = "Saved category preference"
    learned_reason = "Previous comparable category choices"

    @cached_property
    def saved(self):
        """The stored modes. That of a merged food is here to be listed, but it never decides."""
        return self.stored

    @cached_property
    def stored(self):
        # Food and category IDs never coincide.
        return {row["target"]: (row["mode"], row["version"]) for row in execute(self.connection,
            "SELECT target,mode,version FROM stock_settings WHERE household_id=:h", h=self.household).mappings()}

    def with_redirects(self, redirects):
        """These preferences as they would be if other foods stood for each other."""
        changed = copy(self)
        changed.redirects = redirects
        return changed

    def with_category(self, food, category):
        """These preferences as they would be with the food in another category."""
        changed = copy(self)
        changed._categories = {**self._categories, food: category}  # noqa: SLF001 - a copy of this one
        return changed

    def _chain(self, subject):
        category = self._categories.get(subject)
        return (subject, category) if category else (subject,)

    def _saved_origin(self, answered):
        return "explicit_food" if answered in self._categories else "explicit_category"

    def _learns(self, subject) -> bool:
        # Only categories are learned, so a food whose category is set never needs the evidence.
        return subject not in self._categories

    def default(self, subject):
        if subject not in self._categories:
            return NOTHING
        mode = default_tracking(subject, self._categories[subject])
        if mode == "untracked":
            return {"value": mode, "origin": "unknown", "reason": "No curated tracking default"}
        return {"value": mode, "origin": "curated", "reason": "Curated tracking default"}


class Display(Preferences):
    """Units for one activity and food, then its category, then the person's own units."""
    saved_by = "personal"
    saved_reason = "Saved personal units"
    manual_reason = "Saved personal preference"

    def _learns(self, subject) -> bool:
        return False

    @cached_property
    def stored(self):
        row = one(self.connection, "SELECT mode FROM personal_display_preferences WHERE user_id=:a", a=self.owner)
        return {PERSONAL_UNITS: (row["mode"], 0)} if row else {}

    def _chain(self, subject):
        if subject == PERSONAL_UNITS:
            return (subject,)
        activity, kind, target = parse_subject(subject, "display", 3)
        category = self._categories.get(target) if kind == "food" else None
        inherited = (subject_key("display", activity, "category", category),) if category else ()
        return (subject, *inherited, PERSONAL_UNITS)

    def _suffix(self, asked, answered):
        return "_personal" if asked != answered == PERSONAL_UNITS else super()._suffix(asked, answered)

    def _why_manual(self, asked, answered):
        if answered == PERSONAL_UNITS:
            return self.manual_reason
        return "Saved personal display unit" if asked == answered else "Saved personal category display unit"

    def default(self, subject):
        return {"value": "original", "origin": "curated", "reason": "Original author units"}

    def subjects(self, activity, choice):
        """The subjects one ingredient choice can have units for."""
        choice = food_redirects.live_choice(self.redirects, choice)
        return display_subjects(activity, choice, self._categories.get(choice.get("food_id")))


class PurchaseSize(Preferences):
    saved_reason = "Saved household purchase size"

    @cached_property
    def stored(self):
        return {subject_key("purchase", row["food_id"], row["unit"], row["state"], row["basis"]):
                (row["size"], row["version"]) for row in execute(self.connection,
                    "SELECT * FROM purchase_defaults WHERE household_id=:h", h=self.household).mappings()}


class Accounting(Preferences):
    saved_reason = "Saved household accounting unit"

    @cached_property
    def stored(self):
        return {subject_key("accounting", row["food_key"], row["state"], row["basis"]): (row["unit"], 0)
                for row in execute(self.connection, """SELECT food_key,state,basis,unit
                    FROM measurement_preferences WHERE household_id=:h""", h=self.household).mappings()}


SETTINGS = {"food.choice": FoodChoice, "food.identity": Suggestion, "food.substitution": Suggestion,
            "measurement.estimate": Estimate, "stock.tracking": Tracking, "purchase.size": PurchaseSize,
            "display.personal_units": Display, "cook.optional": Optional, "measurement.accounting": Accounting}


def read(connection, actor, capability):
    """One setting's preferences for this reader. An unknown setting is a 404."""
    return SETTINGS.get(capability, Preferences)(connection, actor, capability)


def purchase_sizes(connection, actor):
    """Package sizes to shop by, as {(food, unit, state, basis): {size, version, origin, reason}}."""
    sizes = read(connection, actor, "purchase.size")
    known = [(parse_subject(subject, "purchase", 4), subject, entry) for subject, entry in sizes.known().items()]
    known = stocked_food.plain_last(known, lambda each: tuple(each[0][1:]))
    known.sort(key=lambda each: each[2]["origin"].startswith("explicit_"))  # A size that someone saved wins over a learned one.
    return {(food, *stocked_food.place(*where)): {
                "size": entry["value"], "version": sizes.saved_version(subject), "reason": entry["reason"],
                "origin": entry["origin"].removeprefix("explicit_")}
            for (food, *where), subject, entry in known}


def accounting_units(connection, actor):
    """The unit this household counts each food in."""
    rows = []
    for subject, entry in read(connection, actor, "measurement.accounting").known().items():
        food, state, basis = parse_subject(subject, "accounting", 3)
        rows.append({"food_key": food, "state": state, "basis": basis, "unit": entry["value"]})
    return sorted(rows, key=lambda row: (row["food_key"], row["state"], row["basis"]))


# What the units of a person reply. It only documents, as in measurement_evidence.py.
class PersonalDisplay(TypedDict):
    mode: DisplayMode
    scoped: NotRequired[Literal[True]]


def personal_units(connection, actor):
    """How this person reads amounts, and whether a food or category has units of its own."""
    display = read(connection, actor, "display.personal_units")
    scoped = any(subject != PERSONAL_UNITS for subject in display.manual)
    return {"mode": display.choose(PERSONAL_UNITS)["value"], **({"scoped": True} if scoped else {})}


def permitted_food(connection, household, requested, actual):
    """Whether one food may stand in for the food a recipe asks for."""
    visible(connection, "foods", requested, household)
    visible(connection, "foods", actual, household)
    redirects = food_redirects.saved(connection, household)
    return stands_in(redirects, live_relations(connection, household, redirects), requested, actual)
