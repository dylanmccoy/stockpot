"""Servings and total time that a page prints beside its recipe, for a page whose data does not say them. Pure functions.

Only a label or unit proves a number, as `recipe_facts` reads a line: "Total time: 1 hr 35 mins" or "4 to 6 servings". The
label and its value can stand in two elements. A number that may be of another recipe, of a part of this one or of its
nutrition is not read, and places that disagree give nothing.
"""

import re

from platform_app import page_lines, recipe_facts
from platform_app.recipe_facts import NUMBER, PEOPLE, UNCLEAR

NEAR = 12  # Spans between a heading or the first ingredient and what a page says of the whole recipe.
BEHIND_A_LINK = 6  # Spans that can still be about the recipe that a link names.
OTHER_TIME = (r"(?:prep(?:aration)?|cook(?:ing)?|bak(?:e|ing)|rest(?:ing)?|chill(?:ing)?|cool(?:ing)?|ris(?:e|ing)|proofing|marinat\w+|soak\w*|"
              r"freez\w+|(?:in)?active|hands[- ]on|additional|extra)")
OTHER = rf"{OTHER_TIME}(?:\s+time\b|(?=\s*:))"
YIELD = r"(?:yields?|makes)\b"
# "Serving: 1" is the size of one, as the nutrition says it.
OWN = {"servings": r"(?:serves|servings|portions)\b", "total_minutes": r"total(?:\s+time\b|(?=\s*:))"}
LABEL = rf"(?:{OWN['total_minutes']}|{OWN['servings']}|{YIELD}|{OTHER})"
ONLY_LABEL = re.compile(rf"{LABEL}\s*:?", re.I)
# What stands beside them on one line, and says nothing of either.
LABELLED = re.compile(rf"{LABEL}|(?:difficulty|skill level|level|course|cuisine|category|cost|author)\b", re.I)
# Between two facts on one line: a sign, or the next label. In "Yield: 4 servings" the last word is a unit.
BETWEEN = re.compile(rf"\s*[|•·⋅●;]\s*|(?<![0-9])[\s,/–—-]+(?={LABELLED.pattern})(?<![0-9]\s)", re.I)
TIME_WORDS = r"(?:hours?|hrs?|h|minutes?|mins?|m|days?)\b\.?"
# What a value without a label looks like. The parts of one value can stand in two elements, as in "1 hr" and "35 mins".
ONLY_VALUE = re.compile(rf"{NUMBER}(?:\s*(?:-|–|—|to)\s*{NUMBER})?(?:\s*{TIME_WORDS}(?:[\s,]*{NUMBER}\s*{TIME_WORDS})?)?", re.I)
GOES_ON = re.compile(rf"[*†\s]*(?:[+&(]|(?:[-–—/]|(?:to|or)\b)\s*{NUMBER}|(?:or|plus|and|then|per|with|without|excluding|not|hours?|hrs?|minutes?|mins?|days?)\b|"
                     rf"{NUMBER}\s*{TIME_WORDS}|[0-9½¼¾⅓⅔][0-9½¼¾⅓⅔/.,\s–-]*$)", re.I)
# "12" and then "cookies", "Mini Muffins" or "9-inch pizzas".
OTHER_UNIT = re.compile(rf"(?!(?i:{PEOPLE}|{LABELLED.pattern}|calories|kcal|keywords|(?:\S+ )*(?:ingredients|instructions|directions|steps|notes|minutes|units|options|tools|reviews|"
                        r"comments|votes|ratings))\b)(?:[a-z]\S*(?: \S+)?|[0-9]+-\S+(?: \S+)?|(?:\S+ ){0,3}(?:\S+s|(?i:dozen|loaf|cake|pie)))")
ENDS_BARE = re.compile(rf"(?:^|.*\D){NUMBER}\s*", re.S)
# The amount of the recipe as written, beside buttons for more of it.
AS_WRITTEN = re.compile(r"(?<=[a-z])\s+1x$")
SCALES = re.compile(r"(?:\s*(?:[0-9½]{1,3}|[0-9]/[0-9])\s*x)+", re.I)
CALORIES = re.compile(r"\b(?:calories|kcal|energy)\b", re.I)
NUTRITION = re.compile(r"\b(?:nutrition\w*|serving size|per (?:serving|portion)|daily value|carb(?:ohydrate)?s?\b|protein|sodium|cholesterol|(?:saturated |total )?fat\s*:?\s*[0-9])", re.I)
RELATED = re.compile(r"\b(?:related|you (?:may|might|will|could)|(?:also|people|readers) (?:like|love|try|enjoy|made)|more (?:\w+ )?(?:recipes|from|like)|"
                     r"try (?:this|these|our|my)|see also|serve (?:it |this )?with|pairs? (?:well )?with|goes (?:well )?with|popular|trending|latest|featured|"
                     r"(?:next|previous) recipe|other recipes|don.t miss|must[- ]try|read next|up next|check out)\b|^(?:try|also|see|new|read more):|^\W*(?:more|(?:our|my|more|reader) favou?rites?|(?:leave a |post a )?comments?)\W*$", re.I)
