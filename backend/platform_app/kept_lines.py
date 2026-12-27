"""Which lines of another version of a recipe are the household's own lines, for whatever names them by ID.

A refresh or a regeneration reads every line anew. A line with the same words is still the same one, so it keeps its
ID and the links that a diagram has to it.
"""

from collections import Counter, defaultdict

LINES = {"ingredients": "ingredient_groups", "steps": "instruction_groups"}


def _headed(document, field):
    """Each line with the title that it stands under, or None."""
    titles = {group["id"]: group["title"] for group in document.get(LINES[field], [])}
    return [(titles.get(line.get("group")), line) for line in document.get(field, [])]


def _parts(lines):
    """How often each part has which words."""
    found = defaultdict(Counter)
    for title, line in lines:
        found[title][line["text"]] += 1
    return dict(found)


def _came(title, before, after):
    """The lines that a part has now beyond those it had."""
    return after[title] - before.get(title, Counter())


def _homes(part, words, before, after):
    """The headings under which that part of the old version stands now: where most of its other lines came to."""
    others = Counter({each: count for each, count in before[part].items() if each != words})
    held = {title: ((after[title] if title == part else _came(title, before, after)) & others).total() for title in after}
    most = max(held.values())
    found = {title for title, count in held.items() if most and count == most}
    if part in after:
        return found | {part}
    return found or after.keys() - before.keys() or after.keys()


def _pairs(own, new):
    """Pairs of lines with the same words, and only where it is clear which one is meant.

    Under one heading they pair in their order. One that now stands elsewhere is the old one, unless the part it came
    from has a line too many. That can be the old one in other words, and then this one is new.
    """
    before, after = _parts(own), _parts(new)
    extra = Counter(line["text"] for _, line in new) - Counter(line["text"] for _, line in own)
    for words in {line["text"] for _, line in own} & {line["text"] for _, line in new}:
        mine, theirs = ([each for each in side if each[1]["text"] == words] for side in (own, new))
        for title in before.keys() & after.keys():
            if before[title][words] == after[title][words]:
                here, there = ([line for under, line in side if under == title] for side in (mine, theirs))
                yield from zip(here, there, strict=True)
                mine, theirs = ([each for each in side if each[0] != title] for side in (mine, theirs))
        if len(mine) == len(theirs) == 1:
            (part, line), (now, other) = mine[0], theirs[0]
            if not any(_came(title, before, after) & extra for title in _homes(part, words, before, after) - {now}):
                yield line, other


def _links(document):
    """Each place where the diagram names a line, as the part that holds it and its key."""
    graph = document.get("engineering") or {"totals": [], "actions": []}
    for total in graph["totals"]:
        yield total, "ingredient_id"
    for action in graph["actions"]:
        yield action, "step_id"
        for item in action["inputs"]:
            if item["source"] == "ingredient":
                yield item, "source_id"


def keep(household, incoming):
    """Give each incoming line with the words of a household line the ID of that one, also in the incoming diagram."""
    ids = {}
    for field in LINES:
        for mine, line in list(_pairs(_headed(household, field), _headed(incoming, field))):
            ids[line["id"]] = mine["id"]
            line["id"] = mine["id"]
            reading = mine.get("interpretation") or {}
            # Without it the line would look like one whose food somebody removed.
            if reading.get("automatic") and not line.get("interpretation"):
                line["interpretation"] = reading
    for part, key in _links(incoming):
        part[key] = ids.get(part[key], part[key])


def lost(before, after):
    """The lines that the diagram of `after` named in `before` and names no more, by the field that held them."""
    now = {line["id"] for field in LINES for line in after.get(field, [])}
    named = {part[key] for part, key in _links(after)}
    return {field: gone for field in LINES
            if (gone := [line["text"] for line in before.get(field, []) if line["id"] in named - now])}
