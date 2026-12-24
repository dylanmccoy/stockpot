"""What the observation of a review says beside its action: which parts changed, or why it was rejected.

`Observation.context` holds text values, so several parts are one JSON list in the order of `PARTS`.
Names only: no wording, amount or ID, since an observation outlives the recipe it is about.
"""
from collections import Counter
from typing import Any, Literal

from pydantic import BaseModel, model_validator

from platform_app import recipe_facts
from platform_app.conversion_transfer import placed
from platform_app.ingredient_models import Interpretation
from platform_app.ingredient_parser import interpret
from platform_app.persistence import encode

PARTS = ("title", *recipe_facts.FIELDS, "ingredient", "step", "group", "amount", "link")
RejectReason = Literal["wrong_recipe", "missing_content", "wrong_content", "not_wanted", "other"]
# What a reading says about how much, and about which food. The rest describes the ingredient.
_AMOUNTS = ("amount", "package", "per_item", "additional", "equivalents", "yield", "basis", "unit_kind")
_FOODS = ("food", "food_id", "substitution", "satisfaction")
_SHARES = ("quantity", "fraction", "remainder", "scale_mode", "custom_factor")
_ACTION = ("step_id", "label", "equipment", "temperature", "active_minutes", "passive_minutes", "cue", "optional")


class Reason(BaseModel):
    """The optional field of a request that rejects."""
    reason: RejectReason | None = None

    @model_validator(mode="after")
    def null_is_none(self):
        if self.reason is None:  # So that a repeat with null is the same request as one without the field.
            self.model_fields_set.discard("reason")
        return self


def _context(changed):
    return {"changed": encode([part for part in PARTS if part in changed])}


def corrected_import(before, after):
    """Compares two versions of an import draft by the IDs of their lines, groups, actions and links."""
    changed, tokens = _graph_parts(before, after), _tokens(before) | _tokens(after)
    if before["title"] != after["title"]:
        changed.add("title")
    changed |= {field for field in recipe_facts.FIELDS if before.get(field) != after.get(field)}
    for field, groups, part in (("ingredients", "ingredient_groups", "ingredient"),
                                ("steps", "instruction_groups", "step")):
        old, new = ({line["id"]: line for line in document.get(field, [])} for document in (before, after))
        if list(old) != list(new):
            changed.add(part)
        for identity in old.keys() & new.keys():
            changed.update(_line_parts(old[identity], new[identity], part, tokens))
        if _titles(before, groups) != _titles(after, groups):
            changed.add("group")
    return _context(changed.union(_linked_parts(before, after)))


def corrected_conversion(before, after, passages, corrected_passages):
    """Compares two versions of a proposal. Its wording cannot change, so a step differs only in its references."""
    changed = _graph_parts(before, after)
    if [placed(line["text"]) for line in before["steps"]] != [placed(line["text"]) for line in after["steps"]]:
        changed.add("link")
    if Counter(map(encode, passages)) != Counter(map(encode, corrected_passages)):
        changed.add("amount")
    return _context(changed)


def rejected(payload):
    """The reason a rejection gave. None when it gave none, and for any other decision."""
    reason = getattr(payload, "reason", None)
    return {"reason": reason} if reason else None


def _titles(document, field):
    return [(group["id"], group["title"]) for group in document.get(field, [])]


def _line_parts(old, new, part, tokens):
    if old.get("group") != new.get("group"):
        yield "group"
    if any(bool(old.get(flag)) != bool(new.get(flag)) for flag in ("unresolved", "optional")):
        yield part
    if old["text"] != new["text"]:
        yield from _step_parts(old["text"], new["text"], tokens) if part == "step" else (part,)
    elif part == "ingredient" and old.get("interpretation") != new.get("interpretation"):
        yield from _reading_parts(_reading(old), _reading(new))


def _step_parts(old, new, tokens):
    """Only a reference that the cooking graph declares is a link. Other words in brackets are wording."""
    (words, places), (new_words, new_places) = placed(old, tokens), placed(new, tokens)
    if words == new_words:
        return {"link" if places != new_places else "step"}
    # Other words move every place, so only the names tell.
    names, new_names = (Counter(name for _, name in found.elements()) for found in (places, new_places))
    return {"step"} if names == new_names else {"step", "link"}