# A link that names no other recipe: a button, a count, a person who is credited, or tags of this recipe.
NO_RECIPE = re.compile(r"[\W\d_]*|[a-z]+|@.*|(?i:(?:print|pin|save|rate|rating|share|jump|skip|review|leave|add|go|tweet|e?mail|facebook|twitter|instagram|pinterest|"
                       r"whatsapp|by|photo|credit|cook mode|watch|get|continue|close|follow|subscribe)(?:\s.*)?|(?:saves?|saved|recipe)\W*(?:saved\W*)?|.*\b(?:reviews?|comments?|votes?|ratings?|recipes)|"
                       r"(?:(?:main|side|dish(?:es)?|desserts?|appetizers?|starters?|courses?|dinner|lunch|breakfast|brunch|snacks?|drinks?|vegan|vegetarian|"
                       r"gluten[- ]free|low|high|carb|protein|home|recipes|easy|medium|and)\W*)+)")
LINK_LABEL = re.compile(r"(?:occasion|season|diet|keywords?|chef|author|category|cuisine|course|method|tags?|(?:.*\s)?by)", re.I)
# A heading over the facts themselves, beside that of the ingredients.
OVER_FACTS = re.compile(r"(?:(?:recipe|key|quick|the|at a glance|details?|info(?:rmation)?|facts|overview|summary|timings?|times?|prep(?:aration)?|cook(?:ing)?|total|"
                        r"servings?|serves|yield|and)\b[\s&/,:]*)+", re.I)


def facts_in(text):
    """The facts that a whole text states, each as its field and value, or None if it is another text. The value is
    UNCLEAR when a label stands before something that is no number."""
    if len(text) > 200:
        return None
    # The elements of one line can stand side by side without a space.
    text = re.sub(r"(?<=[a-z0-9])(?=[A-Z][a-z])", " ", text).strip()
    found = []
    for part in filter(None, (each.strip(" ,") for each in BETWEEN.split(text))):
        fact = None if re.match(r"serving\b", part, re.I) else recipe_facts.in_line(AS_WRITTEN.sub("", part))
        if fact:
            found.append(fact)
        elif not LABELLED.match(part) and not re.match(r"serving\b", part, re.I):
            return None
        elif re.search(r"[0-9:]", part) and not ONLY_LABEL.fullmatch(part):
            found += [(field, UNCLEAR) for field, label in OWN.items() if re.match(label, part, re.I)]
    return found


def states_facts(text):
    """Whether a text only says how much a recipe makes or how long it takes, so that it names no recipe or section."""
    return bool(facts_in(text)) or ONLY_LABEL.fullmatch(text.strip()) is not None


def read(spans, card, others):
    """The values that the page prints for this card by field, and the locators of the spans that say them.

    `others` are the locators of the page's other recipes. With any of them the title of the whole page counts for none.
    """
    values = {field: {} for field in recipe_facts.FIELDS}
    names = {page_lines.part_key(line.group) for line in card["lines"]["ingredients"] if line.group}
    title = page_lines.key(card["title"])
    places = [place for place in sorted(_around(spans, card, others)) if not _of_something_else(spans, place, names, title)]
    allowed, done = set(places), set()
    for place in places:
        if place in done:
            continue
        text = spans[place]["text"].strip()
        used = (place,)
        if ONLY_LABEL.fullmatch(text):
            if place + 1 not in allowed or ONLY_LABEL.fullmatch(spans[place + 1]["text"].strip()):
                continue
            used = (place, place + 1)
            found = facts_in(f"{text.rstrip(' :')}: {spans[place + 1]['text'].strip()}")
            if found is None:
                # Something else than a value stands behind the label.
                found = [(field, UNCLEAR) for field, label in OWN.items() if re.match(label, text, re.I)]
            if not text.endswith(":") and _value_first(spans, place):
                found = [(field, UNCLEAR) for field, _ in found]
        else:
            found = facts_in(text)
        done.update(used)
        for field, value in found or ():
            unsure = _goes_on(spans, used[-1], field) or value == 1 and field == "servings" and _beside(spans, place, CALORIES)
            values[field][used] = UNCLEAR if unsure else value
    agreed = {field: said for field, said in values.items() if len(set(said.values())) == 1 and UNCLEAR not in said.values()}
    return ({field: next(iter(said.values())) for field, said in agreed.items()},
            {place for said in agreed.values() for used in said for place in used})


