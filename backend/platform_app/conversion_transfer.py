"""Carry a review's corrections from its pinned source onto a later revision.

A three-way merge by stable ID: the pinned source is the base, the corrected draft one
side and the latest revision the other. Wording, title, groups and components always come
from the latest revision. Nothing is matched by label. Pure, so a preview and the
confirmation that follows it agree.

`merge` is the whole interface.
"""
from collections import Counter
import copy
import hashlib

from platform_app.amount_evidence import MARKER

# What an input takes from its source. A custom factor is scaling, and stays.
AMOUNTS = ("quantity", "fraction", "remainder")


def placed(text):
    """Step text without markers, and where in that text each marker sat."""
    plain, markers, end = "", Counter(), 0
    for match in MARKER.finditer(text):
        plain += text[end:match.start()]
        markers[(len(plain.strip()), match[1])] += 1
        end = match.end()
    return (plain + text[end:]).strip(), markers


def _with_markers(plain, markers):
    """The inverse of `placed`."""
    text, end = "", 0
    for (position, token), count in sorted(markers.items()):
        text += plain[end:position] + f" [{token}]" * count
        end = position
    return (text + plain[end:]).strip()


def _graph(document):
    graph = document.get("engineering") or {"totals": [], "actions": []}
    return ({action["id"]: action for action in graph["actions"]},
            {total["ingredient_id"]: total for total in graph["totals"]})


def _references(action):
    """Each inline reference this action declares, with the source it names."""
    found = [(item["reference"], (item["source"], item["source_id"])) for item in action["inputs"] if item.get("reference")]
    return found + [(item["reference"], ("output", item["id"])) for item in action["outputs"] if item.get("reference")]


def _reading(line):
    return None if line is None else (line["text"], line.get("interpretation"), bool(line.get("unresolved")))


def _conflict(kind, subject, label, reason, previous, current):
    return {"id": f"{kind}:{subject}", "kind": kind, "label": label, "reason": reason,
            "previous": previous, "current": current, "resolution": None}


def _cycle(actions):
    """The actions caught in a dependency cycle, if any."""
    producer = {output["id"]: identity for identity, action in actions.items() for output in action["outputs"]}
    pending = {identity: {prior for prior in action["prerequisites"] if prior in actions}
               | {producer[item["source_id"]] for item in action["inputs"]
                  if item["source"] == "output" and item["source_id"] in producer}
               for identity, action in actions.items()}
    while ready := [identity for identity, priors in pending.items() if not priors & pending.keys()]:
        for identity in ready:
            del pending[identity]
    return set(pending)


def _without_amounts(item):
    return {key: value for key, value in item.items() if key not in AMOUNTS} | {"remainder": False}


def _identities(document):
    """IDs the recipe's own lines and groups hold, which no action or result may reuse."""
    return {item["id"] for field in ("ingredients", "steps", "ingredient_groups", "instruction_groups")
            for item in document.get(field, [])}


def _collision(actions, carried, taken):
    """The first carried action that cannot be saved beside the others, and why."""
    taken, names, sources = set(taken), {}, {}
    for identity in sorted(actions, key=lambda identity: identity in carried):
        own = [identity, *(output["id"] for output in actions[identity]["outputs"])]
        found = _references(actions[identity])
        if identity in carried:
            if len(set(own)) != len(own) or taken & set(own):
                return identity, "Its action or result ID is already used by another action."
            if any(names.get(token, key) != key or sources.get(key, token) != token for token, key in found):
                return identity, "Its inline reference is already used by another action."
        taken.update(own)
        for token, key in found:
            names.setdefault(token, key)
            sources.setdefault(key, token)
    return None


def _still_unsettled(conflicts, unsettled, current):
    """Keep what the cook has not dealt with from the last transfer."""
    found = {item["id"]: item for item in conflicts}
    for old in unsettled:
        new = found.get(old["id"])
        if new is None:
            conflicts.append({**old, "current": current(old)})
        elif old["kind"] == "allocation" and new["previous"]["total"] is None and not any(
                name in share for share in new["previous"]["shares"] for name in AMOUNTS):
            # The draft holds only the links left by the last transfer. The amounts are in the older record.
            new["previous"] = old["previous"]