def _reading(line):
    """The saved reading of a line, or the parser's when nobody has given one."""
    found = line.get("interpretation")
    return Interpretation.model_validate(found if found else interpret(line["text"]).model_dump()).model_dump()


def _reading_parts(old, new):
    """Compares two readings of the same words. IDs and what the parser says about itself do not count."""
    def said(reading):
        choices = [_comparable(requirement["choices"]) for requirement in reading["requirements"]]
        amounts, foods = ([[{name: choice.get(name) for name in names} for choice in found] for found in choices]
                          for names in (_AMOUNTS, _FOODS))
        rest = [[{name: value for name, value in choice.items() if name not in (*_AMOUNTS, *_FOODS)}
                 for choice in found] for found in choices]
        flags = [(requirement["optional"], requirement["divided"]) for requirement in reading["requirements"]]
        return {"amount": amounts, "link": foods, "ingredient": (rest, flags, reading["unresolved"], reading["needs_review"])}

    before, after = said(old), said(new)
    return {part for part in before if before[part] != after[part]}


def _comparable(value: Any) -> Any:
    """Leaves out IDs of the reading's own parts, what was suggested, the author's spelling of a unit and nulls."""
    if isinstance(value, list):
        return [_comparable(item) for item in value]
    if not isinstance(value, dict):
        return value
    return {name: _comparable(item) for name, item in value.items()
            if item is not None and name not in ("id", "selection_evidence", "source_unit")}


def _linked_parts(before, after):
    """The recipe's own yields and foods, and its links to other recipes."""
    def listed(document, field):
        return {entry["id"]: {name: value for name, value in entry.items() if value is not None}
                for entry in document.get(field) or []}

    made, making = listed(before, "outputs"), listed(after, "outputs")
    used, using = listed(before, "components"), listed(after, "components")
    stay = used.keys() & using.keys()
    if ({key: made[key]["yield"] for key in made if "yield" in made[key]}
            != {key: making[key]["yield"] for key in making if "yield" in making[key]}
            or any(used[key][name] != using[key][name] for key in stay for name in ("amount", "unit"))):
        yield "amount"
    if (used.keys() != using.keys()
            or {key: made[key]["food_id"] for key in made if "food_id" in made[key]}
            != {key: making[key]["food_id"] for key in making if "food_id" in making[key]}
            or any(used[key].get(name) != using[key].get(name) for key in stay
                   for name in used[key].keys() | using[key].keys() if name not in ("amount", "unit"))):
        yield "link"


def _graph(document):
    return document.get("engineering") or {"totals": [], "actions": []}


def _tokens(document):
    """The inline references that the cooking graph declares."""
    return {item["reference"] for action in _graph(document)["actions"]
            for item in (*action["inputs"], *action["outputs"]) if item.get("reference")}


def _graph_parts(before, after):
    def said(document):
        graph = _graph(document)
        steps = [(action["id"], [action.get(name) or None for name in _ACTION],
                  [(output["id"], output["label"]) for output in action["outputs"]]) for action in graph["actions"]]
        amounts, links = Counter(), Counter()
        for total in graph["totals"]:
            amounts[total["ingredient_id"], total["quantity"], total["unit"]] += 1
        for action in graph["actions"]:
            links.update((action["id"], prior) for prior in action["prerequisites"])
            for item in action["inputs"]:
                name = action["id"], item["source"], item["source_id"]
                links[(*name, item.get("reference"))] += 1
                share = tuple(item.get(field) or None for field in _SHARES)
                if share != (None, None, None, "proportional", None):
                    amounts[(*name, *share)] += 1
            for output in action["outputs"]:
                if output.get("reference"):
                    links[output["id"], output["reference"]] += 1
                if output.get("quantity") or output.get("unit"):
                    amounts[output["id"], output.get("quantity"), output.get("unit")] += 1
        return {"step": steps, "amount": amounts, "link": links}

    old, new = said(before), said(after)
    return {part for part in old if old[part] != new[part]}
