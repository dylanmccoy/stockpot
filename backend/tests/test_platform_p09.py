"""P09 offline evaluation replay, verification promotion, split isolation, and scoring tests."""

import hashlib
import json
import pathlib
import subprocess
import sys

import pytest

from platform_app.evaluation import (
    BASELINES,
    compare_runs,
    load_manifest,
    promote_verification,
    replay_manifest,
    score_case,
)

FIXTURES_DIR = pathlib.Path(__file__).parent / "fixtures" / "p09"
MANIFEST_PATH = FIXTURES_DIR / "manifest.json"


def _write_manifest(tmp_path: pathlib.Path, manifest: dict) -> pathlib.Path:
    path = tmp_path / "manifest.json"
    path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return path


def _copy_fixture(tmp_path: pathlib.Path, name: str) -> str:
    src = FIXTURES_DIR / name
    data = src.read_bytes()
    (tmp_path / name).write_bytes(data)
    return hashlib.sha256(data).hexdigest()


# --- Verification promotion separate from acceptance ---


def test_verification_promotion_separate_from_acceptance_and_household_prefs():
    digest = hashlib.sha256(b"<h1>Soup</h1>").hexdigest()
    accepted_only = {
        "id": "case-1",
        "review_level": "accepted",
        "accepted": True,
        "input_sha256": digest,
        "correction_origin": "source_correction",
        "verification": None,
    }
    promoted = promote_verification(
        accepted_only,
        reviewer_id="curator-1",
        verified_at="2026-12-18T12:00:00+00:00",
        correction_origin="source_correction",
        source_digest=digest,
        reason="Confirmed against captured HTML source.",
    )
    assert promoted["review_level"] == "verified"
    assert promoted["accepted"] is True
    assert promoted["verification"]["verified_by"] == "curator-1"
    assert promoted["verification"]["source_digest"] == digest
    # Original object is never mutated
    assert accepted_only["review_level"] == "accepted"

    # Household preference corrections can never become verified source gold labels
    with pytest.raises(ValueError, match="household_preference"):
        promote_verification(
            {**accepted_only, "correction_origin": "household_preference"},
            reviewer_id="curator-1",
            verified_at="2026-12-18T12:00:00+00:00",
            correction_origin="household_preference",
            source_digest=digest,
            reason="Personal preference swap",
        )

    # Mismatched source digest is rejected
    with pytest.raises(ValueError, match="digest"):
        promote_verification(
            accepted_only,
            reviewer_id="curator-1",
            verified_at="2026-12-18T12:00:00+00:00",
            correction_origin="source_correction",
            source_digest="0" * 64,
            reason="Wrong source",
        )


# --- Manifest validation, source-family splitting, and sealed protection ---


def test_manifest_rejects_source_family_leakage_and_tampered_hashes(tmp_path):
    digest = _copy_fixture(tmp_path, "rep_jsonld_soup.html")
    leaked = {
        "schema_version": 1,
        "dataset_version": "leak-test-1",
        "frozen_at": "2026-12-18T00:00:00+00:00",
        "cases": [
            {
                "id": "a",
                "split": "representative",
                "source_family": "shared-syndicate",
                "input_path": "rep_jsonld_soup.html",
                "media_type": "text/html",
                "input_sha256": digest,
                "review_level": "verified",
                "accepted": True,
                "correction_origin": "source_correction",
                "verification": {"verified_by": "c", "verified_at": "2026-12-18T00:00:00+00:00", "source_digest": digest, "reason": "ok"},
                "expected": {"title": "Soup", "ingredients": [], "steps": []},
            },
            {
                "id": "b",
                "split": "held_out",
                "source_family": "shared-syndicate",
                "input_path": "rep_jsonld_soup.html",
                "media_type": "text/html",
                "input_sha256": digest,
                "review_level": "verified",
                "accepted": True,
                "correction_origin": "source_correction",
                "verification": {"verified_by": "c", "verified_at": "2026-12-18T00:00:00+00:00", "source_digest": digest, "reason": "ok"},
                "expected": {"title": "Soup", "ingredients": [], "steps": []},
            },
        ],
    }
    with pytest.raises(ValueError, match="source_family"):
        load_manifest(_write_manifest(tmp_path, leaked))

    tampered = {
        "schema_version": 1,
        "dataset_version": "tamper-test-1",
        "frozen_at": "2026-12-18T00:00:00+00:00",
        "cases": [
            {
                **leaked["cases"][0],
                "input_sha256": "f" * 64,
            }
        ],
    }
    with pytest.raises(ValueError, match="hash"):
        load_manifest(_write_manifest(tmp_path, tampered))


