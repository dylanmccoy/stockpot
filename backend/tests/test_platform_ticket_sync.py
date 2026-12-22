"""Recording merged PRs in the roadmap with `--sync-merged`.

Uses the tracker from `test_platform_f04`. In it F03 is Merged as #3, F04 is
In progress as #4 and F05 is Planned with no PR.
"""

import json
import os

import pytest

from tests.test_platform_f04 import (  # noqa: F401
    graph_tickets,
    lines_with,
    tracker,
)

SHA4, SHA5 = "4" * 40, "5" * 40


def merged(number, title, sha, *, base="main", at="2026-12-22T01:30:00Z"):
    return {
        "number": number,
        "title": title,
        "state": "MERGED",
        "isDraft": False,
        "mergeCommit": {"oid": sha},
        "baseRefName": base,
        "mergedAt": at,
    }


def unmerged(number, title, state="OPEN"):
    return {
        **merged(number, title, SHA4),
        "state": state,
        "mergeCommit": None,
        "mergedAt": None,
    }


EARLIER = [
    merged(1, "P01 Save a revision", "1" * 40, at="2026-12-01T00:00:00Z"),
    merged(3, "F03: Create one schema", "3" * 40, at="2026-12-20T00:00:00Z"),
]


def sync(tracker, *prs):
    path = tracker.root.parent / "prs.json"
    path.write_text(json.dumps([*EARLIER, *prs]), encoding="utf-8")
    return tracker.run("--sync-merged", "--pr-snapshot", str(path))


def finish(tracker, ticket, *, mark="x"):
    """Give a ticket one acceptance box, ticked unless `mark` says otherwise."""
    path = tracker.path(ticket)
    path.write_text(
        path.read_text(encoding="utf-8")
        + f"\n## Acceptance\n\n- [{mark}] {ticket}-A1 Saves.\n"
        "  - Evidence: Passed · `test_save`.\n",
        encoding="utf-8",
    )


def status_lines(tracker, ticket):
    [row] = lines_with(tracker.roadmap.read_text("utf-8"), f"| [{ticket} — ")
    [header] = lines_with(tracker.path(ticket).read_text("utf-8"), "**Status**")
    return row.split(" | ")[-1].removesuffix(" |"), header


@pytest.mark.parametrize("title", ["F05: Standardize writes", "feat: writes (F05)"])
def test_merged_pr_updates_every_record(tracker, title):
    finish(tracker, "F05")
    code, output = sync(tracker, unmerged(4, "F04: Checks"), merged(5, title, SHA5))
    assert status_lines(tracker, "F05") == (
        "Merged · #5 · `5555555`",
        "**Status** · Merged · #5 · `5555555` · [Foundation](README.md#foundation)",
    )
    roadmap = tracker.roadmap.read_text("utf-8")
    assert "At `origin/main` `5555555`, **4 of 9 tickets merged**." in roadmap
    entry = graph_tickets(tracker)["F05"]
    assert (entry["status"], entry["pr"], entry["sha"]) == ("Merged", "5", "5555555")
    assert (
        "merges at 5555555 · in progress as of 2026-12-22 ·"
        in tracker.graph.read_text("utf-8")
    )
    assert lines_with(output, "F05", "#5", "5555555")
    # The only thing left is the graph note, which a person typed.
    assert code == 1
    assert "Findings (1)" in output and lines_with(output, "F05 note hides")


def test_pr_named_in_the_row_needs_no_ticket_title(tracker):
    tracker.replace(tracker.path("F04"), "- [ ] F04-A1", "- [x] F04-A1")
    tracker.replace(tracker.path("F04"), "- [ ] F04-A2", "- [x] F04-A2")
    sync(tracker, merged(4, "Automate the checks", SHA4))
    row, header = status_lines(tracker, "F04")
    assert row == "Merged · #4 · `4444444`"
    assert header.startswith("**Status** · Merged · #4 · `4444444` · [Foundation]")


@pytest.mark.parametrize("behind", ["row", "header"])
def test_half_finished_hand_edit_is_completed(tracker, behind):
    finish(tracker, "F05")
    done = "Merged · #5 · `5555555`"
    if behind == "row":
        tracker.header("F05", status=done)
    else:
        tracker.row("F05", status=done)
    _, output = sync(
        tracker, unmerged(4, "F04: Checks"), merged(5, "F05: Writes", SHA5)
    )
    row, header = status_lines(tracker, "F05")
    assert row == done and header.startswith(f"**Status** · {done}")
    assert not lines_with(output, "status differs")


