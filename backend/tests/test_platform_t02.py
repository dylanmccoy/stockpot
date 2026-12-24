"""Rules for amounts, tried on generated cases. A failure is reduced to the smallest case that shows it.

`docs/platform/testing.md` says when to write one. The stock rules are in `test_platform_exact_amounts.py`.
"""
from copy import deepcopy
from fractions import Fraction as F
import functools
import hashlib
import importlib
import inspect
import itertools
import json
from pathlib import Path
import re
import subprocess
import sys

from hypothesis import assume, example, given, settings, strategies as st
import pytest

from platform_app.catalog_seed import FOODS, NAMES
from platform_app.ingredient_models import Amount, Choice, Requirement
from platform_app import ingredient_parser
from platform_app.ingredient_parser import interpret
from platform_app.measurements import compatible_units, convert_amount
from platform_app.plan_lines import scale_amount, scale_choice
from platform_app.units import COUNT, MASS, METRIC, UK, US, VOLUME, sum_amounts, unit_info

CONVENTIONS = ("us_customary", "metric", "uk")
# Bare "cup" depends on the convention. "us cup" does not.
UNITS = [*MASS, *VOLUME, *COUNT, *US, *("us " + unit for unit in US), *("metric " + unit for unit in METRIC),
         *("uk " + unit for unit in UK)]
KINDS = {kind: [unit for unit in UNITS if (unit_info(unit, "uk") or ("", ""))[1] == kind] for kind in ("mass", "volume", "count")}


# Amounts


conventions = st.sampled_from(CONVENTIONS)
numbers = st.builds(F, st.integers(1, 10000), st.integers(1, 1000))
factors = st.builds(F, st.integers(1, 100), st.integers(1, 100))
kinds = st.sampled_from(list(KINDS))


def singles(kind):
    return st.builds(lambda value, unit, about: {"kind": "measured", "value": str(value), "unit": unit, "approximate": about},
                     numbers, st.sampled_from(KINDS[kind]), st.booleans())


def ranges(kind):
    return st.builds(lambda one, other, unit, about: {
        "kind": "measured", "min": str(min(one, other)), "max": str(max(one, other)), "unit": unit, "approximate": about},
        numbers, numbers, st.sampled_from(KINDS[kind]), st.booleans())


def sums(kind):
    return st.builds(lambda terms, about: {"kind": "measured", "sum": terms, "approximate": about},
                     st.lists(singles(kind) | ranges(kind), min_size=2, max_size=5), st.booleans())


amounts = kinds.flatmap(lambda kind: singles(kind) | ranges(kind) | sums(kind))


def terms_of(amount):
    return amount.get("sum") or [amount]


def size(unit, convention):
    """The grams, millilitres or pieces in one of this unit, or None where the convention has no such unit."""
    known = unit_info(unit, convention)
    return known[2] if known else None


def ends(amount, convention):
    """The least and the most of an amount in grams, millilitres or pieces."""
    return [sum(F(term.get("value") or term[end]) * size(term["unit"], convention) for term in terms_of(amount)) for end in ("min", "max")]


def is_about(amount):
    return any(each.get("approximate") for each in (amount, *terms_of(amount)))


def shown(text, unit):
    """The amount that a text such as "1.5–2 us cup" states."""
    assert text.endswith(" " + unit)
    low, _, high = text.removesuffix(" " + unit).partition("–")
    return {"min": low, "max": high or low, "unit": unit}


def converts(amount, convention, target):
    """Convert, and check that nothing changed but a rounding that is marked. Returns the new amount."""
    result = convert_amount(amount, convention, "original", target=target)
    found = shown(result["text"], target)
    before, after, rounding = ends(amount, convention), ends(found, convention), size(target, convention) / 20000
    assert all(abs(one - other) <= rounding for one, other in zip(before, after))
    assert result["estimated"] == (before != after or is_about(amount)), "A rounded amount says that it is estimated"
    return found


def there_and_back(amount, convention, target):
    own = terms_of(amount)[0]["unit"]
    if own not in compatible_units(unit_info(own, convention)[1]):
        own = {"us_customary": "us ", "metric": "metric ", "uk": "uk "}[convention] + own
    converts(converts(amount, convention, target), convention, own)


def known(amount, convention):
    return all(size(term["unit"], convention) for term in terms_of(amount))


