"""Isolated Interchange v1 contract, safe bounded YAML/JSON parsing, and export."""

import json
import math
from typing import Any, Literal
from uuid import uuid4

from fastapi import HTTPException
import yaml
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from platform_app.ingredient_models import Interpretation, Requirement, identify_interpretation
from platform_app.recipes import canonical_document, is_temp_group_id
from platform_app import components as component_links, recipe_facts
from platform_app.engineering import Engineering, normalize_graph
from platform_app.units import Convention

SUPPORTED_VERSION = 1
MAX_DOCUMENT_BYTES = 256_000
MAX_NESTING_DEPTH = 16
MAX_YAML_EVENTS = 10_000
MAX_GROUPS = 100
MAX_ITEMS = 500
MAX_TITLE_LENGTH = 300
MAX_TEXT_LENGTH = 4000
MAX_ID_LENGTH = 128

ALLOWED_YAML_TAGS = frozenset(
    {
        "tag:yaml.org,2002:null",
        "tag:yaml.org,2002:bool",
        "tag:yaml.org,2002:int",
        "tag:yaml.org,2002:float",
        "tag:yaml.org,2002:str",
        "tag:yaml.org,2002:seq",
        "tag:yaml.org,2002:map",
    }
)


class InterchangeError(Exception):
    """Structured validation or parsing error safe to show in preview UI."""

    def __init__(self, errors: list[dict[str, str]]):
        self.errors = errors
        super().__init__(errors[0]["message"] if errors else "Invalid document")


def _error(path: str, message: str, hint: str) -> dict[str, str]:
    return {"path": path, "message": message, "hint": hint}


def _uid() -> str:
    return str(uuid4())


def _check_size(content: str) -> None:
    if not isinstance(content, str) or not content.strip():
        raise InterchangeError(
            [_error("$", "Document content is empty.", "Provide a YAML or JSON document with version: 1 and title.")]
        )
    try:
        size = len(content.encode("utf-8"))
    except UnicodeEncodeError as exc:
        raise InterchangeError([_error("$", "Invalid Unicode text.", "Remove unpaired Unicode surrogates.")]) from exc
    if size > MAX_DOCUMENT_BYTES:
        raise InterchangeError(
            [
                _error(
                    "$",
                    f"Document exceeds maximum size of {MAX_DOCUMENT_BYTES} bytes.",
                    "Split or shorten the document before importing.",
                )
            ]
        )


def _check_depth(value: Any, path: str = "$", depth: int = 0) -> None:
    if depth > MAX_NESTING_DEPTH:
        raise InterchangeError(
            [
                _error(
                    path,
                    f"Nesting exceeds maximum depth of {MAX_NESTING_DEPTH}.",
                    "Flatten nested structures to match the Interchange v1 schema.",
                )
            ]
        )
    if isinstance(value, str):
        if "\x00" in value:
            raise InterchangeError(
                [_error(path, "NUL control characters are not allowed.", "Remove embedded '\\u0000' characters from the text.")]
            )
        try:
            value.encode("utf-8")
        except UnicodeEncodeError as exc:
            raise InterchangeError([_error(path, "Invalid Unicode text.", "Remove unpaired Unicode surrogates.")]) from exc
    if isinstance(value, dict):
        if len(value) > MAX_ITEMS:
            raise InterchangeError(
                [
                    _error(
                        path,
                        f"Mapping exceeds maximum length of {MAX_ITEMS} keys.",
                        f"Reduce this object to at most {MAX_ITEMS} keys.",
                    )
                ]
            )
        for key, item in value.items():
            if not isinstance(key, str):
                raise InterchangeError(
                    [_error(path, "Mapping keys must be strings.", "Quote non-string keys or use plain field names.")]
                )
            _check_depth(item, f"{path}.{key}", depth + 1)
    elif isinstance(value, list):
        if len(value) > MAX_ITEMS:
            raise InterchangeError(
                [
                    _error(
                        path,
                        f"Collection exceeds maximum length of {MAX_ITEMS} items.",
                        f"Reduce this list to at most {MAX_ITEMS} items.",
                    )
                ]
            )
        for index, item in enumerate(value):
            _check_depth(item, f"{path}[{index}]", depth + 1)
    elif isinstance(value, float) and not math.isfinite(value):
        raise InterchangeError(
            [_error(path, "Nonfinite numbers are not allowed.", "Replace NaN or Infinity with a finite number or remove it.")]
        )


def _location(mark: yaml.error.Mark | None) -> str:
    if mark is None:
        return "$"
    return f"line {mark.line + 1}, col {mark.column + 1}"


