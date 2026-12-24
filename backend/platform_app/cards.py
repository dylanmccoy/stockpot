"""Offline recipe card extraction with snapshot-local provenance."""

from collections import defaultdict
from difflib import SequenceMatcher
import hashlib
import json
import re
import textwrap

from bs4 import BeautifulSoup
from recipe_scrapers import scrape_html

from platform_app import recipe_facts
from platform_app.capture import BLOCKS, extract, part_fractions

VERSION = "recipe-cards/3"
LINE_LIMIT = 4000
STEP_LIMIT = 500
STEP_LABEL = re.compile(r"[\s#]*(?:(?:step|direction)[\s:.#]*)?\d+[\s:.]*", re.I)
LABELS = {"ingredients": "ingredients", "ingredient": "ingredients",
          "directions": "steps", "instructions": "steps", "method": "steps",
          "steps": "steps", "preparation": "steps"}
LINE_FIELDS = ("ingredients", "steps")


def plain(value):
    if not isinstance(value, str):
        return ""
    return BeautifulSoup(part_fractions(value), "html.parser").get_text(" ", strip=True)[:LINE_LIMIT]


def step_lines(value):
    """One line, or several when the text is too long for one. No word is lost."""
    soup = BeautifulSoup(part_fractions(value), "html.parser")
    text = soup.get_text(" ", strip=True)
    if len(text) <= LINE_LIMIT:
        return [text] if text else []
    for tag in soup.find_all(list(BLOCKS)):
        tag.insert(0, "\n")
        tag.append("\n")
    return [part for line in soup.get_text(" ").splitlines()
            for part in textwrap.wrap(" ".join(line.split()), LINE_LIMIT, break_on_hyphens=False)]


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
    fields = [("itemListElement", name or group), ("item", group), ("text", group)]
    label = STEP_LABEL.fullmatch(name) or (group and name.casefold().strip(" :") == group.casefold().strip(" :"))
    if types_of(value) & {"howtostep", "howtodirection"} and not label:
        fields.append(("name", group))
    return [(field, inner) for field, inner in fields if field in value]


def instructions(value, group=None, depth=0):
    if depth > 20:
        return []
    if isinstance(value, str):
        return [{"text": line, **({"group": group} if group else {})} for line in step_lines(value)]
    if isinstance(value, list):
        return [line for item in value for line in instructions(item, group, depth + 1)]
    if isinstance(value, dict):
        for field, inner in step_fields(value, group):
            if lines := instructions(value[field], inner, depth + 1):
                return lines
    return []


def instruction_paths(value, path, group=None, depth=0):
    if depth > 20:
        return []
    if isinstance(value, str):
        return [path for _ in step_lines(value)]
    if isinstance(value, list):
        return [p for i, item in enumerate(value)
                for p in instruction_paths(item, path + "/" + str(i), group, depth + 1)]
    if isinstance(value, dict):
        for field, inner in step_fields(value, group):
            if paths := instruction_paths(value[field], path + "/" + field, inner, depth + 1):
                return paths
    return []


def source_paths(recipe, path):
    ingredients = recipe.get("recipeIngredient", [])
    ingredient_path = path + "/recipeIngredient"
    if isinstance(ingredients, str):
        paths = [ingredient_path] if plain(ingredients) else []
    elif isinstance(ingredients, list):
        paths = [ingredient_path + "/" + str(i) for i, item in enumerate(ingredients)
                 if isinstance(item, str) and plain(item)]
    else:
        paths = []
    return {"ingredients": paths[:500],
            "steps": instruction_paths(recipe.get("recipeInstructions", []),
                                       path + "/recipeInstructions")[:STEP_LIMIT]}


def structured(recipe):
    ingredients = recipe.get("recipeIngredient", [])
    if isinstance(ingredients, str):
        ingredients = [ingredients]
    lines = [{"text": plain(item)} for item in ingredients if isinstance(item, str) and plain(item)] if isinstance(ingredients, list) else []
    return {"version": 1, "title": plain(recipe.get("name"))[:300],
            "ingredients": lines[:500], "steps": instructions(recipe.get("recipeInstructions", []))}


