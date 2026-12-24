"""Offline recipe card extraction with snapshot-local provenance."""

from difflib import SequenceMatcher
import hashlib
import json
import re
import textwrap

from bs4 import BeautifulSoup
from recipe_scrapers import scrape_html

from platform_app import card_lines
from platform_app.capture import BLOCKS, extract, part_fractions

VERSION = "recipe-cards/3"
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
            "steps": instruction_paths(recipe.get("recipeInstructions", []),
                                       path + "/recipeInstructions")[:STEP_LIMIT]}


def structured(recipe):
    ingredients = recipe.get("recipeIngredient", [])
    if isinstance(ingredients, str):
        ingredients = [ingredients]
    lines = [{"text": text} for item in ingredients if (text := ingredient(item))] if isinstance(ingredients, list) else []
    return {"version": 1, "title": plain(recipe.get("name"))[:300],
            "ingredients": lines[:500], "steps": instructions(recipe.get("recipeInstructions", []))}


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
    return {"title": title, "labels": [group for group, _ in groups if group], "ingredients": ingredients[:500],
            "steps": [{"text": line} for x in read(scraper.instructions)
                      for line in step_lines(re.sub(r"^\d+[.)]\s+", "", x.strip()))]}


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


def improve(doc, recipe, library, others):
    """Put the library's lines in our reading of the same page data. Returns the fields that changed.

    Ours stays where both say the same, since it knows the sections and the source of each line. It also stays where the
    library has lines of `others`, the page's other recipes.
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
    if len(theirs) > len(ours) or (theirs == ours and not sections and len(steps) != len(doc["steps"])):
        doc["steps"] = steps
        changed.append("steps")
    return changed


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
                current = {"title": "Untitled import", "ingredients": [], "steps": [], "locators": [], "lists": {"ingredients": [], "steps": []}}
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
                           "locators": [{"field": "title", "locator": span["locator"]}],
                           "lists": {"ingredients": [], "steps": []}}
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
            cleaned = re.sub(r"^(?:[-*•]\s+|[▢☐□]\s*|\d+[.)]\s+)", "", value)
            if cleaned and len(cleaned) <= 4000:
                current[field].append({"text": cleaned, **({"group": group} if group else {})})
                current["locators"].append({"field": field, "locator": span["locator"], "role": "line"})
                current["lists"][field].append(span.get("list"))
    if current and (current["ingredients"] or current["steps"]):
        cards.append(current)
    return cards


def match_cards(visible, metadata):
    """Which visible card, by index, shows which recipe of the page data. Equal titles go first, then the closest pairs."""
    def similarity(a, b):
        return SequenceMatcher(None, a.casefold().strip(), b.casefold().strip()).ratio()

    scores = []
    for place, card in enumerate(visible):
        for index, doc in enumerate(metadata):
            title = similarity(doc["title"], card["title"])
            count, shared = max(card_lines.overlap(doc[field], card[field]) for field in ("ingredients", "steps"))
            # Under another title, a line or two such as "Salt" is no sign of the same recipe.
            if title == 1 or (count > 2 and shared >= 0.5) or (title >= 0.6 and shared >= 0.35):
                scores.append((title != 1, -shared, -title, place, index))
    matches = {}
    for *_, place, index in sorted(scores):
        if place not in matches and index not in matches.values():
            matches[place] = index
    return matches


def merge(card, doc, data):
    """A visible card settled with its page data: the document and the conflicts."""
    same_title = SequenceMatcher(None, data["title"].casefold(), doc["title"].casefold()).ratio() >= 0.6
    merged = {**doc, "title": doc["title"] if same_title else data["title"]}
    conflicts = []
    for field in ("ingredients", "steps"):
        settled = card_lines.settle(data[field], doc[field], card["lists"][field], steps=field == "steps")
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
    html = raw.decode("utf-8-sig")
    soup = BeautifulSoup(html, "html.parser")
    metadata = []
    recipes = []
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
                    recipes.append(recipe)
                    structured_sources.append({"script": script_index, "pointer": path, "recipe": doc["title"],
                                               "fields": source_paths(recipe, path)})
        except (ValueError, RecursionError, TypeError):
            continue
    # Far more than the 50 candidates below.
    del metadata[200:]
    library = library_recipe(html, origin)
    cut = [len(doc["steps"]) > STEP_LIMIT for doc in metadata]
    for doc in [*metadata, *([library] if library else [])]:
        del doc["steps"][STEP_LIMIT + 1:]
    if library and not metadata and library["title"] and (library["ingredients"] or library["steps"]):
        # Microdata, RDFa and sites that only the library knows.
        metadata.append({"version": 1, **{field: library[field] for field in ("title", "ingredients", "steps")}})
        structured_sources.append({"adapter": "recipe-scrapers", "origin": origin,
                                   "fields": {"ingredients": "ingredients", "steps": "instructions"}})
    elif library:
        # With two recipes of one name, the library fills the gaps of one from the other.
        same = [i for i, doc in enumerate(metadata) if card_lines.key(doc["title"]) == card_lines.key(library["title"])]
        if len(metadata) == 1 and not same:
            # A site's rules may name the recipe otherwise. Shared lines show that it is the same one.
            shared = [card_lines.overlap(metadata[0][field], library[field]) for field in ("ingredients", "steps")]
            same = [0] if any(count > 2 and share >= 0.5 for count, share in shared) else []
        if len(same) == 1:
            source = structured_sources[same[0]]
            changed = improve(metadata[same[0]], recipes[same[0]], library,
                              [doc for i, doc in enumerate(metadata) if i != same[0]])
            if changed:
                source["adapter"] = "recipe-scrapers"
                source["fields"].update({field: {"steps": "instructions"}.get(field, field) for field in changed})
    visible = visible_cards(evidence["spans"])[:200]
    matches = match_cards(visible, metadata)
    candidates = []
    fingerprints = set()

    def add(doc, fingerprint_of, index=None, locators=(), conflicts=()):
        if len(doc["steps"]) > STEP_LIMIT or (index is not None and index < len(cut) and cut[index]):
            shortened.append(doc)
        doc["ingredients"], doc["steps"] = doc["ingredients"][:500], doc["steps"][:STEP_LIMIT]
        fingerprint = json.dumps(fingerprint_of, sort_keys=True, ensure_ascii=False)
        if fingerprint not in fingerprints:
            fingerprints.add(fingerprint)
            candidates.append({"title": doc["title"], "document": doc, "locators": list(locators),
                               "conflicts": list(conflicts),
                               "structured_source": None if index is None else structured_sources[index]})

    shortened = []
    for place, card in enumerate(visible):
        doc = {"version": 1, "title": card["title"], "ingredients": card["ingredients"][:500],
               "steps": card["steps"][:500]}
        if place not in matches:
            add(doc, doc, locators=card["locators"])
            continue
        merged, conflicts = merge(card, doc, metadata[matches[place]])
        add(merged, doc, matches[place], card["locators"], conflicts)
    # Keep unmatched standalone recipes; nested recommendation lists are excluded above.
    for i, doc in enumerate(metadata):
        if i not in matches.values():
            add(doc, doc, i)
    # A whole recipe with page data comes first, then page order. Notes under "Ingredients" are often a card too.
    candidates.sort(key=lambda c: (not (c["document"]["ingredients"] and c["document"]["steps"]),
                                   c["structured_source"] is None))
    if not candidates:
        candidates.append({"title": fallback["title"], "document": fallback, "locators": [], "conflicts": []})
    candidates = candidates[:50]
    first = candidates[0]["document"]
    warnings = []
    if not first["ingredients"]:
        warnings.append("Ingredients are missing")
    if not first["steps"]:
        warnings.append("Steps are missing")
    if any(doc is first for doc in shortened):
        warnings.append(f"Only the first {STEP_LIMIT} steps were read")
    return first, {**evidence, "warnings": warnings, "version": VERSION, "candidates": candidates,
                                       "selected": 0, "structured_sources": structured_sources,
                                       "snapshot": hashlib.sha256(raw).hexdigest()}