def conversions(amounts):
    """An amount, a convention that has its units and a unit to convert it to."""
    def targets(case):
        kind = unit_info(terms_of(case[0])[0]["unit"], case[1])[1]
        return st.tuples(*map(st.just, case), st.sampled_from(compatible_units(kind)))

    return st.tuples(amounts, conventions).filter(lambda case: known(*case)).flatmap(targets)


@given(conversions(amounts))
def test_an_amount_converts_there_and_back(case):
    there_and_back(*case)


def test_every_unit_converts_there_and_back():
    tried = [(unit, convention, target) for unit, convention in itertools.product(UNITS, CONVENTIONS) if size(unit, convention)
             for target in compatible_units(unit_info(unit, convention)[1])]
    for unit, convention, target in tried:
        for value in ("1", "7/3"):
            there_and_back({"value": value, "unit": unit}, convention, target)
    assert {convention for _, convention, _ in tried} == set(CONVENTIONS) and {unit for unit, _, _ in tried} == set(UNITS)
    assert {target for _, _, target in tried} == {unit for kind in KINDS for unit in compatible_units(kind)}


@given(conversions(kinds.flatmap(sums)), st.permutations(range(5)), st.integers(0, 3))
def test_a_sum_is_the_same_in_any_order(case, order, together):
    amount, convention, target = case
    terms = [Amount(**term) for term in amount["sum"]]
    mixed = [terms[place] for place in order if place < len(terms)]
    if 2 <= together < len(mixed):  # Some terms may already be a sum of their own.
        mixed = [Amount(sum=mixed[:together]), *mixed[together:]]
    total = sum_amounts(terms, convention, target)
    whole = sum_amounts([Amount(**amount)], convention, target)
    assert sum_amounts(mixed, convention, target) == total == {**whole, "estimated": any(term.approximate for term in terms)}
    assert ends(whole, convention) == ends(amount, convention) and whole["estimated"] == is_about(amount)


@given(singles("mass") | ranges("mass"), singles("volume") | ranges("volume"), conventions, st.sampled_from(UNITS), st.booleans())
def test_a_sum_never_adds_mass_to_volume(mass, volume, convention, target, swap):
    mass, volume = Amount(**mass), Amount(**volume)
    for terms, unit in (([volume, mass] if swap else [mass, volume], target), ([mass, mass], "ml"), ([volume, volume], "g")):
        with pytest.raises(ValueError):
            sum_amounts(terms, convention, unit)


# Scaling


unmeasured = st.sampled_from([{"kind": kind} for kind in ("to_taste", "as_needed", "unspecified")])


@given(amounts | unmeasured, factors, factors)
def test_scaling_twice_is_scaling_once(amount, first, second):
    once = scale_amount(amount, first)
    assert scale_amount(once, second) == scale_amount(amount, first * second)
    if amount["kind"] == "measured":
        assert ends(once, "us_customary") == [end * first for end in ends(amount, "us_customary")]
        assert is_about(once) == is_about(amount)
    else:
        assert once == amount


mass = singles("mass")
choices = st.fixed_dictionaries({"food": st.just("flour"), "amount": amounts}, optional={
    "package": mass | st.builds(lambda outer, inner: {**outer, "package": inner}, singles("count"), mass),
    "per_item": mass, "size": st.just("large"),
    "equivalents": st.lists(mass.map(lambda amount: {"amount": amount, "source": "author"}), max_size=2),
    "additional": st.lists(mass.map(lambda amount: {**amount, "purpose": "dusting"}), max_size=2),
    "yield": mass.map(lambda amount: {"amount": amount, "state": "drained"})})


@given(choices, factors, factors)
def test_scaling_leaves_one_package_alone(choice, first, second):
    before = deepcopy(choice)
    scaled = scale_choice(choice, first)
    assert choice == before
    scales = {"amount": scale_amount(before["amount"], first),
              "equivalents": [{**each, "amount": scale_amount(each["amount"], first)} for each in before.get("equivalents", [])],
              "additional": [scale_amount(each, first) for each in before.get("additional", [])]}
    if "yield" in before:
        scales["yield"] = {**before["yield"], "amount": scale_amount(before["yield"]["amount"], first)}
    assert scaled == {**before, **scales}  # The food, its size, one package and one item stay as they were.
    assert scale_choice(scaled, second) == scale_choice(choice, first * second)


# Ingredient lines


WORDS = ("1", "2", "0", "1/0", "1/2", "½", "⅜", "1⁄2", "2-3", "1.5", "%", "percent", "-", "to", "and", "or", "plus", "+", "each",
         "of", "a", "half", "two", "about", "cup", "cups", "oz", "15-ounce", "(", ")", ",", "can", "cans", "bag", "pinch", "large", "x",
         "salt", "pepper", "garlic", "cloves", "flour", "chopped", "to taste", "optional", "divided", "[unreadable]", "\n")
