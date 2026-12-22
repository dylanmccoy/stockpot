#!/usr/bin/env python3
"""Run read-only review agents for a ticket worktree and track review rounds.

review.py round --worktree DIR --packet FILE [--codex ROLE] [--human-ok]
    Spec and Standards in parallel. The first round covers the whole branch.
    Later rounds resume the same agents with only the changes since.
review.py ask {criteria,attack,visual,diagnosis} --worktree DIR --packet FILE [--codex ROLE]
    One fresh agent. Prints its answer. `visual` first checks that every image
    the packet names exists.

Exit codes: 0 clean or answered, 1 blocking findings open, 2 no valid result,
10 stop and wait for Dylan.
State lives in the worktree's private Git directory, under stockpot/.
"""

import argparse
import json
import os
import re
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
BRIEFS = SCRIPTS.parent / "briefs"
SCHEMA = SCRIPTS / "review-schema.json"
REVIEWERS = ("spec", "standards")
CLAUDE_MODELS = {"spec": "opus", "standards": "sonnet", "criteria": "opus", "attack": "sonnet", "visual": "sonnet", "diagnosis": "opus"}
CODEX_MODEL = "gpt-6.2-sol"
MAX_BLOCKED_ROUNDS = 2
IMAGE = re.compile(r"[\w./-]+\.(?:png|jpe?g|webp)\b")
TIMEOUT_SECONDS = 45 * 60


class Invalid(Exception):
    """The agent produced nothing that can count as a review."""


def git(worktree, *args, check=True):
    result = subprocess.run(["git", "-C", str(worktree), *args], capture_output=True, text=True)
    if check and result.returncode:
        raise SystemExit(f"git {' '.join(args)} failed: {result.stderr.strip()}")
    return result.stdout.strip() if check else result.returncode


def brief(*names):
    return "\n".join((BRIEFS / f"{name}.md").read_text() for name in names)


def changed_lines(numstat):
    """Added plus removed lines. Binary files count as zero."""
    return sum(int(a) + int(b) for a, b in re.findall(r"^(\d+)\t(\d+)\t", numstat, re.M))


def full_scope(worktree, head):
    base = git(worktree, "merge-base", "origin/main", head)
    return (
        f"Review the whole branch.\nBase: {base}\nHead: {head}\n"
        f"Diff: `git diff {base} {head}`\n\nChanged files:\n{git(worktree, 'diff', '--stat', base, head)}\n"
    )


def recheck_scope(worktree, head, previous):
    """Describe the changes since the last review, and widen it when a small diff would mislead."""
    if previous == head:
        return "No commits since your last review. Weigh the evidence in the packet.\n"
    if git(worktree, "merge-base", "--is-ancestor", previous, head, check=False):
        return "History was rewritten since your last review, so the fix range is not usable.\n" + full_scope(worktree, head)
    merges = git(worktree, "rev-list", "--first-parent", "--merges", f"{previous}..{head}")
    if merges:
        # Shows branch commits and conflict resolutions, without everything main brought in.
        command = f"git log -p --first-parent --remerge-diff {previous}..{head}"
    else:
        command = f"git diff {previous} {head}"
    commits = git(worktree, "log", "--oneline", "--first-parent", f"{previous}..{head}")
    text = f"Last reviewed: {previous}\nHead: {head}\nFix diff: `{command}`\n\nCommits:\n{commits}\n"
    if merges:
        text += "\nThis range merges main. Check that the branch still fits what main changed.\n"
    fixes = changed_lines(
        git(worktree, "log", "--first-parent", "--no-merges", "--numstat", "--format=", f"{previous}..{head}")
    )
    base = git(worktree, "merge-base", "origin/main", head)
    if fixes * 2 > changed_lines(git(worktree, "diff", "--numstat", base, head)):
        text += "\nThe fixes are a large share of the branch, so repeat the full review too.\n" + full_scope(worktree, head)
    return text


def run_agent(provider, model, worktree, prompt, session=None, schema=False):
    """Return (answer, session, usage). Raise Invalid for anything that is not a real result."""
    env = {**os.environ, "SCHEMA": str(SCHEMA) if schema else ""}
    command = [str(SCRIPTS / f"{provider}-dispatch.sh"), model, str(worktree), *([session] if session else [])]
    try:
        done = subprocess.run(
            command, input=prompt, capture_output=True, text=True, env=env, timeout=TIMEOUT_SECONDS
        )
    except subprocess.TimeoutExpired:
        raise Invalid(f"{provider} timed out after {TIMEOUT_SECONDS // 60} minutes") from None
    parse = parse_claude if provider == "claude" else parse_codex
    try:
        answer, session, usage = parse(done.stdout, model, schema)
    except (ValueError, KeyError, TypeError) as error:
        raise Invalid(f"unreadable {provider} output ({error}): {(done.stderr or done.stdout).strip()[-600:]}") from None
    if done.returncode:
        raise Invalid(f"{provider} exited {done.returncode}: {done.stderr.strip()[-600:]}")
    return answer, session, usage


