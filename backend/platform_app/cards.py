"""Offline recipe card extraction with snapshot-local provenance."""

from collections import Counter, defaultdict
from difflib import SequenceMatcher
import hashlib
import json
import re
import textwrap

from bs4 import BeautifulSoup
import extruct
from recipe_scrapers import scrape_html

from platform_app import card_lines, page_facts, page_lines, recipe_facts
from platform_app.capture import BLOCKS, extract, part_fractions
from platform_app.text_repair import repaired, without_half_emoji

VERSION = "recipe-cards/8"
LINE_LIMIT = card_lines.LONGEST
STEP_LIMIT = 500
STEP_LABEL = re.compile(r"[\s#]*(?:(?:step|direction)[\s:.#]*)?\d+[\s:.]*", re.I)
LABELS = {"ingredients": "ingredients", "ingredient": "ingredients",
          "directions": "steps", "instructions": "steps", "method": "steps",
          "steps": "steps", "preparation": "steps"}
BULLET = re.compile(r"\s*[*•]\s+")
LINE_FIELDS = ("ingredients", "steps")
NO_DATA = {field: () for field in LINE_FIELDS}
SEARCHES = 6  # Fields to look for in the lists of one page.


# Text without any of these needs no parser.
ICON_NAME = re.compile(r"<(?:title|desc)\b[^<>]*>[^<]*(?=</(?:title|desc)\b)", re.I)
MARKUP = re.compile(r"<|&[#a-z]", re.I)


def plain(value):
    if not isinstance(value, str):
        return ""
    if not MARKUP.search(value):
        return repaired(value.strip())[:LINE_LIMIT].strip()
    return repaired(BeautifulSoup(part_fractions(value, spaced=True), "html.parser").get_text(" ", strip=True))[:LINE_LIMIT].strip()


def step_lines(value, *, alone=False):
    """One line, or several when the text is too long for one or, if it is `alone`, holds several steps. No word is lost."""
    if not alone and len(value) <= LINE_LIMIT and not MARKUP.search(value) and not BULLET.match(value):
        return [text] if (text := repaired(value.strip())) else []
    soup = BeautifulSoup(part_fractions(value, spaced=True), "html.parser")
    text = repaired(soup.get_text(" ", strip=True))
    if not soup.find(True) and BULLET.match(source := repaired(soup.get_text())):
        found = [line for each in re.split(r"\n\s*(?=[*•]\s)", source) if (line := " ".join(BULLET.sub("", each).split()))]
        return [part for line in found for part in textwrap.wrap(line, LINE_LIMIT, break_on_hyphens=False)]
    if alone and len(found := divided(soup)) > 1:
        return [part for line in found for part in textwrap.wrap(line, LINE_LIMIT, break_on_hyphens=False)]
    if len(text) <= LINE_LIMIT:
        return [text] if text else []
    for tag in soup.find_all(list(BLOCKS)):
        tag.insert(0, "\n")
        tag.append("\n")
    return [part for line in repaired(soup.get_text(" ")).splitlines()
            for part in textwrap.wrap(" ".join(line.split()), LINE_LIMIT, break_on_hyphens=False)]


def divided(soup):
    """The steps in one text, if it marks them: a paragraph or list item each, a number each, or a line for each sentence."""
    blocks = [tag for tag in soup.find_all(["p", "li"]) if not tag.find(["p", "li"])]
    loose = [text for text in soup.find_all(string=True) if text.strip() and not text.find_parent(["p", "li"])]
    if len(blocks) > 1 and not loose:
        lines = [repaired(tag.get_text(" ", strip=True)) for tag in blocks]
    elif soup.find(True):
        lines = [repaired(soup.get_text(" ", strip=True))]
    else:
        lines = re.split(r"\s*\n\s*\n\s*|(?<=[.!?:])[ \t\r]*\n\s*", repaired(soup.get_text()).strip())
    lines = [line for line in lines if line]
    if len(lines) == 1:
        return numbered(lines[0])
    counted = [found for n, line in enumerate(lines, 1) if (found := re.match(rf"{n}\s?[.)]\s*(?=[^\W\d_])", line))]
    return [found.string[found.end():] for found in counted] if len(counted) == len(lines) else lines


def without_icon_names(html):
    """The page without the names that its drawn icons have, such as "Info". Nobody sees them, but a reader of the
    page's data takes them for the first word of an ingredient."""
    body = re.search(r"<body\b", html, re.I)
    return html if not body else html[:body.start()] + ICON_NAME.sub(lambda found: found[0][:found[0].index(">") + 1], html[body.start():])