def _scan_yaml_events(content: str) -> None:
    event_count = 0
    document_count = 0
    depth = 0
    try:
        for event in yaml.parse(content, Loader=yaml.SafeLoader):
            event_count += 1
            if event_count > MAX_YAML_EVENTS:
                raise InterchangeError(
                    [
                        _error(
                            _location(getattr(event, "start_mark", None)),
                            f"YAML exceeds maximum complexity ({MAX_YAML_EVENTS} events).",
                            "Simplify the document and remove repeated structures.",
                        )
                    ]
                )
            if isinstance(event, yaml.DocumentStartEvent):
                document_count += 1
                if document_count > 1:
                    raise InterchangeError(
                        [
                            _error(
                                _location(event.start_mark),
                                "Multiple YAML documents in one input are not allowed.",
                                "Provide a single recipe document without '---' separators between documents.",
                            )
                        ]
                    )
            if isinstance(event, yaml.AliasEvent):
                raise InterchangeError(
                    [
                        _error(
                            _location(event.start_mark),
                            f"YAML alias '*{event.anchor}' is not allowed.",
                            "Inline the value directly instead of using YAML anchors or aliases.",
                        )
                    ]
                )
            if getattr(event, "anchor", None):
                raise InterchangeError(
                    [
                        _error(
                            _location(event.start_mark),
                            f"YAML anchor '&{event.anchor}' is not allowed.",
                            "Remove the anchor and repeat plain values where needed.",
                        )
                    ]
                )
            tag = getattr(event, "tag", None)
            if tag is not None and tag not in ALLOWED_YAML_TAGS:
                raise InterchangeError(
                    [
                        _error(
                            _location(event.start_mark),
                            f"Unsupported or unsafe YAML tag '{tag}'.",
                            "Use only plain strings, numbers, booleans, lists, and mappings.",
                        )
                    ]
                )
            if isinstance(event, (yaml.MappingStartEvent, yaml.SequenceStartEvent)):
                depth += 1
                if depth > MAX_NESTING_DEPTH:
                    raise InterchangeError(
                        [
                            _error(
                                _location(event.start_mark),
                                f"Nesting exceeds maximum depth of {MAX_NESTING_DEPTH}.",
                                "Flatten nested structures to match the Interchange v1 schema.",
                            )
                        ]
                    )
            elif isinstance(event, (yaml.MappingEndEvent, yaml.SequenceEndEvent)):
                depth -= 1
    except yaml.YAMLError as exc:
        mark = getattr(exc, "problem_mark", None) or getattr(exc, "context_mark", None)
        raise InterchangeError(
            [
                _error(
                    _location(mark),
                    f"Invalid YAML syntax: {getattr(exc, 'problem', None) or str(exc)}",
                    "Check indentation, quotes, and colons.",
                )
            ]
        ) from exc


class _StrictYamlLoader(yaml.SafeLoader):
    pass


def _construct_strict_mapping(loader: _StrictYamlLoader, node: yaml.MappingNode, deep: bool = False) -> dict[str, Any]:
    mapping: dict[str, Any] = {}
    for key_node, value_node in node.value:
        if key_node.tag not in ALLOWED_YAML_TAGS:
            raise InterchangeError(
                [
                    _error(
                        _location(key_node.start_mark),
                        f"Unsupported or unsafe YAML tag '{key_node.tag}'.",
                        "Use only plain string keys.",
                    )
                ]
            )
        key = loader.construct_object(key_node, deep=deep)
        if not isinstance(key, str):
            raise InterchangeError(
                [
                    _error(
                        _location(key_node.start_mark),
                        "YAML mapping keys must be strings.",
                        "Quote the key so it is parsed as text.",
                    )
                ]
            )
        if key in mapping:
            raise InterchangeError(
                [
                    _error(
                        _location(key_node.start_mark),
                        f"Duplicate key '{key}'.",
                        f"Remove or rename the duplicate '{key}' entry.",
                    )
                ]
            )
        mapping[key] = loader.construct_object(value_node, deep=deep)
    return mapping


def _construct_strict_int(loader: _StrictYamlLoader, node: yaml.ScalarNode) -> int:
    try:
        return loader.construct_yaml_int(node)
    except (ValueError, KeyError, OverflowError, IndexError, TypeError) as exc:
        raise InterchangeError(
            [
                _error(
                    _location(node.start_mark),
                    "Invalid integer value.",
                    "Use a finite base-10 integer or quote the value as text.",
                )
            ]
        ) from exc


def _construct_strict_bool(loader: _StrictYamlLoader, node: yaml.ScalarNode) -> bool:
    try:
        return loader.construct_yaml_bool(node)
    except (ValueError, KeyError, OverflowError, IndexError, TypeError) as exc:
        raise InterchangeError(
            [
                _error(
                    _location(node.start_mark),
                    "Invalid boolean value.",
                    "Use true or false, or quote the value as text.",
                )
            ]
        ) from exc


def _construct_strict_float(loader: _StrictYamlLoader, node: yaml.ScalarNode) -> float:
    try:
        value = loader.construct_yaml_float(node)
    except (ValueError, KeyError, OverflowError, IndexError, TypeError) as exc:
        raise InterchangeError(
            [
                _error(
                    _location(node.start_mark),
                    "Invalid floating-point value.",
                    "Use a finite number or quote the value as text.",
                )
            ]
        ) from exc
    if not math.isfinite(value):
        raise InterchangeError(
            [
                _error(
                    _location(node.start_mark),
                    "Nonfinite numbers are not allowed.",
                    "Replace .nan, .inf, or -.inf with a finite number or remove it.",
                )
            ]
        )
    return value