def test_second_sync_is_byte_identical(tracker):
    finish(tracker, "F05")
    prs = unmerged(4, "F04: Checks"), merged(5, "F05: Writes", SHA5)
    sync(tracker, *prs)
    first = tracker.digests()
    later = merged(6, "docs: tidy", "6" * 40, at="2026-12-23T00:00:00Z")
    sync(tracker, *prs, later)
    assert tracker.digests() == first


@pytest.mark.parametrize(
    "prs",
    [
        [unmerged(5, "F05: Writes")],
        [unmerged(5, "F05: Writes", "CLOSED")],
        [merged(5, "F05: Writes", SHA5, base="codex/stack")],
        [merged(5, "Prepare plans and reconcile F05", SHA5)],
        [merged(5, "P21: Policies", SHA5)],
        [
            merged(5, "F05: Writes", SHA5),
            merged(6, 'Revert "F05: Writes"', "6" * 40),
        ],
    ],
    ids=["open", "closed", "other base", "mention", "split parent", "reverted"],
)
def test_other_prs_change_nothing(tracker, prs):
    finish(tracker, "F05")
    before = tracker.digests()
    code, output = sync(tracker, unmerged(4, "F04: Checks"), *prs)
    assert code == 0, output
    assert tracker.digests() == before


@pytest.mark.parametrize(
    "case", ["open box", "no boxes", "deferred", "two PRs", "two tickets", "conflict"]
)
def test_unclear_merges_are_left_to_a_person(tracker, case):
    prs = [merged(5, "F05: Writes", SHA5)]
    reason = {
        "open box": "1 acceptance box is not ticked",
        "no boxes": "no acceptance boxes",
        "deferred": "Deferred",
        "two PRs": "#5 and #6",
        "two tickets": "E02A2",
        "conflict": "9999999",
    }[case]
    if case != "no boxes":
        finish(tracker, "F05", mark=" " if case == "open box" else "x")
    if case == "deferred":
        tracker.record("F05", "Deferred")
        tracker.run("--update")
    elif case == "two PRs":
        prs.append(merged(6, "F05: More writes", "6" * 40))
    elif case == "two tickets":
        prs = [merged(5, "F05 and E02A2: Writes", SHA5)]
    elif case == "conflict":
        tracker.header("F05", status="Merged · #9 · `9999999`")
    before = tracker.digests()
    code, output = sync(tracker, unmerged(4, "F04: Checks"), *prs)
    assert code == 1
    assert lines_with(output, "F05", reason)
    assert tracker.digests() == before


def test_one_unclear_merge_does_not_hold_back_another(tracker):
    finish(tracker, "F05")
    finish(tracker, "E02A2", mark=" ")
    code, output = sync(
        tracker,
        unmerged(4, "F04: Checks"),
        merged(5, "F05: Writes", SHA5),
        merged(6, "E02A2: Trace", "6" * 40),
    )
    assert code == 1
    assert status_lines(tracker, "F05")[0].startswith("Merged")
    assert status_lines(tracker, "E02A2")[0] == "Planned"
    assert lines_with(output, "E02A2", "not ticked")


@pytest.mark.parametrize("case", ["bad roadmap", "graph missing", "record write", "view write"])
def test_failed_sync_leaves_every_file(tracker, case, monkeypatch):
    finish(tracker, "F05")
    if case == "bad roadmap":
        tracker.row("E02A2", needs="P99")
    elif case == "graph missing":
        tracker.replace(tracker.graph, "const tickets=", "const items=")
    else:
        # Three files hold the records, then the two views are rewritten.
        replace, calls, last = os.replace, [], 2 if case == "record write" else 5

        def fail_late(source, target):
            calls.append(target)
            if len(calls) == last:
                raise OSError("disk full")
            replace(source, target)

        monkeypatch.setattr(os, "replace", fail_late)
    before = tracker.digests()
    code, output = sync(
        tracker, unmerged(4, "F04: Checks"), merged(5, "F05: Writes", SHA5)
    )
    assert code == 1
    assert "Nothing was written" in output
    assert tracker.digests() == before


@pytest.mark.parametrize("case", ["no snapshot", "short snapshot"])
def test_sync_needs_full_pr_data(tracker, case):
    args = []
    if case == "short snapshot":
        path = tracker.root.parent / "prs.json"
        short = {k: v for k, v in EARLIER[0].items() if k != "title"}
        path.write_text(json.dumps([short]), encoding="utf-8")
        args = ["--pr-snapshot", str(path)]
    before = tracker.digests()
    code, output = tracker.run("--sync-merged", *args)
    assert code == 2
    assert "title" in output
    assert tracker.digests() == before