def numbered(text):
    """The steps of "1.Mix it. 2.Bake it." without their numbers, or the text itself."""
    if not (first := re.match(r"\W{0,3}1\s?[.)]\s*(?=[^\W\d_])", text)):
        return [text]
    # Without the end of a sentence before it, "egg 2. " may be no step, so such numbers have to go on to 3.
    for before, least in ((r"(?<=[.!?…。！？)])\s*", 2), (r"(?<=\s)", 3)):
        places = [(0, first.end())]
        while found := re.compile(rf"{before}{len(places) + 1}\s?[.)]\s*(?=[^\W\d_])").search(text, places[-1][1]):
            places.append((found.start(), found.end()))
        if len(places) >= least:
            return [text[start:end].strip() for (_, start), (end, _) in zip(places, [*places[1:], (len(text), 0)])]
    return [text]


def types_of(value):
    types = value.get("@type", [])
    return {str(t).rsplit("/", 1)[-1].lower() for t in (types if isinstance(types, list) else [types])}


def recipes_in(value, depth=0, path=""):
    if depth > 24:
        return
    if isinstance(value, dict):
        types = types_of(value)
        if types & {"itemlist", "breadcrumblist"}:
            return
        if "recipe" in types:
            yield path, value
        else:
            for key, child in value.items():
                yield from recipes_in(child, depth + 1, path + "/" + key.replace("~", "~0").replace("/", "~1"))
    elif isinstance(value, list):
        for index, child in enumerate(value):
            yield from recipes_in(child, depth + 1, path + "/" + str(index))


def step_fields(value, group):
    """Where a step's words can be, best first, each with its group. Only a step can speak through its name,
    never a section, and only when the name says more than a number or its section's name."""
    name = plain(value.get("name"))[:300]
    label = STEP_LABEL.fullmatch(name) or page_lines.is_step_number(name) or (
        group and name.casefold().strip(" :") == group.casefold().strip(" :"))
    a_step = types_of(value) & {"howtostep", "howtodirection"} and not label
    fields = [("itemListElement", name or group), ("item", group),
              ("text", section_name(name, value.get("text")) if a_step and not group else group)]
    if a_step:
        fields.append(("name", group))
    return [(field, inner) for field, inner in fields if field in value]


def section_name(name, text):
    """The name of a step, if it says something that its text does not start with or hold."""
    own = card_lines.key(name)
    return name if own and len(name) <= 120 and own not in card_lines.key(plain(text)) else None


def instruction_lines(value, path="", group=None, depth=0, alone=True):
    """The steps of page data, each with the place of its words. `alone` is whether one text holds the whole method."""
    if depth > 20:
        return []
    if isinstance(value, str):
        return [({"text": line, **({"group": group} if group else {})}, path) for line in step_lines(value, alone=alone)]
    if isinstance(value, list):
        return [found for n, item in enumerate(value)
                for found in instruction_lines(item, f"{path}/{n}", group, depth + 1, alone and len(value) == 1)]
    if isinstance(value, dict):
        for field, inner in step_fields(value, group):
            if lines := instruction_lines(value[field], f"{path}/{field}", inner, depth + 1, alone):
                return lines
    return []


def ingredient(item):
    """The text of one ingredient. Some pages wrap it, as in {"@type": "HowToSupply", "name": "1 lb beef"}."""
    if isinstance(item, dict):
        item = item.get("text") or item.get("name")
    return plain(item) if isinstance(item, str) else ""


def source_paths(recipe, path):
    ingredients = recipe.get("recipeIngredient", [])
    ingredient_path = path + "/recipeIngredient"
    if isinstance(ingredients, str):
        paths = [ingredient_path] if plain(ingredients) else []
    elif isinstance(ingredients, list):
        paths = [ingredient_path + "/" + str(i) for i, item in enumerate(ingredients)
                 if ingredient(item)]
    else:
        paths = []
    return {"ingredients": paths[:500],
            "steps": [place for _, place in instruction_lines(
                recipe.get("recipeInstructions", []), path + "/recipeInstructions")][:STEP_LIMIT]}


def structured(recipe):
    ingredients = recipe.get("recipeIngredient", [])
    if isinstance(ingredients, str):
        ingredients = [ingredients]
    lines = [{"text": text} for item in ingredients if (text := ingredient(item))] if isinstance(ingredients, list) else []
    return {"version": 1, "title": plain(recipe.get("name"))[:300],
            "ingredients": lines[:500], "steps": [line for line, _ in instruction_lines(recipe.get("recipeInstructions", []))]}


