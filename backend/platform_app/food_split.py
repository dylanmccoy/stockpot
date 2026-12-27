"""Split a merge whose later changes belong to both foods, once the member has said what belongs to which.

`_Split` works out the undo of the merge. Where that is blocked it asks a question instead: a share for each food
of a balance, or which of the two a saved value, line, pick or measurement means. What an undo settles is not
asked. The digest covers the records and the questions but not the answers, so answering needs no new preview.

What can be edited is rewritten. Records that never change keep the ID they were saved with, and the answer
goes into `food_split_routes`, which `split_answers` reads. A pending cook review keeps its snapshot, and
`cook_records.check_again` stores its lines beside it. Work of another member is never asked about. It
follows its own ingredients, and a preview shows only its kind.
"""
from collections import defaultdict
from copy import deepcopy
from dataclasses import dataclass, field
from fractions import Fraction
import json
from typing import Annotated, Any, get_args

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from platform_app import (
    catalog, cook_plan, cook_records, cook_sessions, food_merge_commit, food_merge_undo, food_redirects, groceries, learning_evidence,
    meal_completion, meals, measurement_evidence, recipes, shopping,
)
from platform_app.catalog_values import key
from platform_app.draw_down import shares_of
from platform_app.food_merge_commit import name_in
from platform_app.food_merge_undo import SHARED
from platform_app.ingredient_models import every_requirement
from platform_app.merge_preview import digest_of
from platform_app.persistence import encode, execute
from platform_app.preference_subjects import CAPABILITIES, split_subject
from platform_app.refusals import refuse
from platform_app.stale import stale_edit
from platform_app.stock import Presence
from platform_app.stocked_food import in_words

Identity = Annotated[str, StringConstraints(min_length=1, max_length=128)]
WORDS = get_args(Presence)
# Another member's record that becomes the one food its ingredient still accepts.
FOLLOWS = "follows"


class Assignment(BaseModel):
    """The answer to one question: what each food gets of a balance, or the food that is meant."""
    model_config = ConfigDict(extra="forbid")
    id: Identity
    shares: dict[Identity, Annotated[str, StringConstraints(max_length=200, pattern=rf"^(\d+(\.\d+|/\d+)?|{'|'.join(WORDS)})$")]] = Field(
        default_factory=dict, max_length=2)
    # None for neither food, which only a measurement or a learned choice can be about.
    food_id: Identity | None = None

    @model_validator(mode="after")
    def one_answer(self):
        if len(self.model_fields_set & {"shares", "food_id"}) != 1:
            raise ValueError("Send shares or a food")
        return self


class Preview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    assignments: list[Assignment] = Field(max_length=15000)

    @model_validator(mode="after")
    def asked_once(self):
        if len({each.id for each in self.assignments}) != len(self.assignments):
            raise ValueError("Answer each question once")
        return self


class Commit(Preview):
    preview_digest: str = Field(min_length=1, max_length=128)
    operation_id: str = Field(min_length=1, max_length=128)


def preview(connection, actor, merge_id, payload):
    """What the merge left open, with the answers so far. Writes nothing."""
    work = food_merge_undo.opened(connection, actor, merge_id, _Split)
    work.answer(payload.assignments)
    return work.reply()


def split(connection, actor, merge_id, payload):
    """Split the foods as previewed and answered, and return the reply to keep."""
    work = food_merge_undo.opened(connection, actor, merge_id, _Split)
    if work.digest != payload.preview_digest:
        raise stale_edit("preview_changed", "These foods changed. Preview the split again.")
    if work.blockers:
        raise HTTPException(409, f"A later merge has to be undone or split first: {work.blockers[0]['name']}.")
    work.answer(payload.assignments)
    if missing := work.missing():
        raise refuse(422, "review_required", "Answer every open question before splitting these foods.", missing=missing)
    return work.save_split(payload.operation_id)


