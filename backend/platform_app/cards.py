"""Offline recipe card extraction with snapshot-local provenance."""

from difflib import SequenceMatcher
import hashlib
import json
import re
import textwrap

from bs4 import BeautifulSoup
from recipe_scrapers import scrape_html

from platform_app.capture import BLOCKS, extract, part_fractions

VERSION = "recipe-cards/2"
LINE_LIMIT = 4000
STEP_LIMIT = 500
STEP_LABEL = re.compile(r"[\s#]*(?:(?:step|direction)[\s:.#]*)?\d+[\s:.]*", re.I)
LABELS = {"ingredients": "ingredients", "ingredient": "ingredients",
          "directions": "steps", "instructions": "steps", "method": "steps",
          "steps": "steps", "preparation": "steps"}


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


def extract_cards(raw, media_type, origin=None, *, check=True):
    fallback, evidence = extract(raw, media_type, check=check)
    if media_type != "text/html":
        return fallback, {**evidence, "version": VERSION,
                          "candidates": [{"title": fallback["title"], "document": fallback}], "selected": 0}
    html = raw.decode("utf-8-sig")
    soup = BeautifulSoup(html, "html.parser")
    metadata = []
    structured_sources = []
    for script_index, script in enumerate(soup.find_all("script", type=re.compile(r"^application/ld\+json", re.I))[:100]):
        content = script.string or script.get_text()
        if len(content) > 2_000_000:
            continue
        try:
            for path, recipe in recipes_in(json.loads(content)):
                doc = structured(recipe)
                if doc["title"] and (doc["ingredients"] or doc["steps"]):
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
                metadata.append(doc)
                structured_sources.append({"adapter": "recipe-scrapers", "origin": origin,
                                           "fields": {"ingredients": "ingredients", "steps": "instructions"}})
        except Exception:
            # Unsupported or incomplete metadata falls back to visible source.
            pass
    cut = [doc for doc in metadata if len(doc["steps"]) > STEP_LIMIT]
    for doc in cut:
        del doc["steps"][STEP_LIMIT:]
    visible = visible_cards(evidence["spans"])
    candidates = []
    used = set()
    fingerprints = set()
    def similarity(a, b):
        return SequenceMatcher(None, a.casefold().strip(), b.casefold().strip()).ratio()

    for card in visible:
        doc = {"version": 1, "title": card["title"], "ingredients": card["ingredients"][:500],
               "steps": card["steps"][:500]}
        fingerprint = json.dumps(doc, sort_keys=True, ensure_ascii=False)
        if fingerprint in fingerprints:
            continue
        fingerprints.add(fingerprint)
        scores = []
        for i, item in enumerate(metadata):
            if i in used:
                continue
            title_score = similarity(item["title"], doc["title"])
            left = {x["text"].casefold() for x in doc["ingredients"]}
            right = {x["text"].casefold() for x in item["ingredients"]}
            overlap = len(left & right) / max(1, len(left | right))
            if title_score == 1 or (title_score >= 0.6 and overlap >= 0.35):
                scores.append((title_score + overlap, i))
        matches = [max(scores)[1]] if scores else []
        conflicts = []
        if matches:
            index = matches[0]
            used.add(index)
            other = metadata[index]
            for field in ("ingredients", "steps"):
                left = [x["text"] for x in doc[field]]
                right = [x["text"] for x in other[field]]
                if left != right:
                    conflicts.append({"field": field, "visible": left, "structured": right})
        candidates.append({"title": doc["title"], "document": doc, "locators": card["locators"],
                           "conflicts": conflicts,
                           "structured_source": structured_sources[index] if matches and index < len(structured_sources) else None})
    # Keep unmatched standalone recipes; nested recommendation lists are excluded above.
    for i, doc in enumerate(metadata):
        if i not in used:
            fingerprint = json.dumps(doc, sort_keys=True, ensure_ascii=False)
            if fingerprint not in fingerprints:
                fingerprints.add(fingerprint)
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
    if any(doc is first for doc in cut):
        warnings.append(f"Only the first {STEP_LIMIT} steps were read")
    return first, {**evidence, "warnings": warnings, "version": VERSION, "candidates": candidates,
                                       "selected": 0, "structured_sources": structured_sources,
                                       "snapshot": hashlib.sha256(raw).hexdigest()}
