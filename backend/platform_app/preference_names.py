"""What a cook calls the subject and the value of a preference. The stored keys and values stay as they are."""
import json
from functools import cached_property

from platform_app import food_redirects
from platform_app.ingredient_models import requirements
from platform_app.persistence import execute
from platform_app.preference_subjects import PERSONAL_UNITS

BASES = {"purchase": "as bought", "consumption": "as eaten", "usable": "ready to use"}
ACTIVITIES = {"cooking": "when cooking", "shopping": "when shopping", "inventory": "in stock"}
UNITS = {"original": "as the recipe says", "metric": "metric", "us": "US", "weight_first": "by weight first"}
TRACKING = {"quantity": "how much there is", "presence": "only whether there is some",
            "always": "always there", "untracked": "not counted"}
INCLUSION = {"include": "use it", "omit": "leave out"}
MEASURES = {"mass": "weight", "volume": "volume"}


class Names:
    """Names one household can see. Something that has none left gets None."""

    def __init__(self, connection, household, capability):
        self.connection, self.household, self.capability = connection, household, capability

    @cached_property
    def _foods(self):
        """Every food by ID. One that shares its name with another says its form too."""
        rows = execute(self.connection, """SELECT id,name,normalized,form FROM foods
            WHERE household_id IS NULL OR household_id=:h""", h=self.household).all()
        redirects = food_redirects.saved(self.connection, self.household)
        alike = {}
        for identity, _, normalized, _ in rows:
            if food_redirects.resolve(redirects, identity) == identity:
                alike.setdefault(normalized, []).append(identity)
        return {identity: f"{name} ({form})" if form and len(alike.get(normalized, ())) > 1 else name
                for identity, name, normalized, form in rows}

    @cached_property
    def _categories(self):
        return dict(execute(self.connection, """SELECT id,name FROM food_categories
            WHERE household_id IS NULL OR household_id=:h""", h=self.household).all())

    def _food(self, scope):
        """A food by the ID or the plain name that a subject keeps."""
        return self._foods.get(scope[3:]) if scope.startswith("id:") else scope.removeprefix("name:")

    def _optional(self, recipe, requirement):
        # The newest revision that still has it names it.
        titled = None
        for document in execute(self.connection, """SELECT v.document FROM revisions v JOIN recipes r ON r.id=v.recipe_id
                WHERE r.id=:r AND r.household_id=:h ORDER BY v.id=r.head_id DESC, v.rowid DESC""",
                r=recipe, h=self.household).scalars():
            document = json.loads(document)
            titled = titled or document["title"]
            for line, needed in requirements(document):
                if needed.get("id") == requirement:
                    choices = [choice["food"] for choice in needed["choices"] if choice.get("food")]
                    return f"{' or '.join(choices) or line['text']} in {titled}"
        return None

    def subject(self, subject):
        if subject == PERSONAL_UNITS:
            return "All foods"
        kind, _, rest = subject.partition(":")
        shapes = {"food.identity": "identity", "cook.optional": "optional", "purchase.size": "purchase",
                  "measurement.accounting": "accounting", "measurement.estimate": "estimate",
                  "display.personal_units": "display"}
        if shapes.get(self.capability) != kind:
            return self._foods.get(subject) or self._categories.get(subject)
        parts = json.loads(rest)
        if kind == "optional":
            return self._optional(*parts)
        if kind == "identity":
            name, form = parts
            return _said(f"“{name}”", form)
        if kind == "display":
            activity, about, target = parts
            named = {"food": self._foods, "category": self._categories}.get(about, {target: target}).get(target)
            return named and _said(named, ACTIVITIES[activity])
        if kind == "purchase":
            food, _, state, basis = parts
            named = self._foods.get(food)
            return named and _said(named, state, BASES.get(basis, basis))
        if kind == "accounting":
            food, state, basis = parts
            named = self._food(food)
            return named and _said(named, state, BASES[basis])
        food, state, form, basis, _, _, source, target = parts
        named = self._food(food)
        return named and _said(named, state, form, BASES[basis], f"from {MEASURES[source]} to {MEASURES[target]}")

    def value(self, subject, value):
        if value is None:
            return None
        if self.capability in ("food.choice", "food.identity", "food.substitution"):
            return self._foods.get(value)
        if self.capability == "cook.optional":
            return INCLUSION.get(value)
        if self.capability == "display.personal_units":
            return UNITS.get(value, value)
        if self.capability == "stock.tracking":
            return TRACKING.get(value)
        if self.capability == "purchase.size":
            return f"{value} {json.loads(subject.partition(':')[2])[1]}"
        return "an estimate" if self.capability == "measurement.estimate" else value


def _said(*words):
    return ", ".join(word for word in words if word)