def _reject_unknown_tag(loader: _StrictYamlLoader, tag_suffix: str, node: yaml.Node) -> None:
    raise InterchangeError(
        [
            _error(
                _location(node.start_mark),
                f"Unsupported or unsafe YAML tag '{node.tag}'.",
                "Use only plain strings, numbers, booleans, lists, and mappings.",
            )
        ]
    )


_StrictYamlLoader.add_constructor(
    yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG,
    _construct_strict_mapping,
)
_StrictYamlLoader.add_constructor(
    "tag:yaml.org,2002:int",
    _construct_strict_int,
)
_StrictYamlLoader.add_constructor(
    "tag:yaml.org,2002:bool",
    _construct_strict_bool,
)
_StrictYamlLoader.add_constructor(
    "tag:yaml.org,2002:float",
    _construct_strict_float,
)
for _disallowed_tag in (
    "tag:yaml.org,2002:timestamp",
    "tag:yaml.org,2002:binary",
    "tag:yaml.org,2002:omap",
    "tag:yaml.org,2002:pairs",
    "tag:yaml.org,2002:set",
    "tag:yaml.org,2002:merge",
):
    _StrictYamlLoader.add_constructor(
        _disallowed_tag,
        lambda loader, node: _reject_unknown_tag(loader, "", node),
    )
_StrictYamlLoader.add_multi_constructor("", _reject_unknown_tag)


def parse_yaml(content: str) -> Any:
    _check_size(content)
    _scan_yaml_events(content)
    try:
        data = yaml.load(content, Loader=_StrictYamlLoader)  # A locked-down SafeLoader subclass.
    except InterchangeError:
        raise
    except yaml.YAMLError as exc:
        mark = getattr(exc, "problem_mark", None) or getattr(exc, "context_mark", None)
        raise InterchangeError(
            [
                _error(
                    _location(mark),
                    f"Invalid YAML syntax: {getattr(exc, 'problem', None) or str(exc)}",
                    "Check indentation, quotes, and colons.",
                )
            ]
        ) from exc
    except (ValueError, KeyError, OverflowError, IndexError, TypeError) as exc:
        raise InterchangeError([_error("$", "Invalid YAML scalar.", "Use a valid plain scalar value.")]) from exc
    _check_depth(data)
    return data