def library_recipe(html, origin):
    """The one recipe recipe-scrapers finds, by its site's own rules where it knows the site. Never fetches."""
    try:
        scraper = scrape_html(part_fractions(html), origin or "https://stockpot.invalid/recipe", online=False,
                              supported_only=False, best_image=False)
        title = plain(scraper.title())[:300]
    except Exception:
        # Its site rules raise errors of every kind on a page they do not expect.
        return None

    def read(method):
        try:
            value = method()
        except Exception:
            return []
        return value.splitlines() if isinstance(value, str) else [x for x in value or [] if isinstance(x, str)]

    ingredients = [{"text": text} for x in read(scraper.ingredients) if (text := plain(x))]
    try:
        groups = [(plain(group.purpose)[:300], plain(x)) for group in scraper.ingredient_groups()
                  for x in group.ingredients if plain(x)]
    except Exception:
        groups = []
    # The library sorts lines into groups by likeness, so use them only if every line is still in its place.
    if [text for _, text in groups] == [line["text"] for line in ingredients]:
        for line, (group, _) in zip(ingredients, groups):
            if group:
                line["group"] = group
    steps = [x for x in read(scraper.instructions) if x.strip()]
    if len(steps) > 1:
        steps = [re.sub(r"^(?:\d+[.)]\s+|\d{1,2}[.)](?=[^\W\d_]))", "", x.strip()) for x in steps]
    return {"title": title, "labels": [group for group, _ in groups if group], "ingredients": ingredients[:500],
            "steps": [{"text": line} for x in steps for line in step_lines(x, alone=len(steps) == 1)]}


def names_in(value, depth=0):
    if depth > 20:
        return
    if isinstance(value, dict):
        if isinstance(value.get("name"), str):
            yield card_lines.key(plain(value["name"]))
        value = list(value.values())
    if isinstance(value, list):
        for item in value:
            yield from names_in(item, depth + 1)


def improve(doc, source, recipe, library, others, page):
    """Put the library's lines in our reading of the same page data. Returns the fields that changed.

    Ours stays where both say the same, since it knows the sections and the source of each line. It also stays where the
    library has lines of `others`, the page's other recipes. `page` is the key of all the page's visible text.
    """
    def keys(lines):
        return [card_lines.key(line["text"]) for line in lines]

    def foreign(field):
        return (set(keys(library[field])) - set(keys(doc[field]))) & {x for other in others for x in keys(other[field])}

    changed = []
    ours, theirs = keys(doc["ingredients"]), keys(library["ingredients"])
    read, own = ([line["text"] for line in source["ingredients"]] for source in (library, doc))
    # Site rules that no longer fit a page miss lines, and some data comes out as Python code.
    whole = len(theirs) == len(ours) or card_lines.covers(read, own, library["labels"])
    whole = whole and len(card_lines.numbers(" ".join(read))) >= len(card_lines.numbers(" ".join(own)))
    whole = whole or page_lines.holds_all(read, own, page)
    if ours != theirs and theirs and whole and not foreign("ingredients") and not any(x.startswith("{'") for x in read):
        doc["ingredients"] = [dict(line) for line in library["ingredients"]]
        changed.append("ingredients")
    elif ours == theirs:
        for line, other in zip(doc["ingredients"], library["ingredients"]):
            if other.get("group"):
                line["group"] = other["group"]
    # The library lists section and step names as steps.
    names = set(names_in(recipe.get("recipeInstructions"))) - set(keys(doc["steps"]))
    steps = [line for line in library["steps"] if card_lines.key(line["text"]) not in names]
    ours, theirs = "".join(keys(doc["steps"])), "".join(keys(steps))
    sections = any(line.get("group") for line in doc["steps"])
    if foreign("steps"):
        return changed
    # The library leaves out a name of the whole method, as in "Method: stir well".
    lead = card_lines.key(found[0]) if doc["steps"] and (found := page_lines.LEAD.match(doc["steps"][0]["text"])) else ""
    more = len(steps) - len(doc["steps"])
    if len(set(source["fields"].get("steps", ()))) > 1:
        more = abs(more)  # Data that was divided within its sentences.
    if len(theirs) > len(ours) or (not sections and more > 0 and ours in (theirs, lead + theirs)):
        doc["steps"] = steps
        changed.append("steps")
    return changed


def name_of(document):
    return document["title"].casefold().strip()


def fingerprint(document):
    """What makes two cards the same recipe. One copy may state its servings or time and another not."""
    return json.dumps({field: value for field, value in document.items() if field not in recipe_facts.FIELDS},
                      sort_keys=True, ensure_ascii=False)


def wording(document):
    """The recipe's name and the words of each part, however they are split into lines."""
    return name_of(document), *(" ".join(line["text"] for line in document[field]).casefold() for field in LINE_FIELDS)


def distinct(metadata):
    """Each recipe in the page data once, with its source and what all its copies prove together."""
    copies = defaultdict(list)
    for doc, _, _, found in metadata:
        copies[wording(doc)].append(found)
    kept = {}
    for doc, source, recipe, _ in metadata:
        kept.setdefault(fingerprint(doc), (doc, source, recipe))
    for doc, _, _ in kept.values():
        doc.update(recipe_facts.agreed(copies[wording(doc)]))
    return list(kept.values())


def spoken_of(metadata, data):
    """For each recipe of `data` the servings and time fields that any of its copies says something about, clear or not."""
    fields = defaultdict(set)
    for doc, _, _, found in metadata:
        fields[wording(doc)] |= found.keys()
    return [fields[wording(doc)] for doc, _, _ in data]