def _around(spans, card, others):
    """The places that say something of the whole recipe: under its title, and straight behind the headings of its
    ingredients and steps."""
    lines = {field: [place for line in found for place in line.locators] for field, found in card["lines"].items()}
    labels = {entry["field"]: entry["locator"] for entry in reversed(card["locators"]) if entry.get("role") == "heading"}
    first = min([*labels.values(), *(place for found in lines.values() for place in found)], default=None)
    if first is None:
        return
    yield from _under_title(spans, first, others)
    for field, found in lines.items():
        if field in labels:
            for place in range(labels[field] + 1, min(len(spans), labels[field] + 1 + NEAR)):
                if spans[place]["kind"] == "heading" or place in others or place in found and not _factlike(spans[place]):
                    break
                yield place


def _factlike(span):
    text = span["text"].strip()
    return states_facts(text) or ONLY_VALUE.fullmatch(text) is not None


def _under_title(spans, first, others):
    """The places before the recipe that stand under its title or the title of the page."""
    level = spans[first]["level"] if spans[first]["kind"] == "heading" else 7
    held = []
    for place in range(first - 1, -1, -1):
        span = spans[place]
        if place in others:
            return
        if span["kind"] != "heading" or states_facts(span["text"]):
            held.append(place)
            continue
        over = OVER_FACTS.fullmatch(span["text"].strip())
        if span["level"] < level or over:
            yield from (each for each in held if each - place <= NEAR or first - each <= NEAR)
        held = []
        if not over:
            level = min(level, span["level"])
            if level == 1 or others and level < 7:
                return


def _of_something_else(spans, place, names, title):
    """Whether a text belongs to the nutrition, to another recipe that the page only names or to a part of this one.
    `names` are the keys of its parts, and `title` is its own."""
    if _beside(spans, place, NUTRITION):
        return True
    for n in range(place, -1, -1):
        span, text = spans[n], spans[n]["text"][:200]
        if RELATED.search(text) and len(text) <= 80 or NUTRITION.match(text):
            return True
        if span["kind"] != "heading" and place - n <= BEHIND_A_LINK and _leads_away(spans, n, title):
            return True
        # "For the sauce", or "Sauce:" straight before what it says of it. "Cuisine:" stands before another value, and
        # "For busy weeknights" is about all of it.
        if not LABELLED.match(text) and page_lines.names_section(text, parts=names) and (page_lines.OF_A_PART.match(text) or (
                n < place and states_facts(spans[n + 1]["text"]) and (text.rstrip().endswith(":") or page_lines.part_key(text) in names))):
            return True
        if span["kind"] == "heading" and not states_facts(span["text"]):
            return False
    return False


def _leads_away(spans, place, title):
    """Whether a text is only a link, such as to another recipe, and not the value of a label, the author or this recipe."""
    before = spans[place - 1]["text"].strip() if place else ""
    return spans[place].get("linked", False) and page_lines.key(spans[place]["text"]) != title and not (
        NO_RECIPE.fullmatch(spans[place]["text"]) or before.endswith(":") or LINK_LABEL.fullmatch(before) or _factlike(spans[place]))


def _beside(spans, place, words):
    return any(words.search(span["text"][:200]) for span in spans[max(0, place - 3):place + 4] if span["kind"] != "heading")


def _goes_on(spans, place, field):
    """Whether the next element may be the rest of this value, as in "1 hr" and "35 mins", or "12" and "cookies"."""
    if place + 1 == len(spans) or spans[place + 1]["kind"] == "heading":
        return False
    after = spans[place + 1]["text"].strip()
    if spans[place + 1].get("item") != spans[place].get("item"):
        return field == "total_minutes" and re.fullmatch(rf"{NUMBER}\s*{TIME_WORDS}", after, re.I) is not None
    if facts_in(after) or SCALES.fullmatch(after):
        return False
    bare = ENDS_BARE.fullmatch(spans[place]["text"]) is not None
    return GOES_ON.match(after) is not None or bare and OTHER_UNIT.fullmatch(after) is not None


def _value_first(spans, place):
    """Whether the values of a row of labels stand before their labels, so that the next value is of the next label."""
    first = place
    while first and (ONLY_LABEL.fullmatch(before := spans[first - 1]["text"].strip()) or ONLY_VALUE.fullmatch(before)):
        first -= 1
    return ONLY_VALUE.fullmatch(spans[first]["text"].strip()) is not None
