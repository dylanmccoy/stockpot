"""Rules that keep tests from passing or failing by the speed of the machine. They only read source files.

Each stands for failures that CI had. `docs/platform/testing.md` says what to write instead.
"""
import ast
from pathlib import Path

import pytest

from tests.platform_fixtures import QUEUEING

BACKEND = Path(__file__).resolve().parents[1]
CLOCKS = {"time", "monotonic", "perf_counter"}
ENOUGH = 10  # Seconds. A longer limit only notices a test that hangs, so it can run beside others.
# Modules that read the real time for something else than work a route queues.
OTHER_TIMES = {
    "evaluation_queue": "`now`, which tests replace",
    "evaluation_runs": "`now`, for the deadline of a replay",
    "readings": "the session on a throwaway copy that a nightly update reads",
    "worker": "the heartbeat of a real process",
}


def reads_clock(node, clocks=CLOCKS):
    return any(isinstance(each, ast.Call) and isinstance(each.func, ast.Attribute) and each.func.attr in clocks
               and isinstance(each.func.value, ast.Name) and each.func.value.id == "time" for each in ast.walk(node))


def is_elapsed(node, names):
    """Whether this holds `time.monotonic() - started`, or a name in `names` that was given such a value."""
    return any(isinstance(each, ast.Name) and each.id in names
               or isinstance(each, ast.BinOp) and isinstance(each.op, ast.Sub) and reads_clock(each.left)
               and not isinstance(each.right, ast.Constant) for each in ast.walk(node))


def elapsed_names(test):
    names = set()
    for node in ast.walk(test):
        if isinstance(node, ast.Assign) and is_elapsed(node.value, names):
            names |= {target.id for target in node.targets if isinstance(target, ast.Name)}
        elif (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "append"
              and isinstance(node.func.value, ast.Name) and any(is_elapsed(each, names) for each in node.args)):
            names.add(node.func.value.id)
    return names


def upper_limits(test):
    """What each assertion of this test allows an elapsed time to be at most."""
    names = elapsed_names(test)
    for compare in (each for node in ast.walk(test) if isinstance(node, ast.Assert)
                    for each in ast.walk(node.test) if isinstance(each, ast.Compare)):
        sides = [compare.left, *compare.comparators]
        for left, compared, right in zip(sides, compare.ops, sides[1:]):
            if isinstance(compared, (ast.Lt, ast.LtE)) and is_elapsed(left, names):
                yield right
            elif isinstance(compared, (ast.Gt, ast.GtE)) and is_elapsed(right, names):
                yield left


def runs_alone(test):
    return any(ast.unparse(each) == "pytest.mark.alone" for each in test.decorator_list)


def tight(source):
    """The tests that hold a time under `ENOUGH` seconds, or one this cannot read, and may run beside others."""
    tree = ast.parse(source)
    numbers = {node.targets[0].id: node.value for node in tree.body
               if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name)}

    def short(limit):
        limit = numbers.get(limit.id) if isinstance(limit, ast.Name) else limit
        return not (isinstance(limit, ast.Constant) and limit.value >= ENOUGH)

    return [node.name for node in ast.walk(tree) if isinstance(node, ast.FunctionDef) and node.name.startswith("test_")
            and not runs_alone(node) and any(map(short, upper_limits(node)))]


def sets_real_time(source):
    """The lines that set a test's clock from the real one, which has moved on by the time it is used."""
    return [node.lineno for node in ast.walk(ast.parse(source)) if isinstance(node, ast.Assign)
            and any(isinstance(target, ast.Attribute) and target.attr == "value" for target in node.targets)
            and reads_clock(node.value)]


def in_tests(rule):
    sources = {path.name: path.read_text(encoding="utf-8") for path in (BACKEND / "tests").glob("test_*.py")}
    return {name: found for name, source in sources.items() if "import time" in source and (found := rule(source))}


def test_a_short_time_limit_runs_alone():
    assert in_tests(tight) == {}, "Mark these tests `alone`, or check what was done instead of how long it took"


def test_no_clock_is_set_from_the_real_time():
    assert in_tests(sets_real_time) == {}, "Use the `clock` fixture as it is. Routes queue work with it too"


def test_the_clock_fixture_reaches_every_module_that_queues_work():
    reading = {path.stem for path in (BACKEND / "platform_app").glob("*.py")
               if reads_clock(ast.parse(path.read_text(encoding="utf-8")), {"time"})}
    fixture = {module.__name__.removeprefix("platform_app.") for module in QUEUEING}
    assert reading == fixture | OTHER_TIMES.keys(), "Add the module to QUEUEING in platform_fixtures"


@pytest.mark.parametrize("body, found", [
    ("began = time.monotonic(); assert time.monotonic() - began < 5", True),
    ("began = time.perf_counter(); assert 5 > time.perf_counter() - began", True),
    ("began = time.time(); took = time.time() - began; assert 1 <= took < LIMIT", True),
    ("took = []; took.append(time.time() - began); assert min(took) <= 3, took", True),
    ("assert time.monotonic() - began < limit()", True),
    ("assert time.monotonic() - began < 10", False),
    ("assert time.monotonic() - began < LONG", False),
    ("assert time.monotonic() - began > 1", False),
    ("assert time.monotonic() < deadline", False),
    ("assert made > time.time() - 60", False),
    ("assert len(found) < 5", False),
])
def test_the_limit_rule_reads_tests(body, found):
    source = f"LIMIT, LONG = None, None\nLIMIT = 4.0\nLONG = 30.0\n{{}}def test_it():\n    {body}\n"
    assert tight(source.format("")) == (["test_it"] if found else [])
    assert tight(source.format("@pytest.mark.alone\n")) == []


@pytest.mark.parametrize("line, found", [
    ("clock.value = time.time()", [1]), ("bench.clock.value = time.time() + 1", [1]),
    ("clock.value = at('2027-03-01')", []), ("started = time.time()", [])])
def test_the_clock_rule_reads_tests(line, found):
    assert sets_real_time(line) == found