lines = st.text(max_size=300) | st.lists(st.sampled_from(WORDS), max_size=40).map(lambda words: " ".join(words)[:300])


@given(lines)
@example("1 lb 1/0 oz beef")
def test_any_text_is_read_without_an_error(text):
    assert interpret(text).source_text == text


# Written out so that the test does not trust the code it checks.
MEASURES = {"tsp": "tsp teaspoon teaspoons", "tbsp": "tbsp tbs tablespoon tablespoons", "cup": "cup cups", "g": "g gram grams",
            "kg": "kg kilogram kilograms", "mg": "mg milligram milligrams", "ml": "ml milliliter milliliters millilitre millilitres",
            "l": "l liter liters litre litres", "oz": "oz ounce ounces", "lb": "lb lbs pound pounds", "pint": "pint pints",
            "quart": "quart quarts", "gallon": "gallon gallons", "clove": "clove cloves", "can": "can cans", "box": "box boxes",
            "slice": "slice slices", "wineglass": "wineglass wineglasses", "block": "block blocks", "dozen": "dozen dozens", "unit": "unit units"}
WRITTEN = [(word, unit) for unit, words in MEASURES.items() for word in words.split()]
# These follow the number: "2 stick pretzels" is two pretzels.
COUNTED = {"bag": "bags", "bulb": "bulbs", "bunch": "bunches", "handful": "handfuls", "head": "heads", "jar": "jars", "knob": "knobs",
           "package": "packages", "pinch": "pinches", "sprig": "sprigs", "stalk": "stalks", "stick": "sticks"}
# These keep the wording, because a cup is not the same everywhere.
REGIONAL = ("fl oz", "fluid ounce", "fluid ounces", "us cup", "metric tbsp", "uk pints", "imperial pint")
WRITTEN += [(unit, unit) for unit in REGIONAL]
# "Minced beef" and "freshly grated nutmeg" are left out, because the reader moves such words to the preparation.
NAMED = [name for name in sorted({food[1] for food in FOODS} | {name for names in NAMES.values() for name in names})
         if not re.match("(?:freshly )?(?:minced|grated) ", name, re.I)]
SAYS_NUMBER = re.compile(r"\d|\b(?:two|five|half)\b", re.I)


@st.composite
def written(draw):
    """A number as a cook writes it, and what it is."""
    whole, tenths, cents = draw(st.integers(1, 1000)), draw(st.integers(1, 9)), draw(st.integers(1, 99))
    bottom = draw(st.sampled_from((2, 3, 4, 8)))
    top = draw(st.integers(1, bottom - 1))
    return draw(st.sampled_from((
        (f"{whole}", F(whole)), (f"{top}/{bottom}", F(top, bottom)), (f"{whole} {top}/{bottom}", whole + F(top, bottom)),
        (f"0.{tenths}", F(tenths, 10)), (f"{whole}.{tenths}", whole + F(tenths, 10)), (f"{whole}.{cents:02}", whole + F(cents, 100)))))


@st.composite
def plain_lines(draw):
    """A line of one number or range, one unit and one food, with the reading it must get."""
    (text, low), (other, high) = sorted((draw(written()), draw(written())), key=lambda number: number[1])
    if low < high and draw(st.booleans()):
        text, amount = draw(st.sampled_from((f"{text} to {other}", f"{text}-{other}"))), (str(low), str(high))
    else:
        amount, high = str(low), low
    word, unit = draw(st.sampled_from(WRITTEN) | st.sampled_from(list(COUNTED.items())).map(lambda pair: (pair[high > 1], pair[0])))
    food = draw(st.sampled_from(NAMED))
    assume(unit not in COUNTED or not SAYS_NUMBER.search(food))  # T02-G1, see the test below
    return f"{text} {word} {food}", amount, unit, food


def reading(text):
    """The amount, unit and food of a line that was read as those and nothing else, or what else there is."""
    result = interpret(text)
    if result.unresolved or [len(each.choices) for each in result.requirements] != [1]:
        return result.unresolved
    requirement, = result.requirements
    food, amount = requirement.choices[0].food, requirement.choices[0].amount
    plain = Choice(food=food, amount=Amount(
        value=amount.value, min=amount.min, max=amount.max, unit=amount.unit, source_unit=amount.source_unit))
    if requirement != Requirement(choices=[plain]):
        return requirement
    return amount.value or (amount.min, amount.max), amount.unit, food