def test_sealed_held_out_and_unverified_examples_excluded_by_default():
    run = replay_manifest(MANIFEST_PATH, baseline="platform_cards", run_id="dev-1")
    scored_ids = [c["id"] for c in run["cases"]]
    excluded = {e["id"]: e["reason"] for e in run["excluded"]}

    assert "sealed_pasta" not in scored_ids
    assert excluded["sealed_pasta"] == "held_out_sealed"
    assert excluded["excl_unreviewed"] == "unreviewed"
    assert excluded["excl_accepted_not_verified"] == "accepted_not_verified"
    assert excluded["excl_household_pref"] == "household_preference_excluded"
    assert "Sealed Garlic Pasta" not in json.dumps(run)
    assert run["sealed_mode"] is False
    assert run["splits"]["held_out"]["scorable_cases"] == 0
    assert run["splits"]["held_out"]["ingredient_recall"] is None

    # Requesting include_held_out without sealed_evaluator is refused
    with pytest.raises(ValueError, match="sealed_evaluator"):
        replay_manifest(MANIFEST_PATH, baseline="platform_cards", include_held_out=True)

    # Sealed evaluator explicitly unlocks held_out
    sealed_run = replay_manifest(
        MANIFEST_PATH,
        baseline="platform_cards",
        include_held_out=True,
        sealed_evaluator=True,
        run_id="sealed-1",
    )
    assert sealed_run["sealed_mode"] is True
    assert "sealed_pasta" in [c["id"] for c in sealed_run["cases"]]
    assert sealed_run["splits"]["held_out"]["scorable_cases"] == 1


# --- Deterministic double-replay offline & baseline comparison ---


def test_replay_twice_offline_is_deterministic_and_records_provenance():
    for baseline in ("platform_cards", "library_recipe_scrapers", "existing_website_import"):
        first = replay_manifest(MANIFEST_PATH, baseline=baseline, run_id=f"{baseline}-r1")
        second = replay_manifest(MANIFEST_PATH, baseline=baseline, run_id=f"{baseline}-r2")

        assert first["dataset_version"] == "p09-synthetic-1"
        assert first["manifest_sha256"] == second["manifest_sha256"]
        assert first["baseline"] == baseline
        assert first["baseline_version"]
        assert first["code_version"]
        assert first["recipe_scrapers_version"]
        assert first["python_version"]
        assert first["offline"] is True
        assert first["splits"]["representative"]["denominators"]["expected_ingredients"] > 0
        assert first["splits"]["representative"]["median_elapsed_ms"] is not None
        assert first["splits"]["representative"]["per_source_family"]

        diff = compare_runs(first, second)
        assert diff["changed_cases"] == []
        assert diff["deterministic"] is True

    # compare_runs flags mismatched manifest_sha256 or sealed_mode even when cases match
    base = replay_manifest(MANIFEST_PATH, baseline="platform_cards", run_id="m1")
    other = {**base, "manifest_sha256": "0" * 64}
    assert compare_runs(base, other)["deterministic"] is False
    assert compare_runs(base, {**base, "sealed_mode": True})["deterministic"] is False


def test_compare_all_three_baselines_exposes_per_case_differences():
    assert set(BASELINES) == {"platform_cards", "library_recipe_scrapers", "existing_website_import"}
    runs = {
        name: replay_manifest(MANIFEST_PATH, baseline=name, run_id=f"base-{name}")
        for name in ("platform_cards", "library_recipe_scrapers", "existing_website_import")
    }
    cards_by_id = {c["id"]: c for c in runs["platform_cards"]["cases"]}
    legacy_by_id = {c["id"]: c for c in runs["existing_website_import"]["cases"]}

    # platform_cards passes grouped bread, soup, challenge temp conflict, plain fallback, and nested HowTo
    assert cards_by_id["rep_grouped_bread"]["score"]["passed"] is True
    assert cards_by_id["chal_temp_conflict"]["score"]["passed"] is True
    assert cards_by_id["chal_plain_unstructured"]["score"]["passed"] is True
    assert cards_by_id["reg_nested_howto"]["score"]["passed"] is True

    # library_recipe_scrapers loses groups/duplicates and misses plain HTML fallback
    lib_by_id = {c["id"]: c for c in runs["library_recipe_scrapers"]["cases"]}
    assert lib_by_id["rep_grouped_bread"]["score"]["passed"] is False
    assert lib_by_id["chal_plain_unstructured"]["score"]["passed"] is False
    assert lib_by_id["reg_nested_howto"]["score"]["passed"] is False

    # existing_website_import exposes real regressions on plain HTML, 350 vs 375 temp conflict, and lost groups
    assert legacy_by_id["chal_plain_unstructured"]["score"]["passed"] is False
    assert legacy_by_id["chal_plain_unstructured"]["error"]
    assert legacy_by_id["chal_temp_conflict"]["score"]["wrong_numbers"]["count"] >= 1
    assert legacy_by_id["reg_nested_howto"]["score"]["group_retention"] == 0.0
    assert legacy_by_id["reg_nested_howto"]["score"]["passed"] is False

    comparison = compare_runs(runs["existing_website_import"], runs["platform_cards"])
    assert "chal_plain_unstructured" in comparison["changed_cases"]
    assert "chal_temp_conflict" in comparison["changed_cases"]
    assert "reg_nested_howto" in comparison["changed_cases"]


