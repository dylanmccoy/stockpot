"""U21: an import names the lines that it left out."""
import pytest

from platform_app import import_doubts
from tests.platform_fixtures import platform
from tests.test_platform_b03b import ICED, card, opened, read

COOL = "Cool on a rack, then brush with melted butter."
ICING = "Whisk the sugar with lemon juice until smooth."
FLOUR, SALT, MIX = "2 cups flour", "1 tsp salt", "Mix the flour and salt."


def beside(*lists):
    """A page with these lists behind its recipe."""
    found = "".join(f"<h3>{head}</h3><{tag}>" + "".join(f"<li>{line}</li>" for line in lines) + f"</{tag}>"
                    for head, tag, lines in lists)
    return ICED.replace(b"{}", found.encode())


@pytest.mark.parametrize("body,media,lines", [
    (beside(("To finish", "ol", [COOL])), "text/html", [COOL]),
    # In the order of the page, each once, without the numbers of the page.
    (beside(("To finish", "ol", ["1. " + ICING, "2. " + COOL]), ("Again", "ol", [ICING])), "text/html", [ICING, COOL]),
    (card([FLOUR, SALT], [MIX]).replace(b"</ul>", b"</ul><ul><li>Sesame seeds</li></ul>", 1).replace(
        b"</html>", f"<h3>To finish</h3><ol><li>{COOL}</li></ol></html>".encode()), "text/html", ["Sesame seeds", COOL]),
    (beside(("Notes", "ul", ["Cool it on a rack before you slice it."])), "text/html", []),
    (ICED, "text/html", []),
    # All of it, also when it is long or looks like markup.
    ("Bread\nServes 4 <b>people</b> " + "and more " * 30 + "\nIngredients\n1 egg\nMethod\nBoil the egg.", "text/plain",
     [("Serves 4 <b>people</b> " + "and more " * 30).strip()]),
    ("Bread\n1 egg\nBake today\n1 egg\nIngredients\n1 egg\nMethod\nBoil the egg.", "text/plain", ["1 egg", "Bake today"]),
    ("Egg\nIngredients\n1 egg\nMethod\nBoil the egg.", "text/plain", []),
])
def test_left_out_lines_are_named(platform, body, media, lines):
    alice = platform.register()
    draft = opened(alice, body, media=media)
    assert draft["left_out_lines"] == lines == read(alice, draft)["left_out_lines"]
    assert ("lines_left_out" in draft["review_reasons"]) == bool(lines)
    # They are no lines of the recipe, so nothing names them there.
    assert "lines_left_out" not in draft["reason_lines"]


def test_nobody_knows_which_lines_a_page_lacks():
    line = {"id": "a", "text": FLOUR}
    recipe = {"title": "Bun", "ingredients": [line], "steps": []}
    evidence = {"spans": [], "candidates": [{"document": recipe, "structured_source": {}, "lines_missing": True}], "selected": 0}
    assert import_doubts.left_out_lines(evidence, "text/html") == []
    assert "lines_left_out" in import_doubts.reasons(recipe, evidence, "text/html", earlier=False)


def test_a_closed_import_names_no_line_that_it_left_out(platform):
    alice = platform.register()
    draft = opened(alice, beside(("To finish", "ol", [COOL])))
    assert draft["left_out_lines"] == [COOL]
    rejected = alice.post(f"/api/imports/{draft['id']}/reject", json={"operation_id": "reject", "draft_id": draft["draft_id"]})
    assert (rejected.status_code, rejected.json()["left_out_lines"]) == (200, [])
    assert read(alice, draft)["left_out_lines"] == []


def test_left_out_lines_are_for_the_household(platform):
    alice, bob = platform.register(), platform.register("bob")
    draft = opened(alice, beside(("To finish", "ol", [COOL])))
    refused = bob.get(f"/api/imports/{draft['id']}")
    assert refused.status_code == 404
    assert COOL not in refused.text
