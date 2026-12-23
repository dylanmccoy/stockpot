"""Reads captured choices and scores them into what a household or person has taught.

`learned` is the interface for `preferences`. The rest serves replay and the learning screens.
"""
from dataclasses import replace
from datetime import datetime
import json

from fastapi import HTTPException
from pydantic import ValidationError

from platform_app import food_redirects, split_answers
from platform_app.catalog_values import default_tracking
from platform_app.database import one
from platform_app.ingredient_models import requirements
from platform_app.learning_scoring import Evidence, Rule, replay
from platform_app.measurement_evidence import comparable_measurement_ratio, every_entry, food_scope
from platform_app.observations import Observation
from platform_app.persistence import execute
from platform_app.preference_subjects import CAPABILITIES, PERSONAL_UNITS, UNIT_MODES, live, scope, subject_key

ACTIONS = {"food.choice": {"cook.choice"}, "food.identity": {"food.selected"},
           "food.substitution": {"food.substituted"}, "stock.tracking": {"stock.setting"},
           "purchase.size": {"purchase.size", "purchase.package_chosen", "purchase.receive"},
           "display.personal_units": {"display.personal_units"}, "cook.optional": {"cook.optional"},
           "measurement.accounting": {"measurement.accounting"}, "measurement.estimate": {"measurement.evidence"}}


def observations(connection, household, actor):
    rows = execute(connection, """SELECT q.sequence, o.id, o.actor_id, o.event_key, o.envelope
        FROM observations o JOIN learning_observation_order q ON q.observation_id=o.id
        WHERE o.household_id=:h AND (:a IS NULL OR o.actor_id=:a) ORDER BY q.sequence""",
        h=household, a=actor).mappings()
    result = []
    for row in rows:
        try:
            event = Observation.model_validate_json(row["envelope"])
        except (ValidationError, ValueError):
            continue
        if event.household_id != household or event.actor_id != row["actor_id"]:
            continue
        result.append((row["sequence"], row["id"], row["event_key"], event))
    return sorted(result, key=lambda item: (item[3].time.timestamp(), item[0]))


def revision_requirements(connection, household, recipe, revision):
    row = one(connection, """SELECT v.document FROM revisions v JOIN recipes r ON r.id=v.recipe_id
        WHERE v.id=:v AND r.id=:r AND r.household_id=:h""", v=revision, r=recipe, h=household)
    return requirements(json.loads(row["document"])) if row else ()


def pinned_requirement(connection, household, recipe, revision, identity):
    return next((req for _, req in revision_requirements(connection, household, recipe, revision)
                 if req.get("id") == identity), None)


def food_choice(connection, household, key, event, identity):
    """Resolve the requirement in its pinned revision. Stock comes only from the event."""
    if not event.source or not event.revision or not key.startswith("cook.choice."):
        return None
    req = pinned_requirement(connection, household, event.source, event.revision, key.removeprefix("cook.choice."))
    choices = (req or {}).get("choices") or []
    # Author alternatives and substitutions have their own meaning.
    if len(choices) != 1 or choices[0].get("substitution"):
        return None
    subject = choices[0].get("food_id")
    try:
        result = json.loads(event.result)
    except (ValueError, TypeError):
        return None
    if (not isinstance(result, dict) or not subject or result.get("substitute")
            or result.get("included") is False or result.get("choice") != choices[0].get("id")):
        return None
    selected = result.get("stock_food_id") or subject
    available = result.get("available_foods")
    if available is not None and (not isinstance(available, list) or
            not all(isinstance(item, str) for item in available)):
        return None
    return Evidence(subject, selected, available, subject, event.time, event.choice, identity)


# Settings whose value and alternatives are foods, not only their subject.
ABOUT_FOODS = ("food.choice", "food.identity", "food.substitution")


def as_live(redirects, capability, item):
    """What was observed, read with the foods that its foods stand for now.

    Two alternatives that became one food are one, so choosing between them proves nothing.
    """
    if not redirects:
        return item
    item = replace(item, subject=live(redirects, capability, item.subject))
    if capability not in ABOUT_FOODS:
        return item

    def food(identity):
        return food_redirects.resolve(redirects, identity) if identity else identity

    return replace(item, value=food(item.value), baseline=food(item.baseline),
                   available=None if item.available is None else list(dict.fromkeys(map(food, item.available))))


class Reader:
    """Reads observations of one capability as evidence about the foods they name.

    `as_live` reads that with the foods that those stand for. An observation that a split assigned is about that
    food. One that it left open is excluded and keeps the food it was saved with.
    """

    def __init__(self, connection, household, capability):
        self.connection, self.household, self.capability = connection, household, capability
        self.redirects = food_redirects.saved(connection, household)
        self.answers = split_answers.of_records(connection, household, "observation")
        self.measurements = {entry["id"]: entry for entry in every_entry(connection, {"household_id": household})
                             } if capability == "measurement.estimate" else {}

    def read(self, key, event, identity):
        answers = self.answers.get(identity, ())
        item = _extract(self.connection, self.household, self.capability, key, event, identity, self.redirects, self.measurements, answers)
        for answer in answers if item else ():
            item = as_live(answer.moves(), self.capability, item) if answer.food else replace(item, excluded=True)
        return item