@given(plain_lines())
def test_a_plain_line_reads_as_written(line):
    text, *meant = line
    assert reading(text) == tuple(meant)


def test_every_unit_word_reads_as_written():
    """The cases above miss some words."""
    one = {"1": "1", "1/2": "1/2", "0.5": "1/2"}
    more = {"2": "2", "500": "500", "1.5": "3/2", "1 1/2": "3/2", "2 to 3": ("2", "3"), "2-3": ("2", "3")}
    words = [(word, unit, {**one, **more}) for word, unit in WRITTEN]
    words += [(word, word, one) for word in COUNTED] + [(plural, word, more) for word, plural in COUNTED.items()]
    for word, unit, readings in words:
        for text, amount in readings.items():
            assert reading(f"{text} {word} flour") == (amount, unit, "flour")
    assert {word for word, _, _ in words} >= {*ingredient_parser.UNITS, *ingredient_parser.COUNTED, *ingredient_parser.COUNTED.values()}


def test_a_dotless_i_in_a_second_unit_is_read_without_an_error():
    assert interpret("1 cup 1 pınt milk").unresolved == ["1 cup 1 pınt milk"]


@pytest.mark.xfail(strict=True, raises=AssertionError, reason="T02-G1. With the fix, take this mark and the `assume` above away")
@pytest.mark.parametrize("line, meant", [
    ("1 bag 10x sugar", ("1", "bag", "10x sugar")), ("1 bag half and half", ("1", "bag", "half and half")),
    ("1 jar peas and carrots", ("1", "jar", "peas and carrots")),
    ("2 jars five-spice powder", ("2", "jar", "five-spice powder"))])
def test_a_counted_unit_is_kept_before_every_food(line, meant):
    assert reading(line) == meant


# The cases themselves


# Between them these draw numbers, text and choices from a list, as the other properties do.
PROPERTIES = (test_an_amount_converts_there_and_back, test_any_text_is_read_without_an_error, test_a_plain_line_reads_as_written)


def cases(property_):
    """Every case that a property tries in this process, without checking any."""
    checks, found = property_.hypothesis.inner_test, []

    @functools.wraps(checks)
    def note(*args, **kwargs):
        found.append(repr((args, kwargs)))

    note.__signature__ = inspect.signature(checks)  # Hypothesis picks the cases from the source and the signature.
    property_.hypothesis.inner_test = note
    try:
        property_()
    finally:
        property_.hypothesis.inner_test = checks
    return found


def digests():
    return {each.__name__: hashlib.sha256("\n".join(cases(each)).encode()).hexdigest() for each in PROPERTIES}


def python(code):
    return subprocess.Popen([sys.executable, "-c", code], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                            cwd=Path(__file__).parents[1])


def test_a_property_tries_the_same_cases_whatever_is_loaded():
    """This process has the server and maybe the whole suite loaded. The other one has this file and what it needs."""
    if settings.get_current_profile_name() != "same":
        pytest.skip("Only the usual profile repeats its cases")
    importlib.import_module("platform_app.main")
    with python("""if True:
            import json, sys
            from tests import conftest, test_platform_t02
            found = test_platform_t02.digests()
            assert "platform_app.main" not in sys.modules
            print(json.dumps(found))""") as alone:
        here = digests()
        there, error = alone.communicate(timeout=60)
    assert alone.returncode == 0, error
    assert json.loads(there) == here


def test_explore_tries_other_cases_each_time(pytestconfig):
    if pytestconfig.getoption("--hypothesis-seed") is not None:
        pytest.skip("A seed repeats its cases under every profile")

    def tried(**changes):
        found = []
        settings(settings.get_profile("explore"), **changes)(given(st.integers())(lambda number: found.append(number)))()
        return found

    first = tried()
    assert len(first) == 5000
    assert tried(max_examples=50) != first[:50]


def test_a_missing_private_name_stops_the_run():
    with python("""if True:
            import sys, pytest
            from hypothesis.internal.conjecture import providers
            del providers._get_local_constants
            sys.exit(pytest.main(["--collect-only", "tests/test_platform_t02.py"]))""") as run:
        _, error = run.communicate(timeout=60)
    assert run.returncode == pytest.ExitCode.USAGE_ERROR
    assert "Hypothesis no longer has providers._get_local_constants" in error
