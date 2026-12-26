"""Rules about the repository itself that no feature test would notice.

`ticket_workflow preflight` checks the first two for a ticket. A PR without a ticket skips it.
"""
import ast
import re
import subprocess
from itertools import product
from pathlib import Path

import pytest

from scripts.ticket_workflow import unmapped

ROOT = Path(__file__).resolve().parents[2]

# Tables that one module owns: who writes them, and who else may read them. Everyone else asks
# the owner. Add a reader only if the owner cannot answer, and say why in the PR.
OWNED = {
    "cook_plans": ("cook_plan", {"history"}),
    # The mode is a display choice, so no other answer may depend on it.
    "interface_preferences": ("view_preferences", set()),
    "operations": ("operations", set()),
    "owned_jobs": ("owned_jobs", {"challenge_cases", "conversion_generate", "evaluation_queue", "food_resolution",
                                  "recognition", "span_resolution"}),
    # `planned_meals` imports `meals`, so the deletion of a meal counts its own plans.
    "planned_meals": ("planned_meals", {"meals"}),
    "recipe_pictures": ("recipe_pictures", {"backup", "source_blobs"}),
    "shopping_items": ("shopping", set()),
    "source_blobs": ("source_blobs", {"backup", "evaluation_bundle", "image_source"}),
    "stock_settings": ("stock_settings", {"preferences"}),
}

# The cycles that may stay, module by module, with the reason for the first link. No other cycle may use their links.
# Rather move what both modules need to a module below them.
CYCLES_ALLOWED = {
    ("evaluation_bundle", "evaluation_import"):
        "The documented command `evaluation_bundle unpack` calls the import, which reads bundles with `evaluation_bundle`.",
}
BY_NAME = {"import_module", "__import__"}  # They import what only the running program knows.


def using(sources, table):
    """The modules whose SQL writes `table`, and those whose SQL reads it."""
    write = re.compile(rf'\b(?:INTO|UPDATE|DELETE\s+FROM)\s+"?{table}\b')
    read = re.compile(rf'(?<!DELETE )\b(?:FROM|JOIN)\s+"?{table}\b')
    return ({name for name, text in sources.items() if write.search(text)},
            {name for name, text in sources.items() if read.search(text)})


def private_imports(source):
    """Each private name that Python code imports from a module. Names such as `__version__` are public."""
    return [f"{'.' * node.level}{node.module + '.' if node.module else ''}{each.name}" for node in ast.walk(ast.parse(source))
            if isinstance(node, ast.ImportFrom) for each in node.names
            if re.match(r"_(?!_.*__$)", each.name)]


@pytest.mark.docs
def test_every_platform_module_is_in_the_map_beside_it():
    assert unmapped(ROOT) == []


def test_no_committed_file_is_one_git_ignores():
    found = subprocess.run(["git", "ls-files", "-ci", "--exclude-standard"], cwd=ROOT, capture_output=True,
                           text=True, check=True)
    assert found.stdout.splitlines() == []


@pytest.mark.parametrize("table", OWNED)
def test_only_its_owner_touches_a_table(table):
    owner, readers = OWNED[table]
    sources = {path.stem: path.read_text(encoding="utf-8") for path in (ROOT / "backend/platform_app").glob("*.py")}
    writing, reading = using(sources, table)
    assert writing == {owner}, "Write through the owner"
    assert reading - {owner} == readers, "Read through the owner, or remove a reader that is gone"


@pytest.mark.parametrize("sql, found", [
    ("INSERT INTO stock_settings(mode) VALUES (1)", ({"new"}, set())),
    ("UPDATE stock_settings SET mode = 1", ({"new"}, set())),
    ("DELETE FROM stock_settings", ({"new"}, set())),
    ("SELECT mode FROM\n    stock_settings", (set(), {"new"})),
    ("SELECT 1 FROM foods f JOIN stock_settings s ON s.target = f.id", (set(), {"new"})),
    ("SELECT mode FROM stock_settings_old", (set(), set())),
    ("from platform_app import stock_settings", (set(), set())),
])
def test_the_table_check_reads_sql(sql, found):
    assert using({"new": sql}, "stock_settings") == found


def folders(module):
    """The packages below `platform_app` that a module is in."""
    parts = module.split(".")
    return {".".join(parts[:count]) for count in range(1, len(parts))}


