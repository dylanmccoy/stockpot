"""Offline deterministic evaluation replay, verification promotion, and baseline comparison.

Pure read-only module: never modifies household databases, never rewrites production
extractors, and blocks outbound network sockets during replay.
"""

from __future__ import annotations

import argparse
from collections import Counter
from contextlib import contextmanager
from difflib import SequenceMatcher
from fractions import Fraction
import hashlib
import importlib.metadata
import json
import pathlib
import platform
import re
import socket
import statistics
import subprocess
import sys
import threading
import time
from typing import Any, Callable, Literal, TypedDict
from uuid import uuid4

from recipe_scrapers import scrape_html

from platform_app.cards import VERSION as CARDS_VERSION, extract_cards

ALLOWED_SPLITS = ("representative", "challenge", "regression", "held_out")
ALLOWED_REVIEW_LEVELS = ("unreviewed", "accepted", "verified")
ALLOWED_CORRECTION_ORIGINS = ("source_correction", "household_preference")
# Names the rules of `score_case`. A change to them needs a new name.
SCORER = "recipe-lines/1"
# What a case asks for. A case without a task is a whole recipe page.
RECIPE, LINE = "recipe", "measurement_spans"
# What the scorer cannot say. It compares numbers only, and nothing reports page locations.
CHECKS = {
    "units": {"status": "unscorable", "reason": "units_not_compared"},
    "dom_location": {"status": "missing", "reason": "not_reported"},
}

_UNICODE_FRACTIONS = {
    "¼": " 1/4 ",
    "½": " 1/2 ",
    "¾": " 3/4 ",
    "⅓": " 1/3 ",
    "⅔": " 2/3 ",
    "⅕": " 1/5 ",
    "⅖": " 2/5 ",
    "⅗": " 3/5 ",
    "⅘": " 4/5 ",
    "⅙": " 1/6 ",
    "⅚": " 5/6 ",
    "⅛": " 1/8 ",
    "⅜": " 3/8 ",
    "⅝": " 5/8 ",
    "⅞": " 7/8 ",
}
_NUMBER_RE = re.compile(r"(?P<whole>\d+)\s+(?P<num>\d+)\s*/\s*(?P<den>\d+)|(?P<frac>\d+\s*/\s*\d+)|(?P<dec>\d+(?:\.\d+)?)")
_WS_RE = re.compile(r"\s+")
_NET_LOCK = threading.Lock()
_NET_DEPTH = 0
_ORIG_NET: dict[str, Any] = {}


# What `replay_manifest` and `score_case` return, as the replies describe it. These only document: nothing checks a
# report against them but tests/test_platform_u17a.py. A part that no screen reads is `dict[str, Any]`.
# `lines` is left out: no run of a household has line cases, only a replay from the command line.
class ScoreCheck(TypedDict):
    status: str
    reason: str


class ScoreChecks(TypedDict):
    units: ScoreCheck
    dom_location: ScoreCheck


class ScoreDenominators(TypedDict):
    expected_ingredients: int
    actual_ingredients: int
    expected_steps: int
    actual_steps: int
    expected_groups: int


class CountedLines(TypedDict):
    count: int
    items: list[str]


class CountedMistakes(TypedDict):
    count: int
    items: list[dict[str, Any]]


class RecipeScore(TypedDict):
    passed: bool
    ingredient_precision: float | None
    ingredient_recall: float | None
    step_precision: float | None
    step_recall: float | None
    group_retention: float | None
    denominators: ScoreDenominators
    missing_ingredients: CountedLines
    extra_ingredients: CountedLines
    duplicate_ingredient_errors: CountedMistakes
    missing_steps: CountedLines
    extra_steps: CountedLines
    wrong_numbers: CountedMistakes
    step_order_violations: CountedMistakes


class ReplayedCase(TypedDict):
    id: str
    split: str
    source_family: str
    input_sha256: str
    elapsed_ms: float
    error: str | None
    score: RecipeScore
    checks: ScoreChecks


class ExcludedCase(TypedDict):
    id: str
    split: str
    reason: str


class ReplayReport(TypedDict):
    schema_version: Literal[1]
    run_id: str
    dataset_version: str
    manifest_sha256: str
    baseline: str
    baseline_version: str
    code_version: str
    python_version: str
    recipe_scrapers_version: str
    offline: Literal[True]
    sealed_mode: bool
    included_splits: list[str]
    cases: list[ReplayedCase]
    excluded: list[ExcludedCase]
    splits: dict[str, dict[str, Any]]


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _expand_unicode_fractions(value: str) -> str:
    text = value
    for glyph, replacement in _UNICODE_FRACTIONS.items():
        text = text.replace(glyph, replacement)
    return text