def test_block_network_prevents_outbound_sockets():
    import socket
    from platform_app.evaluation import _block_network

    orig_getaddrinfo = socket.getaddrinfo
    with pytest.raises(RuntimeError, match="sentinel"):
        with _block_network():
            with pytest.raises(RuntimeError, match="Network access is blocked"):
                socket.create_connection(("192.0.2.1", 80), timeout=1)
            with pytest.raises(RuntimeError, match="Network access is blocked"):
                socket.getaddrinfo("example.invalid", 80)
            sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            try:
                with pytest.raises(RuntimeError, match="Network access is blocked"):
                    sock.connect(("192.0.2.1", 80))
                with pytest.raises(RuntimeError, match="Network access is blocked"):
                    sock.connect_ex(("192.0.2.1", 80))
            finally:
                sock.close()
            raise RuntimeError("sentinel")
    assert socket.getaddrinfo is orig_getaddrinfo


def test_mixed_numbers_unsealed_missing_file_and_cross_split_leakage(tmp_path):
    from platform_app.evaluation import _extract_numbers

    # Mixed numbers agree across plain, Unicode fraction, and decimal spellings
    assert _extract_numbers("1 1/2 cups flour") == ["3/2"]
    assert _extract_numbers("1½ cups flour") == ["3/2"]
    assert _extract_numbers("1.5 cups flour") == ["3/2"]

    digest = _copy_fixture(tmp_path, "rep_jsonld_soup.html")
    # Unsealed held_out fixture is never opened even when missing from disk
    unsealed_missing = {
        "schema_version": 1,
        "dataset_version": "unsealed-1",
        "frozen_at": "2026-12-18T00:00:00+00:00",
        "cases": [
            {
                "id": "sealed_missing",
                "split": "held_out",
                "source_family": "fam-sealed",
                "input_path": "does_not_exist.html",
                "media_type": "text/html",
                "input_sha256": "a" * 64,
                "review_level": "verified",
                "accepted": True,
                "correction_origin": "source_correction",
                "verification": {"verified_by": "c", "verified_at": "2026-12-18T00:00:00+00:00", "source_digest": "a" * 64, "reason": "ok"},
                "expected": {"title": "Hidden", "ingredients": [], "steps": []},
            }
        ],
    }
    res = replay_manifest(_write_manifest(tmp_path, unsealed_missing), baseline="platform_cards")
    assert res["cases"] == []
    assert res["excluded"][0]["reason"] == "held_out_sealed"

    # Path traversal rejected
    traversal = {
        "schema_version": 1,
        "dataset_version": "trav-1",
        "frozen_at": "2026-12-18T00:00:00+00:00",
        "cases": [
            {
                "id": "bad",
                "split": "representative",
                "source_family": "fam-a",
                "input_path": "../escape.html",
                "media_type": "text/html",
                "input_sha256": digest,
                "review_level": "verified",
                "accepted": True,
                "correction_origin": "source_correction",
                "verification": {"verified_by": "c", "verified_at": "2026-12-18T00:00:00+00:00", "source_digest": digest, "reason": "ok"},
                "expected": {"title": "X", "ingredients": [], "steps": []},
            }
        ],
    }
    with pytest.raises(ValueError, match="escapes"):
        load_manifest(_write_manifest(tmp_path, traversal))

    # Case-insensitive source_family and shared input_sha256 cross-split leakage rejected
    case_leak = {
        "schema_version": 1,
        "dataset_version": "leak-2",
        "frozen_at": "2026-12-18T00:00:00+00:00",
        "cases": [
            {
                "id": "c1",
                "split": "representative",
                "source_family": "Family-One",
                "input_path": "rep_jsonld_soup.html",
                "media_type": "text/html",
                "input_sha256": digest,
                "review_level": "verified",
                "accepted": True,
                "correction_origin": "source_correction",
                "verification": {"verified_by": "c", "verified_at": "2026-12-18T00:00:00+00:00", "source_digest": digest, "reason": "ok"},
                "expected": {"title": "Soup", "ingredients": [], "steps": []},
            },
            {
                "id": "c2",
                "split": "challenge",
                "source_family": "family-one ",
                "input_path": "rep_jsonld_soup.html",
                "media_type": "text/html",
                "input_sha256": "b" * 64,
                "review_level": "verified",
                "accepted": True,
                "correction_origin": "source_correction",
                "verification": {"verified_by": "c", "verified_at": "2026-12-18T00:00:00+00:00", "source_digest": "b" * 64, "reason": "ok"},
                "expected": {"title": "Soup", "ingredients": [], "steps": []},
            },
        ],
    }
    with pytest.raises(ValueError, match="source_family"):
        load_manifest(_write_manifest(tmp_path, case_leak))

    hash_leak = {
        **case_leak,
        "cases": [
            case_leak["cases"][0],
            {**case_leak["cases"][1], "source_family": "family-two", "input_sha256": digest},
        ],
    }
    with pytest.raises(ValueError, match="input_sha256"):
        load_manifest(_write_manifest(tmp_path, hash_leak))

    # Missing verification metadata (blank verified_by) excludes case cleanly
    bad_ver = {
        "schema_version": 1,
        "dataset_version": "ver-1",
        "frozen_at": "2026-12-18T00:00:00+00:00",
        "cases": [
            {
                **case_leak["cases"][0],
                "verification": {"verified_by": " ", "verified_at": "2026-12-18T00:00:00+00:00", "source_digest": digest, "reason": "ok"},
            }
        ],
    }
    bad_ver_run = replay_manifest(_write_manifest(tmp_path, bad_ver), baseline="platform_cards")
    assert bad_ver_run["excluded"][0]["reason"] == "missing_or_mismatched_verification"


