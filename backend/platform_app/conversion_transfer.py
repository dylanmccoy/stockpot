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
from platform_app.recipes import canonical_reading

# What an input takes from its source. A custom factor is scaling, and stays.
AMOUNTS = ("quantity", "fraction", "remainder")


def placed(text, known=None):
    """Step text without markers, and where in that text each marker sat. `known` limits what counts as one."""
    plain, markers, end = "", Counter(), 0
    for match in MARKER.finditer(text):
        if known is not None and match[1] not in known:
            continue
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
    if line is None:
        return None
    reading = line.get("interpretation")
    return line["text"], reading and canonical_reading(reading), bool(line.get("unresolved"))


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
    """IDs the recipe's own lines, groups and readings hold, which no action or result may reuse."""
    found = {item["id"] for field in ("ingredients", "steps", "ingredient_groups", "instruction_groups")
             for item in document.get(field, [])}
    for line in document.get("ingredients", []):
        for requirement in (line.get("interpretation") or {}).get("requirements", []):
            found |= {item["id"] for item in [requirement, *requirement["choices"]] if item.get("id")}
    return found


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


def _lost_result(actions, carried, ours, theirs):
    """Our change to give up so no link changes producer or unit, and no fraction loses its amount."""
    def made(graph):
        return {o["id"]: (i, o) for i, a in graph.items() for o in a["outputs"]}
    draft, mine, latest = made(actions), made(ours), made(theirs)
    for identity, action in actions.items():
        for item in action["inputs"]:
            want = (mine if identity in carried else latest).get(item["source_id"])
            if item["source"] != "output" or want is None:
                continue
            have = draft.get(item["source_id"])
            amount = any(item.get(n) not in (None, False) for n in AMOUNTS)
            if have is None:
                bad = item.get("fraction") is not None
            else:
                bad = have[0] != want[0] or amount and (have[1].get("unit") != want[1].get("unit")) or (
                    item.get("fraction") is not None and have[1].get("quantity") is None)
            if bad:
                return (identity if identity in carried else want[0]), "The result it uses or makes differs in the latest version."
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
                carried.add(identity)
        if kept is not None:
            actions[identity] = copy.deepcopy(kept)

    # A combination that cannot be saved falls back to the latest revision's side.
    # Every fallback finishes before amounts are settled, so none restores a stripped one.
    def give_up(identity, reason):
        carried.discard(identity)
        mine = ours.get(identity)
        conflicts.append(_conflict("action", identity, (mine or base[identity])["label"], reason, mine, theirs.get(identity)))
        if identity in theirs:
            actions[identity] = copy.deepcopy(theirs[identity])
        else:
            del actions[identity]

    def problem():
        if caught := sorted(_cycle(actions) & carried):
            return caught[-1], "Together the two versions would make an action depend on itself."
        return _collision(actions, carried, _identities(latest)) or _lost_result(actions, carried, ours, theirs)

    while found := problem():
        give_up(*found)

    # One ingredient's total and shares are decided together, so no amount outlives its total.
    def shares(graph, ingredient):
        return [{"action_id": identity, "label": action["label"],
                 **{name: item.get(name) for name in AMOUNTS if item.get(name) not in (None, False)}}
                for identity, action in graph.items() for item in action["inputs"]
                if item["source"] == "ingredient" and item["source_id"] == ingredient]

    def allocation(graph, graph_totals, ingredient):
        held = {}
        for share in shares(graph, ingredient):
            held.setdefault(share["action_id"], []).append({k: v for k, v in share.items() if k in AMOUNTS})
        return graph_totals.get(ingredient), held

    totals = {}
    used = [item["source_id"] for graph in (ours, base) for action in graph.values() for item in action["inputs"] if item["source"] == "ingredient"]
    for identity in dict.fromkeys([*our_totals, *their_totals, *base_totals, *used]):
        before, mine, now = (allocation(*side, identity) for side in ((base, base_totals), (ours, our_totals), (theirs, their_totals)))
        totals[identity] = mine[0] if now[0] == before[0] else now[0]
        if mine in (before, now):
            continue
        removed = identity not in lines
        changed = removed or _reading(lines[identity]) != _reading(old_lines.get(identity))
        mixed = mine[0] != now[0] and not (before[0] is None and None in (mine[0], now[0])) and (
            now[0] != before[0] or any(now[1].get(a) != mine[1].get(a) for a in actions if a not in carried))
        if not changed and not mixed:
            continue
        stale = changed and now == before
        totals[identity] = None if stale else now[0]
        conflicts.append(_conflict("allocation", identity, old_lines.get(identity, {}).get("text", identity),
            "This ingredient was removed." if removed else "This ingredient's wording or reading changed." if changed
            else "Both versions changed this total or its shares.",
            {"total": mine[0], "shares": shares(ours, identity)}, lines.get(identity, {}).get("text")))
        key = ("ingredient", identity)
        for name, action in actions.items():
            if name in carried or stale:
                action["inputs"] = [_without_amounts(i) if (i["source"], i["source_id"]) == key else i for i in action["inputs"]
                                    if not (removed and (i["source"], i["source_id"]) == key)]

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
        subject = old["id"].partition(":")[2]
        if old["kind"] == "action":
            return theirs.get(subject) or steps.get((old["previous"] or {}).get("step_id"), {}).get("text")
        line = old["previous"]["line_id"] if old["kind"] == "passage" else subject
        return (steps.get(line) or lines.get(line) or {}).get("text")

    _still_unsettled(conflicts, unsettled, current)
    return document, kept_passages, matches, conflicts