def parse_claude(output, model, schema):
    data = json.loads(output)
    if data.get("is_error"):
        raise Invalid(f"claude error: {data.get('result') or data.get('subtype')}")
    # Aliases can resolve to another model, so check what actually ran.
    actual = list(data["modelUsage"])
    if not any(name.startswith(f"claude-{model}") for name in actual):
        raise Invalid(f"asked for {model} but {actual} ran")
    answer = data.get("structured_output") if schema else data["result"]
    if not answer:
        raise Invalid("claude returned no answer")
    usage = data["usage"]
    tokens = {
        "new_input": usage.get("input_tokens", 0) + usage.get("cache_creation_input_tokens", 0),
        "cached_input": usage.get("cache_read_input_tokens", 0),
        "output": usage.get("output_tokens", 0),
    }
    return answer, data["session_id"], {"model": actual, **tokens}


def parse_codex(output, model, schema):
    events = [json.loads(line) for line in output.splitlines() if line.startswith("{")]
    failed = [e for e in events if e.get("type") in ("turn.failed", "error")]
    messages = [
        e["item"]["text"]
        for e in events
        if e.get("type") == "item.completed" and e["item"].get("type") == "agent_message"
    ]
    thread = next((e["thread_id"] for e in events if e.get("type") == "thread.started"), None)
    completed = [e for e in events if e.get("type") == "turn.completed"]
    if failed or not messages or not completed:
        raise Invalid(f"codex did not finish: {json.dumps(failed)[-600:]}")
    usage = completed[-1]["usage"]
    # Codex reports totals for the whole thread, so a resumed turn includes earlier ones.
    tokens = {
        "thread_total": True,
        "new_input": usage["input_tokens"] - usage.get("cached_input_tokens", 0),
        "cached_input": usage.get("cached_input_tokens", 0),
        "output": usage["output_tokens"],
    }
    return (json.loads(messages[-1]) if schema else messages[-1]), thread, {"model": [model], **tokens}


def state_dir(worktree):
    path = Path(git(worktree, "rev-parse", "--absolute-git-dir")) / "stockpot"
    path.mkdir(exist_ok=True)
    return path


def load(path):
    return json.loads(path.read_text()) if path.exists() else {"blocked": 0, "open": [], "round": 0}


def log_usage(folder, role, kind, provider, usage, seconds):
    entry = {"role": role, "kind": kind, "provider": provider, "seconds": round(seconds), **usage}
    with (folder / "usage.jsonl").open("a") as log:
        log.write(json.dumps(entry) + "\n")


def review(role, provider, worktree, head, packet, folder):
    """Run one reviewer and save its state. An invalid result leaves the state untouched."""
    path = folder / f"{role}.json"
    state = load(path)
    resume = bool(state.get("session")) and state.get("provider") == provider
    if resume:
        parts = [brief("recheck"), recheck_scope(worktree, head, state["sha"])]
    else:
        parts = [brief("common", role, "reviewer"), full_scope(worktree, head)]
    if state["open"]:
        parts.append("Open findings from earlier rounds. Close each one or keep it under the same ID.\n" + json.dumps(state["open"], indent=2) + "\n")
    parts.append("Packet from the implementer:\n" + packet)
    model = CLAUDE_MODELS[role] if provider == "claude" else CODEX_MODEL
    started = time.monotonic()
    answer, session, usage = run_agent(
        provider, model, worktree, "\n".join(parts), state["session"] if resume else None, schema=True
    )
    if answer["reviewed_sha"] != head:
        raise Invalid(f"reviewed {answer['reviewed_sha']} instead of {head}")
    accounted = {f["id"] for f in answer["blocking"]} | {f["id"] for f in answer["closed"]}
    missing = [f["id"] for f in state["open"] if f["id"] not in accounted]
    if missing:
        raise Invalid(f"did not say whether these are closed: {', '.join(missing)}")
    kind = "recheck" if resume else "full"
    log_usage(folder, role, kind, provider, usage, time.monotonic() - started)
    state = {
        "provider": provider,
        "session": session or state.get("session"),
        "sha": head,
        "round": state["round"] + 1,
        "blocked": state["blocked"] + 1 if answer["blocking"] else 0,
        "open": answer["blocking"],
    }
    (folder / f"{role}-{state['round']}.json").write_text(json.dumps({"kind": kind, **usage, **answer}, indent=2))
    path.write_text(json.dumps(state, indent=2))
    return kind, state, answer