def _extract(connection, household, capability, key, event, identity, redirects, measurements, answers):
    if capability == "food.choice":
        return food_choice(connection, household, key, event, identity)
    if capability == "food.identity":
        context = event.context or {}
        if not context.get("approved_alias") or "form" not in context:
            return None
        return Evidence(subject_key("identity", context["approved_alias"], context["form"]),
                        event.result, event.alternatives, event.suggestion, event.time, event.choice, identity)
    if capability == "food.substitution":
        if not event.source or not event.revision or not key.startswith("food.selected:"):
            return None
        choice_id = key.removeprefix("food.selected:")
        for _, req in revision_requirements(connection, household, event.source, event.revision):
            for choice in req.get("choices", []):
                if choice.get("id") != choice_id or choice.get("food_id") != event.result:
                    continue
                sub = choice.get("substitution") or {}
                relation = one(connection, """SELECT source_id,target_id FROM food_relations WHERE id=:id
                    AND kind='substitute' AND (household_id IS NULL OR household_id=:h)""",
                    id=sub.get("relation_id"), h=household)
                # The relationship can still name a food that was merged into the chosen one, or the other way round.
                # So can the one that a split parted from it since.
                named = set(food_redirects.alike(redirects, relation["source_id"])) if relation else set()
                for answer in reversed(answers):
                    named |= set(answer.merged) if named & set(answer.merged) else set()
                if relation and event.result in named:
                    return Evidence(relation["target_id"], event.result, event.alternatives, event.suggestion,
                                    event.time, event.choice, identity)
        return None
    if capability == "cook.optional":
        if (not event.source or not event.revision or not key.startswith("cook.optional.")
                or event.result not in ("include", "omit")):
            return None
        requirement = key.removeprefix("cook.optional.")
        if not pinned_requirement(connection, household, event.source, event.revision, requirement):
            return None
        return Evidence(subject_key("optional", event.source, requirement), event.result,
                        event.alternatives, "include", event.time, event.choice, identity)
    if capability == "measurement.estimate":
        data = measurements.get(event.result)
        if not data:
            return None
        comparable = comparable_measurement_ratio(data)
        if not comparable:
            return Evidence("unknown", None, None, None, event.time, event.choice, identity,
                            reference=event.result, supersedes=data.get("supersedes"), excluded=bool(data.get("unassigned")))
        src, dst, value = comparable
        subject = subject_key("estimate", food_scope(data), data["state"], data["form"], data["basis"],
                              data["convention"], data["context"], src, dst)
        return Evidence(subject, value, None, None, event.time, event.choice, identity,
                        unconstrained=True, reference=event.result, supersedes=data.get("supersedes"),
                        excluded=bool(data.get("unassigned")))
    if capability == "measurement.accounting":
        context = event.context or {}
        if (not all(k in context for k in ("food_key", "state", "basis"))
                or not event.result):
            return None
        return Evidence(subject_key("accounting", context["food_key"], context["state"], context["basis"]),
                        event.result, None, None, event.time, event.choice, identity, unconstrained=True)
    if capability == "display.personal_units":
        if event.source and event.source.startswith("display:"):
            if not event.result:
                return None
            return Evidence(event.source, event.result, event.alternatives, None, event.time,
                            event.choice, identity, unconstrained=True)
        if event.source != PERSONAL_UNITS or event.result not in UNIT_MODES:
            return None
        return Evidence(PERSONAL_UNITS, event.result, event.alternatives, "original",
                        event.time, event.choice, identity)
    if capability == "purchase.size":
        # Receipts record quantities purchased, not a choice of package size.
        if event.action == "purchase.receive":
            return None
        try:
            result = json.loads(event.result)
        except (ValueError, TypeError):
            return None
        if not isinstance(result, dict):
            return None
        food, unit, state, basis = (result.get(k) for k in ("food_id", "unit", "state", "basis"))
        size = result.get("size")
        if not all(isinstance(x, str) for x in (food, unit, state, basis, size)) or not food or not unit or not size:
            return None
        return Evidence(subject_key("purchase", food, unit, state, basis), size, None, None,
                        event.time, event.choice, identity, unconstrained=True)
    if capability == "stock.tracking":
        try:
            result = json.loads(event.result)
        except (ValueError, TypeError):
            return None
        if not isinstance(result, dict) or result.get("scope") != "category" or not result.get("mode"):
            return None
        modes = result.get("alternatives")
        if not isinstance(modes, list) or not all(isinstance(m, str) for m in modes):
            return None
        subject = result.get("id")
        if not isinstance(subject, str) or not one(connection, """SELECT id FROM food_categories
                WHERE id=:id AND (household_id IS NULL OR household_id=:h)""", id=subject, h=household):
            return None
        if result["mode"] not in ("quantity", "presence", "always", "untracked"):
            return None
        baseline = default_tracking("", subject)
        return Evidence(subject, result["mode"], modes, baseline, event.time, event.choice, identity)
    return None


