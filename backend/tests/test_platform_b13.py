"""B13: the rules read a line first, and a checked library reads some of what they leave."""
import pytest

from platform_app.ingredient_backup import read_line


def said(line):
    """The one choice of a reading in plain values, with the words nothing explained."""
    reading = read_line(line)
    [requirement] = reading.requirements
    [choice] = requirement.choices
    amount = choice.amount
    return (amount.value or f"{amount.min}-{amount.max}", amount.unit, choice.food,
            [(other.amount.value, other.amount.unit, other.source, other.basis) for other in choice.equivalents],
            choice.preparation, reading.unresolved)


@pytest.mark.parametrize("line,expected", [
    ("1 cup flour (120 g)", ("1", "cup", "flour", [("120", "g", "author", "consumption")], [], [])),
    ("juice of 1 lemon", ("1", None, "lemon", [], ["juice"], [])),
    ("a splash of milk", ("1", "splash", "milk", [], [], [])),
])
def test_another_measure_and_a_measure_in_words(line, expected):
    assert said(line) == expected