def name_of(document):
    return document["title"].casefold().strip()


def fingerprint(document):
    """What makes two cards the same recipe. One copy may state its servings or time and another not."""
    return json.dumps({field: value for field, value in document.items() if field not in recipe_facts.FIELDS},
                      sort_keys=True, ensure_ascii=False)


def wording(document):
    """The recipe's name and the words of each part, however they are split into lines."""
    return name_of(document), *(" ".join(line["text"] for line in document[field]).casefold() for field in LINE_FIELDS)


def distinct(metadata, facts, sources):
    """Each recipe in the page data once, with its source and what all its copies prove together."""
    copies = defaultdict(list)
    for doc, found in zip(metadata, facts):
        copies[wording(doc)].append(found)
    kept = {}
    for doc, source in zip(metadata, sources):
        kept.setdefault(fingerprint(doc), (doc, source))
    for doc, _ in kept.values():
        doc.update(recipe_facts.agreed(copies[wording(doc)]))
    return list(kept.values())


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
            if title == 1 or (title >= 0.6 and overlap >= 0.35):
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


def same_name_recipes(soup, title):
    """How many recipes in the page's microdata have this name."""
    def joined(text):
        return "".join(text.split())  # Line breaks and markup in a name change only its spaces.

    def named(recipe):
        return any(joined(plain(tag.get("content") or tag.get_text(" "))) == joined(title)
                   for tag in recipe.find_all(itemprop="name"))
    return sum(named(recipe) for recipe in soup.find_all(itemtype=re.compile(r"/Recipe\b", re.I)))


def visible_cards(spans):
    cards = []
    current = None
    field = None
    group = None
    title_level = 6
    list_started = False
    for span in spans:
        value = span["text"]
        label = value.lower().strip(" :")
        level = span.get("level", 6)
        if label in LABELS:
            if current is None:
                current = {"title": "Untitled import", "ingredients": [], "steps": [], "locators": []}
            field = LABELS[label]
            group = None
            list_started = False
            current["locators"].append({"field": field, "locator": span["locator"], "role": "heading"})
            continue
        if span["kind"] == "heading":
            if current and level <= title_level and (current["ingredients"] or current["steps"]):
                cards.append(current)
                current = None
                field = None
            if current is None:
                current = {"title": value[:300], "ingredients": [], "steps": [],
                           "locators": [{"field": "title", "locator": span["locator"]}]}
                title_level = level
                field = None
            elif field:
                group = value[:300]
                list_started = False
                current["locators"].append({"field": field, "locator": span["locator"], "role": "group"})
            else:
                current["title"] = value[:300]
                title_level = level
            continue
        if current and field:
            if span["kind"] == "item":
                list_started = True
            elif list_started:
                continue
            cleaned = re.sub(r"^(?:[-*•]\s+|\d+[.)]\s+)", "", value)
            if cleaned and len(cleaned) <= 4000:
                current[field].append({"text": cleaned, **({"group": group} if group else {})})
                current["locators"].append({"field": field, "locator": span["locator"], "role": "line"})
    if current and (current["ingredients"] or current["steps"]):
        cards.append(current)
    return cards


