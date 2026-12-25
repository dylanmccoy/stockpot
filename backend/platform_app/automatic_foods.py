"""Gives the lines of a recipe their foods when it is saved, where the wording proves them.

Such a reading is marked `automatic`, so nothing takes its foods for the cook's choice. The mark holds only while
the reading is what this module saved. Once a person changes it, it is theirs and is never touched again.
"""
from copy import deepcopy

from fastapi import HTTPException

from platform_app import operations
from platform_app.database import read_transaction
from platform_app.engineering import check_total
from platform_app.ingredient_backup import read_line
from platform_app.ingredient_models import identify_interpretation
from platform_app.line_foods import asks_for


def read_first(engine, actor, key, action, data, documents):
    """Read the lines that a save may match, before it holds the lock that every other save waits for.

    `documents(connection)` returns the recipe to save and the one it replaces, or None. A repeated save reads
    nothing. One that `documents` refuses reads nothing either, and the write says why.
    """
    try:
        with read_transaction(engine) as connection:
            if operations.prior(connection, actor, key, action, data) is not None:
                return {}
            document, previous = documents(connection)
    except HTTPException:
        return {}
    old, decided = _known(previous)
    wanted = {line["text"] for line in document["ingredients"]
              if _open(line, old.get(line.get("id")), decided) or _unproven(line, old.get(line.get("id")))}
    return {text: read_line(text).model_dump() for text in wanted}


def settle(connection, household, document, previous, read):
    """Match the open lines of a recipe that is being saved, and clear each mark that no longer holds.

    Returns the lines and how many foods found no match. Without `read` nothing is matched.
    """
    old, decided = _known(previous)
    graph = document.get("engineering") or {}
    totals = {total["ingredient_id"]: total for total in graph.get("totals", [])} if graph.get("complete") else {}
    foods, lines, unmatched = None, [], 0
    for line in document["ingredients"]:
        sent, before = line.get("interpretation"), old.get(line["id"])
        ours = _ours(sent, before)
        result = sent
        if read is not None and _open(line, before, decided):
            if foods is None:
                from platform_app.food_resolution import Foods  # It imports `recipes`, which imports this module.
                foods = Foods(connection, household, drafts=False)
            result, missing = _match(foods, line["text"], read.get(line["text"]) or {})
            if result and line["id"] in totals and not _fits(totals[line["id"]], line, result, document):
                result, missing = None, _choices(result)
            if sent and not ours and not (result and _same(sent, result)):
                result, missing = _unmarked(sent), 0
            unmatched += missing
        elif sent and sent.get("automatic"):
            if not ours:
                result = _unmarked(sent)
            elif read is not None and sent["source_text"] != line["text"]:
                result = None  # The words are now those of a line without a match.
        lines.append({**{field: value for field, value in line.items() if field != "interpretation"},
                      **({"interpretation": result} if result else {})})
    return lines, unmatched


def read_new(engine, actor, text):
    """The reading that a save of this new line would store, foods and all, or what the reader makes of it without any."""
    reading = read_line(text).model_dump()
    from platform_app.food_resolution import Foods  # It imports `recipes`, which imports this module.
    with read_transaction(engine) as connection:
        result, _ = _match(Foods(connection, actor["household_id"], drafts=False), text, reading)
    result = result or {**reading, "source_text": text}
    # These IDs would name nothing that was saved.
    return {**result, "requirements": [{**need, "id": None, "choices": [{**choice, "id": None} for choice in need["choices"]]}
                                       for need in result["requirements"]]}


def found_foods(connection, household, document, read):
    """The foods that the wording of each line proves, by its words, where the cook sent one without saying how it was
    chosen. Nobody has to have chosen those. `read` has what `read_first` read."""
    words = {line["text"] for line in document["ingredients"] if read and line["text"] in read
             and line.get("interpretation") and not line["interpretation"].get("automatic")}
    if not words:
        return {}
    from platform_app.food_resolution import Foods
    foods = Foods(connection, household, drafts=False)
    matches = {text: _match(foods, text, read[text])[0] or {"requirements": []} for text in words}
    return {text: {choice.get("food_id") for need in match["requirements"] for choice in need["choices"]}
            for text, match in matches.items()}