def _json_pairs_no_duplicates(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise InterchangeError(
                [_error("$", f"Duplicate key '{key}' in JSON object.", f"Remove or rename the duplicate '{key}' entry.")]
            )
        result[key] = value
    return result


def _json_reject_constant(value: str) -> Any:
    raise InterchangeError(
        [
            _error(
                "$",
                f"Nonfinite number '{value}' is not allowed.",
                "Replace NaN, Infinity, or -Infinity with a finite number or remove it.",
            )
        ]
    )


def parse_json(content: str) -> Any:
    _check_size(content)
    try:
        data = json.loads(
            content,
            object_pairs_hook=_json_pairs_no_duplicates,
            parse_constant=_json_reject_constant,
        )
    except InterchangeError:
        raise
    except json.JSONDecodeError as exc:
        raise InterchangeError(
            [
                _error(
                    f"line {exc.lineno}, col {exc.colno}",
                    f"Invalid JSON syntax: {exc.msg}.",
                    "Check quotes, commas, and matching braces/brackets.",
                )
            ]
        ) from exc
    except (RecursionError, ValueError, OverflowError) as exc:
        raise InterchangeError([_error("$", "JSON exceeds safe parsing limits.", "Reduce nesting or shorten numeric values.")]) from exc
    _check_depth(data)
    return data


class StrictInterchangeModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class InterchangeGroup(StrictInterchangeModel):
    id: str | None = Field(default=None, min_length=1, max_length=MAX_ID_LENGTH)
    title: str = Field(min_length=1, max_length=MAX_TITLE_LENGTH)

    @model_validator(mode="after")
    def strip_title(self) -> "InterchangeGroup":
        self.title = self.title.strip()
        if not self.title:
            raise ValueError("Group title cannot be blank")
        return self


class InterchangeIngredient(StrictInterchangeModel):
    id: str | None = Field(default=None, min_length=1, max_length=MAX_ID_LENGTH)
    group: str | None = Field(default=None, min_length=1, max_length=MAX_ID_LENGTH)
    original: str | None = Field(default=None, min_length=1, max_length=MAX_TEXT_LENGTH)
    text: str | None = Field(default=None, min_length=1, max_length=MAX_TEXT_LENGTH)
    unresolved: bool = Field(default=False, strict=True)
    optional: bool = Field(default=False, strict=True)
    interpretation: Interpretation | None = None
    requirements: list[Requirement] | None = Field(default=None, max_length=30)

    @model_validator(mode="before")
    @classmethod
    def expand_compact(cls, value: Any) -> Any:
        if isinstance(value, str):
            return {"original": value}
        return value

    @model_validator(mode="after")
    def check_wording(self) -> "InterchangeIngredient":
        if self.original is None and self.text is None:
            raise ValueError("Ingredient requires 'original' (or 'text')")
        if self.original is not None and self.text is not None and self.original != self.text:
            raise ValueError("Ingredient 'original' and 'text' must match when both are provided")
        resolved = self.original if self.original is not None else self.text
        assert resolved is not None
        if not resolved.strip():
            raise ValueError("Ingredient wording cannot be blank")
        self.original = resolved
        self.text = resolved
        if self.requirements is not None:
            if self.interpretation and self.interpretation.requirements:
                raise ValueError("Supply requirements once")
            self.interpretation = (self.interpretation or Interpretation()).model_copy(update={"requirements": self.requirements})
        return self


class InterchangeStep(StrictInterchangeModel):
    id: str | None = Field(default=None, min_length=1, max_length=MAX_ID_LENGTH)
    group: str | None = Field(default=None, min_length=1, max_length=MAX_ID_LENGTH)
    text: str = Field(min_length=1, max_length=MAX_TEXT_LENGTH)
    optional: bool = Field(default=False, strict=True)

    @model_validator(mode="before")
    @classmethod
    def expand_compact(cls, value: Any) -> Any:
        if isinstance(value, str):
            return {"text": value}
        return value

    @model_validator(mode="after")
    def check_text(self) -> "InterchangeStep":
        if not self.text.strip():
            raise ValueError("Step text cannot be blank")
        return self


class InterchangeDocument(StrictInterchangeModel):
    version: int = Field(strict=True)
    convention: Convention | None = None
    title: str = Field(min_length=1, max_length=MAX_TITLE_LENGTH)
    servings: recipe_facts.Servings | None = None
    total_minutes: recipe_facts.TotalMinutes | None = None
    ingredient_groups: list[InterchangeGroup] = Field(default_factory=list, max_length=MAX_GROUPS)
    ingredients: list[InterchangeIngredient] = Field(default_factory=list, max_length=MAX_ITEMS)
    instruction_groups: list[InterchangeGroup] = Field(default_factory=list, max_length=MAX_GROUPS)
    steps: list[InterchangeStep] = Field(default_factory=list, max_length=MAX_ITEMS)
    engineering: Engineering | None = None
    outputs: list[component_links.RecipeOutput] = Field(default_factory=list, max_length=50)
    components: list[component_links.ComponentUse] = Field(default_factory=list, max_length=100)

    @model_validator(mode="after")
    def check_core(self) -> "InterchangeDocument":
        if self.version != SUPPORTED_VERSION:
            raise ValueError(f"Unsupported version {self.version}; expected {SUPPORTED_VERSION}")
        self.title = self.title.strip()
        if not self.title:
            raise ValueError("Title cannot be blank")
        return self


def _format_path(loc: tuple[Any, ...]) -> str:
    parts: list[str] = []
    for item in loc:
        if isinstance(item, int):
            if parts:
                parts[-1] = f"{parts[-1]}[{item}]"
            else:
                parts.append(f"[{item}]")
        else:
            parts.append(str(item))
    return ".".join(parts) or "$"


def _hint_for_validation_error(err: dict[str, Any]) -> str:
    loc = err.get("loc", ())
    err_type = err.get("type", "")
    if loc == ("version",):
        return "Set version to integer 1."
    if err_type == "missing":
        return f"Add the required field '{loc[-1] if loc else 'value'}'."
    if err_type == "extra_forbidden":
        return "Remove unsupported fields. Interchange v1 core supports version, title, servings, total_minutes, convention, ingredient_groups, ingredients, instruction_groups, steps, engineering, outputs, and components."
    if err_type in {"int_type", "int_parsing"}:
        return "Provide a plain integer value."
    if loc in {("servings",), ("total_minutes",)}:
        most = recipe_facts.MAX_SERVINGS if loc == ("servings",) else recipe_facts.MAX_MINUTES
        return f"Provide a whole number from 1 to {most}, or leave the field out."
    if err_type == "list_type":
        return "Provide a list (sequence) of items."
    if err_type == "too_long":
        return "Shorten this value or reduce the number of items."
    return "Adjust the value to match the Interchange v1 contract."


def _validate_references(doc: InterchangeDocument) -> list[dict[str, str]]:
    errors: list[dict[str, str]] = []
    seen: dict[str, str] = {}

    def register_id(item_id: str | None, path: str) -> None:
        if item_id is None:
            return
        if item_id in seen:
            errors.append(
                _error(
                    path,
                    f"Duplicate id '{item_id}' (already used at {seen[item_id]}).",
                    "Give every group, ingredient, and step a unique id or omit id to assign one.",
                )
            )
        else:
            seen[item_id] = path

    ingredient_group_ids: set[str] = set()
    for index, group in enumerate(doc.ingredient_groups):
        register_id(group.id, f"ingredient_groups[{index}].id")
        if group.id:
            ingredient_group_ids.add(group.id)

    instruction_group_ids: set[str] = set()
    for index, group in enumerate(doc.instruction_groups):
        register_id(group.id, f"instruction_groups[{index}].id")
        if group.id:
            instruction_group_ids.add(group.id)

    for index, ingredient in enumerate(doc.ingredients):
        register_id(ingredient.id, f"ingredients[{index}].id")
        if ingredient.interpretation:
            for ri, requirement in enumerate(ingredient.interpretation.requirements):
                register_id(requirement.id, f"ingredients[{index}].requirements[{ri}].id")
                for ci, choice in enumerate(requirement.choices):
                    register_id(choice.id, f"ingredients[{index}].requirements[{ri}].choices[{ci}].id")
        if ingredient.group is not None and ingredient.group not in ingredient_group_ids:
            errors.append(
                _error(
                    f"ingredients[{index}].group",
                    f"Unknown ingredient group '{ingredient.group}'.",
                    f"Add a group with id '{ingredient.group}' to ingredient_groups or remove this reference.",
                )
            )

    for index, step in enumerate(doc.steps):
        register_id(step.id, f"steps[{index}].id")
        if step.group is not None and step.group not in instruction_group_ids:
            errors.append(
                _error(
                    f"steps[{index}].group",
                    f"Unknown instruction group '{step.group}'.",
                    f"Add a group with id '{step.group}' to instruction_groups or remove this reference.",
                )
            )

    if doc.engineering:
        for index, action in enumerate(doc.engineering.actions):
            register_id(action.id, f"engineering.actions[{index}].id")
            for n, output in enumerate(action.outputs):
                register_id(output.id, f"engineering.actions[{index}].outputs[{n}].id")
    for field in component_links.FIELDS:
        for index, entry in enumerate(getattr(doc, field)):
            register_id(entry.id, f"{field}[{index}].id")
    return errors


def parse_interchange(fmt: Literal["yaml", "json"], content: str) -> InterchangeDocument:
    """Safely parse and validate a YAML or JSON string against Interchange v1."""
    raw = parse_yaml(content) if fmt == "yaml" else parse_json(content)
    if not isinstance(raw, dict):
        raise InterchangeError(
            [_error("$", "Document root must be a mapping/object.", "Provide an object with version: 1 and title.")]
        )
    if "version" in raw and isinstance(raw["version"], bool):
        raise InterchangeError(
            [_error("version", "Version must be integer 1, not a boolean.", "Set version to integer 1.")]
        )
    if "version" in raw and isinstance(raw["version"], int) and raw["version"] != SUPPORTED_VERSION:
        raise InterchangeError(
            [
                _error(
                    "version",
                    f"Unsupported version {raw['version']}.",
                    f"Set version to {SUPPORTED_VERSION}.",
                )
            ]
        )
    try:
        doc = InterchangeDocument.model_validate(raw)
    except ValidationError as exc:
        errors = [
            _error(_format_path(err["loc"]), err["msg"], _hint_for_validation_error(err))
            for err in exc.errors()
        ]
        raise InterchangeError(errors) from exc
    ref_errors = _validate_references(doc)
    if ref_errors:
        raise InterchangeError(ref_errors)
    return doc


def remap_for_import(doc: InterchangeDocument) -> tuple[dict[str, Any], dict[str, str]]:
    """Remap all external IDs and internal group references into a fresh UUID namespace."""
    id_map: dict[str, str] = {}

    def fresh(old_id: str | None) -> str:
        new_id = _uid()
        if old_id is not None:
            id_map[old_id] = new_id
        return new_id

    ingredient_groups = [{"id": fresh(g.id), "title": g.title} for g in doc.ingredient_groups]
    instruction_groups = [{"id": fresh(g.id), "title": g.title} for g in doc.instruction_groups]
    def remap_interpretation(item):
        if not item.interpretation:
            return {}
        mapped = identify_interpretation(item.interpretation, external=True, text=item.text)
        for old, new in zip(item.interpretation.requirements, mapped["requirements"]):
            if old.id:
                id_map[old.id] = new["id"]
            for old_choice, new_choice in zip(old.choices, new["choices"]):
                # Portable names survive export; local catalog identities never cross households.
                new_choice["food_id"] = None
                new_choice.pop("selection_evidence", None)
                for field in ("substitution", "satisfaction"):
                    if new_choice.get(field):
                        new_choice[field]["relation_id"] = None
                if old_choice.id:
                    id_map[old_choice.id] = new_choice["id"]
        return {"interpretation": mapped}

    ingredients = [
        {
            "id": fresh(i.id),
            "text": i.text,
            "group": id_map[i.group] if i.group is not None else None,
            "unresolved": i.unresolved,
            **({"optional": True} if i.optional else {}),
            **remap_interpretation(i),
        }
        for i in doc.ingredients
    ]
    steps = [
        {
            "id": fresh(s.id),
            "text": s.text,
            "group": id_map[s.group] if s.group is not None else None,
            "optional": s.optional,
        }
        for s in doc.steps
    ]
    graph_model = doc.engineering
    if graph_model:
        graph_data = graph_model.model_dump(exclude_none=True)
        action_ids = {a["id"]: _uid() for a in graph_data["actions"]}
        output_ids = {o["id"]: _uid() for a in graph_data["actions"] for o in a["outputs"]}
        id_map.update(action_ids)
        id_map.update(output_ids)
        for action in graph_data["actions"]:
            action["id"] = action_ids[action["id"]]
            action["prerequisites"] = [action_ids.get(i, i) for i in action["prerequisites"]]
            for output in action["outputs"]:
                output["id"] = output_ids[output["id"]]
            for item in action["inputs"]:
                if item["source"] == "output":
                    item["source_id"] = output_ids.get(item["source_id"], item["source_id"])
        graph_model = Engineering.model_validate(graph_data)
    try:
        graph = normalize_graph(graph_model,
            {old.id: new["id"] for old, new in zip(doc.ingredients, ingredients) if old.id},
            {old.id: new["id"] for old, new in zip(doc.steps, steps) if old.id},
            {"ingredients": ingredients, "steps": steps, "convention": doc.convention})
    except ValueError as exc:
        raise InterchangeError([_error("engineering", str(exc), "Repair the action links and allocations.")]) from exc
    links = {}
    for field in component_links.FIELDS:
        entries = [component_links.portable(field, e.model_dump(exclude_none=True)) for e in getattr(doc, field)]
        for entry in entries:
            entry["id"] = fresh(entry.get("id"))
            if entry.get("action_id"):
                entry["action_id"] = id_map.get(entry["action_id"], entry["action_id"])
        if entries:
            links[field] = entries
    return (
        {
            **links,
            **({"engineering": graph} if graph else {}),
            "version": SUPPORTED_VERSION,
            "title": doc.title,
            **recipe_facts.stated(vars(doc)),
            **({"convention": doc.convention} if doc.convention else {}),
            "ingredient_groups": ingredient_groups,
            "ingredients": ingredients,
            "instruction_groups": instruction_groups,
            "steps": steps,
        },
        id_map,
    )


def validate_for_edit(doc: InterchangeDocument, previous: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    """Validate an in-place edit against the current recipe head, preserving existing IDs."""
    errors: list[dict[str, str]] = []

    def allowed_ids(field: str) -> set[str]:
        return {item["id"] for item in previous.get(field, []) if item.get("id")}

    group_maps: dict[str, dict[str, str]] = {}
    out_groups: dict[str, list[dict[str, Any]]] = {}
    for field in ("ingredient_groups", "instruction_groups"):
        allowed = allowed_ids(field)
        mapping: dict[str, str] = {}
        items = getattr(doc, field)
        out_items: list[dict[str, Any]] = []
        for index, group in enumerate(items):
            temporary = is_temp_group_id(group.id, allowed)
            if group.id is not None and group.id not in allowed and not temporary:
                errors.append(
                    _error(
                        f"{field}[{index}].id",
                        f"Unknown or foreign id '{group.id}' for this recipe.",
                        "Keep an existing id, omit it, or use a non-blank temp:<name> id for a new referenced group.",
                    )
                )
                continue
            final_id = _uid() if temporary or group.id is None else group.id
            if group.id is not None:
                mapping[group.id] = final_id
            out_items.append({"id": final_id, "title": group.title})
        group_maps[field] = mapping
        out_groups[field] = out_items

    out_lines: dict[str, list[dict[str, Any]]] = {}
    for field, group_field, extra_key in (
        ("ingredients", "ingredient_groups", "unresolved"),
        ("steps", "instruction_groups", "optional"),
    ):
        allowed = allowed_ids(field)
        items = getattr(doc, field)
        out_items = []
        for index, item in enumerate(items):
            referenced = set()
            if doc.engineering:
                if field == "ingredients":
                    referenced.update(t.ingredient_id for t in doc.engineering.totals)
                    referenced.update(i.source_id for a in doc.engineering.actions for i in a.inputs if i.source == "ingredient")
                else:
                    referenced.update(a.step_id for a in doc.engineering.actions)
            temporary = is_temp_group_id(item.id, allowed) and item.id in referenced
            if item.id is not None and item.id not in allowed and not temporary:
                errors.append(
                    _error(
                        f"{field}[{index}].id",
                        f"Unknown or foreign id '{item.id}' for this recipe.",
                        "Keep existing ids from this recipe or omit id for new lines.",
                    )
                )
                continue
            final_id = _uid() if temporary else item.id or _uid()
            group_id = group_maps[group_field].get(item.group) if item.group is not None else None
            interpretation = None
            if field == "ingredients" and item.interpretation:
                old = next((line for line in previous.get(field, []) if line.get("id") == item.id), {})
                try:
                    interpretation = identify_interpretation(item.interpretation, old.get("interpretation"), text=item.text)
                    # Portable exports omit household IDs. Retain an existing local
                    # mapping only when the same choice and portable meaning survive.
                    old_choices = {choice["id"]: choice for requirement in (old.get("interpretation") or {}).get("requirements", [])
                                   for choice in requirement["choices"] if choice.get("id")}
                    for requirement in interpretation["requirements"]:
                        for choice in requirement["choices"]:
                            prior = old_choices.get(choice.get("id"), {})
                            if choice.get("food_id") or not prior.get("food_id") or choice["food"] != prior.get("food"):
                                continue
                            def portable_evidence(value):
                                return {k: v for k, v in value.items() if k != "relation_id"} if value else None
                            if any(portable_evidence(choice.get(field)) != portable_evidence(prior.get(field))
                                   for field in ("substitution", "satisfaction")):
                                continue
                            choice["food_id"] = prior["food_id"]
                            for attribute in ("substitution", "satisfaction", "selection_evidence"):
                                if prior.get(attribute):
                                    choice[attribute] = prior[attribute]
                except ValueError as exc:
                    errors.append(_error(f"{field}[{index}].requirements", str(exc), "Keep identities from this ingredient or omit IDs for new entries."))
            entry = {
                "id": final_id,
                "text": item.text,
                "group": group_id,
                extra_key: getattr(item, extra_key),
                **({"optional": True} if field == "ingredients" and item.optional else {}),
                **({"interpretation": interpretation} if interpretation else {}),
            }
            out_items.append(entry)
        out_lines[field] = out_items

    links = {}
    for field in component_links.FIELDS:
        entries = [e.model_dump(exclude_none=True) for e in getattr(doc, field)]
        component_links.keep_local(field, entries, previous.get(field, []))
        try:
            component_links.identify(entries, previous.get(field, []))
        except HTTPException as exc:
            errors.append(_error(field, exc.detail, "Keep the ids from this recipe or omit them for new entries."))
        if entries:
            links[field] = entries

    if errors:
        raise InterchangeError(errors)

    normalized = {
        **links,
        "version": SUPPORTED_VERSION,
        "title": doc.title,
        **recipe_facts.stated(vars(doc)),
        **({"convention": doc.convention} if doc.convention else {}),
        "ingredient_groups": out_groups["ingredient_groups"],
        "ingredients": out_lines["ingredients"],
        "instruction_groups": out_groups["instruction_groups"],
        "steps": out_lines["steps"],
    }

    try:
        graph = normalize_graph(doc.engineering,
            {old.id: new["id"] for old, new in zip(doc.ingredients, out_lines["ingredients"]) if old.id},
            {old.id: new["id"] for old, new in zip(doc.steps, out_lines["steps"]) if old.id},
            {"ingredients": out_lines["ingredients"], "steps": out_lines["steps"], "convention": doc.convention})
        if graph:
            normalized["engineering"] = graph
    except ValueError as exc:
        errors.append(_error("engineering", str(exc), "Repair the action links and allocations."))
        raise InterchangeError(errors)
    previous_canonical = canonical_document(previous)

    def diff_counts(field: str) -> dict[str, int]:
        old = {item["id"] for item in previous_canonical[field]}
        new = {item["id"] for item in normalized[field]}
        return {"added": len(new - old), "removed": len(old - new), "kept": len(old & new)}

    summary = {
        "title": normalized["title"],
        "unchanged": previous_canonical == canonical_document(normalized),
        "ingredient_groups": diff_counts("ingredient_groups"),
        "ingredients": diff_counts("ingredients"),
        "instruction_groups": diff_counts("instruction_groups"),
        "steps": diff_counts("steps"),
        "number_changes": recipe_facts.changes(previous, normalized),
        "unresolved_count": sum(1 for i in normalized["ingredients"] if i["unresolved"]),
        **_unlinked(normalized),
    }
    return normalized, summary


def broken_links(doc: InterchangeDocument, previous: dict[str, Any]) -> list[str]:
    """Name each saved link, action, allocation and output an edit would disconnect."""
    before = previous.get("engineering") or {"totals": [], "actions": []}
    after = doc.engineering.model_dump(exclude_none=True) if doc.engineering else {"totals": [], "actions": []}
    ingredients = {item.id for item in doc.ingredients}
    steps = {item.id for item in doc.steps}
    actions = {a["id"] for a in after["actions"]}
    outputs = {o["id"] for a in after["actions"] for o in a["outputs"]}
    totals = {t["ingredient_id"] for t in after["totals"]}
    labels = {a["id"]: a["label"] for a in before["actions"]}
    results = {o["id"]: o["label"] for a in before["actions"] for o in a["outputs"]}
    lines = {line["id"]: line["text"] for field in ("ingredients", "steps") for line in previous.get(field, [])}
    uses = {use.id: use for use in doc.components}
    found = []
    for use in previous.get("components", []):
        kept = uses.get(use["id"])
        if not kept:
            if use.get("recipe_id"):
                found.append(f"{use['label']} loses its linked recipe")
        elif use.get("action_id") in labels and kept.action_id not in actions:
            found.append(f"{use['label']} loses its consuming action")
    found += [f"Action {label} is removed" for identity, label in labels.items() if identity not in actions]
    found += [f"Output {label} is removed" for identity, label in results.items() if identity not in outputs]
    for action in before["actions"]:
        if action["id"] not in actions:
            continue
        label = action["label"]
        if action["step_id"] not in steps:
            found.append(f"{label} loses its prose step {lines.get(action['step_id'], '')}".strip())
        found += [f"{label} loses its prerequisite {labels.get(prior, prior)}"
                  for prior in action["prerequisites"] if prior not in actions]
        for item in action["inputs"]:
            source = item["source_id"]
            if item["source"] == "output":
                if source not in outputs:
                    found.append(f"{label} loses its input {results.get(source, source)}")
            elif source not in ingredients:
                found.append(f"{label} loses its allocation of {lines.get(source, source)}")
            elif (item.get("remainder") or item.get("fraction")) and source not in totals:
                found.append(f"{label} loses the total behind its allocation of {lines.get(source, source)}")
    return found


def unlinked_uses(document):
    """Each component use that still needs relinking."""
    return [{"id": use["id"], "label": use["label"]}
            for use in document.get("components", []) if not use.get("recipe_id")]


def _unlinked(document):
    uses = unlinked_uses(document)
    return {"unlinked_components_count": len(uses), "unlinked_components": uses} if uses else {}


def summarize_import(doc: dict[str, Any], id_map: dict[str, str]) -> dict[str, Any]:
    return {
        "title": doc["title"],
        "ingredient_groups_count": len(doc["ingredient_groups"]),
        "ingredients_count": len(doc["ingredients"]),
        "instruction_groups_count": len(doc["instruction_groups"]),
        "steps_count": len(doc["steps"]),
        "unresolved_count": sum(1 for i in doc["ingredients"] if i["unresolved"]),
        "remapped_ids_count": len(id_map),
        **_unlinked(doc),
    }


def export_document(document: dict[str, Any], fmt: Literal["yaml", "json"]) -> str:
    """Export a stored recipe document in deterministic Interchange v1 YAML or JSON."""
    payload: dict[str, Any] = {
        "version": SUPPORTED_VERSION,
        "title": document["title"],
        **recipe_facts.stated(document),
    }
    if document.get("engineering"):
        payload["engineering"] = document["engineering"]
    if document.get("convention"):
        payload["convention"] = document["convention"]
    ingredient_groups = [
        {"id": g["id"], "title": g["title"]} for g in document.get("ingredient_groups", [])
    ]
    if ingredient_groups:
        payload["ingredient_groups"] = ingredient_groups
    else:
        payload["ingredient_groups"] = []

    ingredients: list[dict[str, Any]] = []
    for item in document.get("ingredients", []):
        entry: dict[str, Any] = {"id": item["id"]}
        if item.get("group") is not None:
            entry["group"] = item["group"]
        entry["original"] = item["text"]
        if item.get("interpretation"):
            interpretation = item["interpretation"]
            # Catalog IDs and candidate evidence belong to this household.
            # Keep the portable relationship meaning without database identifiers.
            from copy import deepcopy
            requirements = deepcopy(interpretation.get("requirements", []))
            for requirement in requirements:
                for choice in requirement["choices"]:
                    choice.pop("food_id", None)
                    choice.pop("selection_evidence", None)
                    for field in ("substitution", "satisfaction"):
                        if choice.get(field):
                            choice[field].pop("relation_id", None)
            entry["requirements"] = requirements
            entry["interpretation"] = {k: v for k, v in interpretation.items() if k != "requirements"}
        if item.get("unresolved"):
            entry["unresolved"] = True
        if item.get("optional"):
            entry["optional"] = True
        ingredients.append(entry)
    payload["ingredients"] = ingredients

    instruction_groups = [
        {"id": g["id"], "title": g["title"]} for g in document.get("instruction_groups", [])
    ]
    if instruction_groups:
        payload["instruction_groups"] = instruction_groups
    else:
        payload["instruction_groups"] = []

    steps: list[dict[str, Any]] = []
    for item in document.get("steps", []):
        entry = {"id": item["id"]}
        if item.get("group") is not None:
            entry["group"] = item["group"]
        entry["text"] = item["text"]
        if item.get("optional"):
            entry["optional"] = True
        steps.append(entry)
    payload["steps"] = steps

    for field in component_links.FIELDS:
        if document.get(field):
            payload[field] = [component_links.portable(field, entry) for entry in document[field]]

    if fmt == "json":
        return json.dumps(payload, indent=2, ensure_ascii=False) + "\n"
    return yaml.safe_dump(payload, allow_unicode=True, sort_keys=False, default_flow_style=False)
