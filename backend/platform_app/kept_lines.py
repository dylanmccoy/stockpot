"""Which lines of another version of a recipe are the household's own lines, for whatever names them by ID.

A refresh or a regeneration reads every line anew. A line with the same words is still the same one, so it keeps its
ID and the links that a diagram has to it.
"""

from collections import defaultdict

LINES = {"ingredients": "ingredient_groups", "steps": "instruction_groups"}


def _by_words(document, field):
    """The lines by their words, each with the title that it stands under."""
    titles = {group["id"]: group["title"] for group in document.get(LINES[field], [])}
    found = defaultdict(list)
    for line in document.get(field, []):
        found[line["text"]].append((titles.get(line.get("group")), line))
    return found


def _headings(lines):
    return {title for alike in lines.values() for title, _ in alike}


def _pairs(own, new, before, after):
    """Pairs of lines that all have the same words. Where it is not clear which one is meant there is no pair.

    `before` and `after` are all headings of either side. A line under a part that both have may be a new one, beside
    the old one that got other words. Only a heading that took the place of another says nothing.
    """
    if len(own) == len(new) == 1 and own[0][0] not in after and new[0][0] not in before:
        return [(own[0][1], new[0][1])]
    found = []
    for title in {title for title, _ in own}:
        mine, theirs = ([line for under, line in side if under == title] for side in (own, new))
        if len(mine) == len(theirs):
            found += zip(mine, theirs, strict=True)
    return found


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
        own, new = _by_words(household, field), _by_words(incoming, field)
        before, after = _headings(own), _headings(new)
        for words in own.keys() & new.keys():
            for mine, line in _pairs(own[words], new[words], before, after):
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