def as_unread(line):
    """A line without its automatic reading, for whatever must not take a match for somebody's edit."""
    automatic = (line.get("interpretation") or {}).get("automatic")
    return {name: value for name, value in line.items() if not (automatic and name == "interpretation")}


def _known(previous):
    """The saved lines by ID, and the wording of each that has no automatic reading.

    There a person chose or removed a food, nothing matched, or the recipe is older than the matching.
    """
    lines = (previous or {}).get("ingredients", [])
    return ({line["id"]: line for line in lines},
            {line["text"] for line in lines if not (line.get("interpretation") or {}).get("automatic")})


def _unproven(line, before):
    """Whether a reading of the cook has a new food and does not say how it was chosen, so the app may have found it."""
    reading = line.get("interpretation") or {}
    if reading.get("automatic"):
        return False
    old = {choice["id"]: choice.get("food_id") for need in ((before or {}).get("interpretation") or {}).get("requirements", [])
           for choice in need["choices"] if choice.get("id")}
    return any(choice.get("food_id") and not choice.get("selection_evidence") and old.get(choice.get("id")) != choice["food_id"]
               for need in reading.get("requirements", []) for choice in need["choices"])


def _open(line, before, decided):
    """Whether this line may be matched: it is new, or its words changed and nobody chose its foods."""
    reading = line.get("interpretation")
    if reading and not reading.get("automatic") or line["text"] in decided:
        return False
    if _ours(reading, before):
        return reading["source_text"] != line["text"]
    # With the same words, someone removed or changed the reading.
    return before is None or before["text"] != line["text"]


def _ours(reading, before):
    """Whether this is the automatic reading saved for the line, food and all."""
    saved = (before or {}).get("interpretation") or {}
    return bool(reading and reading.get("automatic") and saved.get("automatic")) and _plain(reading) == _plain(saved)


def _same(sent, match):
    """Whether a sent reading says what this save would. Another household's export names no food IDs."""
    ignored = ("id", "needs_review", "parser_version")
    return _plain(sent, ignored) == _plain(match, ignored) or _plain(sent, ignored) == _plain(match, (*ignored, "food_id"))


def _plain(value, ignored=("id", "needs_review")):
    if isinstance(value, dict):
        return {name: _plain(each, ignored) for name, each in value.items() if name not in ignored and each is not None}
    return [_plain(each, ignored) for each in value] if isinstance(value, list) else value


def _unmarked(reading):
    return {field: value for field, value in reading.items() if field != "automatic"}


def _choices(reading):
    return sum(len(need["choices"]) for need in reading["requirements"])


def _match(foods, text, reading):
    """The reading with the one food that each choice proves, or None without any, and how many found none."""
    from platform_app.food_resolution import leave_unread_amount, put_food
    places = [(r, c) for r, need in enumerate(reading.get("requirements", [])) for c in range(len(need["choices"]))]
    if not places:
        return None, 1
    result, matched = deepcopy(reading), []
    for r, c in places:
        found = foods.on_line(asks_for(reading, r, c))
        if len(found) == 1:
            put_food(foods, result["requirements"][r]["choices"][c], *found)
            matched.append((r, c))
    missing = len(places) - len(matched)
    if not matched:
        return None, missing
    # Last, because the words it moves would change what the other choices ask for.
    for r, c in places:
        # Without a match, only two foods in one name, as in "carrots and celery", put the amount in doubt.
        if (r, c) in matched or foods.joined(reading["requirements"][r]["choices"][c]["food"]):
            leave_unread_amount(foods, reading, (r, c), result)
    return identify_interpretation({**result, "automatic": True, "source_text": text}, text=text), missing


def _fits(total, line, reading, document):
    """Whether a complete cooking graph could be saved over this reading if it were the cook's."""
    try:
        check_total(total, {**line, "interpretation": _unmarked(reading)}, document.get("convention"))
    except ValueError:
        return False
    return True