def ask_library(library, data, page):
    """Let the library improve the one recipe it read, and note that in the recipe's source."""
    # With two recipes of one name, the library fills the gaps of one from the other.
    same = [entry for entry in data if card_lines.key(entry[0]["title"]) == card_lines.key(library["title"])]
    if len(data) == 1 and not same:
        # A site's rules may name the recipe otherwise. Shared lines show that it is the same one.
        shared = [card_lines.overlap(data[0][0][field], library[field]) for field in LINE_FIELDS]
        same = data if any(count > 2 and share >= 0.5 for count, share in shared) else []
    if len(same) != 1:
        return
    [(doc, source, recipe)] = same
    if changed := improve(doc, source, recipe, library, [other for other, _, _ in data if other is not doc], page):
        source["adapter"] = "recipe-scrapers"
        source["fields"].update({field: {"steps": "instructions"}.get(field, field) for field in changed})


def match_data(visible, metadata):
    """Pair each visible card with at most one item of the page data, the closest pairs first.

    Returns the item's index by card index, and the cards whose item is surely their own recipe. Only those take its
    servings and time. Different wording is shown as a conflict, but another recipe's number would look right."""
    def lines(document):
        return [{(field, line["text"].casefold()) for line in document[field]} for field in LINE_FIELDS]

    def shared(left, right):
        return len(left & right) / max(1, len(left | right))

    def bare(ingredients):
        """Without the checkboxes and punctuation around the words. What can be part of an amount stays."""
        return {" ".join(re.sub(r"[^\w/.–-]+", " ", text).split()).strip(" –-").rstrip(".") for _, text in ingredients}

    data = [(name_of(item), *lines(item)) for item in metadata]
    pairs = {}
    alike = set()  # The pairs that share at least half of their lines.
    same_amounts = set()  # The pairs that share at least half of their ingredients, amounts included.
    for card, document in enumerate(visible):
        ingredients, steps = lines(document)
        for item, (name, its_ingredients, its_steps) in enumerate(data):
            title = SequenceMatcher(None, name, name_of(document)).ratio()
            overlap = shared(ingredients, its_ingredients)
            # The settled reading compares amounts and words, so "½ tsp" and "1/2 teaspoon" are the same line.
            count, close = max(card_lines.overlap(metadata[item][field], document[field]) for field in LINE_FIELDS)
            # Under another title, a line or two such as "Salt" is no sign of the same recipe.
            if title == 1 or (count > 2 and close >= 0.5) or (title >= 0.6 and max(overlap, close) >= 0.35):
                pairs[card, item] = (title == 1, title + overlap, shared(steps, its_steps))
                if shared(ingredients | steps, its_ingredients | its_steps) >= 0.5:
                    alike.add((card, item))
                if shared(bare(ingredients), bare(its_ingredients)) >= 0.5:
                    same_amounts.add((card, item))
    matched = {}
    used = set()
    of_card, of_item = defaultdict(list), defaultdict(list)
    for card, item in sorted(pairs, key=lambda pair: (pairs[pair], -pair[0], pair[1]), reverse=True):
        of_card[card].append(item)
        of_item[item].append(card)
        if card not in matched and item not in used:
            matched[card] = item
            used.add(item)

    words = [wording(item) for item in metadata]

    def sure(card, item):
        own = pairs[card, item]
        rivals = [pairs[other, item] for other in of_item[item] if other != card]
        rivals += [pairs[card, other] for other in of_card[card]
                   if other != item and words[other] != words[item]]
        if (card, item) not in same_amounts or any(rival >= own for rival in rivals):
            return False
        # With only a similar name, or beside another recipe of the same name, the steps have to fit too.
        return (card, item) in alike or (own[0] and not any(rival[0] for rival in rivals))
    return matched, {card for card, item in matched.items() if sure(card, item)}


def recipes_named(html, title):
    """The page's recipe data with this name, as written. The scraper fills the gaps of the first from the others."""
    def joined(text):
        return "".join(plain(text).split())[:300]  # Line breaks and markup in a name change only its spaces.
    found = extruct.extract(html, syntaxes=["json-ld", "microdata"], uniform=True, errors="ignore")
    return [recipe for _, recipe in recipes_in(found) if joined(recipe.get("name")) == joined(title)]


