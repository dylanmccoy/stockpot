"""Explicit refresh of a recipe saved from a public URL.

Fetch only on request. The proposal is an import that records its recipe; nothing
changes the saved head until a merge names the proposal, its head and the head it
was compared against. Per field, the source as it was read, the incoming proposal and the
household head decide what is automatic and what needs a choice.
"""

import hashlib
import json
import re
from typing import Any, Literal, NotRequired, TypedDict

from fastapi import HTTPException
from pydantic import Field

from platform_app import automatic_foods, import_decisions, kept_lines, operations
from platform_app.cards import fingerprint
from platform_app.contracts import StrictModel
from platform_app.database import one, read_transaction, write_transaction
from platform_app.imports import (CapturedImport, capture, extract_document, fresh_copy, normalized_candidate, now, operation,
                                  origin_url, read_import, record_url_failure)
from platform_app.ingredient_models import needs_in
from platform_app.observations import Observation, record
from platform_app.persistence import encode, execute
from platform_app.recipes import Document, Save, latest_source, read_recipe, write_recipe
from platform_app.refusals import refuse
from platform_app.stages import stop_import
from platform_app.stale import recipe_changed, stale_edit

ComparedName = Literal["title", "servings", "total_minutes", "convention", "ingredients", "steps", "engineering"]
FIELDS: dict[ComparedName, tuple[str, ...]] = {
    "title": ("title",),
    "servings": ("servings",),
    "total_minutes": ("total_minutes",),
    "convention": ("convention",),
    "ingredients": ("ingredient_groups", "ingredients"),
    "steps": ("instruction_groups", "steps"),
    "engineering": ("engineering",),
}
LINES = {"ingredients": ("ingredients", "ingredient_groups"), "steps": ("steps", "instruction_groups")}
LIST_KEYS = {"ingredient_groups", "ingredients", "instruction_groups", "steps"}
CONVENTIONS = {"us_customary": "US customary", "metric": "Metric", "uk": "UK imperial"}
UNMEASURED = {"to_taste": "to taste", "as_needed": "as needed"}
METRIC_UNIT = re.compile(r"g|kg|mg|ml|l|grams?|kilograms?|millilit(er|re)s?|lit(er|re)s?", re.IGNORECASE)
DEFAULTS = {"unchanged": "household", "household": "household", "same": "household",
            "incoming": "incoming", "conflict": None}

UNSURE = ("The page changed, and it is not clear which of its recipes is this one. Your saved recipe is unchanged. "
          "To choose a recipe from the page, import it again.")


class Request(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)


