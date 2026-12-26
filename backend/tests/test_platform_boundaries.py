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
from tests.recipe_loops import loops_to_choices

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
# The one place that goes through the ingredients, needs and choices of a recipe. Everyone else asks it.
READERS = ("ingredient_models", {"requirements", "every_requirement", "needs_in", "choices_in"})
# The functions that may still go from needs to choices themselves, with the reason. Never one that only reads.
LOOPS_ALLOWED = {
    "amount_evidence._foods": "Not moved yet",
    "automatic_foods._choices": "Not moved yet",
    "automatic_foods._unproven": "Not moved yet",
    "automatic_foods._match": "Not moved yet",
    "automatic_foods.found_foods": "Not moved yet",
    "automatic_foods.read_new": "Not moved yet",
    "catalog.validate_choices": "Not moved yet",
    "catalog.detail": "Not moved yet",
    "conversion._reading_problem": "Not moved yet",
    "conversion_transfer._identities": "Not moved yet",
    "engineering.check_total": "Not moved yet",
    "engineering.states_no_amount": "Not moved yet",
    "engineering.validate_graph": "Not moved yet",
    "food_redirects.live_document": "Not moved yet",
    "food_resolution.choices_of": "Not moved yet",
    "food_resolution.create.mutate": "Not moved yet",
    "ingredient_benchmark.projection": "Not moved yet",
    "ingredient_models.identify_interpretation": "Not moved yet",
    "interchange.remap_for_import.remap_interpretation": "Not moved yet",
    "interchange.export_document": "Not moved yet",
    "interchange.validate_for_edit": "Not moved yet",
    "line_food._shape": "Not moved yet",
    "line_foods._related": "Not moved yet",
    "measurement_evidence.recipe_candidates": "Not moved yet",
    "measurements.present": "Not moved yet",
    "open_lines._choices": "Not moved yet",
    "promotion.preview": "Not moved yet",
    "recipe_summaries._amount": "Not moved yet",
    "recipes.reidentify": "Not moved yet",
    "recipes.persist_document": "Not moved yet",
    "recipes.canonical_reading": "Not moved yet",
    "refresh._reading": "Not moved yet",
    "review_records._comparable": "Not moved yet",
    "review_records._reading_parts.said": "Not moved yet",
    "shopping._finder.find": "Not moved yet",
    "span_resolution.blocker": "Not moved yet",
    "step_details._stated": "Not moved yet",
    "step_details._Reader._line_units": "Not moved yet",
    "step_details._whole_line": "Not moved yet",
    "step_names.ingredient": "Not moved yet",
    "stock_check._part_items": "Not moved yet",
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


def loops_of(sources):
    """Each function that goes from the needs of a recipe to their choices itself, with the lines where."""
    home, readers = READERS
    return {f"{module}.{name}": lines for module, text in sources.items()
            for name, lines in loops_to_choices(text, home, readers, at_home=module == home).items()}


def refused_loops(found, allowed):
    return [f"{name}, line {', '.join(map(str, lines))}" for name, lines in sorted(found.items()) if name not in allowed]


@pytest.fixture(scope="module")
def recipe_loops():
    folder = ROOT / "backend/platform_app"
    return loops_of({".".join(path.relative_to(folder).with_suffix("").parts): path.read_text(encoding="utf-8")
                     for path in folder.rglob("*.py")})


def test_only_the_shared_readers_go_from_needs_to_choices(recipe_loops):
    found = refused_loops(recipe_loops, LOOPS_ALLOWED)
    assert not found, "\n".join([f"Ask {READERS[0]} instead: {', '.join(sorted(READERS[1]))}", *found])


def test_an_exception_must_still_loop(recipe_loops):
    assert LOOPS_ALLOWED.keys() - recipe_loops.keys() == set(), "Remove the exception"


def test_a_loop_to_the_choices_is_named():
    text = """
class Page:
    def show(self, line):
        for need in line["interpretation"]["requirements"]:
            for choice in need["choices"]:
                print(choice)
"""
    found = loops_of({"new": text, "ingredient_models": "def other(x):\n    return [c for n in x['requirements'] for c in n['choices']]"})
    assert found == {"new.Page.show": [5], "ingredient_models.other": [2]}
    assert refused_loops(found, {"ingredient_models.other": "A reason"}) == ["new.Page.show, line 5"]


@pytest.mark.parametrize("text", [
    "def f(x):\n    for a in x['requirements']:\n        for b in a['choices']:\n            print(b)",
    "def f(x):\n    return [b for a in x.get('requirements') or [] for b in a.get('choices', [])]",
    "def f(x):\n    first = x['requirements']\n    second = first\n    for a in second:\n        third = a['choices']\n        for b in third:\n            print(b)",
    "def f(x):\n    if many := x.get('requirements'):\n        return {b['id']: b for a in many for b in a['choices']}",
    "def f(x):\n    for i, a in enumerate(list(x['requirements'])):\n        for j, b in enumerate(a['choices']):\n            print(i, j, b)",
    "def f(x):\n    return any(b for b in x['requirements'][0]['choices'])",
    "def f(x):\n    by_id = {a['id']: a for a in x['requirements']}\n    return [b for b in by_id['one']['choices']]",
    "def f(x):\n    return [list(map(str, a['choices'])) for a in x['requirements']]",
    "def f(x):\n    return [b for a in x['requirements'] for b in a['choices'][1:]]",
    "def f(x):\n    return [len(a['choices']) for a in x['requirements']]",
    "def f(x):\n    return [a['choices'] for a in x['requirements']]",
    "def f(x):\n    return sorted(x['requirements'], key=lambda a: sum(b['size'] for b in a['choices']))",
    "def f(x):\n    for a in x['requirements']:\n        for i in range(len(a['choices'])):\n            print(a['choices'][i])",
    "def f(x):\n    for a in x['requirements']:\n        yield from a['choices']",
    "NEEDS = 'requirements'\ndef f(x):\n    return [b for a in x[NEEDS] for b in a['choices']]",
    "PART = 'choices'\ndef f(x):\n    return [b for a in x['requirements'] for b in a.get(PART)]",
    "def needs(x):\n    return x.get('requirements') or []\ndef f(x):\n    return [b for a in needs(x) for b in a['choices']]",
    "def each(x):\n    yield from x['requirements']\ndef f(x):\n    return [b for a in each(x) for b in a['choices']]",
    "def f(many):\n    return [b for a in many for b in a['choices']]\ndef g(x):\n    return f(x['requirements'])",
    "def f(a):\n    return [b for b in a['choices']]\ndef g(x):\n    return [f(a) for a in x['requirements']]",
    "def f(a):\n    return [b for b in a['choices']]\ndef g(x):\n    return list(map(f, x['requirements']))",
    "class C:\n    def __init__(self, x):\n        self.needs = x['requirements']\n    def f(self):\n        return [b for a in self.needs for b in a['choices']]",
    # Functions that have the name of a shared reader and are none.
    "from platform_app.other import needs_in\ndef f(x):\n    return [b for a in needs_in(x['requirements']) for b in a['choices']]",
    "def needs_in(x):\n    return x['requirements']\ndef f(x):\n    return [b for a in needs_in(x) for b in a['choices']]",
])
def test_the_loop_check_reads_every_form(text):
    assert [name.removeprefix("new.C.").removeprefix("new.") for name in loops_of({"new": text})] == ["f"]


@pytest.mark.parametrize("text", [
    "return [a['choices'][0]['food'] for a in x['requirements']]",
    "return x['requirements'][r]['choices'][c]",
    "[only] = x['requirements'][0]['choices']\n    return [each for each in only['preparation']]",
    "return [a['id'] for a in x['requirements']], [each for each in x['choices']]",
    "return [b for _, a in requirements(x) for b in a['choices']]",
    "return [b for _, a in every_requirement(x) for b in a['choices']]",
    "return [b for a in needs_in(x['interpretation']) for b in a['choices']]",
    "return [b for line in x['requirements'] for a in needs_in(line) for b in a['choices']]",
    "return [b['id'] for b in choices_in(x['interpretation']).values()]",
    "return [b for a in interpret(x).requirements for b in a.choices]",
])
def test_the_loop_check_allows_the_rest(text):
    start = "from platform_app.ingredient_models import choices_in, every_requirement, needs_in, requirements\n"
    assert loops_of({"new": f"{start}def f(x, r, c):\n    {text}"}) == {}