def visible_cards(spans, data):
    """The recipes that a page shows under headings we know, each with the lines of its fields and its locators.
    `data` are the documents that its page data gives."""
    # A list item that the data has too is a line, also one such as "Black pepper:".
    listed = {field: {card_lines.key(line["text"]) for doc in data for line in doc[field] if not line["text"].rstrip().endswith(":")}
              for field in LINE_FIELDS}
    cards = []
    current = None
    field = None
    group = None
    outer = []  # The lists and sections around a list within a list, which that one's name does not reach.
    title_level = 6
    list_started = False
    skipped = []  # The texts behind the last list of this field, which another list can follow.
    unread = 0  # How many more texts belong to a part that is in no list.
    names = set()  # Of the sections among the ingredients, for the steps.
    parts = {}

    def start(title):
        return {"title": title, "locators": [], "parts": {name: [] for name in LINE_FIELDS}}

    # A list item that is more than the word itself, such as one with a button, is a part of the site's menu.
    parts_of = Counter(span["item"] for span in spans if "item" in span)
    for place, span in enumerate(spans):
        value = repaired(span["text"])
        # In a list, a word that has a hidden sign is more often a part of the site's menu.
        label = (span["text"] if span["kind"] == "item" else value).lower().strip(" :") if parts_of[span.get("item")] < 2 else ""
        level = span.get("level", 6)
        if label in LABELS:
            if current is None:
                # A heading below that of the ingredients is a section, and one beside it another part of the page.
                current, title_level = start("Untitled import"), level
                parts = current["parts"]
            field = LABELS[label]
            names = {page_lines.part_key(line.group) for _, line in parts["ingredients"] if line.group} if field == "steps" else set()
            group, outer = None, []
            list_started = False
            skipped, unread = [], 0
            current["locators"].append({"field": field, "locator": span["locator"], "role": "heading"})
            continue
        if not data and span["kind"] == "heading" and current and page_facts.states_facts(value):
            # "Serves 4" is the title of nothing.
            current["locators"].append({"field": field or "title", "locator": span["locator"], "role": "around"})
            continue
        if span["kind"] == "heading":
            skipped, unread, outer = [], 0, []
            if current and level <= title_level and any(parts.values()):
                cards.append(current)
                current = None
                field = None
            if current is None:
                current, title_level = start(value[:300]), level
                parts = current["parts"]
                current["locators"].append({"field": "title", "locator": span["locator"]})
                field = None
            elif field:
                group = page_lines.section(value)
                list_started = False
                current["locators"].append({"field": field, "locator": span["locator"], "role": "group"})
            else:
                current["title"] = value[:300]
                title_level = level
            continue
        if current and field:
            item = span["kind"] == "item"
            group = page_lines.after_inner_list(span, outer, group)
            # "For the icing:" is often a text or an item before a list, and no heading.
            leads = page_lines.leads_a_list(spans, place)
            is_name = not (item and card_lines.key(value) in listed[field]) and page_lines.names_section(
                value, steps=field == "steps", parts=names, item=item)
            if leads and is_name:
                outer = [*outer, (span.get("list"), group)] if item else []
                group = page_lines.section(value)
                current["locators"].append({"field": field, "locator": span["locator"], "role": "name"})
                continue
            if item:
                list_started = list_started or not (span.get("button") or page_lines.CHOICE.fullmatch(value))
                current["locators"] += skipped
                skipped, unread = [], 0
            elif list_started:
                if is_name:
                    unread = page_lines.NEAR
                if is_name or leads and page_lines.may_name(value):
                    # The list behind "Meanwhile, make the sauce:" or "Topping" can be of another part. So can one behind a
                    # name and a note.
                    group, outer = None, []
                (current["locators"] if unread else skipped).append({"field": field, "locator": span["locator"], "role": "beside"})
                unread = max(0, unread - 1)
                continue
            if line := page_lines.line(span, group):
                parts[field].append((span, line))
            if item and leads and value.rstrip().endswith(":") and card_lines.key(value) not in listed[field]:
                group, outer = None, []
    if current and any(parts.values()):
        cards.append(current)
    cards = _across_tools(cards)
    for card in cards:
        parts = card.pop("parts")
        card["lines"] = {field: [line for _, line in parts[field]] for field in LINE_FIELDS}
        with_lines(card, {field: page_lines.whole(parts[field], steps=field == "steps") for field in LINE_FIELDS})
    return cards


def _across_tools(cards):
    """The cards, with the ingredients before a list of kitchen tools and the steps behind it as one."""
    result = []
    for card in cards:
        before = result[-1] if result else None
        if before and page_lines.heads_tools(card["title"]) and (
                not before["parts"]["steps"] and not card["parts"]["ingredients"]):
            before["parts"]["steps"] = card["parts"]["steps"]
            before["locators"] += [entry for entry in card["locators"] if entry["field"] != "title"]
        else:
            result.append(card)
    return result


def with_lines(card, lines, role="around"):
    """Give a card other lines. The spans of a line that is gone stay in its locators, so a later look finds the same card."""
    for field in LINE_FIELDS:
        kept = {locator for line in lines[field] for locator in line.locators}
        card["locators"] = card["locators"] + [{"field": field, "locator": locator, "role": role}
                                               for line in card["lines"][field] for locator in line.locators if locator not in kept]
    card["lines"] = lines
    return card


def lines_of(card, field):
    """The lines that a card shows, as a document has them."""
    return [{"text": line.text, **({"group": line.group} if line.group else {})} for line in card["lines"][field]][:500]