# --- Direct scorer checks: missing, duplicate, wrong numbers, step order, empty denominators ---


def test_scorer_catches_missing_duplicate_numbers_order_and_empty_denominators():
    expected = {
        "title": "Demo",
        "ingredients": [
            {"text": "1 cup flour", "group": "Dry"},
            {"text": "1 tsp salt", "group": "Dry"},
            {"text": "1 tsp salt", "group": "Dry"},
            {"text": "1/2 cup milk", "group": "Wet"},
        ],
        "steps": [
            {"text": "Whisk dry items.", "group": "Mix"},
            {"text": "Bake at 350 degrees.", "group": "Bake"},
        ],
    }
    actual = {
        "title": "Demo",
        "ingredients": [
            {"text": "2 cups flour", "group": "Dry"},       # wrong number: 1 vs 2
            {"text": "1 tsp salt", "group": "Dry"},          # missing 1 duplicate salt
            {"text": "½ cup milk", "group": "Wet"},          # exact fraction equivalence
        ],
        "steps": [
            {"text": "Bake at 375 degrees.", "group": "Bake"},  # swapped order + wrong number
            {"text": "Whisk dry items.", "group": "Mix"},
        ],
    }
    result = score_case(expected, actual)
    assert result["passed"] is False
    assert result["duplicate_ingredient_errors"]["count"] == 1
    assert result["missing_ingredients"]["count"] >= 1
    assert result["wrong_numbers"]["count"] >= 2  # flour (1 vs 2) and bake temp (350 vs 375)
    assert result["step_order_violations"]["count"] == 1

    # Empty denominators must return None (unavailable), never ZeroDivisionError or fake 1.0
    empty = score_case(
        {"title": "Empty", "ingredients": [], "steps": []},
        {"title": "Empty", "ingredients": [], "steps": []},
    )
    assert empty["ingredient_recall"] is None
    assert empty["ingredient_precision"] is None
    assert empty["step_recall"] is None
    assert empty["step_precision"] is None
    assert empty["group_retention"] is None


def test_cli_replay_and_compare_smoke(tmp_path):
    out_a = tmp_path / "run_a.json"
    out_b = tmp_path / "run_b.json"
    for out in (out_a, out_b):
        proc = subprocess.run(
            [
                sys.executable,
                "-m",
                "platform_app.evaluation",
                "replay",
                "--manifest",
                str(MANIFEST_PATH),
                "--baseline",
                "platform_cards",
                "--output",
                str(out),
            ],
            cwd=str(pathlib.Path(__file__).resolve().parents[1]),
            capture_output=True,
            text=True,
            check=True,
        )
        assert proc.returncode == 0
    cmp_proc = subprocess.run(
        [
            sys.executable,
            "-m",
            "platform_app.evaluation",
            "compare",
            "--before",
            str(out_a),
            "--after",
            str(out_b),
        ],
        cwd=str(pathlib.Path(__file__).resolve().parents[1]),
        capture_output=True,
        text=True,
        check=True,
    )
    report = json.loads(cmp_proc.stdout)
    assert report["deterministic"] is True
    assert report["changed_cases"] == []


def test_replay_reports_evidence_limits():
    """The scorer compares numbers, not units, and no baseline returns page locations."""
    report = replay_manifest(MANIFEST_PATH, baseline="platform_cards")

    assert [case["checks"] for case in report["cases"]] == [{
        "units": {"status": "unscorable", "reason": "units_not_compared"},
        "dom_location": {"status": "missing", "reason": "not_reported"},
    }] * 5
    assert all("checks" not in case["score"] for case in report["cases"])
