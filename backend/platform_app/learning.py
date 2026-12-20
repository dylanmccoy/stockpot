"""Versioned learning from captured observations. Household records remain authoritative."""
import json
from dataclasses import replace
from datetime import datetime

from fastapi import Depends, HTTPException, Query
from pydantic import Field, ValidationError

from platform_app.cook_plan import requirements as document_requirements
from platform_app.database import one, read_transaction, write_transaction
from platform_app.learning_scoring import Evidence, Rule, replay
from platform_app.observations import Observation
from platform_app.persistence import encode, execute, uid
from platform_app.recipes import StrictModel


class RuleCreate(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    capability: str
    rule: Rule


class Replay(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    capability: str
    version: int = Field(ge=1)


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
    return document_requirements(json.loads(row["document"])) if row else ()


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

def calculate(connection, actor, capability, rule):
    household, owner = scope(actor, capability)
    actor_id = actor["id"] if CAPABILITIES[capability] == "personal" else None
    resets = reset_cutoffs(connection, household, owner, capability)
    intervals = disabled_intervals(connection, household, owner, capability)
    items = []
    excluded = disabled = 0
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
        item = extract(connection, household, capability, key, event, identity)
        if item is None:
            item = Evidence("unknown", None, None, None, event.time, event.choice, identity)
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
        items.append(item)
    result = replay(items, rule)
    result["score"]["reset_excluded"] = excluded
    result["score"]["disabled_excluded"] = disabled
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


def subject_key(prefix, *parts):
    return prefix + ":" + encode(list(parts))


def extract(connection, household, capability, key, event, identity):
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
                relation = one(connection, """SELECT target_id FROM food_relations WHERE id=:id
                    AND source_id=:s AND kind='substitute' AND (household_id IS NULL OR household_id=:h)""",
                    id=sub.get("relation_id"), s=event.result, h=household)
                if relation:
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
        from platform_app.measurement_evidence import comparable_measurement_ratio, food_scope
        row = one(connection, """SELECT payload FROM measurement_evidence
            WHERE id=:id AND household_id=:h""", id=event.result, h=household)
        if not row:
            return None
        data = json.loads(row["payload"])
        comparable = comparable_measurement_ratio(data)
        if not comparable:
            return Evidence("unknown", None, None, None, event.time, event.choice, identity,
                            reference=event.result, supersedes=data.get("supersedes"))
        src, dst, value = comparable
        subject = subject_key("estimate", food_scope(data), data["state"], data["form"], data["basis"],
                              data["convention"], data["context"], src, dst)
        return Evidence(subject, value, None, None, event.time, event.choice, identity,
                        unconstrained=True, reference=event.result, supersedes=data.get("supersedes"))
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
        if event.source != "personal.units" or event.result not in ("original", "metric", "us", "weight_first"):
            return None
        return Evidence("personal.units", event.result, event.alternatives, "original",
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
        from platform_app.stock import default_mode
        baseline = default_mode({"id": "", "category_id": subject})
        return Evidence(subject, result["mode"], modes, baseline, event.time, event.choice, identity)
    return None

def reset_cutoffs(connection, household, owner, capability):
    return dict(execute(connection, """SELECT subject,cutoff FROM learning_resets
        WHERE household_id=:h AND owner_id=:o AND capability=:c""",
        h=household, o=owner, c=capability).all())


def high_water(connection):
    return one(connection, """SELECT coalesce((SELECT seq FROM sqlite_sequence
        WHERE name='learning_observation_order'),0) AS n""")["n"]


def disabled_intervals(connection, household, owner, capability):
    return execute(connection, """SELECT start_sequence,end_sequence FROM learning_disabled
        WHERE household_id=:h AND owner_id=:o AND capability=:c ORDER BY start_sequence""",
        h=household, o=owner, c=capability).all()


class Control(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    capability: str
    enabled: bool


def control(connection, actor, payload):
    household, owner = scope(actor, payload.capability)
    current = state(connection, actor, payload.capability)
    if current["enabled"] != payload.enabled:
        if payload.enabled:
            execute(connection, """UPDATE learning_disabled SET end_sequence=:n
                WHERE household_id=:h AND owner_id=:o AND capability=:c AND end_sequence IS NULL""",
                h=household, o=owner, c=payload.capability, n=high_water(connection))
        else:
            execute(connection, "INSERT INTO learning_disabled VALUES (:id,:h,:o,:c,:n,NULL)",
                id=uid(), h=household, o=owner, c=payload.capability, n=high_water(connection))
        execute(connection, """INSERT INTO learning_state VALUES (:h,:o,:c,:v,:e)
            ON CONFLICT(household_id,owner_id,capability) DO UPDATE SET enabled=excluded.enabled""",
            h=household, o=owner, c=payload.capability, v=current["active_version"], e=int(payload.enabled))
    return {"capability": payload.capability, "enabled": payload.enabled}


class Subject(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    capability: str
    subject: str = Field(min_length=1, max_length=2048)


def reset(connection, actor, payload):
    household, owner = scope(actor, payload.capability)
    validate_subject(connection, household, payload.capability, payload.subject)
    execute(connection, """INSERT INTO learning_resets VALUES (:h,:o,:c,:s,:n)
        ON CONFLICT(household_id,owner_id,capability,subject) DO UPDATE SET cutoff=excluded.cutoff""",
        h=household, o=owner, c=payload.capability, s=payload.subject, n=high_water(connection))
    execute(connection, """DELETE FROM learning_overrides WHERE household_id=:h
        AND owner_id=:o AND capability=:c AND subject=:s""",
        h=household, o=owner, c=payload.capability, s=payload.subject)
    return {"capability": payload.capability, "subject": payload.subject, "reset": True}


def parse_subject(subject, prefix, length):
    try:
        if not subject.startswith(prefix + ":"):
            raise ValueError()
        parts = json.loads(subject[len(prefix) + 1:])
        if not isinstance(parts, list) or len(parts) != length or not all(isinstance(p, str) for p in parts):
            raise ValueError()
        if subject != subject_key(prefix, *parts):
            raise ValueError()
        return parts
    except (ValueError, TypeError) as exc:
        raise HTTPException(422, "Invalid learning scope") from exc


def validate_subject(connection, household, capability, subject):
    if capability == "food.identity":
        from platform_app.catalog import visible
        alias, form = parse_subject(subject, "identity", 2)
        row = one(connection, """SELECT a.id FROM food_aliases a JOIN foods f ON f.id=a.food_id
            WHERE a.normalized=:n AND f.form=:f AND (a.household_id IS NULL OR a.household_id=:h)
            AND (f.household_id IS NULL OR f.household_id=:h)""", n=alias, f=form, h=household)
        if not row:
            raise HTTPException(404, "Approved alias not found in this form")
        return
    if capability == "food.substitution":
        from platform_app.catalog import visible
        visible(connection, "foods", subject, household)
        return
    if capability == "cook.optional":
        recipe, requirement = parse_subject(subject, "optional", 2)
        row = one(connection, "SELECT id FROM recipes WHERE id=:r AND household_id=:h", r=recipe, h=household)
        if not row:
            raise HTTPException(404, "Recipe not found")
        revisions = execute(connection, "SELECT document FROM revisions WHERE recipe_id=:r", r=recipe).scalars()
        found = False
        for document in revisions:
            for line, req in document_requirements(json.loads(document)):
                if req.get("id") == requirement:
                    found = True
                    if line.get("optional") or req.get("optional"):
                        return
        if found:
            raise HTTPException(422, "Requirement is not optional")
        raise HTTPException(404, "Optional requirement not found in this recipe")
    if capability == "measurement.estimate":
        from platform_app.catalog import visible
        food, state, form, basis, convention, context, source, target = parse_subject(subject, "estimate", 8)
        if food.startswith("id:"):
            visible(connection, "foods", food[3:], household)
        elif not food.startswith("name:") or not food[5:]:
            raise HTTPException(422, "Invalid estimate food")
        if (basis not in ("purchase", "consumption", "usable") or convention not in ("us_customary", "metric", "uk")
                or {source, target} != {"mass", "volume"} or not context):
            raise HTTPException(422, "Invalid measurement context")
        return
    if capability == "measurement.accounting":
        from platform_app.catalog import visible
        food, state, basis = parse_subject(subject, "accounting", 3)
        if food.startswith("id:"):
            visible(connection, "foods", food[3:], household)
        elif not food.startswith("name:") or not food[5:]:
            raise HTTPException(422, "Invalid accounting food")
        if basis not in ("purchase", "consumption", "usable"):
            raise HTTPException(422, "Invalid accounting basis")
        return
    if capability == "display.personal_units":
        if subject == "personal.units":
            return
        from platform_app.catalog import visible
        activity, kind, target = parse_subject(subject, "display", 3)
        if activity not in ("cooking", "shopping", "inventory") or kind not in ("food", "category", "name"):
            raise HTTPException(422, "Invalid personal units scope")
        if kind == "name":
            from platform_app.catalog_values import key
            if not target or len(target) > 300 or key(target) != target:
                raise HTTPException(422, "Invalid food name")
        else:
            visible(connection, "foods" if kind == "food" else "food_categories", target, household)
        return
    if capability == "purchase.size":
        from platform_app.catalog import visible
        parts = parse_subject(subject, "purchase", 4)
        visible(connection, "foods", parts[0], household)
        if not parts[1]:
            raise HTTPException(422, "A purchase unit is required")
        return
    if capability in ("food.choice", "stock.tracking"):
        from platform_app.catalog import visible
        category = capability == "stock.tracking" and one(connection, """SELECT id FROM food_categories
            WHERE id=:id AND (household_id IS NULL OR household_id=:h)""", id=subject, h=household)
        visible(connection, "food_categories" if category else "foods", subject, household)


class Override(Subject):
    value: str | None = Field(default=None, max_length=2048)


def overrides(connection, household, owner, capability):
    return dict(execute(connection, """SELECT subject,value FROM learning_overrides
        WHERE household_id=:h AND owner_id=:o AND capability=:c""",
        h=household, o=owner, c=capability).all())


def override(connection, actor, payload):
    household, owner = scope(actor, payload.capability)
    validate_subject(connection, household, payload.capability, payload.subject)
    if payload.value is None:
        execute(connection, """DELETE FROM learning_overrides WHERE household_id=:h AND owner_id=:o
            AND capability=:c AND subject=:s""", h=household, o=owner, c=payload.capability, s=payload.subject)
    else:
        valid = (payload.capability == "food.choice" and permitted_food(
                    connection, household, payload.subject, payload.value))
        valid = valid or (payload.capability == "cook.optional" and payload.value in ("include", "omit"))
        valid = valid or (payload.capability == "display.personal_units" and payload.value in ("original", "metric", "us", "weight_first"))
        if payload.capability == "display.personal_units" and payload.subject.startswith("display:"):
            from platform_app.measurements import unit_info
            valid = (payload.value in ("original", "metric", "us", "weight_first") or
                     any(unit_info(payload.value, convention) for convention in ("metric", "us_customary", "uk")))
        if payload.capability == "stock.tracking":
            category = one(connection, """SELECT id FROM food_categories WHERE id=:id
                AND (household_id IS NULL OR household_id=:h)""", id=payload.subject, h=household)
            valid = bool(category) and payload.value in ("quantity", "presence", "always", "untracked")
        if payload.capability == "purchase.size":
            from platform_app.groceries import positive
            payload.value = str(positive(payload.value))
            valid = True
        if payload.capability == "measurement.accounting":
            valid = bool(payload.value.strip()) and len(payload.value) <= 80
        if not valid:
            raise HTTPException(422, "Invalid manual preference")
        execute(connection, """INSERT INTO learning_overrides VALUES (:h,:o,:c,:s,:v)
            ON CONFLICT(household_id,owner_id,capability,subject) DO UPDATE SET value=excluded.value""",
            h=household, o=owner, c=payload.capability, s=payload.subject, v=payload.value)
    if payload.capability == "display.personal_units" and payload.subject.startswith("display:"):
        from datetime import timezone
        from platform_app.observations import record
        record(connection, payload.operation_id, "display.scoped", Observation(
            actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
            action="display.personal_units", source=payload.subject, revision=None,
            result=payload.value or "", choice="deliberate"))
    return {"capability": payload.capability, "subject": payload.subject, "value": payload.value}


CAPABILITIES = {"food.choice": "personal", "food.identity": "household", "food.substitution": "household",
                "measurement.estimate": "household", "stock.tracking": "household",
                "purchase.size": "household", "display.personal_units": "personal",
                "cook.optional": "personal", "measurement.accounting": "household"}
ACTIONS = {"food.choice": {"cook.choice"}, "food.identity": {"food.selected"},
           "food.substitution": {"food.substituted"}, "stock.tracking": {"stock.setting"},
           "purchase.size": {"purchase.size", "purchase.package_chosen", "purchase.receive"},
           "display.personal_units": {"display.personal_units"}, "cook.optional": {"cook.optional"},
           "measurement.accounting": {"measurement.accounting"}, "measurement.estimate": {"measurement.evidence"}}


def scope(actor, capability):
    kind = CAPABILITIES.get(capability)
    if not kind:
        raise HTTPException(404, "Learning capability not found")
    return actor["household_id"], actor["id"] if kind == "personal" else actor["household_id"]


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


def operation(connection, actor, payload, action, perform):
    import hashlib
    digest = hashlib.sha256(encode([action, payload.model_dump()]).encode()).hexdigest()
    prior = one(connection, """SELECT payload_hash,response FROM learning_operations
        WHERE actor_id=:a AND operation_id=:op""", a=actor["id"], op=payload.operation_id)
    if prior:
        if prior["payload_hash"] != digest:
            raise HTTPException(409, "Operation key was used for different input")
        response = json.loads(prior["response"])
        if response.get("_deleted"):
            raise HTTPException(410, "This learning result was deleted")
        return response
    capability = getattr(payload, "capability", None)
    if action == "activate":
        run = one(connection, "SELECT capability FROM learning_runs WHERE id=:id AND household_id=:h",
                  id=payload.run_id, h=actor["household_id"])
        capability = run["capability"] if run else None
    before = None
    if capability == "stock.tracking" and action in ("control", "override", "reset", "delete", "activate"):
        from platform_app.stock_settings import tracking_snapshot
        before = tracking_snapshot(connection, actor["household_id"])
    result = perform()
    if before is not None:
        from platform_app.stock_settings import record_mode_changes
        record_mode_changes(connection, actor, before)
    execute(connection, "INSERT INTO learning_operations VALUES (:a,:op,:hash,:response)",
            a=actor["id"], op=payload.operation_id, hash=digest, response=encode(result))
    return result


def create_rule(connection, actor, payload):
    household, owner = scope(actor, payload.capability)
    version = one(connection, """SELECT coalesce(max(version),1)+1 AS next FROM learning_rules
        WHERE household_id=:h AND owner_id=:o AND capability=:c""",
        h=household, o=owner, c=payload.capability)["next"]
    execute(connection, "INSERT INTO learning_rules VALUES (:h,:o,:c,:v,:rule)",
            h=household, o=owner, c=payload.capability, v=version, rule=payload.rule.model_dump_json())
    return {"capability": payload.capability, "version": version, "rule": payload.rule.model_dump()}


def fingerprint(connection, actor, capability):
    import hashlib
    household, owner = scope(actor, capability)
    actor_id = actor["id"] if CAPABILITIES[capability] == "personal" else None
    rows = execute(connection, """SELECT q.sequence,o.id,o.envelope FROM observations o
        JOIN learning_observation_order q ON q.observation_id=o.id
        WHERE o.household_id=:h AND (:a IS NULL OR o.actor_id=:a) ORDER BY q.sequence""",
        h=household, a=actor_id).mappings()
    relevant = []
    for row in rows:
        try:
            action = json.loads(row["envelope"]).get("action")
        except (ValueError, AttributeError):
            continue
        if action in ACTIONS[capability]:
            relevant.append([row["sequence"], row["id"], row["envelope"]])
    resets = reset_cutoffs(connection, household, owner, capability)
    intervals = [list(r) for r in disabled_intervals(connection, household, owner, capability)]
    manual = overrides(connection, household, owner, capability)
    invalidations = []
    if capability == "measurement.estimate":
        invalidations = [list(row) for row in execute(connection, """SELECT observation_id,sequence,event_time,supersedes
            FROM learning_invalidations WHERE household_id=:h ORDER BY sequence""", h=household)]
    return hashlib.sha256(encode([state(connection, actor, capability), relevant, resets, intervals, manual,
                                  invalidations]).encode()).hexdigest()


def candidate(connection, actor, payload):
    household, owner = scope(actor, payload.capability)
    current = state(connection, actor, payload.capability)
    if not current["enabled"]:
        raise HTTPException(409, "Enable this capability before replaying")
    rule = read_rule(connection, actor, payload.capability, payload.version)
    result = calculate(connection, actor, payload.capability, rule)
    active = calculate(connection, actor, payload.capability, read_rule(connection, actor, payload.capability, current["active_version"]))
    result.update(id=uid(), capability=payload.capability, version=payload.version,
                  comparison={"active_version": current["active_version"], "score": active["score"]})
    execute(connection, "INSERT INTO learning_runs VALUES (:id,:h,:o,:c,:v,:fp,:result)",
            id=result["id"], h=household, o=owner, c=payload.capability, v=payload.version,
            fp=fingerprint(connection, actor, payload.capability), result=encode(result))
    return result


class Activate(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    run_id: str = Field(min_length=1, max_length=128)


def activate(connection, actor, payload):
    row = one(connection, "SELECT * FROM learning_runs WHERE id=:id AND household_id=:h",
              id=payload.run_id, h=actor["household_id"])
    if not row or scope(actor, row["capability"])[1] != row["owner_id"]:
        raise HTTPException(404, "Learning replay not found")
    if row["fingerprint"] != fingerprint(connection, actor, row["capability"]):
        raise HTTPException(409, "Learning evidence changed. Replay again.")
    household, owner = scope(actor, row["capability"])
    execute(connection, """INSERT INTO learning_state VALUES (:h,:o,:c,:v,1)
        ON CONFLICT(household_id,owner_id,capability) DO UPDATE SET active_version=excluded.active_version""",
        h=household, o=owner, c=row["capability"], v=row["version"])
    return {"capability": row["capability"], "active_version": row["version"]}


def permitted_food(connection, household, requested, actual):
    from platform_app.catalog import visible
    visible(connection, "foods", requested, household)
    visible(connection, "foods", actual, household)
    return requested == actual or one(connection, """SELECT id FROM food_relations
        WHERE source_id=:a AND target_id=:r AND kind='satisfies'
        AND (household_id IS NULL OR household_id=:h)""", a=actual, r=requested, h=household) is not None


def effective_preferences(connection, actor, capability):
    """Resolve manual and enabled learned values once for a workflow."""
    household, owner = scope(actor, capability)
    current = state(connection, actor, capability)
    entries = calculate(connection, actor, capability,
        read_rule(connection, actor, capability, current["active_version"]))["preferences"] if current["enabled"] else []
    result = {entry["subject"]: {**entry, "reason": "Previous comparable choices"}
              for entry in entries if entry["value"] is not None}
    for subject, value in overrides(connection, household, owner, capability).items():
        result[subject] = {"value": value, "origin": "manual", "reason": "Saved preference"}
    return result


def explain_preference(connection, actor, capability, subject, available=None, explicit=None, learned=None):
    household, owner = scope(actor, capability)
    validate_subject(connection, household, capability, subject)
    current = state(connection, actor, capability)
    if learned is None:
        preferences = calculate(connection, actor, capability,
            read_rule(connection, actor, capability, current["active_version"]))["preferences"] if current["enabled"] else []
        learned = {p["subject"]: p for p in preferences}
    empty = {"deliberate": 0, "passive": 0}
    result = {"capability": capability, "subject": subject, "enabled": current["enabled"],
              "version": current["active_version"], "value": None, "origin": "insufficient",
              "counts": empty, "confidence": 0, "reason": "Insufficient comparable evidence"}
    if capability == "food.choice":
        if explicit is not None:
            if not permitted_food(connection, household, subject, explicit):
                raise HTTPException(422, "The selected food does not satisfy this requirement")
            return {**result, "value": explicit, "origin": "explicit", "reason": "Explicit choice",
                    "available": available is None or explicit in available}
        allowed = None if available is None else [
            value for value in available if permitted_food(connection, household, subject, value)]
        manual = overrides(connection, household, owner, capability).get(subject)
        if manual:
            return {**result, "value": manual, "origin": "manual", "reason": "Saved personal preference",
                    "available": allowed is None or manual in allowed}
        entry = learned.get(subject)
        if entry:
            result.update(counts=entry["counts"], confidence=entry["confidence"])
            if entry["value"] and allowed is not None and entry["value"] in allowed:
                return {**result, "value": entry["value"], "origin": "learned",
                        "reason": "Previous comparable personal choices"}
        if allowed is None or subject in allowed:
            return {**result, "value": subject, "origin": "curated", "reason": "Requested food"}
        return result
    if capability in ("food.identity", "food.substitution", "measurement.estimate"):
        entry = learned.get(subject)
        if entry:
            result.update(counts=entry["counts"], confidence=entry["confidence"])
            if entry["value"]:
                details = {"estimated": True} if capability == "measurement.estimate" else {}
                return {**result, **details, "value": entry["value"], "origin": "suggested", "requires_confirmation": True,
                        "reason": "Comparable measurements" if details else "Previous approved choices in this context"}
        return result
    if capability == "stock.tracking":
        from platform_app.catalog import visible
        from platform_app.stock import setting
        category = one(connection, """SELECT id FROM food_categories
            WHERE id=:id AND (household_id IS NULL OR household_id=:h)""", id=subject, h=household)
        if category:
            row = one(connection, """SELECT mode FROM stock_settings WHERE household_id=:h
                AND scope='category' AND target=:t""", h=household, t=subject)
            if row and row["mode"]:
                return {**result, "value": row["mode"], "origin": "explicit_category",
                        "reason": "Household tracking setting"}
            manual = overrides(connection, household, owner, capability).get(subject)
            if manual:
                return {**result, "value": manual, "origin": "manual", "reason": "Saved category preference"}
            entry = learned.get(subject)
            if entry:
                result.update(counts=entry["counts"], confidence=entry["confidence"])
                if entry["value"]:
                    return {**result, "value": entry["value"], "origin": "learned",
                            "reason": "Previous comparable category choices"}
            return result
        food = visible(connection, "foods", subject, household)
        mode, origin, _ = setting(connection, household, subject)
        if origin in ("food", "category"):
            return {**result, "value": mode, "origin": "explicit_" + origin, "reason": "Household tracking setting"}
        manual = overrides(connection, household, owner, capability).get(food["category_id"])
        if manual:
            return {**result, "value": manual, "origin": "manual_category", "reason": "Saved category preference"}
        entry = learned.get(food["category_id"])
        if entry and entry["value"]:
            return {**result, "value": entry["value"], "origin": "learned_category",
                    "counts": entry["counts"], "confidence": entry["confidence"],
                    "reason": "Previous comparable category choices"}
        return {**result, "value": mode, "origin": origin,
                "reason": "No curated tracking default" if origin == "unknown" else "Curated tracking default"}
    if capability == "display.personal_units":
        if subject != "personal.units":
            manual = overrides(connection, household, owner, capability).get(subject)
            if manual:
                return {**result, "value": manual, "origin": "manual", "reason": "Saved personal display unit"}
            activity, kind, target = parse_subject(subject, "display", 3)
            if kind == "food":
                category = one(connection, "SELECT category_id FROM foods WHERE id=:id", id=target)
                fallback = overrides(connection, household, owner, capability).get(
                    subject_key("display", activity, "category", category["category_id"])) if category and category["category_id"] else None
                if fallback:
                    return {**result, "value": fallback, "origin": "manual_category", "reason": "Saved personal category display unit"}
        row = one(connection, "SELECT mode FROM personal_display_preferences WHERE user_id=:a", a=actor["id"])
        if row:
            return {**result, "value": row["mode"], "origin": "explicit_personal", "reason": "Saved personal units"}
        manual = overrides(connection, household, owner, capability).get(subject)
        if manual:
            return {**result, "value": manual, "origin": "manual", "reason": "Saved personal preference"}
        return {**result, "value": "original", "origin": "curated", "reason": "Original author units"}
    if capability == "purchase.size":
        food, unit, food_state, basis = parse_subject(subject, "purchase", 4)
        row = one(connection, """SELECT size FROM purchase_defaults WHERE household_id=:h
            AND food_id=:f AND unit=:u AND state=:s AND basis=:b""",
            h=household, f=food, u=unit, s=food_state, b=basis)
        if row:
            return {**result, "value": row["size"], "origin": "explicit_household",
                    "reason": "Saved household purchase size"}
    if capability == "measurement.accounting":
        food, food_state, basis = parse_subject(subject, "accounting", 3)
        row = one(connection, """SELECT unit FROM measurement_preferences WHERE household_id=:h
            AND food_key=:f AND state=:s AND basis=:b""", h=household, f=food, s=food_state, b=basis)
        if row:
            return {**result, "value": row["unit"], "origin": "explicit_household",
                    "reason": "Saved household accounting unit"}
    manual = overrides(connection, household, owner, capability).get(subject)
    if manual:
        return {**result, "value": manual, "origin": "manual", "reason": "Saved preference"}
    entry = learned.get(subject)
    if entry:
        result.update(counts=entry["counts"], confidence=entry["confidence"])
        if entry["value"] is not None:
            return {**result, "value": entry["value"], "origin": "learned", "reason": "Previous comparable choices"}
    if capability == "cook.optional":
        return {**result, "value": "include", "origin": "curated", "reason": "Optional ingredients start selected"}
    return result


def learning_events(connection, actor, capability):
    household, _ = scope(actor, capability)
    actor_id = actor["id"] if CAPABILITIES[capability] == "personal" else None
    for sequence, identity, key, event in observations(connection, household, actor_id):
        if event.action in ACTIONS[capability]:
            item = extract(connection, household, capability, key, event, identity)
            yield identity, event, item.subject if item else None


def export_learning(connection, actor, capability, subject=None):
    household, owner = scope(actor, capability)
    if subject is not None:
        validate_subject(connection, household, capability, subject)
    events = [{"id": identity, "subject": key, **event.model_dump(mode="json")}
              for identity, event, key in learning_events(connection, actor, capability)
              if subject is None or key == subject]
    rules = [{"version": row["version"], "rule": json.loads(row["rule"])} for row in execute(connection,
        """SELECT version,rule FROM learning_rules WHERE household_id=:h AND owner_id=:o
        AND capability=:c ORDER BY version""", h=household, o=owner, c=capability).mappings()]
    return {"version": 1, "capability": capability, "scope": CAPABILITIES[capability],
            "state": state(connection, actor, capability), "rules": [{"version": 1, "rule": Rule().model_dump()}, *rules],
            "observations": events, "overrides": {s: v for s, v in overrides(connection, household, owner, capability).items()
                                                 if subject is None or s == subject},
            "resets": [s for s in reset_cutoffs(connection, household, owner, capability)
                       if subject is None or s == subject]}


def delete_learning(connection, actor, payload):
    household, owner = scope(actor, payload.capability)
    validate_subject(connection, household, payload.capability, payload.subject)
    selected = [(identity, event) for identity, event, subject in learning_events(connection, actor, payload.capability)
                if subject == payload.subject]
    for identity, event in selected:
        if payload.capability == "measurement.estimate":
            row = one(connection, """SELECT m.payload,q.sequence FROM measurement_evidence m
                JOIN learning_observation_order q ON q.observation_id=:o
                WHERE m.id=:id AND m.household_id=:h""", o=identity, id=event.result, h=household)
            supersedes = json.loads(row["payload"]).get("supersedes") if row else None
            if supersedes:
                # Keep only the invalidation when deleting the correction's learning data.
                execute(connection, "INSERT INTO learning_invalidations VALUES (:h,:o,:n,:time,:s)",
                        h=household, o=identity, n=row["sequence"], time=event.time.isoformat(), s=supersedes)
        execute(connection, "DELETE FROM observations WHERE id=:id", id=identity)
    # Candidate snapshots and cached responses can contain the deleted evidence.
    execute(connection, """DELETE FROM learning_runs WHERE household_id=:h AND owner_id=:o AND capability=:c""",
            h=household, o=owner, c=payload.capability)
    actor_id = actor["id"] if CAPABILITIES[payload.capability] == "personal" else None
    execute(connection, """UPDATE learning_operations SET response=:redacted WHERE
        (:a IS NULL OR actor_id=:a) AND actor_id IN (SELECT id FROM users WHERE household_id=:h)
        AND json_extract(response,'$.capability')=:c AND
        (json_type(response,'$.preferences') IS NOT NULL OR
         (json_extract(response,'$.subject')=:s AND json_type(response,'$.value') IS NOT NULL))""",
        a=actor_id, h=household, c=payload.capability, s=payload.subject, redacted=encode({"_deleted": True}))
    reset(connection, actor, payload)
    return {"capability": payload.capability, "subject": payload.subject, "deleted": len(selected)}

def list_preferences(connection, actor, capability):
    household, owner = scope(actor, capability)
    current = state(connection, actor, capability)
    entries = calculate(connection, actor, capability,
        read_rule(connection, actor, capability, current["active_version"]))["preferences"] if current["enabled"] else []
    learned = {item["subject"]: item for item in entries}
    subjects = set(learned) | set(overrides(connection, household, owner, capability))
    subjects.update(reset_cutoffs(connection, household, owner, capability))
    if capability == "display.personal_units":
        subjects.add("personal.units")
    if capability == "purchase.size":
        for row in execute(connection, """SELECT food_id,unit,state,basis FROM purchase_defaults
                WHERE household_id=:h""", h=household).mappings():
            subjects.add(subject_key("purchase", row["food_id"], row["unit"], row["state"], row["basis"]))
    if capability == "measurement.accounting":
        for row in execute(connection, """SELECT food_key,state,basis FROM measurement_preferences
                WHERE household_id=:h""", h=household).mappings():
            subjects.add(subject_key("accounting", row["food_key"], row["state"], row["basis"]))
    preferences = []
    for subject in sorted(subjects):
        try:
            explanation = explain_preference(connection, actor, capability, subject, learned=learned)
        except HTTPException as exc:
            if exc.status_code == 404:
                continue
            raise
        entry = learned.get(subject)
        explanation["candidate"] = entry["value"] if entry else None
        if entry and explanation["origin"] in ("insufficient", "curated"):
            explanation.update(counts=entry["counts"], confidence=entry["confidence"])
            if entry["value"] and capability == "food.choice":
                explanation["reason"] = "Previous comparable personal choices; availability is checked when choosing"
        preferences.append(explanation)
    versions = [{"version": 1, "rule": Rule().model_dump()}]
    versions.extend({"version": row["version"], "rule": json.loads(row["rule"])} for row in execute(connection,
        """SELECT version,rule FROM learning_rules WHERE household_id=:h AND owner_id=:o
        AND capability=:c ORDER BY version""", h=household, o=owner, c=capability).mappings())
    return {"capability": capability, "scope": CAPABILITIES[capability], **current,
            "versions": versions, "preferences": preferences}

def install(app, authenticate, engine):
    @app.get("/api/learning")
    def learning_status(actor=Depends(authenticate)):
        from platform_app.database import read_transaction
        with read_transaction(engine) as connection:
            return {cap: {**state(connection, actor, cap), "scope": kind}
                    for cap, kind in CAPABILITIES.items()}

    @app.get("/api/learning/preferences")
    def preferences(capability: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return list_preferences(connection, actor, capability)

    @app.get("/api/learning/export")
    def export(capability: str, subject: str | None = None, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return export_learning(connection, actor, capability, subject)

    @app.post("/api/learning/delete")
    def delete(payload: Subject, actor=Depends(authenticate)):
        with write_transaction(engine) as connection:
            return operation(connection, actor, payload, "delete",
                             lambda: delete_learning(connection, actor, payload))

    @app.get("/api/learning/explain")
    def explain(capability: str, subject: str, available: list[str] | None = Query(default=None),
                explicit: str | None = None, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return explain_preference(connection, actor, capability, subject, available, explicit)

    @app.post("/api/learning/rules")
    def add_rule(payload: RuleCreate, actor=Depends(authenticate)):
        with write_transaction(engine) as connection:
            return operation(connection, actor, payload, "rules",
                             lambda: create_rule(connection, actor, payload))

    @app.post("/api/learning/replay")
    def replay_rule(payload: Replay, actor=Depends(authenticate)):
        with write_transaction(engine) as connection:
            return operation(connection, actor, payload, "replay",
                             lambda: candidate(connection, actor, payload))

    @app.post("/api/learning/override")
    def save_override(payload: Override, actor=Depends(authenticate)):
        with write_transaction(engine) as connection:
            return operation(connection, actor, payload, "override",
                             lambda: override(connection, actor, payload))

    @app.post("/api/learning/control")
    def control_capability(payload: Control, actor=Depends(authenticate)):
        with write_transaction(engine) as connection:
            return operation(connection, actor, payload, "control",
                             lambda: control(connection, actor, payload))

    @app.post("/api/learning/reset")
    def reset_subject(payload: Subject, actor=Depends(authenticate)):
        with write_transaction(engine) as connection:
            return operation(connection, actor, payload, "reset",
                             lambda: reset(connection, actor, payload))

    @app.post("/api/learning/activate")
    def activate_rule(payload: Activate, actor=Depends(authenticate)):
        with write_transaction(engine) as connection:
            return operation(connection, actor, payload, "activate",
                             lambda: activate(connection, actor, payload))