def normalize_text(value: str) -> str:
    return _WS_RE.sub(" ", _expand_unicode_fractions(value).casefold().strip())


def extract_numbers(value: str) -> list[str]:
    text = _expand_unicode_fractions(value)
    normalized: list[str] = []
    for match in _NUMBER_RE.finditer(text):
        try:
            if match.group("whole") is not None:
                den = int(match.group("den"))
                if den == 0:
                    continue
                frac = Fraction(int(match.group("whole"))) + Fraction(int(match.group("num")), den)
            elif match.group("frac") is not None:
                frac = Fraction(match.group("frac").replace(" ", ""))
            else:
                frac = Fraction(match.group("dec"))
        except (ValueError, ZeroDivisionError):
            continue
        if frac.denominator == 1:
            normalized.append(str(frac.numerator))
        else:
            normalized.append(f"{frac.numerator}/{frac.denominator}")
    return normalized


def _ratio(numerator: int, denominator: int) -> float | None:
    if denominator <= 0:
        return None
    return round(numerator / denominator, 4)


def _package_version(name: str) -> str:
    try:
        return importlib.metadata.version(name)
    except importlib.metadata.PackageNotFoundError:
        return "unknown"


def _code_version() -> str:
    try:
        result = subprocess.run(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=str(pathlib.Path(__file__).resolve().parent),
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        return result.stdout.strip() or "unknown"
    except (OSError, subprocess.SubprocessError):
        return "unknown"


@contextmanager
def _block_network():
    global _NET_DEPTH

    def denied(*_args, **_kwargs):
        raise RuntimeError("Network access is blocked during offline evaluation replay.")

    with _NET_LOCK:
        if _NET_DEPTH == 0:
            _ORIG_NET["connect"] = socket.socket.connect
            _ORIG_NET["connect_ex"] = socket.socket.connect_ex
            _ORIG_NET["sendto"] = socket.socket.sendto
            _ORIG_NET["sendmsg"] = getattr(socket.socket, "sendmsg", None)
            _ORIG_NET["create_connection"] = socket.create_connection
            _ORIG_NET["getaddrinfo"] = socket.getaddrinfo
            socket.socket.connect = denied  # type: ignore[method-assign]
            socket.socket.connect_ex = denied  # type: ignore[method-assign]
            socket.socket.sendto = denied  # type: ignore[method-assign]
            if _ORIG_NET["sendmsg"] is not None:
                socket.socket.sendmsg = denied  # type: ignore[method-assign]
            socket.create_connection = denied  # type: ignore[assignment]
            socket.getaddrinfo = denied  # type: ignore[assignment]
        _NET_DEPTH += 1
    try:
        yield
    finally:
        with _NET_LOCK:
            _NET_DEPTH -= 1
            if _NET_DEPTH == 0:
                socket.socket.connect = _ORIG_NET["connect"]  # type: ignore[method-assign]
                socket.socket.connect_ex = _ORIG_NET["connect_ex"]  # type: ignore[method-assign]
                socket.socket.sendto = _ORIG_NET["sendto"]  # type: ignore[method-assign]
                if _ORIG_NET["sendmsg"] is not None:
                    socket.socket.sendmsg = _ORIG_NET["sendmsg"]  # type: ignore[method-assign]
                socket.create_connection = _ORIG_NET["create_connection"]  # type: ignore[assignment]
                socket.getaddrinfo = _ORIG_NET["getaddrinfo"]  # type: ignore[assignment]
                _ORIG_NET.clear()


def promote_verification(
    example: dict[str, Any],
    *,
    reviewer_id: str,
    verified_at: str,
    correction_origin: str,
    source_digest: str,
    reason: str,
) -> dict[str, Any]:
    """Explicitly promote an example to `verified`, separate from user acceptance.

    Household preference revisions can never become authoritative source gold labels.
    """
    if not reviewer_id or not reviewer_id.strip():
        raise ValueError("reviewer_id is required to verify an example.")
    if not reason or not reason.strip():
        raise ValueError("A verification reason is required.")
    if correction_origin not in ALLOWED_CORRECTION_ORIGINS:
        raise ValueError(f"Unsupported correction_origin: {correction_origin!r}")
    if correction_origin == "household_preference" or example.get("correction_origin") == "household_preference":
        raise ValueError("household_preference corrections cannot be promoted to verified source labels.")
    expected_digest = example.get("input_sha256")
    if not expected_digest or source_digest != expected_digest:
        raise ValueError("source_digest does not match example input_sha256.")

    promoted = json.loads(json.dumps(example))
    promoted["review_level"] = "verified"
    promoted["correction_origin"] = correction_origin
    promoted["verification"] = {
        "verified_by": reviewer_id.strip(),
        "verified_at": verified_at,
        "source_digest": source_digest,
        "reason": reason.strip(),
    }
    return promoted


def _safe_fixture_path(base_dir: pathlib.Path, rel_path: str) -> pathlib.Path:
    base = base_dir.resolve()
    target = (base / rel_path).resolve()
    if base not in target.parents and target != base:
        raise ValueError(f"Fixture path escapes manifest directory: {rel_path!r}")
    if not target.is_file():
        raise ValueError(f"Fixture file not found: {rel_path!r}")
    return target


def case_input(manifest_path: pathlib.Path, case: dict[str, Any]) -> bytes:
    """The saved page of one case in a loaded manifest."""
    return _safe_fixture_path(manifest_path.parent, case["input_path"]).read_bytes()


def _check_line_case(case, content):
    from platform_app.span_resolution_benchmark import line_problem

    try:
        problem = line_problem(content.decode("utf-8"), case.get("expected"), case.get("recorded_answer"))
    except UnicodeDecodeError:
        problem = "The line is not UTF-8 text."
    if problem:
        raise ValueError(f"Case {case['id']!r} is not a valid line case. {problem}")


def _score_lines(dataset_version, cases):
    """The recorded answers of the line cases, read by today's validator. Apart from the pages, whose scores differ."""
    from platform_app.span_resolution_benchmark import replay

    report = replay({"version": dataset_version, "cases": [
        {"id": case["id"], "group": case["split"], "text": text, "answer": json.dumps(case["recorded_answer"]),
         **case["expected"], "expected": case["expected"]["terms"]} for case, text in cases]})
    for scored, (case, _) in zip(report["cases"], cases):
        scored.update({name: case[name] for name in ("split", "source_family", "input_sha256")})
    return report


def load_manifest(
    manifest_path: pathlib.Path,
    *,
    verify_held_out_hashes: bool = False,
) -> dict[str, Any]:
    """Load and validate a frozen dataset manifest and enforce source-family split isolation."""
    raw_bytes = manifest_path.read_bytes()
    try:
        manifest = json.loads(raw_bytes.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError(f"Invalid manifest JSON/UTF-8: {exc}") from exc
    if not isinstance(manifest, dict):
        raise ValueError("Manifest root must be a JSON object.")
    schema_version = manifest.get("schema_version")
    if type(schema_version) is not int or schema_version != 1:
        raise ValueError(f"Unsupported manifest schema_version: {schema_version!r}")
    dataset_version = manifest.get("dataset_version")
    if not isinstance(dataset_version, str) or not dataset_version.strip():
        raise ValueError("Manifest requires a non-empty string dataset_version.")
    cases = manifest.get("cases")
    if not isinstance(cases, list):
        raise ValueError("Manifest requires a cases list.")

    seen_ids: set[str] = set()
    family_split: dict[str, str] = {}
    hash_split: dict[str, str] = {}
    base_dir = manifest_path.parent
    for idx, case in enumerate(cases):
        if not isinstance(case, dict):
            raise ValueError(f"Case at index {idx} must be a JSON object.")
        case_id = case.get("id")
        if not isinstance(case_id, str) or not case_id.strip() or case_id in seen_ids:
            raise ValueError(f"Invalid or duplicate case id at index {idx}: {case_id!r}")
        seen_ids.add(case_id)

        split = case.get("split")
        if split not in ALLOWED_SPLITS:
            raise ValueError(f"Case {case_id!r} has invalid split {split!r}")

        family = case.get("source_family")
        if not isinstance(family, str) or not family.strip():
            raise ValueError(f"Case {case_id!r} requires a non-empty source_family.")
        family_key = family.casefold().strip()
        if family_key in family_split and family_split[family_key] != split:
            raise ValueError(
                f"source_family {family!r} leaks across splits ({family_split[family_key]!r} and {split!r})."
            )
        family_split[family_key] = split

        if case.get("task", RECIPE) not in (RECIPE, LINE):
            raise ValueError(f"Case {case_id!r} has an unknown task {case['task']!r}.")

        review_level = case.get("review_level")
        if review_level not in ALLOWED_REVIEW_LEVELS:
            raise ValueError(f"Case {case_id!r} has invalid review_level {review_level!r}")

        expected_hash = case.get("input_sha256")
        if isinstance(expected_hash, str) and expected_hash:
            if expected_hash in hash_split and hash_split[expected_hash] != split:
                raise ValueError(
                    f"Identical input_sha256 {expected_hash[:12]}... leaks across splits ({hash_split[expected_hash]!r} and {split!r})."
                )
            hash_split[expected_hash] = split

        if split == "held_out" and not verify_held_out_hashes:
            continue

        rel_path = case.get("input_path")
        if not isinstance(rel_path, str) or not rel_path.strip():
            raise ValueError(f"Case {case_id!r} requires a non-empty string input_path.")
        fixture_path = _safe_fixture_path(base_dir, rel_path)
        content = fixture_path.read_bytes()
        actual_hash = _sha256(content)
        if expected_hash != actual_hash:
            raise ValueError(
                f"Fixture hash mismatch for case {case_id!r}: expected {expected_hash!r}, got {actual_hash!r}"
            )
        if case.get("task") == LINE:
            _check_line_case(case, content)

    return {
        **manifest,
        "manifest_sha256": _sha256(raw_bytes),
    }


def _run_platform_cards(raw: bytes, media_type: str, origin: str | None) -> dict[str, Any]:
    doc, _evidence = extract_cards(raw, media_type, origin, check=False)
    return {
        "title": doc.get("title", ""),
        "ingredients": [
            {"text": item["text"], "group": item.get("group")}
            for item in doc.get("ingredients", [])
        ],
        "steps": [
            {"text": item["text"], "group": item.get("group")}
            for item in doc.get("steps", [])
        ],
        "error": None,
    }


def _run_library_recipe_scrapers(raw: bytes, media_type: str, origin: str | None) -> dict[str, Any]:
    if media_type != "text/html":
        return {"title": "", "ingredients": [], "steps": [], "error": "Unsupported media type"}
    html = raw.decode("utf-8-sig")
    scraper = scrape_html(
        html,
        origin or "https://stockpot.invalid/recipe",
        online=False,
        supported_only=False,
        best_image=False,
    )
    title = scraper.title() or ""
    ingredients = [{"text": line, "group": None} for line in (scraper.ingredients() or []) if line.strip()]
    steps = [
        {"text": re.sub(r"^\d+[.)]\s+", "", line).strip(), "group": None}
        for line in (scraper.instructions() or "").splitlines()
        if line.strip()
    ]
    return {"title": title, "ingredients": ingredients, "steps": steps, "error": None}


def _run_existing_website_import(raw: bytes, media_type: str, origin: str | None) -> dict[str, Any]:
    if media_type != "text/html":
        return {"title": "", "ingredients": [], "steps": [], "error": "Unsupported media type"}
    from app.services.website_import import extract_recipe as legacy_extract_recipe

    html = raw.decode("utf-8-sig")
    _orig, proposal, _attr = legacy_extract_recipe(html, origin or "https://stockpot.invalid/recipe")
    return {
        "title": proposal.get("title", ""),
        "ingredients": [{"text": line, "group": None} for line in proposal.get("ingredients", [])],
        "steps": [{"text": line, "group": None} for line in proposal.get("steps", [])],
        "error": None,
    }


BASELINES: dict[str, tuple[str, Callable[[bytes, str, str | None], dict[str, Any]]]] = {
    "platform_cards": (CARDS_VERSION, _run_platform_cards),
    "library_recipe_scrapers": (f"recipe-scrapers/{_package_version('recipe-scrapers')}", _run_library_recipe_scrapers),
    "existing_website_import": ("website-import/legacy-1", _run_existing_website_import),
}


def _align_lines(
    expected_lines: list[dict[str, Any]],
    actual_lines: list[dict[str, Any]],
) -> tuple[list[tuple[int, int]], list[int], list[int]]:
    """Align lines 1-to-1: exact normalized matches first, then high-similarity pairs."""
    matched: list[tuple[int, int]] = []
    used_exp: set[int] = set()
    used_act: set[int] = set()

    exp_norm = [normalize_text(item["text"]) for item in expected_lines]
    act_norm = [normalize_text(item["text"]) for item in actual_lines]

    for i, e_text in enumerate(exp_norm):
        for j, a_text in enumerate(act_norm):
            if j in used_act:
                continue
            if e_text == a_text:
                matched.append((i, j))
                used_exp.add(i)
                used_act.add(j)
                break

    candidates: list[tuple[float, int, int]] = []
    for i, e_text in enumerate(exp_norm):
        if i in used_exp:
            continue
        for j, a_text in enumerate(act_norm):
            if j in used_act:
                continue
            score = SequenceMatcher(None, e_text, a_text).ratio()
            if score >= 0.55:
                candidates.append((score, i, j))
    for _score, i, j in sorted(candidates, reverse=True):
        if i in used_exp or j in used_act:
            continue
        matched.append((i, j))
        used_exp.add(i)
        used_act.add(j)

    matched.sort(key=lambda pair: pair[0])
    unmatched_exp = [i for i in range(len(expected_lines)) if i not in used_exp]
    unmatched_act = [j for j in range(len(actual_lines)) if j not in used_act]
    return matched, unmatched_exp, unmatched_act


def score_case(expected: dict[str, Any], actual: dict[str, Any]) -> dict[str, Any]:
    """Score one extracted recipe against a verified target with explicit error counters."""
    exp_ing = expected.get("ingredients", [])
    act_ing = actual.get("ingredients", [])
    exp_steps = expected.get("steps", [])
    act_steps = actual.get("steps", [])

    ing_pairs, ing_missing_idx, ing_extra_idx = _align_lines(exp_ing, act_ing)
    step_pairs, step_missing_idx, step_extra_idx = _align_lines(exp_steps, act_steps)

    # Exact text match counts for precision/recall (number mismatches count as wrong, not exact)
    exact_ing = sum(
        1 for i, j in ing_pairs if normalize_text(exp_ing[i]["text"]) == normalize_text(act_ing[j]["text"])
    )
    exact_steps = sum(
        1 for i, j in step_pairs if normalize_text(exp_steps[i]["text"]) == normalize_text(act_steps[j]["text"])
    )

    # Duplicate ingredient errors
    exp_ing_counts = Counter(normalize_text(x["text"]) for x in exp_ing)
    act_ing_counts = Counter(normalize_text(x["text"]) for x in act_ing)
    duplicate_errors: list[dict[str, Any]] = []
    for text in sorted(set(exp_ing_counts) | set(act_ing_counts)):
        e_c, a_c = exp_ing_counts[text], act_ing_counts[text]
        if (e_c > 1 or a_c > 1) and e_c != a_c:
            duplicate_errors.append({"text": text, "expected_count": e_c, "actual_count": a_c})

    # Wrong numbers (critical counter) across paired ingredients and steps
    wrong_numbers: list[dict[str, Any]] = []
    for field_name, exp_list, act_list, pairs in (
        ("ingredients", exp_ing, act_ing, ing_pairs),
        ("steps", exp_steps, act_steps, step_pairs),
    ):
        for i, j in pairs:
            e_nums = extract_numbers(exp_list[i]["text"])
            a_nums = extract_numbers(act_list[j]["text"])
            if e_nums != a_nums:
                wrong_numbers.append(
                    {
                        "field": field_name,
                        "expected_text": exp_list[i]["text"],
                        "actual_text": act_list[j]["text"],
                        "expected_numbers": e_nums,
                        "actual_numbers": a_nums,
                    }
                )

    # Step order violations (inversions among aligned steps)
    order_violations: list[dict[str, Any]] = []
    for p_idx in range(len(step_pairs)):
        i1, j1 = step_pairs[p_idx]
        for q_idx in range(p_idx + 1, len(step_pairs)):
            i2, j2 = step_pairs[q_idx]
            if j1 > j2:
                order_violations.append(
                    {
                        "expected_order": [exp_steps[i1]["text"], exp_steps[i2]["text"]],
                        "actual_positions": [j1, j2],
                    }
                )

    # Group retention across expected grouped lines
    grouped_total = 0
    grouped_retained = 0
    for exp_list, act_list, pairs in (
        (exp_ing, act_ing, ing_pairs),
        (exp_steps, act_steps, step_pairs),
    ):
        pair_map = dict(pairs)
        for i, item in enumerate(exp_list):
            if item.get("group"):
                grouped_total += 1
                j = pair_map.get(i)
                if j is not None and normalize_text(act_list[j].get("group") or "") == normalize_text(item["group"]):
                    grouped_retained += 1

    group_retention = _ratio(grouped_retained, grouped_total)
    error = actual.get("error")
    passed = (
        not error
        and not ing_missing_idx
        and not ing_extra_idx
        and not step_missing_idx
        and not step_extra_idx
        and not duplicate_errors
        and not wrong_numbers
        and not order_violations
        and exact_ing == len(exp_ing)
        and exact_steps == len(exp_steps)
        and (group_retention is None or group_retention == 1.0)
    )

    return {
        "passed": passed,
        "ingredient_precision": _ratio(exact_ing, len(act_ing)),
        "ingredient_recall": _ratio(exact_ing, len(exp_ing)),
        "step_precision": _ratio(exact_steps, len(act_steps)),
        "step_recall": _ratio(exact_steps, len(exp_steps)),
        "group_retention": group_retention,
        "denominators": {
            "expected_ingredients": len(exp_ing),
            "actual_ingredients": len(act_ing),
            "expected_steps": len(exp_steps),
            "actual_steps": len(act_steps),
            "expected_groups": grouped_total,
        },
        "missing_ingredients": {
            "count": len(ing_missing_idx),
            "items": [exp_ing[i]["text"] for i in ing_missing_idx],
        },
        "extra_ingredients": {
            "count": len(ing_extra_idx),
            "items": [act_ing[j]["text"] for j in ing_extra_idx],
        },
        "duplicate_ingredient_errors": {
            "count": sum(abs(d["expected_count"] - d["actual_count"]) for d in duplicate_errors),
            "items": duplicate_errors,
        },
        "missing_steps": {
            "count": len(step_missing_idx),
            "items": [exp_steps[i]["text"] for i in step_missing_idx],
        },
        "extra_steps": {
            "count": len(step_extra_idx),
            "items": [act_steps[j]["text"] for j in step_extra_idx],
        },
        "wrong_numbers": {
            "count": len(wrong_numbers),
            "items": wrong_numbers,
        },
        "step_order_violations": {
            "count": len(order_violations),
            "items": order_violations,
        },
    }


def aggregate_split(cases: list[dict[str, Any]]) -> dict[str, Any]:
    """Means and error counts over the scored cases. A case with no answer has no score and is only counted."""
    split_cases = [case for case in cases if case["score"] is not None]
    if not split_cases:
        return {
            "scorable_cases": 0,
            "unscorable_cases": len(cases),
            "passed_cases": 0,
            "ingredient_precision": None,
            "ingredient_recall": None,
            "step_precision": None,
            "step_recall": None,
            "group_retention": None,
            "wrong_numbers_count": 0,
            "duplicate_ingredient_errors_count": 0,
            "step_order_violations_count": 0,
            "missing_ingredients_count": 0,
            "missing_steps_count": 0,
            "median_elapsed_ms": None,
            "max_elapsed_ms": None,
            "per_source_family": {},
            "denominators": {
                "expected_ingredients": 0,
                "actual_ingredients": 0,
                "expected_steps": 0,
                "actual_steps": 0,
                "expected_groups": 0,
            },
        }

    def mean_defined(key: str) -> float | None:
        values = [c["score"][key] for c in split_cases if c["score"][key] is not None]
        if not values:
            return None
        return round(sum(values) / len(values), 4)

    timings = [c["elapsed_ms"] for c in split_cases if c["elapsed_ms"] is not None]
    per_family: dict[str, dict[str, int]] = {}
    for c in split_cases:
        fam = c["source_family"]
        bucket = per_family.setdefault(fam, {"scorable": 0, "passed": 0})
        bucket["scorable"] += 1
        if c["score"]["passed"]:
            bucket["passed"] += 1

    return {
        "scorable_cases": len(split_cases),
        "unscorable_cases": len(cases) - len(split_cases),
        "passed_cases": sum(1 for c in split_cases if c["score"]["passed"]),
        "ingredient_precision": mean_defined("ingredient_precision"),
        "ingredient_recall": mean_defined("ingredient_recall"),
        "step_precision": mean_defined("step_precision"),
        "step_recall": mean_defined("step_recall"),
        "group_retention": mean_defined("group_retention"),
        "wrong_numbers_count": sum(c["score"]["wrong_numbers"]["count"] for c in split_cases),
        "duplicate_ingredient_errors_count": sum(
            c["score"]["duplicate_ingredient_errors"]["count"] for c in split_cases
        ),
        "step_order_violations_count": sum(c["score"]["step_order_violations"]["count"] for c in split_cases),
        "missing_ingredients_count": sum(c["score"]["missing_ingredients"]["count"] for c in split_cases),
        "missing_steps_count": sum(c["score"]["missing_steps"]["count"] for c in split_cases),
        "median_elapsed_ms": round(statistics.median(timings), 3) if timings else None,
        "max_elapsed_ms": round(max(timings), 3) if timings else None,
        "per_source_family": per_family,
        "denominators": {
            key: sum(c["score"]["denominators"][key] for c in split_cases)
            for key in (
                "expected_ingredients",
                "actual_ingredients",
                "expected_steps",
                "actual_steps",
                "expected_groups",
            )
        },
    }


def exclusion_reason(case: dict[str, Any], *, sealed: bool = False) -> str | None:
    """Why a validated manifest case is not replayed, or None when it is eligible."""
    if case["split"] == "held_out" and not sealed:
        return "held_out_sealed"
    if case.get("correction_origin") == "household_preference":
        return "household_preference_excluded"
    if case["review_level"] == "unreviewed":
        return "unreviewed"
    if case["review_level"] == "accepted":
        return "accepted_not_verified"
    verification = case.get("verification")
    if (
        not isinstance(verification, dict)
        or verification.get("source_digest") != case.get("input_sha256")
        or not all(
            isinstance(verification.get(k), str) and verification.get(k, "").strip()
            for k in ("verified_by", "verified_at", "reason")
        )
    ):
        return "missing_or_mismatched_verification"
    return None


def replay_manifest(
    manifest_path: pathlib.Path,
    *,
    baseline: str,
    include_held_out: bool = False,
    sealed_evaluator: bool = False,
    run_id: str | None = None,
) -> dict[str, Any]:
    """Replay eligible verified examples from a frozen manifest completely offline."""
    if baseline not in BASELINES:
        raise ValueError(f"Unknown baseline {baseline!r}; expected one of {sorted(BASELINES)}")
    if include_held_out and not sealed_evaluator:
        raise ValueError("include_held_out requires sealed_evaluator=True to protect sealed examples.")

    manifest = load_manifest(
        manifest_path,
        verify_held_out_hashes=include_held_out and sealed_evaluator,
    )
    baseline_version, runner = BASELINES[baseline]
    base_dir = manifest_path.parent
    cases_out: list[dict[str, Any]] = []
    excluded: list[dict[str, str]] = []
    lines: list[tuple[dict[str, Any], str]] = []

    with _block_network():
        for case in manifest["cases"]:
            case_id = case["id"]
            split = case["split"]

            reason = exclusion_reason(case, sealed=include_held_out and sealed_evaluator)
            if reason:
                excluded.append({"id": case_id, "split": split, "reason": reason})
                continue

            fixture_path = _safe_fixture_path(base_dir, case["input_path"])
            raw = fixture_path.read_bytes()
            if case.get("task") == LINE:
                lines.append((case, raw.decode("utf-8")))
                continue
            started = time.perf_counter()
            try:
                actual = runner(raw, case.get("media_type", "text/html"), case.get("origin"))
            except Exception as exc:  # Baseline failures are scored per case.
                actual = {
                    "title": "",
                    "ingredients": [],
                    "steps": [],
                    "error": f"{type(exc).__name__}: {exc}",
                }
            elapsed_ms = round((time.perf_counter() - started) * 1000.0, 3)
            score = score_case(case["expected"], actual)
            cases_out.append(
                {
                    "id": case_id,
                    "split": split,
                    "source_family": case["source_family"],
                    "input_sha256": case["input_sha256"],
                    "elapsed_ms": elapsed_ms,
                    "error": actual.get("error"),
                    "score": score,
                    "checks": CHECKS,
                }
            )
        scored_lines = _score_lines(manifest["dataset_version"], lines) if lines else None

    splits_summary = {
        split: aggregate_split([c for c in cases_out if c["split"] == split])
        for split in ALLOWED_SPLITS
    }
    return {
        "schema_version": 1,
        "run_id": run_id or str(uuid4()),
        "dataset_version": manifest["dataset_version"],
        "manifest_sha256": manifest["manifest_sha256"],
        "baseline": baseline,
        "baseline_version": baseline_version,
        "code_version": _code_version(),
        "python_version": platform.python_version(),
        "recipe_scrapers_version": _package_version("recipe-scrapers"),
        "offline": True,
        "sealed_mode": bool(include_held_out and sealed_evaluator),
        "included_splits": list(ALLOWED_SPLITS if (include_held_out and sealed_evaluator) else ALLOWED_SPLITS[:-1]),
        "cases": cases_out,
        "excluded": excluded,
        "splits": splits_summary,
        **({"lines": scored_lines} if scored_lines else {}),
    }


def _line_scores(report):
    """The score of each line case, and the rules it was scored by."""
    lines = report.get("lines") or {}
    return ({case["id"]: case for case in lines.get("cases", [])},
            {name: lines.get(name) for name in ("scorer_version", "versions")})


def compare_runs(before: dict[str, Any], after: dict[str, Any]) -> dict[str, Any]:
    """Compare two replay runs deterministically, ignoring run_id and elapsed_ms."""
    before_cases = {c["id"]: c for c in before.get("cases", [])}
    after_cases = {c["id"]: c for c in after.get("cases", [])}
    all_ids = sorted(set(before_cases) | set(after_cases))
    changed: list[str] = []
    details: list[dict[str, Any]] = []

    for case_id in all_ids:
        b = before_cases.get(case_id)
        a = after_cases.get(case_id)
        b_cmp = None if b is None else {"score": b["score"], "error": b["error"], "input_sha256": b["input_sha256"]}
        a_cmp = None if a is None else {"score": a["score"], "error": a["error"], "input_sha256": a["input_sha256"]}
        # A queued run also keeps what the model said. Only one workflow's answers compare.
        first, second = ((case or {}).get("answer") for case in (b, a))
        answered_otherwise = (first is not None and second is not None
                              and first["workflow"] == second["workflow"] and first != second)
        if b_cmp != a_cmp or answered_otherwise:
            changed.append(case_id)
            details.append(
                {
                    "id": case_id,
                    "before_passed": b["score"]["passed"] if b and b["score"] else None,
                    "after_passed": a["score"]["passed"] if a and a["score"] else None,
                    "before_error": None if b is None else b["error"],
                    "after_error": None if a is None else a["error"],
                }
            )

    (before_lines, before_rules), (after_lines, after_rules) = _line_scores(before), _line_scores(after)
    for case_id in sorted(set(before_lines) | set(after_lines)):
        first, second = before_lines.get(case_id), after_lines.get(case_id)
        if first != second:
            changed.append(case_id)
            details.append({"id": case_id, "task": LINE, "before": first, "after": second})

    same_meta = (
        before_rules == after_rules
        and before.get("baseline") == after.get("baseline")
        and before.get("baseline_version") == after.get("baseline_version")
        and before.get("dataset_version") == after.get("dataset_version")
        and before.get("manifest_sha256") == after.get("manifest_sha256")
        and before.get("sealed_mode") == after.get("sealed_mode")
        and before.get("excluded") == after.get("excluded")
    )
    return {
        "before_baseline": before.get("baseline"),
        "after_baseline": after.get("baseline"),
        "dataset_version": after.get("dataset_version"),
        "deterministic": same_meta and not changed,
        "changed_cases": changed,
        "details": details,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Offline P09 extraction evaluation replay")
    sub = parser.add_subparsers(dest="command", required=True)

    replay_cmd = sub.add_parser("replay", help="Replay verified fixtures offline")
    replay_cmd.add_argument("--manifest", required=True, type=pathlib.Path)
    replay_cmd.add_argument("--baseline", required=True, choices=sorted(BASELINES))
    replay_cmd.add_argument("--run-id")
    replay_cmd.add_argument("--include-held-out", action="store_true")
    replay_cmd.add_argument("--sealed-evaluator", action="store_true")
    replay_cmd.add_argument("--output", type=pathlib.Path)

    compare_cmd = sub.add_parser("compare", help="Compare two saved replay JSON reports")
    compare_cmd.add_argument("--before", required=True, type=pathlib.Path)
    compare_cmd.add_argument("--after", required=True, type=pathlib.Path)
    compare_cmd.add_argument("--output", type=pathlib.Path)

    args = parser.parse_args(argv)
    try:
        if args.command == "replay":
            report = replay_manifest(
                args.manifest,
                baseline=args.baseline,
                include_held_out=args.include_held_out,
                sealed_evaluator=args.sealed_evaluator,
                run_id=args.run_id,
            )
        else:
            before = json.loads(args.before.read_text(encoding="utf-8"))
            after = json.loads(args.after.read_text(encoding="utf-8"))
            report = compare_runs(before, after)
    except (ValueError, OSError, json.JSONDecodeError) as exc:
        sys.stderr.write(f"evaluation error: {exc}\n")
        return 2

    encoded = json.dumps(report, indent=2, ensure_ascii=False) + "\n"
    if args.output:
        args.output.write_text(encoded, encoding="utf-8")
    else:
        sys.stdout.write(encoded)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