@dataclass
class _Question:
    id: str
    kind: str
    ref: str
    name: str
    # Those of the two foods that it can be about.
    foods: list[str]
    required: bool
    # What the screen shows, by name.
    more: dict = field(default_factory=dict)
    # What a split then writes: the records of an answer, or a record and the place in it.
    about: Any = None


class _Split(food_merge_undo.Work):
    action, reasons = "split", ("Split off {}", "Split from {}")

    def __init__(self, connection, actor, merge, *history):
        self.questions, self.answers = {}, {}
        # The food that another member's work follows, by its record and the place in it.
        self.followed = []
        # What another member's own choices taught since the merge. Nobody can say which food it was about.
        self.left_open = []
        self.assigned = []
        # The third food that a line was planned with and no longer fits, by its record and place.
        self.replaced = {}
        super().__init__(connection, actor, merge, *history)
        self.digest = digest_of([super().reply()["preview_digest"], [self._shown(each) for each in self.questions.values()]])

    # Questions and answers

    def _ask(self, kind, ref, name, foods, *, at=None, required=True, about=None, **more):
        identity = digest_of([kind, ref, at])
        self.questions[identity] = _Question(identity, kind, ref, name, foods, required, more, about)
        return identity

    @property
    def pair(self):
        return [self.merge.source, self.merge.survivor]

    def answer(self, assignments):
        """Take the answers so far and work out what each food then has, or refuse one that fits no question."""
        for given in assignments:
            question = self.questions.get(given.id)
            if question is None:
                raise HTTPException(422, "One of these answers is for a question that is not open")
            balance = question.kind == "balance"
            if balance != ("shares" in given.model_fields_set) or not balance and given.food_id is None and question.required:
                raise HTTPException(422, "One of these answers does not fit its question")
            for food in given.shares if balance else filter(None, [given.food_id]):
                catalog.visible(self.connection, "foods", food, self.household)
                if food not in question.foods:
                    raise HTTPException(422, "Choose one of the foods that this question offers")
            if balance and any((share in WORDS) != (question.more["unit"] == "presence") for share in given.shares.values()):
                raise HTTPException(422, "Share an amount in numbers, and give each food a word where only words are kept")
            self.answers[given.id] = given.food_id if not balance else (
                given.shares if question.more["unit"] == "presence" else shares_of(question.more["now"], given.shares))
        if assignments:
            self.balances = []
            self._tracking()
            self._stock()

    def _left(self, question):
        """How much of an amount no food has yet. Below 0 if they were given too much, and None for a word."""
        if question.more["unit"] == "presence":
            return None
        return Fraction(question.more["now"]) - sum(map(Fraction, self.answers.get(question.id, {}).values()))

    def _answered(self, question):
        if question.kind != "balance":
            return question.id in self.answers
        return len(self.answers.get(question.id, ())) == 2 and not self._left(question)

    def missing(self):
        return [question.id for question in self.questions.values() if question.required and not self._answered(question)]

    def _shown(self, question):
        shown = {"id": question.id, "kind": question.kind, "ref": question.ref, "name": question.name, "foods": question.foods,
                 "required": question.required, **question.more}
        if question.kind == "balance":
            left = self._left(question)
            return {**shown, "shares": self.answers.get(question.id), "left": left if left is None else str(left)}
        return {**shown, "food_id": self.answers.get(question.id)}

    def reply(self):
        missing = self.missing()
        return {**super().reply(), "preview_digest": self.digest,
                "separable": not self.blockers and all(question.kind == "manual_preference" for question in self.questions.values() if question.required),
                "confirmable": not self.blockers and not missing, "missing": missing,
                "questions": [self._shown(question) for question in self.questions.values()]}

    # Amounts and saved values

    def _stock(self):
        self.assigned = []
        super()._stock()

    def _shared_balance(self, place, was, held, changes, shown):
        source, survivor = self.pair
        now, presence = food_merge_undo.amount_of(held), place[0] == "presence"
        self.assigned.append(place)
        if presence or Fraction(now["value"]):
            had = {side: [was[food] for food in foods if food in was] for side, foods in ((source, self.sources), (survivor, self.survivors))}
            question = self.questions[self._ask(
                "balance", encode(place), " · ".join(filter(None, (place[0], in_words(place[1]), place[2]))), self.pair, **{name: shown[name] for name in ("unit", "state", "basis")},
                now=now["value"], estimated=now["estimated"], needs_count=now["needs_count"],
                had={side: food_merge_undo.amount_of(dict(enumerate(rows)))["value"] if rows else None for side, rows in had.items()},
                **food_merge_undo.latest(changes))]
            shares = self.answers[question.id] if self._answered(question) else None
        else:
            shares = {source: "0", survivor: "0"}  # Nothing is left to share out.
        if shares is None:
            self.balances.append({**shown, "label": SHARED})
            return
        rows = {side: {"value": shares[side], "estimated": int(now["estimated"]), "stale": int(
            now["needs_count"] or self.mode_now != self.mode_after[side])} for side in self.pair}
        # A food that either of them stands for keeps an emptied row.
        emptied = {} if presence else {food: {"value": "0", "estimated": 0, "stale": 0} for food in held if food not in self.pair}
        self.back[place] = {**emptied, **rows}
        self.balances.append({**shown, "label": SHARED, **{
            side: food_merge_undo.amount_of({food: rows[food]}) for side, food in (("source", source), ("survivor", survivor))}})

    def _shared_value(self, saved, place, ref, name):
        now = self._nearest(self.foods, place.now)
        place.question = self._ask(
            saved.kind, ref, name, self.pair, proposed=self.merge.survivor, now=now and self._worded(saved, now, food_merge_undo.value_of(now)),
            had={side: row and self._worded(saved, row, food_merge_undo.value_of(row)) for side, row in (
                (self.merge.source, self._nearest(self.sources, place.before)), (self.merge.survivor, self._nearest(self.survivors, place.before)))})

    def _goes_to_source(self, place):
        return place.question is not None and self.answers.get(place.question) == self.merge.source

    def _row_after(self, place, food):
        if not self._goes_to_source(place):
            return super()._row_after(place, food)
        return self._nearest(self.foods, place.now) if food == self.merge.source else place.before.get(food) if food in self.survivors else None

    def _put_back(self, saved, place):
        """The food that was named gets the current value, and the other one its own from before the merge."""
        if not self._goes_to_source(place):
            return super()._put_back(saved, place)
        now, version = self._nearest(self.foods, place.now), self._next_version(place)
        rows = [row for row in place.before.values() if row.food in self.survivors]
        for row in place.now.values():
            food_merge_commit.remove_row(self.connection, self.household, saved, row.key)
        if now:
            rows.append(now._replace(key={**now.key, saved.food: name_in(saved, self.merge.source)}))
        for row in rows:
            food_merge_commit.insert_row(self.connection, self.household, saved, row.key, {
                **row.values, **({"version": version} if "version" in row.values else {})})

    # Relationships, measurements and what was learned

    def _leave_retired(self):
        """A relationship that would close a loop with a later one stays retired. The others come back."""
        back = set()
        for identity in sorted(self.returning):
            relations = catalog.live_relations(self.connection, self.household, self.after, back | {identity})
            ends = {relation["id"]: (relation["source_id"], relation["target_id"]) for relation in relations}
            loops = identity in ends and food_merge_undo.returns_to_itself(ends, identity)
            (self.unused if loops else back).add(identity)

    def _unclear(self, entry):
        """Whether a measurement was saved for the merged food, so that it could be about either."""
        return (entry.get("food_id") == self.merge.survivor and entry["id"] not in self.merge.effects["known"]
                and not entry.get("unassigned"))

    def _keeps(self, entry):
        return super()._keeps(entry) and not self._unclear(entry)

    def _later_knowledge(self):
        super()._later_knowledge()
        for entry in filter(self._unclear, measurement_evidence.every_entry(self.connection, self.actor)):
            called = [food for food in self.pair if key(entry["food"]) in self._names_of(food)]
            self._ask("evidence", entry["id"], self.names.of({"kind": "evidence", "record": entry, "binding": self.merge.survivor}),
                      self.pair, required=False, proposed=called[0] if len(called) == 1 else None, line=_measured(entry),
                      replaced=entry["superseded"])
        self._learned()

    def _learned(self):
        """Group what choices taught about the merged food since. Those of another member count for neither food."""
        timeline = learning_evidence.observations(self.connection, self.household, None)
        merged = next((sequence for sequence, _, _, event in timeline
                       if (event.action, event.source) == ("catalog.food.merged", self.merge.id)), 0)
        capabilities = {action: capability for capability, actions in learning_evidence.ACTIONS.items() for action in actions
                        if capability != "measurement.estimate"}  # Those follow their measurement.
        readers, found = {}, {}
        for sequence, identity, name, event in timeline:
            capability = capabilities.get(event.action)
            if capability is None or sequence <= merged:
                continue
            reader = readers.get(capability) or readers.setdefault(
                capability, learning_evidence.Reader(self.connection, self.household, capability))
            item = reader.read(name, event, identity)
            if item is None or item.excluded or item.value is None or self.merge.survivor not in (
                    split_subject(capability, item.subject)[0], item.value if capability in learning_evidence.ABOUT_FOODS else None):
                continue
            if CAPABILITIES[capability] == "personal" and event.actor_id != self.actor["id"]:
                self.left_open.append(identity)
            else:
                found.setdefault((capability, item.subject, item.value), []).append(identity)
        for (capability, subject, value), observed in sorted(found.items()):
            record = {"capability": capability, "subject": subject, "value": value}
            self._ask("learned_preference", encode([capability, subject, value]), self._taught(record), self.pair, required=False,
                      proposed=None, about=observed, capability=capability, count=len(observed))

    def _taught(self, record):
        """What was learned, in words."""
        about = json.loads(record["subject"].partition(":")[2])[0] if record["capability"] == "food.identity" else None
        value = None if record["capability"] in learning_evidence.ABOUT_FOODS else record["value"]
        return " · ".join(filter(None, [about, self.names.of({"kind": "learned_preference", "record": record}), value]))

    def _manual_picks(self):
        super()._manual_picks()
        for choice in self._picked():
            if choice.owner != self.actor["id"] and self._accepted([choice.food]) == [self.merge.source]:
                self._follow("manual_preference", choice.owner, [choice.capability, choice.subject], choice.value)
                self.followed.append((choice, None, self.merge.source))

    def _manual_pick(self, choice, ref, name):
        foods = self._accepted([choice.food])
        if self.merge.source in foods:
            self._ask("manual_preference", ref, name, foods, proposed=foods[0] if len(foods) == 1 else None, about=choice)
        else:
            super()._manual_pick(choice, ref, name)

    def _follow(self, kind, owner, place, content):
        """List work of another member by its kind alone."""
        hidden = self.hidden.row(owner, kind, place, content)
        self.marks.append(hidden)
        self.bindings.append({"kind": kind, "label": FOLLOWS, "ref": hidden["ref"], "private": True})

    # Work that is still open

    def _accepted(self, asked):
        """Those of the two foods that then are one of the foods asked for, or satisfy it."""
        return [food for food in self.pair if self._fits(asked, food, self.after, self.then)]

    def _unsettled(self, use, asked, misfits, resaved, reason):
        mine, ref = use.owner in (None, self.actor["id"]), use.place if isinstance(use.place, str) else encode(use.place)
        if use.kind == "recipe_revision":
            for choice, words, foods in self._renamed(json.loads(use.content[1])):
                called = [food for food in foods if len(foods) == 1 or key(choice["food"]) in self._names_of(food)]
                self._ask(use.kind, ref, use.name, foods, at=choice["id"], proposed=called[0] if len(called) == 1 else None,
                          line=words, about=(use, choice["id"]))
            self.marks.append([use.kind, ref, digest_of(use.content)])
            return
        places, listed = defaultdict(list), mine and use.kind == "grocery_list"
        for pick in use.picks:
            places[pick.at].append(pick)
        for at, picks in list(places.items()):
            # Each line of a list that forgot which food it named can be received again, so all of them need one.
            if not any(pick in misfits or listed and pick.food == self.merge.survivor for pick in picks):
                del places[at]
                continue
            named = [food for pick in picks for food in asked.foods(pick)]
            accepted = [found for pick in picks if (found := self._accepted(asked.foods(pick)))]
            foods = [food for food in self.pair if all(food in found for found in accepted)] if accepted else self.pair
            both = not foods  # One line that adds up what is needed of each food.
            foods = foods or self.pair
            words = list(dict.fromkeys(filter(None, map(asked.words, picks))))
            for pick in misfits:
                if pick.at == at and pick.food not in self.foods:
                    self.replaced[ref, at] = pick.food
            if mine:
                clear = foods if len(foods) == 1 else [food for food in self.pair if food in named]
                self._ask(use.kind, ref, use.name, foods, at=at, proposed=clear[0] if len(clear) == 1 else None,
                          line=" + ".join(words if both else words[:1]) or self.names.foods[picks[0].food], about=(use, at),
                          **({"covers_both": True} if both else {}))
            else:
                self.followed.append((use, at, foods[-1]))
        mark = [use.version, digest_of(use.content)]
        if mine:
            self.marks.append([use.kind, ref, mark])
        elif places:
            self._follow(use.kind, use.owner, use.place, mark)

    def _renamed(self, document):
        """Each choice of a recipe that is only valid while the foods are one, with its words and the foods that repair it."""
        for line, requirement in every_requirement(document):
            for choice in requirement["choices"]:
                if self._valid_choice(choice, self.redirects) and not self._valid_choice(choice, self.after):
                    foods = [food for food in self._could_name(choice) if self._valid_choice(self._assigned(choice, food), self.after)]
                    yield choice, line["text"], foods or self.pair

    def _valid_choice(self, choice, redirects):
        return self._valid(encode({"ingredients": [{"interpretation": {"requirements": [{"choices": [choice]}]}}]}), redirects)

    def _could_name(self, choice):
        """The two foods, or the one that a relationship of another food leads to."""
        return self.pair if choice["food_id"] in self.pair else [food for food in self.pair if food == self._requested(choice)]

    def _requested(self, choice):
        """The food that the relationship behind a choice stands in for, once the foods are two."""
        relation = (choice.get("satisfaction") or choice.get("substitution") or {}).get("relation_id")
        return relation and food_redirects.resolve(self.after, catalog.visible(self.connection, "food_relations", relation, self.household)["target_id"])

    def _assigned(self, choice, food):
        """The choice with this food, called by one of its own names, and the same for the food it stands in for."""
        choice, requested = deepcopy(choice), self._requested(choice)
        if choice["food_id"] in self.pair:
            choice["food_id"] = food
            if key(choice["food"]) not in self._names_of(food):
                choice["food"] = self._name(food)
        if requested in self.pair:
            stands_in = choice.get("satisfaction") or choice["substitution"]
            if key(stands_in["requested_food"]) not in self._names_of(requested):
                stands_in["requested_food"] = self._name(requested)
            stands_in["requested_form"] = None
        return choice

    def _names_of(self, food):
        return catalog.names_for(self.connection, self.household, self.after, food)

    # The write

    def _journal_more(self):
        return {"assigned": self.assigned}

    def save_split(self, operation_id):
        """Save the undo with the shares, then what the other answers change."""
        reply = self.save()
        records = {}
        for question in self.questions.values():
            answer = self.answers.get(question.id)
            if question.kind == "evidence":
                self._route("evidence", question.ref, answer)
            elif question.kind == "learned_preference":
                for observed in question.about:
                    self._route("observation", observed, answer)
            elif question.kind == "manual_preference":
                self._repick(question.about, answer)
            elif question.about:
                use, at = question.about
                records.setdefault(id(use), (use, {}))[1][at] = answer
        for about, at, food in self.followed:
            if at is None:
                self._repick(about, food)
            else:
                records.setdefault(id(about), (about, {}))[1][at] = food
        for observed in self.left_open:
            self._route("observation", observed, None)
        reviews = {}
        for use, foods in records.values():
            if use.kind == "cook_review":
                reviews[use.place] = {line: food for (_, line), food in foods.items()}
            else:
                self._assign(use, foods, operation_id)
        cook_records.check_again(self.connection, self.household, self.pair, reviews)
        self._measure_again(records.values())
        return reply

    def _assign(self, use, foods, operation_id):
        """Write the food of each of these places in one record."""
        match use.kind:
            case "grocery_list":
                groceries.assign(self.connection, self.household, use.place, {line: food for (line,), food in foods.items()})
            case "shopping_item":
                shopping.assign(self.connection, self.household, use.place, foods[()])
            case "cooking_plan":
                cook_plan.assign(self.connection, use.owner, use.place["recipe_id"], foods)
            case "meal":
                meals.assign(self.connection, use.place, foods)
            case "recipe_revision":
                document = json.loads(use.content[1])
                for line, requirement in every_requirement(document):
                    if any(choice["id"] in foods for choice in requirement["choices"]):
                        line["interpretation"].pop("automatic", None)  # A person decided on its food.
                    requirement["choices"] = [self._assigned(choice, foods[choice["id"]]) if choice["id"] in foods else choice
                                              for choice in requirement["choices"]]
                recipes.reassign_foods(self.connection, self.actor, use.place, document, operation_id,
                                       f"{self._name(self.merge.source)} and {self._name(self.merge.survivor)} were split")
            case "cook_session":
                for (scope, line), food in foods.items():
                    self._route(use.kind, use.place, food, scope, line, self.replaced.get((use.place, (scope, line))))
                # A review of these parts still names the other food.
                meal_completion.drop_reviews(self.connection, use.place, {scope for scope, _ in foods},
                                             "The foods of this cook review were split. Review the meal again.")
            case _:
                raise AssertionError(f"Nothing writes the answer about a {use.kind}")

    def _measure_again(self, answered):
        """Name the food of each prepared portion that nobody was asked about, so that only its own measurements count."""
        done = {(use.place, at) for use, foods in answered if use.kind == "cook_session" for at in foods}
        for use in list(cook_sessions.naming(self.connection, self.household, {*self.foods})):
            for pick in use.picks:
                food = food_redirects.resolve(self.after, pick.food)
                if pick.portion and food in self.pair and (use.place, pick.at) not in done:
                    scope, line = pick.at
                    self._route("cook_session", use.place, food, scope, line)

    def _repick(self, choice, food):
        execute(self.connection, """UPDATE learning_overrides SET value=:food WHERE household_id=:h AND owner_id=:o
            AND capability=:c AND subject=:s""", food=food, h=self.household, o=choice.owner, c=choice.capability, s=choice.subject)

    def _route(self, kind, record, food, scope=None, line=None, replaces=None):
        execute(self.connection, """INSERT INTO food_split_routes(merge_id,household_id,kind,record_id,scope_id,line_id,food_id,replaces)
            VALUES (:m,:h,:kind,:record,:scope,:line,:food,:replaces)""", m=self.merge.id, h=self.household, kind=kind, record=record,
            scope=scope, line=line, food=food, replaces=replaces)


def _measured(entry):
    """The two sides of a measurement in words."""
    return " = ".join(f"{side['value']} {side['unit']}" for side in (entry["from_amount"], entry["to_amount"]))
