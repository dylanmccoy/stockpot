"""Finds code that goes from the needs of a recipe to their choices by itself, for `test_platform_boundaries`.

It follows a value from where code reads the key `requirements` to a loop over the `choices` below it. The names of
variables do not matter. The way may lead through a comprehension, a `.get`, a constant for the key, a lambda, an
attribute, or a function of the same module.

It does not see

- a value on its way through another module, through an object that keeps it, through a list filled with `append`, or
  through `functools.partial`, a default argument or a `global` variable
- how many choices a need has, or whether one is among them, unless a comprehension or `map` collects the numbers
- a `while` with an index, `operator.itemgetter`, a `match` pattern, or a key that only the running program knows
- a walk through every value of the JSON, whatever its key
- a Pydantic `Interpretation`. That is no JSON: its types are checked and no part of it can be missing.

One choice at a fixed place, such as `need["choices"][0]`, is no loop. A cooking plan uses the same two names, so a loop
from its lines to their choices counts too.
"""
import ast

FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef)
LOOPS = (ast.For, ast.AsyncFor, ast.comprehension)
COLLECTED = {ast.ListComp: "elt", ast.SetComp: "elt", ast.GeneratorExp: "elt", ast.DictComp: "value"}


def loops_to_choices(source, home, readers, *, at_home=False):
    """Each function of a module that loops from needs to choices, with the lines where.

    What the shared `readers` give is fine, if the module imports them from `home` or is that module itself.
    """
    tree = ast.parse(source)
    place, functions = {tree: ("", None)}, {}  # The full name of the function around each node, and the outermost one.
    for node in ast.walk(tree):
        name, outer = place[node]
        for child in ast.iter_child_nodes(node):
            place[child] = (name, outer)
            if isinstance(child, (*FUNCTIONS, ast.ClassDef)):
                place[child] = (f"{name}.{child.name}".strip("."), outer or (child if isinstance(child, FUNCTIONS) else None))
            if isinstance(child, FUNCTIONS):
                functions.setdefault(child.name, []).append(child)
    constants = {target.id: node.value.value for node in place
                 if isinstance(node, (ast.Assign, ast.AnnAssign)) and isinstance(node.value, ast.Constant)
                 for target in getattr(node, "targets", None) or [node.target] if isinstance(target, ast.Name)}
    shared = set(readers) if at_home else {
        each.asname or each.name for node in place if isinstance(node, ast.ImportFrom) and (node.module or "").endswith(home)
        for each in node.names if each.name in readers}
    marks = {"requirements": set(), "choices": set()}

    def named(node):
        """How a variable is remembered: by its function, or in the whole module for an attribute."""
        return ("attribute", node.attr) if isinstance(node, ast.Attribute) else (place[node][1], node.id)

    def called(node):
        name = node.func.id if isinstance(node.func, ast.Name) else getattr(node.func, "attr", None)
        return name if name in functions and name not in shared else None

    def read(node, key):
        """What this node reads `key` from, or None."""
        if isinstance(node, ast.Subscript):
            value, asked = node.value, node.slice
        elif isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr in ("get", "pop", "setdefault") and node.args:
            value, asked = node.func.value, node.args[0]
        else:
            return None
        return value if key == (asked.value if isinstance(asked, ast.Constant) else constants.get(getattr(asked, "id", None))) else None

    def gives(node, key):
        """Whether this expression may give the needs, or one of them, or with `choices` all choices of a need."""
        if node is None:
            return False
        found = read(node, key)
        if found is not None and (key == "requirements" or gives(found, "requirements")):
            return True
        match node:
            case ast.Name() | ast.Attribute():
                known = marks[key]
                return named(node) in known or isinstance(node, ast.Name) and (None, node.id) in known
            case ast.Subscript():
                return (key == "requirements" or isinstance(node.slice, ast.Slice)) and gives(node.value, key)
            case ast.Call(func=ast.Name(id=name)) if name in shared:
                return False
            case ast.Call():
                parts = [*node.args, *(each.value for each in node.keywords)]
                if isinstance(node.func, ast.Attribute):
                    parts.append(node.func.value)
                return ("returns", called(node)) in marks[key] or any(gives(each, key) for each in parts)
            case ast.ListComp() | ast.SetComp() | ast.GeneratorExp() | ast.DictComp():
                return gives(getattr(node, COLLECTED[type(node)]), key)
            case ast.BoolOp() | ast.Dict():
                return any(gives(each, key) for each in node.values)
            case ast.List() | ast.Tuple() | ast.Set():
                return any(gives(each, key) for each in node.elts)
            case ast.IfExp():
                return gives(node.body, key) or gives(node.orelse, key)
            case ast.BinOp():
                return gives(node.left, key) or gives(node.right, key)
            case ast.NamedExpr() | ast.Starred() | ast.Await():
                return gives(node.value, key)
        return False

    def mark(target, key):
        """Remember the variables that a value with `key` goes to."""
        if isinstance(target, ast.Subscript):
            return mark(target.value, key)
        # `[choice] = need["choices"]` takes one choice.
        single = key == "choices" and isinstance(target, (ast.List, ast.Tuple))
        for node in ast.walk(target):
            if isinstance(node, (ast.Name, ast.Attribute)) and not (single and not isinstance(node, ast.Starred)):
                marks[key].add(named(node))
            if single and isinstance(node, ast.Starred):
                mark(node.value, key)

    def pass_on(call):
        """Mark the parameters that a call fills, also those of a lambda or function that it hands over with the needs."""
        for function in functions.get(called(call), ()):
            names = [each.arg for each in (*function.args.posonlyargs, *function.args.args) if each.arg not in ("self", "cls")]
            for name, value in (*zip(names, call.args), *((each.arg, each.value) for each in call.keywords)):
                for key in marks:
                    if gives(value, key):
                        marks[key].add((place[function][1], name))
        values = [*call.args, *(each.value for each in call.keywords)]
        if any(gives(each, "requirements") for each in values):
            for each in values:
                taking = [each] if isinstance(each, ast.Lambda) else functions.get(getattr(each, "id", None) or getattr(each, "attr", None), ())
                marks["requirements"].update((place[one][1], arg.arg) for one in taking for arg in one.args.args)

    size = None
    while size != (size := sum(map(len, marks.values()))):
        for node in place:
            for key in marks:
                if isinstance(node, (ast.Assign, ast.AnnAssign, ast.AugAssign, ast.NamedExpr)) and gives(node.value, key):
                    for target in getattr(node, "targets", None) or [node.target]:
                        mark(target, key)
                if isinstance(node, (ast.Return, ast.Yield, ast.YieldFrom)) and gives(node.value, key):
                    marks[key].add(("returns", place[node][0].split(".")[-1]))
            if isinstance(node, LOOPS) and gives(node.iter, "requirements"):
                mark(node.target, "requirements")
            if isinstance(node, ast.Call):
                pass_on(node)

    found = {}
    for node, (name, _) in place.items():
        used = []
        if isinstance(node, LOOPS):
            used = [node.iter]
        elif isinstance(node, (ast.YieldFrom, ast.AugAssign, ast.Starred)):  # `found += need["choices"]` takes them all too.
            used = [node.value]
        elif isinstance(node, ast.BinOp):
            used = [each for each in (node.left, node.right) if not isinstance(each, ast.Call)]  # Not `len(…) + 1`.
        elif isinstance(node, ast.Lambda):
            used = [node.body]
        elif type(node) in COLLECTED:
            used = [getattr(node, COLLECTED[type(node)])]
        elif isinstance(node, ast.Call) and getattr(node.func, "id", None) != "len":
            used = [*node.args, *(each.value for each in node.keywords)]
        for each in used:
            if gives(each, "choices"):
                found.setdefault(name or "the module itself", set()).add(each.lineno)
    return {name: sorted(lines) for name, lines in found.items()}
