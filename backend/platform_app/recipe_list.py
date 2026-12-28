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


@dataclass(frozen=True, slots=True)
class _Said:
    """The names of a household's foods, and what each remark says beside them."""

    names: line_remarks.Names
    remarks: dict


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
        self._said = self._names(connection, actor["household_id"])
        self.remarks = line_remarks.Remarks(self._said.names)

    def _names(self, connection, household):
        before = self._kept.get("remarks", household)
        names = line_remarks.Names(Foods(connection, household), before and before.names)
        return before if before and names.same_as(before.names) else _Said(names, {})

    def judged(self):
        """Work out each summary, in the order of the recipe list, with the foods that the recipe would take from stock.

        A generator that steps often and returns the list. Yield from it before anything else here is used.
        """
        yield from self._said.names.prepare()
        remarks = {}

        def remark(said):
            remarks[said] = self._said.remarks.get(said) or self.remarks.read(*said)
            return remarks[said]
        answers = Answers({**self.household.answers(), "optional": self.inclusion.choose, "remark": remark})
        before = self._kept.get("results", *self._place) or {}
        changed = answers.changed({fact for result in before.values() for fact in result.facts})
        yield
        results = {recipe["id"]: result for recipe in self._recipes if (result := before.get(recipe["id"]))
                   and result.revision_id == recipe["revision_id"] and changed.isdisjoint(result.facts)}
        same = len(results) == len(before) == len(self._recipes)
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
                self._keep(results)
            if remarks.keys() != self._said.remarks.keys():
                self._kept.put("remarks", self._place[0], value=_Said(self._said.names, remarks),
                               size=self._said.names.size() + weight(remarks))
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

    def _keep(self, results):
        """Keep these for this member, and forget the recipes that are gone for every member."""
        household, _ = self._place
        self._put(self._place, results)
        there = {recipe["id"] for recipe in self._recipes}
        for _, *place in self._kept.places("results", household):
            others = self._kept.get("results", *place) or {}
            if not others.keys() <= there:
                self._put(place, {recipe_id: result for recipe_id, result in others.items() if recipe_id in there})

    def _put(self, place, results):
        facts = {fact for result in results.values() for fact in result.facts}
        self._kept.put("results", *place, value=results, size=sum(result.size() for result in results.values()) + sum(fact.size for fact in facts))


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