def reset_cutoffs(connection, household, owner, capability):
    return dict(execute(connection, """SELECT subject,cutoff FROM learning_resets
        WHERE household_id=:h AND owner_id=:o AND capability=:c""",
        h=household, o=owner, c=capability).all())


def disabled_intervals(connection, household, owner, capability):
    return execute(connection, """SELECT start_sequence,end_sequence FROM learning_disabled
        WHERE household_id=:h AND owner_id=:o AND capability=:c ORDER BY start_sequence""",
        h=household, o=owner, c=capability).all()


def state(connection, actor, capability):
    household, owner = scope(actor, capability)
    row = one(connection, """SELECT active_version,enabled FROM learning_state
        WHERE household_id=:h AND owner_id=:o AND capability=:c""", h=household, o=owner, c=capability)
    return {"active_version": row["active_version"] if row else 1,
            "enabled": bool(row["enabled"]) if row else True}


def read_rule(connection, actor, capability, version):
    household, owner = scope(actor, capability)
    if version == 1:
        return Rule()
    row = one(connection, """SELECT rule FROM learning_rules
        WHERE household_id=:h AND owner_id=:o AND capability=:c AND version=:v""",
        h=household, o=owner, c=capability, v=version)
    if not row:
        raise HTTPException(404, "Learning rule version not found")
    return Rule.model_validate_json(row["rule"])


def calculate(connection, actor, capability, rule):
    household, owner = scope(actor, capability)
    actor_id = actor["id"] if CAPABILITIES[capability] == "personal" else None
    # A reset counts for the subject it names. One for a survivor is saved for every food merged into it.
    resets = reset_cutoffs(connection, household, owner, capability)
    reader = Reader(connection, household, capability)
    intervals = disabled_intervals(connection, household, owner, capability)
    items = []
    excluded = disabled = left_open = 0
    timeline = observations(connection, household, actor_id)
    if capability == "measurement.estimate":
        for row in execute(connection, """SELECT * FROM learning_invalidations WHERE household_id=:h""",
                           h=household).mappings():
            marker = Evidence("unknown", None, None, None, datetime.fromisoformat(row["event_time"]),
                              "automatic", row["observation_id"], supersedes=row["supersedes"], excluded=True)
            timeline.append((row["sequence"], row["observation_id"], None, marker))
        timeline.sort(key=lambda item: (item[3].time.timestamp(), item[0]))
    for sequence, identity, key, event in timeline:
        if key is None:
            items.append(event)
            continue
        if event.action not in ACTIONS[capability]:
            continue
        item = reader.read(key, event, identity)
        if item is None:
            item = Evidence("unknown", None, None, None, event.time, event.choice, identity)
        if item.excluded:
            left_open += 1
            continue  # A split could not say which food it was about.
        if any(start < sequence and (end is None or sequence <= end) for start, end in intervals):
            disabled += 1
            if item.supersedes:
                items.append(replace(item, excluded=True))
            continue
        if item.subject in resets and sequence <= resets[item.subject]:
            excluded += 1
            if item.supersedes:
                items.append(replace(item, excluded=True))
            continue
        items.append(as_live(reader.redirects, capability, item))
    result = replay(items, rule)
    result["score"]["reset_excluded"] = excluded
    result["score"]["disabled_excluded"] = disabled
    result["score"]["split_excluded"] = left_open
    invalid = 0
    rows = execute(connection, """SELECT actor_id,envelope FROM observations
        WHERE household_id=:h AND (:a IS NULL OR actor_id=:a)""", h=household, a=actor_id).mappings()
    for row in rows:
        try:
            raw = json.loads(row["envelope"])
            if (raw.get("action") in ACTIONS[capability] and raw.get("version") != 1
                    and raw.get("household_id") == household and raw.get("actor_id") == row["actor_id"]):
                invalid += 1
        except (ValueError, AttributeError):
            pass
    result["score"]["invalid"] = invalid
    result["score"]["total"] += invalid
    return result


def learned(connection, actor, capability):
    """Scored preferences by subject under the active rule, or none while learning is switched off."""
    current = state(connection, actor, capability)
    if not current["enabled"]:
        return {}
    rule = read_rule(connection, actor, capability, current["active_version"])
    return {entry["subject"]: entry for entry in calculate(connection, actor, capability, rule)["preferences"]}
