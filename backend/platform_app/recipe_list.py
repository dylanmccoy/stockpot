"""What every recipe of a household lacks, for the recipe list, dinner ideas and shopping offers.

A result is kept with each question that judging the recipe asked and the answer it got. The next read asks them again
in its own snapshot, and works out only the recipes for which an answer changed.
"""
from dataclasses import dataclass
from functools import partial
import json
from types import SimpleNamespace

from platform_app import component_batches, food_redirects, line_remarks, recipe_cards, recipe_summaries
from platform_app.food_matching import Foods
from platform_app.questions import Answers, Asked, weight


@dataclass(frozen=True, slots=True, eq=False)
class _Result:
    """What one member has, lacks and cannot tell of one recipe at its own scale."""

    revision_id: str
    shown: str  # As JSON, which takes a fraction of the memory.
    taken: frozenset
    facts: tuple

    def size(self):
        return weight((self.revision_id, self.shown, self.taken)) + 8 * len(self.facts) + 100


@dataclass(frozen=True, slots=True, eq=False)
class _Kept:
    """Results by recipe, and the mark of the names that their remarks were read with."""

    results: dict
    names: object


class Library:
    """The recipes of one member's household in one snapshot. Load it within that, and use it without a database.

    `chosen` names revisions to load beside the current ones.
    """

    def __init__(self, connection, actor, kept, chosen=()):
        self.household = component_batches.Household(connection, actor)
        self.household.read_all(chosen)
        self._kept, self._place = kept, (actor["household_id"], actor["id"])
        self.inclusion = recipe_summaries.usually_included(connection, actor)
        self._recipes = [*self.household.current()]
        names = {food_id: food["name"] for food_id, food in self.household.stocked.foods.items()}
        self._cards = recipe_cards.Cards(connection, actor["household_id"], [
            (recipe["id"], recipe["revision_id"]) for recipe in self._recipes], names, kept)
        before = kept.get("names", actor["household_id"])
        self._names = line_remarks.Names(Foods(connection, actor["household_id"]), before)
        if before and self._names.same_as(before):
            self._names = before
        self.remarks = line_remarks.Remarks(self._names)

    def judged(self):
        """Work out each summary, in the order of the recipe list, with the foods that the recipe would take from stock.

        A generator that steps often and returns the list. Yield from it before anything else here is used.
        """
        yield from self._names.prepare()
        self._kept.put("names", self._place[0], value=self._names, size=self._names.size())
        answers = Answers({**self.household.answers(), "optional": self.inclusion.choose, "remark": lambda said: self.remarks.read(*said)})
        kept = self._kept.get("results", *self._place) or _Kept({}, None)
        before = kept.results
        # Which remark names a food is the slowest question, and only the names decide it.
        changed = answers.changed({fact for result in before.values() for fact in result.facts}, ["remark"] if kept.names is self._names.mark else [])
        yield
        results = {recipe["id"]: result for recipe in self._recipes if (result := before.get(recipe["id"]))
                   and result.revision_id == recipe["revision_id"] and changed.isdisjoint(result.facts)}
        same = kept.names is self._names.mark and len(results) == len(before) == len(self._recipes)
        found = []
        try:
            for recipe in self._recipes:
                if recipe["id"] not in results:
                    results[recipe["id"]] = self._judge(answers, recipe)
                    yield
                result = results[recipe["id"]]
                found.append(({**self._cards.of(recipe["id"], recipe["revision_id"], recipe["document"]), **json.loads(result.shown)}, result.taken))
        finally:
            # What a read that was given up had worked out is as good as the rest.
            self._cards.keep()
            if not same:
                self._put(self._place, _Kept(results, self._names.mark))
            self._forget_removed()
        return found

    def _judge(self, answers, recipe):
        """One recipe, as `recipe_summaries` judges it, by the answers alone."""
        ask = answers.ask
        # Its own copy for each recipe. One that another recipe used would know answers that this one never asked for.
        household = self.household.asking(ask)
        answers.noted()
        document = food_redirects.live_document(household.redirects, json.loads(recipe["document"]))
        checked = recipe_summaries.check(
            household, SimpleNamespace(choose=partial(ask, "optional")),
            SimpleNamespace(read=lambda fragments, own, amount: ask("remark", (tuple(fragments), frozenset(own), amount))),
            recipe, document, "1")
        foods = household.stocked.foods
        shown = checked.shown(Asked(lambda food_id: food["name"] if (food := foods.get(food_id)) else None))
        return _Result(recipe["revision_id"], json.dumps(shown, ensure_ascii=False, separators=(",", ":")), frozenset(checked.taken()), answers.noted())

    def _forget_removed(self):
        """Forget the recipes that are gone, also what another member has of one that this member never read."""
        household, _ = self._place
        there = {recipe["id"] for recipe in self._recipes}
        for _, *place in self._kept.places("results", household):
            others = self._kept.get("results", *place)
            if others and not others.results.keys() <= there:
                self._put(place, _Kept({recipe_id: result for recipe_id, result in others.results.items() if recipe_id in there}, others.names))

    def _put(self, place, kept):
        facts = {fact for result in kept.results.values() for fact in result.facts}
        self._kept.put("results", *place, value=kept, size=sum(result.size() for result in kept.results.values()) + sum(fact.size for fact in facts))


def begin(connection, actor, kept):
    """The summary of every recipe that is not archived, for `turns.read_every_recipe`."""
    library = Library(connection, actor, kept)

    def work():
        return [summary for summary, _ in (yield from library.judged())]
    return work()


def missing_one_food(summaries):
    """Each food that is all a recipe lacks, with those recipes."""
    found = {}
    for summary in summaries:
        if summary["missing_count"] == 1 and not summary["unsure_count"]:
            found.setdefault(summary["missing"][0]["food_id"], []).append({"id": summary["id"], "title": summary["title"]})
    return found