def report(role, kind, state, answer):
    print(f"## {role} · round {state['round']} · {kind} · {len(answer['blocking'])} blocking")
    for finding in answer["blocking"]:
        print(f"- BLOCKING {finding['id']} {finding['location']}: {finding['problem']}")
        print(f"  Fails when: {finding['failure_scenario']}")
    for label, items in (
        ("closed", [f"{c['id']}: {c['reason']}" for c in answer["closed"]]),
        ("note", answer["notes"]),
        ("not checked", answer["not_checked"]),
    ):
        for item in items:
            print(f"- {label}: {item}")
    print()


def wait_for_human(folder):
    print("STOP. Blocking findings survived two rounds. Wait for Dylan.")
    for role in REVIEWERS:
        for finding in load(folder / f"{role}.json")["open"]:
            print(f"- {role} {finding['id']} {finding['location']}: {finding['problem']}")
    return 10


def run_round(args):
    folder = state_dir(args.worktree)
    if git(args.worktree, "status", "--porcelain"):
        raise SystemExit("Commit or remove local changes first. Reviewers see commits only.")
    head = git(args.worktree, "rev-parse", "HEAD")
    states = {role: load(folder / f"{role}.json") for role in REVIEWERS}
    if any(s["blocked"] >= MAX_BLOCKED_ROUNDS for s in states.values()):
        if not args.human_ok:
            return wait_for_human(folder)
        # Dylan's answer buys one more round, not a fresh allowance.
        for role, state in states.items():
            state["blocked"] = min(state["blocked"], MAX_BLOCKED_ROUNDS - 1)
            (folder / f"{role}.json").write_text(json.dumps(state, indent=2))
    due = [r for r in REVIEWERS if states[r].get("sha") != head or states[r]["open"]]
    if not due:
        print(f"Both reviews are already clean at {head}.")
        return 0
    packet = args.packet.read_text()
    invalid = False
    with ThreadPoolExecutor() as pool:
        jobs = {
            role: pool.submit(
                review, role, "codex" if role in args.codex else "claude", args.worktree, head, packet, folder
            )
            for role in due
        }
    for role, job in jobs.items():
        try:
            report(role, *job.result())
        except Invalid as error:
            invalid = True
            print(f"## {role} · PENDING, not a review\n{error}\n")
    states = {role: load(folder / f"{role}.json") for role in REVIEWERS}
    if any(s["blocked"] >= MAX_BLOCKED_ROUNDS for s in states.values()):
        return wait_for_human(folder)
    if invalid:
        return 2
    return 1 if any(s["open"] for s in states.values()) else 0


def image_problem(worktree, packet):
    """Why a visual check would only report missing proof."""
    named = sorted(set(IMAGE.findall(packet)))
    if not named:
        return "The packet names no screenshot."
    missing = [name for name in named if not (worktree / name).is_file()]
    return f"No such file under {worktree}: {', '.join(missing)}" if missing else None


def run_ask(args):
    if args.role == "visual" and (problem := image_problem(args.worktree, args.packet.read_text())):
        print(f"visual is PENDING, not started\n{problem}")
        return 2
    folder = state_dir(args.worktree)
    provider = "codex" if args.role in args.codex else "claude"
    model = CLAUDE_MODELS[args.role] if provider == "claude" else CODEX_MODEL
    prompt = "\n".join([brief("common", args.role), "Packet from the implementer:\n" + args.packet.read_text()])
    started = time.monotonic()
    try:
        answer, _, usage = run_agent(provider, model, args.worktree, prompt)
    except Invalid as error:
        print(f"{args.role} is PENDING, no valid answer\n{error}")
        return 2
    log_usage(folder, args.role, "ask", provider, usage, time.monotonic() - started)
    print(answer)
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(required=True)
    for name, handler in (("round", run_round), ("ask", run_ask)):
        command = commands.add_parser(name)
        command.set_defaults(handler=handler)
        if name == "ask":
            command.add_argument("role", choices=[r for r in CLAUDE_MODELS if r not in REVIEWERS])
        else:
            command.add_argument("--human-ok", action="store_true", help="Dylan replied and asked for another round")
        command.add_argument("--worktree", type=Path, required=True)
        command.add_argument("--packet", type=Path, required=True)
        command.add_argument("--codex", action="append", default=[], choices=list(CLAUDE_MODELS), metavar="ROLE")
    args = parser.parse_args()
    return args.handler(args)


if __name__ == "__main__":
    sys.exit(main())
