"""Offline recipe card extraction with snapshot-local provenance."""

from difflib import SequenceMatcher
import hashlib
import json
import re

from bs4 import BeautifulSoup
from recipe_scrapers import scrape_html

from platform_app import recipe_facts
from platform_app.capture import extract

VERSION = "recipe-cards/2"
LABELS = {"ingredients": "ingredients", "ingredient": "ingredients",
          "directions": "steps", "instructions": "steps", "method": "steps",
          "steps": "steps", "preparation": "steps"}


def plain(value):
    if not isinstance(value, str):
        return ""
    return BeautifulSoup(value, "html.parser").get_text(" ", strip=True)[:4000]


def recipes_in(value, depth=0, path=""):
    if depth > 24:
        return
    if isinstance(value, dict):
        types = value.get("@type", [])
        types = types if isinstance(types, list) else [types]
        if any(str(t).rsplit("/", 1)[-1].lower() in {"itemlist", "breadcrumblist"} for t in types):
            return
        if any(str(t).rsplit("/", 1)[-1].lower() == "recipe" for t in types):
            yield path, value
        else:
            for key, child in value.items():
                yield from recipes_in(child, depth + 1, path + "/" + key.replace("~", "~0").replace("/", "~1"))
    elif isinstance(value, list):
        for index, child in enumerate(value):
            yield from recipes_in(child, depth + 1, path + "/" + str(index))


def instructions(value, group=None, depth=0):
    if depth > 20:
        return []
    if isinstance(value, str):
        return [{"text": plain(value), **({"group": group} if group else {})}] if plain(value) else []
    if isinstance(value, list):
        return [line for item in value for line in instructions(item, group, depth + 1)]
    if isinstance(value, dict):
        if "itemListElement" in value:
            return instructions(value["itemListElement"], (plain(value.get("name"))[:300] or group), depth + 1)
        if "item" in value:
            return instructions(value["item"], group, depth + 1)
        return instructions(value.get("text", ""), group, depth + 1)
    return []


def instruction_paths(value, path, depth=0):
    if depth > 20:
        return []
    if isinstance(value, str):
        return [path] if plain(value) else []
    if isinstance(value, list):
        return [p for i, item in enumerate(value)
                for p in instruction_paths(item, path + "/" + str(i), depth + 1)]
    if isinstance(value, dict):
        for field in ("itemListElement", "item", "text"):
            if field in value:
                return instruction_paths(value[field], path + "/" + field, depth + 1)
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
                                       path + "/recipeInstructions")[:500]}


def structured(recipe):
    ingredients = recipe.get("recipeIngredient", [])
    if isinstance(ingredients, str):
        ingredients = [ingredients]
    lines = [{"text": plain(item)} for item in ingredients if isinstance(item, str) and plain(item)] if isinstance(ingredients, list) else []
    return {"version": 1, "title": plain(recipe.get("name"))[:300],
            "ingredients": lines[:500], "steps": instructions(recipe.get("recipeInstructions", []))[:500]}


def fingerprint(document):
    """What makes two cards the same recipe. One copy may state its servings or time and another not."""
    return json.dumps({field: value for field, value in document.items() if field not in recipe_facts.FIELDS},
                      sort_keys=True, ensure_ascii=False)


def share_facts(metadata, facts):
    """Give each copy of a recipe in the page data what its copies say together."""
    copies = {}
    for doc, found in zip(metadata, facts):
        copies.setdefault(fingerprint(doc), []).append((doc, found))
    for group in copies.values():
        for doc, _ in group:
            doc.update(recipe_facts.agreed([found for _, found in group]))