def extract_cards(raw, media_type, origin=None):
    fallback, evidence = extract(raw, media_type)
    if media_type != "text/html":
        return fallback, {**evidence, "version": VERSION,
                          "candidates": [{"title": fallback["title"], "document": fallback}], "selected": 0}
    html = raw.decode("utf-8-sig")
    soup = BeautifulSoup(html, "html.parser")
    metadata = []
    facts = []
    structured_sources = []
    for script_index, script in enumerate(soup.find_all("script", type=re.compile(r"^application/ld\+json", re.I))[:100]):
        content = script.string or script.get_text()
        if len(content) > 2_000_000:
            continue
        try:
            for path, recipe in recipes_in(json.loads(content)):
                doc = structured(recipe)
                if doc["title"] and (doc["ingredients"] or doc["steps"]):
                    facts.append(recipe_facts.read(recipe, plain))
                    metadata.append(doc)
                    structured_sources.append({"script": script_index, "pointer": path, "recipe": doc["title"],
                                               "fields": source_paths(recipe, path)})
        except (ValueError, RecursionError, TypeError):
            continue
    # Let the specialist handle generic microdata and RDFa when JSON-LD is absent.
    if not metadata:
        try:
            scraper = scrape_html(part_fractions(html), origin or "https://stockpot.invalid/recipe", online=False,
                                  supported_only=False, best_image=False)
            doc = {"version": 1, "title": plain(scraper.title())[:300],
                   "ingredients": [{"text": plain(x)} for x in scraper.ingredients()[:500] if plain(x)],
                   "steps": [{"text": line} for x in scraper.instructions().splitlines()
                             for line in step_lines(re.sub(r"^\d+[.)]\s+", "", x.strip()))]}
            if doc["title"] and (doc["ingredients"] or doc["steps"]):
                # The scraper's own readings guess, so read its raw data, if that is this recipe's.
                # It fills the gaps of one recipe from another with the same name.
                data = scraper.schema.data
                name = plain(data.get("name"))
                own = name[:300] == doc["title"] and same_name_recipes(soup, name) < 2
                facts.append(recipe_facts.read(data, plain) if own else {})
                metadata.append(doc)
                structured_sources.append({"adapter": "recipe-scrapers", "origin": origin,
                                           "fields": {"ingredients": "ingredients", "steps": "instructions"}})
        except Exception:
            # Unsupported or incomplete metadata falls back to visible source.
            pass
    cut = [doc for doc in metadata if len(doc["steps"]) > STEP_LIMIT]
    for doc in cut:
        del doc["steps"][STEP_LIMIT:]
    # Before matching, so a page that repeats its data reads like one that states it once.
    data = distinct(metadata, facts, structured_sources)
    visible = []
    fingerprints = set()
    for card in visible_cards(evidence["spans"]):
        doc = {"version": 1, "title": card["title"], "ingredients": card["ingredients"][:500],
               "steps": card["steps"][:500]}
        if fingerprint(doc) not in fingerprints:
            fingerprints.add(fingerprint(doc))
            visible.append((doc, card["locators"]))
    candidates = []
    matched, sure = match_data([doc for doc, _ in visible], [doc for doc, _ in data])
    for position, (doc, locators) in enumerate(visible):
        index = matched.get(position)
        conflicts = []
        if index is not None:
            other = data[index][0]
            if position in sure:
                doc.update({field: other[field] for field in recipe_facts.FIELDS if field in other})
            for field in LINE_FIELDS:
                left = [x["text"] for x in doc[field]]
                right = [x["text"] for x in other[field]]
                if left != right:
                    conflicts.append({"field": field, "visible": left, "structured": right})
        candidates.append({"title": doc["title"], "document": doc, "locators": locators,
                           "conflicts": conflicts,
                           "structured_source": None if index is None else data[index][1]})
    # Keep unmatched standalone recipes; nested recommendation lists are excluded above.
    used = set(matched.values())
    for i, (doc, source) in enumerate(data):
        if i not in used and fingerprint(doc) not in fingerprints:
            candidates.append({"title": doc["title"], "document": doc, "locators": [], "conflicts": [],
                               "structured_source": source})
    if not candidates:
        candidates.append({"title": fallback["title"], "document": fallback, "locators": [], "conflicts": []})
    candidates = candidates[:50]
    first = candidates[0]["document"]
    warnings = []
    if not first["ingredients"]:
        warnings.append("Ingredients are missing")
    if not first["steps"]:
        warnings.append("Steps are missing")
    if any(doc is first for doc in cut):
        warnings.append(f"Only the first {STEP_LIMIT} steps were read")
    return first, {**evidence, "warnings": warnings, "version": VERSION, "candidates": candidates,
                                       "selected": 0, "structured_sources": structured_sources,
                                       "snapshot": hashlib.sha256(raw).hexdigest()}