def merge(source, corrected, passages, latest, unsettled=()):
    """Return the new draft, the passages it keeps, what carried over and what needs the reviewer.

    `unsettled` holds conflicts an earlier transfer raised that nobody has resolved.
    """
    steps = {line["id"]: line for line in latest.get("steps", [])}
    lines = {line["id"]: line for line in latest.get("ingredients", [])}
    old_steps = {line["id"]: line for line in source.get("steps", [])}
    old_lines = {line["id"]: line for line in source.get("ingredients", [])}
    base, base_totals = _graph(source)
    ours, our_totals = _graph(corrected)
    theirs, their_totals = _graph(latest)
    conflicts, matches, carried = [], [], set()
    changed_amounts = {}

    def step_kept(identity):
        return identity in steps and identity in old_steps and (
            placed(steps[identity]["text"])[0] == placed(old_steps[identity]["text"])[0])

    # Actions.
    actions = {}
    for identity in dict.fromkeys([*ours, *theirs, *base]):
        before, mine, now = base.get(identity), ours.get(identity), theirs.get(identity)
        kept = now
        if mine != before and mine != now:
            label = (mine or before)["label"]
            step = (mine or before)["step_id"]
            current = now or steps.get(step, {}).get("text")
            if now != before:
                conflicts.append(_conflict("action", identity, label, "Both versions changed this action.", mine, current))
            elif mine is not None and not step_kept(mine["step_id"]):
                conflicts.append(_conflict("action", identity, label, "Its step changed or was removed.", mine, current))
            else:
                kept = mine
                if mine is not None:
                    carried.add(identity)
        if kept is not None:
            actions[identity] = copy.deepcopy(kept)

    # Allocations whose ingredient changed keep their links and lose their amounts.
    def shares(graph, ingredient):
        return [{"action_id": identity, "label": action["label"],
                 **{name: item.get(name) for name in AMOUNTS if item.get(name) not in (None, False)}}
                for identity, action in graph.items() for item in action["inputs"]
                if item["source"] == "ingredient" and item["source_id"] == ingredient]

    totals = {}
    for identity in dict.fromkeys([*our_totals, *their_totals, *base_totals]):
        before, mine, now = base_totals.get(identity), our_totals.get(identity), their_totals.get(identity)
        totals[identity] = now
        if mine != before and mine != now and now == before:
            totals[identity] = mine
        elif mine != before and mine != now:
            conflicts.append(_conflict("allocation", identity, old_lines.get(identity, {}).get("text", identity),
                "Both versions changed this total.", {"total": mine, "shares": shares(ours, identity)},
                lines.get(identity, {}).get("text")))
    used = [item["source_id"] for action in ours.values() for item in action["inputs"] if item["source"] == "ingredient"]
    for identity in dict.fromkeys([*our_totals, *used]):
        removed = identity not in lines
        if not removed and _reading(lines[identity]) == _reading(old_lines.get(identity)):
            continue
        mine = {"total": our_totals.get(identity), "shares": shares(ours, identity)}
        if mine == {"total": base_totals.get(identity), "shares": shares(base, identity)}:
            continue
        reason = "This ingredient was removed." if removed else "This ingredient's wording or reading changed."
        conflicts = [item for item in conflicts if item["id"] != "allocation:" + identity]
        conflicts.append(_conflict("allocation", identity, old_lines.get(identity, {}).get("text", identity),
                                   reason, mine, lines.get(identity, {}).get("text")))
        if their_totals.get(identity) == base_totals.get(identity):
            totals.pop(identity, None)
        changed_amounts[identity] = removed

    # A combination that cannot be saved falls back to the latest revision's side.
    def give_up(identity, reason):
        carried.discard(identity)
        conflicts.append(_conflict("action", identity, ours[identity]["label"], reason, ours[identity],
                                   theirs.get(identity)))
        if identity in theirs:
            actions[identity] = copy.deepcopy(theirs[identity])
        else:
            del actions[identity]

    while caught := sorted(_cycle(actions) & carried):
        give_up(caught[-1], "Together the two versions would make an action depend on itself.")
    while clash := _collision(actions, carried, _identities(latest)):
        give_up(*clash)

    # A changed ingredient leaves its amounts behind. With no total left, nobody may keep one.
    for ingredient, removed in changed_amounts.items():
        key = ("ingredient", ingredient)
        for identity, action in actions.items():
            if identity not in carried and totals.get(ingredient) is not None:
                continue
            action["inputs"] = [_without_amounts(item) if (item["source"], item["source_id"]) == key else item
                                for item in action["inputs"]
                                if not (removed and (item["source"], item["source_id"]) == key)]
    # A fraction is refused without its total, whichever side dropped the total.
    known = {("ingredient", identity) for identity, total in totals.items() if total is not None}
    known |= {("output", output["id"]) for action in actions.values() for output in action["outputs"]
              if output.get("quantity") is not None}
    for identity, action in actions.items():
        for number, item in enumerate(action["inputs"]):
            key = (item["source"], item["source_id"])
            if item.get("fraction") is None or key in known:
                continue
            action["inputs"][number] = _without_amounts(item)
            if identity in carried and "allocation:" + key[1] not in {found["id"] for found in conflicts}:
                conflicts.append(_conflict("action", identity, action["label"],
                    "Its fraction needs a total that is no longer there.", ours[identity], theirs.get(identity)))

    order = {identity: number for number, identity in enumerate(steps)}
    ordered = sorted(actions.values(), key=lambda action: order.get(action["step_id"], len(order)))

    # Passages.
    kept_passages = []
    for passage in passages:
        line, ingredient = passage["line_id"], passage["ingredient_id"]
        now = steps.get(line) or lines.get(line)
        unchanged = now is not None and ingredient in lines and (
            step_kept(line) if line in steps else now["text"] == old_lines.get(line, {}).get("text"))
        if unchanged and passage["text"] in now["text"]:
            kept_passages.append(passage)
            matches.append({"kind": "passage", "id": f"{ingredient}:{line}", "label": passage["text"]})
        else:
            words = hashlib.sha256(passage["text"].encode()).hexdigest()[:8]
            conflicts.append(_conflict("passage", f"{ingredient}:{line}:{words}", passage["text"],
                                       "The marked line changed or was removed.", passage,
                                       now and now["text"]))

    document = copy.deepcopy(latest)
    declared = {token for action in ordered for token, _ in _references(action)}
    for step in document.get("steps", []):
        if not step_kept(step["id"]):
            continue
        mine = next((line["text"] for line in corrected.get("steps", []) if line["id"] == step["id"]), "")
        plain, markers = placed(step["text"])
        added = Counter({key: count for key, count in (placed(mine)[1] - placed(old_steps[step["id"]]["text"])[1]).items()
                         if key[1] in declared and not markers[key]})
        if added:
            step["text"] = _with_markers(plain, markers + added)
    kept_totals = [total for total in totals.values() if total is not None]
    graph = {"complete": False, "totals": kept_totals, "actions": ordered}
    document["engineering"] = graph
    matches = ([{"kind": "action", "id": identity, "label": actions[identity]["label"]}
                for identity in actions if identity in carried]
               + [{"kind": "allocation", "id": identity, "label": old_lines.get(identity, {}).get("text", identity)}
                  for identity, total in totals.items()
                  if total is not None and total == our_totals.get(identity) != base_totals.get(identity)]
               + matches)

    def current(old):
        subject = old["id"].split(":")[1]
        if old["kind"] == "action":
            return theirs.get(subject) or steps.get((old["previous"] or {}).get("step_id"), {}).get("text")
        line = old["previous"]["line_id"] if old["kind"] == "passage" else subject
        return (steps.get(line) or lines.get(line) or {}).get("text")

    _still_unsettled(conflicts, unsettled, current)
    return document, kept_passages, matches, conflicts