def same_name_recipes(soup, title):
    """How many recipes in the page's microdata have this name."""
    def named(recipe):
        return any(plain(tag.get("content") or tag.get_text(" ")) == title for tag in recipe.find_all(itemprop="name"))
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
            scraper = scrape_html(html, origin or "https://stockpot.invalid/recipe", online=False,
                                  supported_only=False, best_image=False)
            doc = {"version": 1, "title": plain(scraper.title())[:300],
                   "ingredients": [{"text": plain(x)} for x in scraper.ingredients()[:500] if plain(x)],
                   "steps": [{"text": re.sub(r"^\d+[.)]\s+", "", plain(x))} for x in scraper.instructions().splitlines()[:500] if plain(x)]}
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
    share_facts(metadata, facts)
    visible = visible_cards(evidence["spans"])
    candidates = []
    used = set()
    fingerprints = set()
    def similarity(a, b):
        return SequenceMatcher(None, a.casefold().strip(), b.casefold().strip()).ratio()

    def words(document):
        return {(field, line["text"].casefold()) for field in ("ingredients", "steps") for line in document[field]}

    def closer(card, item):
        """Compare the card with the page's other visible cards of its name: 1 when it is the closest to the data."""
        def shared(document):
            return len(words(document) & words(item)) / max(1, len(words(document) | words(item)))
        rivals = [shared(other) for other in visible
                  if other["title"].casefold().strip() == card["title"].casefold().strip()
                  and any(other[field] != card[field] for field in ("ingredients", "steps"))]
        best = max(rivals, default=-1)
        return (shared(card) > best) - (shared(card) < best)

    named = {card["title"].casefold().strip() for card in visible}
    kept_apart = set()
    for card in visible:
        doc = {"version": 1, "title": card["title"], "ingredients": card["ingredients"][:500],
               "steps": card["steps"][:500]}
        if fingerprint(doc) in fingerprints:
            continue
        fingerprints.add(fingerprint(doc))
        scores = []
        for i, item in enumerate(metadata):
            if i in used:
                continue
            title_score = similarity(item["title"], doc["title"])
            left = {x["text"].casefold() for x in doc["ingredients"]}
            right = {x["text"].casefold() for x in item["ingredients"]}
            overlap = len(left & right) / max(1, len(left | right))
            # Data that names another card on the page belongs to that card.
            similar = title_score >= 0.6 and overlap >= 0.35 and item["title"].casefold().strip() not in named
            if (title_score == 1 or similar) and closer(card, item) >= 0:
                scores.append((title_score + overlap, i))
        matches = [max(scores)[1]] if scores else []
        conflicts = []
        if matches:
            index = matches[0]
            used.add(index)
            other = metadata[index]
            if closer(card, other) > 0:
                doc.update({field: other[field] for field in recipe_facts.FIELDS if field in other})
            if any(other[field] and not doc[field] for field in ("ingredients", "steps")):
                kept_apart.add(index)
            for field in ("ingredients", "steps"):
                left = [x["text"] for x in doc[field]]
                right = [x["text"] for x in other[field]]
                if left != right:
                    conflicts.append({"field": field, "visible": left, "structured": right})
        candidates.append({"title": doc["title"], "document": doc, "locators": card["locators"],
                           "conflicts": conflicts,
                           "structured_source": structured_sources[index] if matches and index < len(structured_sources) else None})
    # Keep unmatched standalone recipes; nested recommendation lists are excluded above.
    # A repeat of matched data is the same recipe, but it stays if the visible card lacks its ingredients or steps.
    fingerprints |= {fingerprint(metadata[i]) for i in used - kept_apart}
    for i, doc in enumerate(metadata):
        if i not in used:
            if fingerprint(doc) not in fingerprints:
                fingerprints.add(fingerprint(doc))
                candidates.append({"title": doc["title"], "document": doc, "locators": [], "conflicts": [],
                                   "structured_source": structured_sources[i] if i < len(structured_sources) else None})
    if not candidates:
        candidates.append({"title": fallback["title"], "document": fallback, "locators": [], "conflicts": []})
    candidates = candidates[:50]
    first = candidates[0]["document"]
    warnings = []
    if not first["ingredients"]:
        warnings.append("Ingredients are missing")
    if not first["steps"]:
        warnings.append("Steps are missing")
    return first, {**evidence, "warnings": warnings, "version": VERSION, "candidates": candidates,
                                       "selected": 0, "structured_sources": structured_sources,
                                       "snapshot": hashlib.sha256(raw).hexdigest()}
