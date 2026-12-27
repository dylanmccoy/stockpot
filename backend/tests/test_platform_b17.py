"""Five faults before the candidate: a raised fraction after a space, and checking a web page again."""

import json

import pytest

from platform_app.cards import extract_cards


def page_data(*lines, step="Bake", shown=""):
    recipe = {"@type": "Recipe", "name": "Cake", "recipeIngredient": lines, "recipeInstructions": step}
    return f'<script type="application/ld+json">{json.dumps(recipe)}</script>{shown}'.encode()


HALF = "<sup>1</sup>/<sub>2</sub>"


@pytest.mark.parametrize("written, read", [
    (f"1 {HALF} cups milk", "1 1/2 cups milk"),
    (f"1&nbsp;{HALF} cups milk", "1 1/2 cups milk"),
    (f"1&#160;{HALF} cups milk", "1 1/2 cups milk"),
    (f"1\u00a0{HALF} cups milk", "1 1/2 cups milk"),
    ("1 <sup>1</sup>&frasl;<sub>2</sub> cups milk", "1 1/2 cups milk"),
    (f"1{HALF} cups milk", "1 1/2 cups milk"),
    # No fraction, or none that a whole number stands before. As before B17.
    ("1 <sup>1</sup> egg", "1 1 egg"),
    ("2 <sup>1</sup>/<sub>100</sub> cups milk", "2 1 / 100 cups milk"),
    (f"{HALF} cup milk", "1 / 2 cup milk"),
    (f"Serves 4\n{HALF} cup milk", "Serves 4 1 / 2 cup milk"),
])
def test_a_raised_fraction_after_a_space(written, read):
    """In the data of a page, both in an ingredient and in a step."""
    document, _ = extract_cards(page_data(written, step=f"Pour in {written}"), "text/html")
    assert [line["text"] for line in document["ingredients"]] == [read]
    assert [line["text"] for line in document["steps"]] == [f"Pour in {read}"]


def test_page_data_with_escaped_slashes_reads_the_same():
    """As WordPress writes it."""
    page = page_data(f"1 {HALF} cups milk").replace(b"/s", b"\\/s").replace(b"<\\/script", b"</script")
    assert b"<\\/sup>" in page
    document, _ = extract_cards(page, "text/html")
    assert [line["text"] for line in document["ingredients"]] == ["1 1/2 cups milk"]


def test_a_number_in_one_table_cell_is_no_part_of_the_fraction_in_the_next():
    cells = f"<td>4</td> <td>{HALF} cup milk</td>"
    document, _ = extract_cards(page_data(cells), "text/html")
    assert [line["text"] for line in document["ingredients"]] == ["4 1 / 2 cup milk"]