def follow(sources):
    """What each module imports, wherever the import stands, and each import that leads to no module.

    `sources` has the text of each module by its name below `platform_app`. A package is named like its folder.
    """
    packages = {name.rpartition(".")[0] for name in sources}
    graph, lost = {}, []
    for module, text in sources.items():
        found = graph[module] = set()
        here = ["platform_app", *filter(None, module.split("."))]
        for node in ast.walk(ast.parse(text)):
            if isinstance(node, ast.Import):
                names = [(each.name, None) for each in node.names]
            elif isinstance(node, ast.ImportFrom):
                # One dot is the folder of the module. For a package that is its own.
                up = node.level - (module in packages)
                start = here[:len(here) - up] if node.level else []
                names = [(".".join([*start, *filter(None, [node.module])]), each.name) for each in node.names]
            else:
                names = []
            for path, name in names:
                if path.split(".")[0] != "platform_app" and not (isinstance(node, ast.ImportFrom) and node.level):
                    continue  # Another package.
                path = path.removeprefix("platform_app").removeprefix(".")
                target = next((each for each in (".".join(filter(None, [path, name])), path) if each and each in sources), None)
                if target is None:
                    lost.append(f"{module}:{node.lineno} {ast.unparse(node)}")
                else:
                    # It runs the folders around the target first, unless this module is in them.
                    found |= {target} | (folders(target) & sources.keys()) - folders(module) - {module}
            if BY_NAME & {getattr(node, field, None) for field in ("id", "attr", "name")}:
                lost.append(f"{module}:{node.lineno} {ast.unparse(node)}")
    return graph, lost


def reach(graph, start):
    """Every module that importing `start` imports, through others too."""
    seen, waiting = set(), [start]
    while waiting:
        new = graph[waiting.pop()] - seen
        seen |= new
        waiting += new
    return seen


def cycles(graph):
    """The shortest way from each module back to itself. Each loop is named once."""
    loops = set()
    for start in graph:
        seen, ways = set(), [[start]]
        for way in ways:  # It grows while it is read, so the shortest ways come first.
            if start in graph[way[-1]]:
                first = way.index(min(way))
                loops.add(" → ".join([*way[first:], *way[:first], way[first]]))
                break
            new = sorted(graph[way[-1]] - seen)
            seen.update(new)
            ways += [[*way, each] for each in new]
    return sorted(loops)


def links(loop):
    return [*zip(loop, [*loop[1:], loop[0]])]


def new_cycles(graph, allowed):
    """Every cycle but the allowed ones, also one that shares a link with them.

    Take one link out of each allowed cycle, in every combination. That breaks those, and any other cycle survives one of them.
    """
    found = set()
    for left_out in product(*map(links, allowed)):
        found.update(cycles({module: {each for each in targets if (module, each) not in left_out}
                             for module, targets in graph.items()}))
    return sorted(found)


@pytest.fixture(scope="module")
def platform_imports():
    folder = ROOT / "backend/platform_app"
    parts = {path: path.relative_to(folder).with_suffix("").parts for path in folder.rglob("*.py")}
    sources = {".".join(name[:-1] if name[-1] == "__init__" else name): path.read_text(encoding="utf-8")
               for path, name in parts.items()}
    return follow(sources)


def test_no_import_cycle(platform_imports):
    graph, lost = platform_imports
    assert {"recipes", "imports", "main"} <= graph.keys()
    assert lost == [], "Write each import so that this test can follow it"
    found = new_cycles(graph, CYCLES_ALLOWED)
    assert not found, "\n".join(["Move what both modules need to a module below them", *found])  # Pytest shortens a list.


def no_longer_cycles(graph, allowed):
    """The allowed cycles that are none any more."""
    return [loop for loop in allowed if any(target not in graph.get(module, ()) for module, target in links(loop))]


def test_an_exception_must_still_be_a_cycle(platform_imports):
    assert no_longer_cycles(platform_imports[0], CYCLES_ALLOWED) == [], "Remove the exception"
    there, back = "from platform_app import b", "from platform_app import a"
    for a, b, expected in [(there, back, []), (there, "", [("a", "b")]), ("", back, [("a", "b")]), ("", "", [("a", "b")])]:
        assert no_longer_cycles(follow({"a": a, "b": b})[0], [("a", "b")]) == expected
    assert no_longer_cycles({}, [("a", "b")]) == [("a", "b")]


def test_the_shared_modules_reach_no_more_than_they_may(platform_imports):
    graph, _ = platform_imports
    assert graph["contracts"] == set()
    assert reach(graph, "food_matching").isdisjoint({"recipes", "food_resolution"})


def test_a_cycle_is_named():
    graph, lost = follow({
        "a": "from platform_app import b, free",
        "b": "def run():\n    from platform_app.c import x",
        "c": "class C:\n    import platform_app.a, json",
        "own": "import platform_app.own",
        "free": "import json",
        "into": "from platform_app import a",
    })
    assert lost == []
    assert cycles(graph) == ["a → b → c → a", "own → own"]