def locators_of(card):
    """Every span that a card was read from, in page order."""
    found = card["locators"] + [{"field": field, "locator": locator, "role": "line"}
                                for field in LINE_FIELDS for line in card["lines"][field] for locator in line.locators]
    return sorted(found, key=lambda entry: entry["locator"])


def shown_card(entry, spans, tried, taken):
    """The lines of a recipe in the page data that the page lists under other headings than those we know, or None."""
    doc = entry[0]
    card = {"title": doc["title"], "locators": [], "lines": {field: [] for field in LINE_FIELDS}}
    fill_in(card, doc, spans, tried, taken)
    return card if any(card["lines"].values()) else None


def fill_in(card, doc, spans, tried, taken):
    """Look for each field that the card lacks and the page data has. `taken` are the locators of the page's cards."""
    for field in LINE_FIELDS:
        if card["lines"][field] or not doc[field] or len(tried) >= SEARCHES:
            continue
        tried.append(field)
        found = page_lines.find(spans, [line["text"] for line in doc[field]], steps=field == "steps", taken=taken)
        if found:
            card["lines"][field] = found.lines
            card["found"] = True
            card["locators"] = card["locators"] + [{"field": field, **entry} for entry in found.around]
            taken = taken | {locator for line in found.lines for locator in line.locators}


def under_names(card, doc):
    """The card with the names in the middle of its lists as sections. `doc` is its page data, or NO_DATA."""
    return with_lines(dict(card), {field: page_lines.under_own_names(card["lines"][field], doc[field], steps=field == "steps")
                                   for field in LINE_FIELDS}, role="name")


def cleaned(entry, card, tools, said):
    """The page data of a recipe and its card without what is no line of it, once for each recipe that they hold.

    Returns the pairs, and whether they seem to hold two recipes that nothing tells apart.
    """
    doc, source, recipe = entry
    card = under_names(card, doc)
    runs = {field: page_lines.in_runs(card["lines"][field], steps=field == "steps") for field in LINE_FIELDS}
    ingredients, shown = page_lines.ingredients(doc["ingredients"], runs["ingredients"], tools, said)
    names = set(names_in(recipe.get("recipeInstructions"))) | {card_lines.key(line["group"]) for line in doc["steps"] if line.get("group")}
    foods = {card_lines.key(line["text"]) for line in ingredients} | {card_lines.key(line.text) for line in shown}
    steps, shown_steps = page_lines.steps(doc["steps"], runs["steps"], names, foods, said)
    data = {**doc, "ingredients": ingredients, "steps": steps}
    card = with_lines({**card, "lines": runs}, {"ingredients": shown, "steps": shown_steps})
    card = with_lines(card, {"ingredients": shown, "steps": page_lines.beside_one_text(steps, shown_steps)}, role="line")
    parts, unclear = page_lines.apart(data, card["lines"])
    if not parts:
        return [((data, source, recipe), card)], unclear
    pairs = []
    for n, (part, lines) in enumerate(parts):
        title = doc["title"] if n == 0 else f"{doc['title'][:290]} ({n + 1})"
        pairs.append((({**data, "title": title, **part}, source, recipe), {**card, "title": title, "lines": lines}))
    return pairs, False


def lines_missing(doc, lines, pairs, settled, tools, spans):
    """Whether a line of the data or the page that `cleaned` and `merge` took out may be one of the recipe."""
    after = []
    for merged, conflicts in settled:
        merged_lines = [line for field in LINE_FIELDS for line in merged[field]]
        after += [merged["title"], *(line["text"] for line in merged_lines), *(line.get("group") or "" for line in merged_lines)]
        after += [text for conflict in conflicts for text in (*conflict["visible"], *conflict["structured"])]
    keys = [card_lines.key(line["text"]) for merged, _ in settled for field in LINE_FIELDS for line in merged[field]]
    everything = "".join(keys)
    # A card can go on to the end of its page, so look only around the lines that the recipe has.
    own = {field: {locator for line in lines[field] for locator in line.locators if (
        said := card_lines.key(line.text)) in keys or len(said) >= 20 and said in everything} for field in LINE_FIELDS}
    here = [line["text"] for merged, _ in settled for field in LINE_FIELDS for line in merged[field]]
    if any(own["ingredients"] & set(line.locators) and page_lines.lost_amount(spans, line) for line in lines["ingredients"]):
        return True
    for field, other in zip(LINE_FIELDS, reversed(LINE_FIELDS)):
        steps = field == "steps"
        told = [line["text"] for line in doc[field]]
        kept = {card_lines.key(line["text"]) for (data, *_), _ in pairs for line in data[field]}
        shown = {locator for _, card in pairs for line in card["lines"][field] for locator in line.locators}
        ours = [text for text in told if card_lines.key(text) not in kept]
        groups = [{line.get("group") for line in data[field]} for (data, *_), _ in pairs]
        ours += [name for found in groups if len(found) > 1 for name in found if name]
        often = Counter(card_lines.key(line.text) for line in lines[field])
        theirs = [line.text for line in page_lines.without_tools(lines[field]) if not shown & set(line.locators)
                  and not (steps and page_lines.around(line.text, often[card_lines.key(line.text)]))]
        near = page_lines.beside(spans, own[field], own[other], steps=steps)
        if page_lines.lacks(near, here, after) or page_lines.left_out([*ours, *theirs], after, tools=tools):
            return True
    return False