class Merge(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    draft_id: str = Field(min_length=1, max_length=128)
    base_revision: str = Field(min_length=1, max_length=128)
    choices: dict[ComparedName, Literal["incoming", "household"]] = Field(default_factory=dict, max_length=len(FIELDS))


# What the check of a web page replies. It only documents, as in measurement_evidence.py.
class ComparedField(TypedDict):
    field: ComparedName
    status: Literal["unchanged", "household", "same", "incoming", "conflict"]
    default: Literal["incoming", "household"] | None
    choices: list[Literal["incoming", "household"]]
    previous: list[str]
    incoming: list[str]
    household: list[str]


class PageComparison(TypedDict):
    base_revision: str
    fields: list[ComparedField]
    conflicts: list[str]


class ProposalHead(TypedDict):
    id: str
    draft_id: str
    state: Literal["review", "approved", "rejected"]


PageProposal = TypedDict("PageProposal", {"import": ProposalHead, "preview": PageComparison})


class RegeneratedProposal(PageProposal):
    blocked_reason: str | None


class PageProposals(TypedDict):
    proposal: PageProposal | None
    regenerated: NotRequired[RegeneratedProposal]


PageCheck = TypedDict("PageCheck", {
    "outcome": Literal["unchanged", "no_source_change", "proposed"],
    "import": NotRequired[ProposalHead], "preview": NotRequired[PageComparison]})


class MergedImport(CapturedImport):
    """The recipe is missing once it was removed for good."""
    outcome: Literal["merged", "unchanged"]
    recipe: NotRequired[dict[str, Any]]


def _without_ids(value):
    if isinstance(value, dict):
        return {key: _without_ids(item) for key, item in value.items() if key != "id"}
    if isinstance(value, list):
        return [_without_ids(item) for item in value]
    return value


def _lines(document, field) -> list[dict[str, Any]]:
    """The ingredients or steps by meaning: without IDs or automatic readings, and with the title of the group."""
    lines_key, groups_key = LINES[field]
    titles = {group["id"]: group["title"] for group in document.get(groups_key, [])}
    return [{**{key: _without_ids(value) for key, value in line.items() if key != "id"}, "group": titles.get(line.get("group"))}
            for line in map(automatic_foods.as_unread, document.get(lines_key, []))]


def canonical(document, field):
    """Compare meaning, not identity: a group reference is its title."""
    if field in LINES:
        return {"groups": [group["title"] for group in document.get(LINES[field][1], [])], "lines": _lines(document, field)}
    return _without_ids(document.get(FIELDS[field][0]))


def _step_words(document):
    """Each step of the diagram with what goes in, by name."""
    graph = document[FIELDS["engineering"][0]]
    names = {("ingredient", line["id"]): line["text"] for line in document.get("ingredients", [])}
    names |= {("output", output["id"]): output["label"] for action in graph["actions"] for output in action["outputs"]}
    for action in graph["actions"]:
        used = [names[key] for item in action["inputs"] if (key := (item["source"], item["source_id"])) in names]
        yield f"{action['label']}: {', '.join(used)}" if used else action["label"]


def display(document, field):
    """One field in words, for the cook who chooses between two of them."""
    if field in LINES:
        return [line["text"] for line in document.get(LINES[field][0], [])]
    value = document.get(FIELDS[field][0])
    if value is None:
        return []
    if field == "title":
        return [value]
    if field == "total_minutes":
        return [f"{value} min"]
    if field == "convention":
        return [CONVENTIONS[value]]
    if field == "engineering":
        return list(_step_words(document))
    return [str(value)]


def _typed(raw, unit) -> str:
    """The exact decimal behind a saved fraction, as `typedAmount` in the frontend: 3/2 is 1.5. Parts such as 1/2 cup stay."""
    top, _, over = raw.partition("/")
    if not over or 10**9 % int(over):
        return raw
    if int(top) < int(over) <= 16 and not METRIC_UNIT.fullmatch(unit or ""):
        return raw
    digits = str(int(top) * 10**9 // int(over)).zfill(10)
    return f"{digits[:-9]}.{digits[-9:]}".rstrip("0").rstrip(".")


def _amount(amount) -> str:
    """A measured amount. A counted food, such as 2 eggs, has no unit that a cook would say."""
    unit = amount.get("unit")
    if amount.get("sum"):
        said = " + ".join(map(_amount, amount["sum"]))
    else:
        numbers = [amount["value"]] if amount.get("value") else filter(None, (amount.get("min"), amount.get("max")))
        said = "–".join(_typed(number, unit) for number in numbers)
        if said and unit and unit != "unit":
            said += f" {unit}"
    return f"about {said}" if said and amount.get("approximate") else said


def _reading(line):
    """The foods and amounts that a person settled for a line, in words."""
    needs = needs_in(line.get("interpretation"))

    def taken(choice):
        amount = choice.get("amount") or {}
        return " ".join(filter(None, (_amount(amount), choice["food"], UNMEASURED.get(amount.get("kind", "")))))

    return " and ".join(" or ".join(map(taken, need["choices"])) for need in needs)


def _details(line, other):
    """What a line says beside its words, where another one with the same words says something else."""
    if bool(line.get("optional")) != bool(other.get("optional")):
        yield "optional" if line.get("optional") else "not optional"
    if line["group"] != other["group"]:
        yield f"under “{line['group']}”" if line["group"] else "under no heading"
    mine, theirs = _reading(line), _reading(other)
    if mine != theirs:
        yield f"read as {mine}" if mine else "no food chosen"


def _beside(document, other, field):
    """The words of one side. A line that differs from the other side only in its details names them."""
    if field not in LINES:
        return display(document, field)
    theirs: dict[str, dict[str, Any]] = {}
    for line in _lines(other, field):
        theirs.setdefault(line["text"], line)
    found = []
    for line in _lines(document, field):
        details = list(_details(line, theirs[line["text"]])) if line["text"] in theirs else []
        found.append(f"{line['text']} ({', '.join(details)})" if details else line["text"])
    return found


def classify(baseline, incoming, household):
    """Three-way status for one field: the source as read, incoming proposal, household head."""
    if incoming == baseline:
        return "household" if household != baseline else "unchanged"
    if household == incoming:
        return "same"
    return "incoming" if household == baseline else "conflict"


def allowed_choices(status):
    """Only a field the source changed can take the source's value."""
    return ["household"] if status in ("unchanged", "household", "same") else ["incoming", "household"]


def compare(baseline, incoming, household):
    """Pure comparison of three documents. Returns per-field status, choices and default, plus conflicts."""
    fields = []
    for field in FIELDS:
        status = classify(canonical(baseline, field), canonical(incoming, field), canonical(household, field))
        fields.append({"field": field, "status": status, "default": DEFAULTS[status],
                       "choices": allowed_choices(status), "previous": display(baseline, field),
                       "incoming": _beside(incoming, household, field), "household": _beside(household, incoming, field)})
    return {"fields": fields, "conflicts": [item["field"] for item in fields if item["status"] == "conflict"]}


def upstream_changed(baseline, incoming):
    return any(canonical(baseline, field) != canonical(incoming, field) for field in FIELDS)


def _refuse_diagram(why, taken, fields):
    """The refusal of a merge that a diagram does not survive. `fields` of the taken ones have to stay as they are."""
    keep = " and ".join("measurements" if field == "convention" else field for field in fields if field in taken)
    advice = "Keep your diagram." if "engineering" in taken else f"Keep your {keep}, or change the diagram first."
    return refuse(422, "diagram_does_not_fit", f"{why} Nothing was saved. {advice}")


def apply_fields(household, incoming, taken):
    """Household document with the taken fields replaced from the incoming proposal. A diagram loses no line by it."""
    merged, incoming = json.loads(encode(household)), json.loads(encode(incoming))
    kept_lines.keep(household, incoming)
    for field in taken:
        for key in FIELDS[field]:
            merged[key] = incoming.get(key, [] if key in LIST_KEYS else None)
    lost = kept_lines.lost(incoming if "engineering" in taken else household, merged)
    if lost:
        lines = [f"“{line if len(line) <= 80 else line[:79] + '…'}”" for gone in lost.values() for line in gone]
        more = f" and {len(lines) - 5} more" if len(lines) > 5 else ""
        whose = "The new diagram" if "engineering" in taken else "Your diagram"
        which = "which line that is" if len(lines) == 1 else "which lines those are"
        raise _refuse_diagram(f"{whose} uses {', '.join(lines[:5])}{more}, and it is not clear {which} after these changes.",
                              taken, lost)
    return merged


def _baseline(connection, actor, recipe_id):
    """The latest source applied to the recipe: its most recent approved import."""
    row = latest_source(connection, actor, recipe_id)
    return read_import(connection, actor, row["id"]) if row else None


def _baseline_document(connection, actor, recipe_id):
    """What the source said, not the draft as corrected in review, so a correction counts as a household edit."""
    baseline = _baseline(connection, actor, recipe_id)
    if baseline is None:
        raise HTTPException(409, "The saved source was removed")
    return baseline["original_document"]


def _open_proposals(connection, actor, recipe_id, *, regenerated=False):
    """Open refresh proposals, or open regenerations. The two never close each other."""
    rows = execute(connection, """SELECT i.id FROM imports i JOIN import_runs r ON r.import_id = i.id
        WHERE i.household_id = :household AND i.state = 'review' AND i.recipe_id IS NULL
        AND json_extract(r.evidence, '$.refresh_of') = :recipe
        AND (json_extract(r.evidence, '$.regeneration') IS NOT NULL) = :regenerated ORDER BY i.rowid DESC""",
        household=actor["household_id"], recipe=recipe_id, regenerated=regenerated).mappings().all()
    return [row["id"] for row in rows]


def close_regenerations(connection, actor, recipe_id, *, keep):
    for import_id in _open_proposals(connection, actor, recipe_id, regenerated=True):
        if import_id != keep:
            execute(connection, "UPDATE imports SET state = 'rejected' WHERE id = :id", id=import_id)
            stop_import(connection, actor, import_id)


def _regeneration_base(connection, actor, recipe_id, link):
    """A regeneration compares with the retained extraction, so a correction made in review stays visible.

    Returns that document, or None once removed, and why the proposal can no longer merge.
    """
    baseline_id = link["baseline_import_id"]
    present = one(connection, "SELECT id FROM imports WHERE id = :id AND household_id = :household",
                  id=baseline_id, household=actor["household_id"])
    document = read_import(connection, actor, baseline_id)["original_document"] if present else None
    latest = latest_source(connection, actor, recipe_id)
    if document is None:
        return None, "The saved source was removed."
    if not latest or latest["id"] != baseline_id:
        return document, "A newer source was applied to this recipe."
    return document, None


def _proposal_view(connection, actor, recipe_id, import_id):
    proposal = read_import(connection, actor, import_id)
    recipe = read_recipe(connection, actor, recipe_id)
    link, extra = proposal["evidence"].get("regeneration"), {}
    if link:
        baseline, blocked = _regeneration_base(connection, actor, recipe_id, link)
        baseline, extra = baseline or recipe["document"], {"blocked_reason": blocked}
    else:
        baseline = _baseline_document(connection, actor, recipe_id)
    return {
        "import": {"id": proposal["id"], "draft_id": proposal["draft_id"], "state": proposal["state"]},
        "preview": {"base_revision": recipe["revision_id"],
                    **compare(baseline, proposal["document"], recipe["document"])},
        **extra,
    }


def read_proposal(connection, actor, recipe_id):
    """The newest open proposal for reload, or none. Other households get 404 from read_recipe."""
    read_recipe(connection, actor, recipe_id)
    def newest(regenerated):
        ids = _open_proposals(connection, actor, recipe_id, regenerated=regenerated)
        return _proposal_view(connection, actor, recipe_id, ids[0]) if ids else None

    regenerated = newest(True)
    return {"proposal": newest(False), **({"regenerated": regenerated} if regenerated else {})}


def _record_check(connection, actor, key, recipe_id, outcome):
    """One observation per check request, however often the request is retried."""
    if one(connection, """SELECT id FROM observations WHERE actor_id = :actor AND operation_id = :key
        AND event_key = 'recipe.refresh_checked'""", actor=actor["id"], key=key):
        return
    record(connection, key, "recipe.refresh_checked", Observation(
        actor_id=actor["id"], household_id=actor["household_id"], time=now(),
        action="recipe.refresh_checked", source=recipe_id, revision=None,
        result=outcome, choice="deliberate"))


def _supersede(connection, actor, recipe_id):
    """Only the newest open proposal survives. Concurrent refreshes keep the same one, so none is lost."""
    for import_id in _open_proposals(connection, actor, recipe_id)[1:]:
        execute(connection, "UPDATE imports SET state = 'rejected' WHERE id = :id", id=import_id)
        stop_import(connection, actor, import_id)


def _card(baseline, evidence):
    """The index of the recipe's card on the page fetched now, or None when unsure."""
    kept, found = baseline["evidence"], evidence["candidates"]
    if not kept.get("candidates"):  # An older import kept only its document.
        document = baseline["original_document"]
        kept = {**kept, "candidates": [{"title": document["title"], "document": document}], "selected": 0}
    before, place = kept["candidates"], kept.get("selected", 0)
    # With no recipe left on the page, the first card is empty and `capture` refuses it.
    if not any(other["document"]["ingredients"] or other["document"]["steps"] for other in found):
        return 0
    card = before[place]
    for index, other in enumerate(found):
        # Without its servings and time, which an older reading leaves out.
        if fingerprint(other["document"]) == fingerprint(card["document"]):
            return index

    def was(index):
        return import_decisions.match_card({**evidence, "selected": index}, kept)
    closest = import_decisions.match_card(kept, evidence)
    # Another recipe on the old page can be closer to that card, as with two versions of a cake.
    worded = closest if closest is not None and was(closest) == place else None
    name, *names = [other["title"].casefold().strip() for other in (card, *before)]
    titles = [other["title"].casefold().strip() for other in found]
    if name in ("", "untitled import") or not names.count(name) == titles.count(name) == 1:
        # The title cannot tell. The old place can, if every title kept its place and no wording points elsewhere.
        # The only place on a page tells nothing: the address can show another recipe by now.
        kept_place = len(names) > 1 and names == titles and {closest, was(place)} <= {None, place}
        return place if kept_place else worded
    titled = titles.index(name)
    return titled if worded in (None, titled) else None


def refresh(engine, actor, recipe_id, payload, *, fetch, inference=None):
    """Fetch the recipe's source once, on request. Outcomes: unchanged, no_source_change or proposed."""
    with read_transaction(engine) as connection:
        recipe = read_recipe(connection, actor, recipe_id)
        if recipe.get("archived"):
            raise refuse(409, "recipe_archived", "Unarchive the recipe before refreshing")
        baseline = _baseline(connection, actor, recipe_id)
    if baseline is None or baseline["source"]["method"] != "url":
        raise HTTPException(422, "This recipe did not come from a web page, so there is no page to check.")
    url = baseline["source"]["origin"]
    identity = ["url", url, "recheck", recipe_id]
    with read_transaction(engine) as connection:
        # An unchanged source saves no reply, so refuse a key used elsewhere before the download.
        saved = operations.prior(connection, actor, payload.operation_id, "import.capture", identity)
        if saved:
            return {"outcome": "proposed", **_proposal_view(connection, actor, recipe_id, saved["id"])}

    def proposed(connection, _):
        _record_check(connection, actor, payload.operation_id, recipe_id, "proposed")
        _supersede(connection, actor, recipe_id)
    try:
        raw, media, final_url = fetch(url)
        if hashlib.sha256(raw).hexdigest() == baseline["source"]["digest"]:
            outcome = {"outcome": "unchanged"}
        else:
            _, evidence = extract_document(raw, media, origin_url(final_url), check=False)
            selected = _card(baseline, evidence)
            if selected is None:
                raise HTTPException(409, UNSURE)
            if not upstream_changed(baseline["original_document"],
                                    normalized_candidate(evidence["candidates"][selected])):
                outcome = {"outcome": "no_source_change"}
            else:
                imported = capture(engine, actor, payload.operation_id, raw, media, "url", final_url,
                                   identity=identity, decision="recheck", inference=inference,
                                   refresh_of=recipe_id, selected=selected, also=proposed)
                outcome = {"outcome": "proposed", "import_id": imported["id"]}
    except (HTTPException, ValueError) as exc:
        # A key reused for other input is a client error, not an upstream failure.
        if isinstance(exc, HTTPException) and exc.status_code != 422:
            raise
        message = str(exc.detail) if isinstance(exc, HTTPException) else str(exc)
        record_url_failure(engine, actor, payload.operation_id, url, message)
        raise HTTPException(422, {"message": message, "fallback": "paste"}) from exc
    if outcome["outcome"] != "proposed":
        with write_transaction(engine) as connection:
            _record_check(connection, actor, payload.operation_id, recipe_id, outcome["outcome"])
        return {"outcome": outcome["outcome"]}
    with read_transaction(engine) as connection:
        return {"outcome": "proposed", **_proposal_view(connection, actor, recipe_id, outcome["import_id"])}


def merge(engine, actor, import_id, payload):
    """Apply the chosen fields as one revision. Identical payloads replay; stale heads conflict."""
    def documents(connection):
        proposal = read_import(connection, actor, import_id)
        recipe_id = proposal["evidence"].get("refresh_of")
        if not recipe_id or proposal["state"] != "review":
            raise refuse(409, "already_closed", "This refresh proposal is closed")
        # Every line of the page, also when the cook keeps the household's.
        return proposal["document"], read_recipe(connection, actor, recipe_id)["document"]

    data = operations.sent(payload, import_id=import_id)
    read = automatic_foods.read_first(engine, actor, payload.operation_id, "import.merge", data, documents)

    def action(connection):
        proposal = read_import(connection, actor, import_id)
        recipe_id = proposal["evidence"].get("refresh_of")
        if not recipe_id or proposal["state"] != "review":
            raise refuse(409, "already_closed", "This refresh proposal is closed")
        if proposal["draft_id"] != payload.draft_id:
            raise stale_edit("import_changed", "Import changed", current_draft_id=proposal["draft_id"])
        recipe = read_recipe(connection, actor, recipe_id)
        if recipe["revision_id"] != payload.base_revision:
            raise recipe_changed(recipe)
        link = proposal["evidence"].get("regeneration")
        if link:
            baseline, blocked = _regeneration_base(connection, actor, recipe_id, link)
            if blocked:
                raise HTTPException(409, blocked)
        else:
            baseline = _baseline_document(connection, actor, recipe_id)
        view = compare(baseline, proposal["document"], recipe["document"])
        statuses = {item["field"]: item for item in view["fields"]}
        for field, choice in payload.choices.items():
            if choice not in statuses[field]["choices"]:
                raise HTTPException(422, f"No upstream change to accept for {field}")
        missing = [field for field in view["conflicts"] if field not in payload.choices]
        if missing:
            raise HTTPException(422, {"message": "Resolve competing edits before merging", "fields": missing})
        taken = [field for field in FIELDS
                 if (payload.choices.get(field) or statuses[field]["default"]) == "incoming"]
        document = Document.model_validate(apply_fields(recipe["document"], fresh_copy(proposal["document"]), taken))
        try:
            saved = write_recipe(connection, actor, Save(operation_id=payload.operation_id, document=document,
                                                         base_revision=payload.base_revision,
                                                         reason="Applied source refresh"), recipe_id, read=read)
        except HTTPException as exc:
            if not isinstance(exc.detail, dict) or exc.detail.get("code") != "diagram_does_not_fit":
                raise
            # Its own words are for whoever edits the diagram.
            raise _refuse_diagram(
                "The finished diagram does not fit the order of the steps or the amounts after these changes.",
                taken, ("convention", *LINES)) from exc
        execute(connection, "UPDATE imports SET state = 'approved', recipe_id = :recipe WHERE id = :id",
                recipe=recipe_id, id=import_id)
        changed = saved["revision_id"] != recipe["revision_id"]
        outcome = "merged" if changed else "unchanged"
        record(connection, payload.operation_id, "recipe.refresh_merged", Observation(
            actor_id=actor["id"], household_id=actor["household_id"], time=now(),
            action="recipe.refresh_merged", source=recipe_id, revision=saved["revision_id"],
            result=outcome, choice="deliberate"))
        return {**read_import(connection, actor, import_id), "outcome": outcome, "unmatched_food_count": saved["unmatched_food_count"]}
    reply = operation(engine, actor, payload.operation_id, "import.merge", data, action)
    # Replays return the original outcome with the saved head as it stands now.
    if reply.get("recipe_id") is None:  # permanently removed since the original response
        return reply
    with read_transaction(engine) as connection:
        return {**reply, "recipe": read_recipe(connection, actor, reply["recipe_id"])}