@pytest.mark.parametrize("changed, named", [
    ({}, []),
    ({"b": {"a", "x"}, "x": {"a"}}, ["a → b → x → a"]),  # Through the excused link.
    ({"b": {"x"}, "x": {"a"}}, ["a → b → x → a"]),  # Instead of the excused cycle.
    ({"a": {"b", "x"}, "x": {"b"}}, ["a → x → b → a"]),
    ({"x": {"b"}, "b": {"a", "x"}}, ["b → x → b"]),
    ({"x": {"y"}, "y": {"x"}}, ["x → y → x"]),
])
def test_an_exception_excuses_no_other_cycle(changed, named):
    graph = {"a": {"b"}, "b": {"a"}, "x": set(), "y": set()} | changed
    assert new_cycles(graph, [("a", "b")]) == named
    assert new_cycles(graph | {"c": {"d"}, "d": {"c"}}, [("a", "b"), ("c", "d")]) == named


@pytest.mark.parametrize("text", [
    "import platform_app.a",
    "import json, platform_app.a as other",
    "from platform_app import a",
    "from platform_app import a as other",
    "from platform_app.a import x",
    "from platform_app.a import *",
    "from . import a",
    "from .a import x",
    "def run():\n    from platform_app import a",
    "async def run():\n    if x:\n        from .a import x",
    "try:\n    import platform_app.a\nexcept ImportError:\n    pass",
    "if TYPE_CHECKING:\n    from platform_app.a import X",
])
def test_every_form_of_import_counts(text):
    graph, lost = follow({"a": "from platform_app import b", "b": text})
    assert (cycles(graph), lost) == (["a → b → a"], [])


def test_imports_in_a_folder_count():
    graph, lost = follow({
        "": "from . import top",
        "top": "from platform_app.folder import one, Name\nimport platform_app.folder.two",
        "beside": "from .folder.one import x",
        "folder": "from . import one\nfrom .two import x\nfrom .. import top",
        "folder.one": "from . import two\nfrom .two import x\nfrom ..top import x",
        "folder.two": "from .. import top",
    })
    assert lost == []
    assert graph == {"": {"top"}, "beside": {"folder", "folder.one"}, "top": {"folder", "folder.one", "folder.two"}, "folder": {"folder.one", "folder.two", "top"},
                     "folder.one": {"folder.two", "top"}, "folder.two": {"top"}}


def test_an_import_that_cannot_be_followed_fails():
    _, lost = follow({"": "", "a": "\n".join([
        "import platform_app.gone", "from platform_app import a, gone", "from platform_app.gone import x", "from .gone import x",
        "import platform_apps", "from importlib import resources", "# import platform_app.gone",
        "from importlib import import_module", "importlib.import_module(name)", "__import__(name)"])})
    assert lost == [
        "a:1 import platform_app.gone", "a:2 from platform_app import a, gone", "a:3 from platform_app.gone import x",
        "a:4 from .gone import x", "a:8 import_module", "a:9 importlib.import_module", "a:10 __import__"]


def test_no_module_imports_a_private_name():
    """Ruff refuses `module._name`, but not this form within one package."""
    found = {str(path.relative_to(ROOT)): names for folder in ("platform_app", "platform_deploy", "scripts")
             for path in (ROOT / "backend" / folder).rglob("*.py")
             if (names := private_imports(path.read_text(encoding="utf-8")))}
    assert found == {}, "Use what the other module offers, or let it offer this under a public name"


@pytest.mark.parametrize("source, found", [
    ("from platform_app.conversion import _secret", ["platform_app.conversion._secret"]),
    ("from platform_app.conversion import (\n    read,\n    _secret,\n)", ["platform_app.conversion._secret"]),
    ("def later():\n    from platform_app.conversion import _secret", ["platform_app.conversion._secret"]),
    ("from platform_app.conversion import _secret as shown", ["platform_app.conversion._secret"]),
    ("from .conversion import _secret", [".conversion._secret"]),
    ("from . import _secret", ["._secret"]),
    ("from platform_app.conversion import __hidden", ["platform_app.conversion.__hidden"]),
    ("from platform_app.conversion import read as _read", []),
    ("from platform_app import __version__", []),
    ("from __future__ import annotations", []),
    ("# from platform_app.conversion import _secret", []),
])
def test_the_import_check_reads_every_form(source, found):
    assert private_imports(source) == found