def merge(card, data):
    """A visible card settled with its page data: the document and the conflicts.

    Data without one ingredient of the card may be another version of the recipe, such as a double batch. What the card
    lacks is then only shown.
    """
    doc = {"version": 1, "title": card["title"], **{field: lines_of(card, field) for field in LINE_FIELDS}}
    other = not card.get("found") and doc["ingredients"] and data["ingredients"] and not card_lines.overlap(data["ingredients"], doc["ingredients"])[0]
    same_title = SequenceMatcher(None, data["title"].casefold(), doc["title"].casefold()).ratio() >= 0.6
    merged = {**doc, "title": doc["title"] if same_title else data["title"]}
    conflicts = []
    for field in LINE_FIELDS:
        if other and not doc[field]:
            if data[field]:
                conflicts.append({"field": field, "visible": [], "structured": [line["text"] for line in data[field]]})
            continue
        lists = [line.list for line in card["lines"][field]][:500]
        settled = card_lines.settle(data[field], doc[field], lists, steps=field == "steps")
        merged[field] = settled.lines
        if settled.conflict:
            conflicts.append({"field": field, "visible": settled.shown,
                              "structured": [line["text"] for line in data[field]]})
    return merged, conflicts


def extract_cards(raw, media_type, origin=None, *, check=True):
    fallback, evidence = extract(raw, media_type, check=check)
    if media_type != "text/html":
        return fallback, {**evidence, "version": VERSION,
                          "candidates": [{"title": fallback["title"], "document": fallback}], "selected": 0}
    html = without_half_emoji(without_icon_names(raw.decode("utf-8-sig")))
    soup = BeautifulSoup(html, "html.parser")
    metadata = []  # Per recipe in the page data: our reading, its source, the data itself and its servings and time.
    structured_sources = []
    for script_index, script in enumerate(soup.find_all("script", type=re.compile(r"^application/ld\+json", re.I))[:100]):
        content = script.string or script.get_text()
        if len(content) > 2_000_000:
            continue
        try:
            for path, recipe in recipes_in(json.loads(content)):
                doc = structured(recipe)
                if doc["title"] and (doc["ingredients"] or doc["steps"]):
                    source = {"script": script_index, "pointer": path, "recipe": doc["title"],
                              "fields": source_paths(recipe, path)}
                    structured_sources.append(source)
                    metadata.append((doc, source, recipe, recipe_facts.read(recipe, plain)))
        except (ValueError, RecursionError, TypeError):
            continue
    # Far more than the 50 candidates below.
    del metadata[200:]
    library = library_recipe(html, origin)
    read = [doc for doc, *_ in metadata] + ([library] if library else [])
    cut_docs = [doc for doc in read if len(doc["steps"]) > STEP_LIMIT]
    cut = [source for doc, source, *_ in metadata if any(doc is other for other in cut_docs)]
    for doc in cut_docs:
        del doc["steps"][STEP_LIMIT + 1:]
    if library and not metadata and library["title"] and (library["ingredients"] or library["steps"]):
        # Microdata, RDFa and sites that only the library knows.
        source = {"adapter": "recipe-scrapers", "origin": origin,
                  "fields": {"ingredients": "ingredients", "steps": "instructions"}}
        structured_sources.append(source)
        # The library's own readings guess, so read the data itself, if only one recipe has this name.
        own = recipes_named(part_fractions(html), library["title"])
        doc = {"version": 1, **{field: library[field] for field in ("title", *LINE_FIELDS)}}
        metadata.append((doc, source, {}, recipe_facts.read(own[0], plain) if len(own) == 1 else {}))
    for doc, *_ in metadata:
        doc["steps"] = page_lines.without_numbers(doc["steps"])
    if library:
        library["steps"] = page_lines.without_numbers(library["steps"])
    # Before matching, so a page that repeats its data reads like one that states it once.
    data = distinct(metadata)
    spoken = spoken_of(metadata, data)
    if library:
        ask_library(library, data, card_lines.key(" ".join(span["text"] for span in evidence["spans"])))
    visible = []
    fingerprints = set()
    for card in visible_cards(evidence["spans"], [doc for doc, *_ in data])[:200]:
        doc = {"version": 1, "title": card["title"], **{field: lines_of(card, field) for field in LINE_FIELDS}}
        if fingerprint(doc) not in fingerprints:
            fingerprints.add(fingerprint(doc))
            visible.append((doc, card))
    matched, sure = match_data([doc for doc, _ in visible], [doc for doc, *_ in data])
    candidates = []
    shortened = []
    searches = []
    # A text beside the lines can still be one of the other field.
    taken = {entry["locator"] for _, card in visible for entry in locators_of(card) if entry.get("role") != "beside"}

    def add(doc, entry=None, locators=(), conflicts=(), unclear=False):
        if len(doc["steps"]) > STEP_LIMIT or (entry and any(entry[1] is other for other in cut)):
            shortened.append(doc)
        for field, most in (("ingredients", 500), ("steps", STEP_LIMIT)):
            doc[field] = [{**line, "text": part} for line in doc[field] for part in (
                card_lines.fitting(line["text"]))][:most]
        candidates.append({"title": doc["title"], "document": doc, "locators": list(locators), "conflicts": list(conflicts),
                           "structured_source": entry and entry[1], **({"two_recipes": True} if unclear else {}),
                           **({"steps_run_together": True} if page_lines.run_together(doc["steps"]) else {})})

    said = page_lines.all_said(evidence["spans"])

    def printed(card):
        """The servings and time that the page prints beside this card, and the spans that say them."""
        own = {place["locator"] for place in locators_of(card)}
        several = {entry["locator"] for _, other in visible if other is not card for entry in locators_of(other) if entry["field"] != "title"}
        return page_facts.read(evidence["spans"], card, several - own)

    def add_settled(entry, card, own_facts, known):
        fill_in(card, entry[0], evidence["spans"], searches, taken)
        tools, unsure = page_lines.tools(evidence["spans"], [x["text"] for x in entry[0]["ingredients"]])
        before = card["lines"]
        shown_facts, _ = printed(card)
        pairs, unclear = cleaned(entry, card, tools, said)
        settled = [merge(shown, each[0]) for each, shown in pairs]
        missing = lines_missing(entry[0], before, pairs, settled, tools, evidence["spans"])
        for (each, shown), (merged, conflicts) in zip(pairs, settled):
            if own_facts:
                merged.update(recipe_facts.stated(entry[0]))
            if len(pairs) == 1:
                # Its data can be of another recipe, or say it in words that prove nothing. Then only the same number counts.
                merged.update({field: value for field, value in shown_facts.items() if field not in known or entry[0].get(field) == value})
            add(merged, each, locators_of(shown), conflicts, unclear)
            if unsure:
                candidates[-1]["perhaps_tools"] = sorted(unsure)
            if missing:
                candidates[-1]["lines_missing"] = True

    for place, (doc, card) in enumerate(visible):
        if place in matched:
            add_settled(data[matched[place]], card, place in sure, spoken[matched[place]])
        else:
            facts, said_there = printed(card)
            # "Serves 4" straight under "Ingredients" was read as one of them.
            card = with_lines(dict(card), {field: [line for line in card["lines"][field] if not said_there & set(line.locators)]
                                           for field in LINE_FIELDS})
            card = under_names(card, NO_DATA)
            add({**doc, **facts, **{field: lines_of(card, field) for field in LINE_FIELDS}}, locators=locators_of(card))
    # Keep unmatched standalone recipes; nested recommendation lists are excluded above.
    for index, entry in enumerate(data):
        if index in matched.values() or fingerprint(entry[0]) in fingerprints:
            continue
        if card := shown_card(entry, evidence["spans"], searches, taken):
            add_settled(entry, card, True, spoken[index])
        else:
            entry[0]["ingredients"] = page_lines.under_headings(entry[0]["ingredients"])
            add(entry[0], entry)
    if not candidates:
        candidates.append({"title": fallback["title"], "document": fallback, "locators": [], "conflicts": []})
    # Start with a whole recipe that has page data. Notes under "Ingredients" are often a card too.
    selected = min(range(len(candidates)), key=lambda i: (
        not (candidates[i]["document"]["ingredients"] and candidates[i]["document"]["steps"]),
        candidates[i].get("structured_source") is None))
    if selected >= 50:
        candidates[49], selected = candidates[selected], 49
    candidates = candidates[:50]
    first = candidates[selected]["document"]
    warnings = []
    if not first["ingredients"]:
        warnings.append("Ingredients are missing")
    if not first["steps"]:
        warnings.append("Steps are missing")
    if any(doc is first for doc in shortened):
        warnings.append(f"Only the first {STEP_LIMIT} steps were read")
    spans = [{name: value for name, value in span.items() if name not in ("tag", "linked")} for span in evidence["spans"]]  # Only for this reading.
    return first, {**evidence, "spans": spans, "warnings": warnings, "version": VERSION, "candidates": candidates,
                                       "selected": selected, "structured_sources": structured_sources,
                                       "snapshot": hashlib.sha256(raw).hexdigest()}
