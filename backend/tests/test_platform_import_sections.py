"""The names of parts that a page writes as text or as a list item, on made-up pages."""
import pytest

from platform_app import import_doubts, page_lines
from tests.test_platform_b14 import Import, data, items

CARROTS = ["2 lb carrots", "1 tbsp olive oil"]
SAUCE = ["1 cup parsley", "2 tbsp capers"]
ROAST, BLEND = STEPS = ["Roast the carrots in the oil until they are soft.", "Blend the parsley with the capers until smooth."]
FIRST, SECOND = "For the carrots", "For the green sauce:"
ALL = data([*CARROTS, *SAUCE], STEPS, "Carrots")


def page(between=f"<p>{SECOND}</p>", *, told="", first=f"<h3>{FIRST}</h3>", carrots=None, sauce=None, steps=None):
    return (f"<html>{told}<h1>Carrots</h1><h2>Ingredients</h2>{first}{carrots or items(CARROTS)}{between}{sauce or items(SAUCE)}"
            f"<h2>Method</h2>{steps or items(STEPS, 'ol')}</html>")


def lines_left_out(read):
    return import_doubts.left_out_lines(read.evidence, "text/html")


def in_parts(first, second, lines=(CARROTS, SAUCE)):
    return [(name, text) for name, part in zip((first, second), lines) for text in part]


@pytest.mark.parametrize("told", ["", ALL])
@pytest.mark.parametrize("html", [
    dict(between=f"<p>{SECOND}</p>"), dict(between=f"<p><strong>{SECOND}</strong></p>"), dict(between=f"<div><strong>{SECOND}</strong></div>"),
    dict(between="<div><b>For the green sauce</b>:</div>"), dict(between="", carrots=items([*CARROTS, SECOND])),
    dict(between="", carrots=items([*CARROTS, f"<strong>{SECOND}</strong>"])), dict(between="", carrots=items([*CARROTS, SECOND, *SAUCE]), sauce=" "),
    dict(between=f"<p>{SECOND}</p><hr><br>")])
def test_a_name_before_a_list_starts_a_section(told, html):
    read = Import(page(told=told, **html))
    assert read.sections() == in_parts(FIRST, SECOND)
    assert (read.reasons, read.doubts) == ([] if told else ["no_page_data"], [])


@pytest.mark.parametrize("told", ["", ALL])
def test_the_first_list_can_have_such_a_name_or_none(told):
    assert Import(page(told=told, first="<p>For the carrots:</p>")).sections() == in_parts("For the carrots:", SECOND)
    assert Import(page(told=told, first="")).sections() == in_parts(None, SECOND)


@pytest.mark.parametrize("told", ["", ALL])
@pytest.mark.parametrize("name", ["For the green sauce", "Green sauce:", "The sauce:", "To serve", "Salsa verde:", "Brown butter sauce:"])
def test_other_names(told, name):
    assert Import(page(f"<p>{name}</p>", told=told)).sections() == in_parts(FIRST, name)


@pytest.mark.parametrize("told", ["", ALL])
@pytest.mark.parametrize("text", [
    "Tip: toast the nuts first:", "Toast the nuts first:", "Toast nuts:", "While the carrots roast, make the sauce:", "Make a brine of:", "Serve with:",
    "Note:", "You will also need:", "To each jar add:", "For best results use:", "Sam says:", "Green sauce", "OR:"])
def test_a_text_that_may_be_no_name_is_none_and_is_not_lost(told, text):
    read = Import(page(f"<p>{text}</p>", told=told))
    # Nobody knows whether the list behind it goes on with the part before it.
    assert read.sections() == in_parts(FIRST, None)
    assert read.evidence["selected"] == 0 and "lines_left_out" in read.reasons
    assert text in lines_left_out(read)


@pytest.mark.parametrize("told", ["", ALL])
def test_a_note_between_two_lists_ends_no_section(told):
    note = "Any colour of carrot is good here, and small ones need no peeling at all."
    read = Import(page(f"<p>{note}</p>", told=told))
    assert read.sections() == in_parts(FIRST, FIRST)
    assert lines_left_out(read) == [note]
    assert Import(page("<p>Advertisement</p>", told=told)).sections() == in_parts(FIRST, FIRST)
    assert lines_left_out(Import(page("<p>Advertisement</p>", told=told))) == []


def test_a_part_that_is_in_no_list_is_not_lost():
    read = Import(page(sauce="<p>1 cup parsley</p><p>2 tbsp capers</p>"))
    assert read.sections() == [(FIRST, text) for text in CARROTS]
    assert lines_left_out(read) == [SECOND, *SAUCE]
    assert Import(page("", sauce="<p>Enjoy</p>")).reasons == ["no_page_data"]


def test_an_item_with_a_colon_within_a_list_can_be_an_ingredient():
    read = Import(page("", carrots=items([*CARROTS, "Black pepper:", *SAUCE]), sauce=" "))
    assert read.foods == [*CARROTS, "Black pepper:", *SAUCE] and "heading_as_line" in read.reasons


@pytest.mark.parametrize("told", ["", data([*CARROTS, *SAUCE], STEPS, "Carrots")])
def test_sections_of_steps(told):
    def steps(first, second):
        return f"<p>{first}</p>{items([ROAST], 'ol')}<p>{second}</p>{items([BLEND], 'ol')}"
    read = Import(page(told=told, steps=steps("For the carrots:", "To make the green sauce:")))
    assert read.sections("steps") == [("For the carrots:", ROAST), ("To make the green sauce:", BLEND)]
    # Without "for" or "to" only a name that the ingredients have too is one.
    read = Import(page("<p>Green sauce:</p>", told=told, steps=steps("The Carrots", "Green sauce")))
    assert read.sections("steps") == [("The Carrots", ROAST), ("Green sauce", BLEND)]
    read = Import(page("", told=told, steps=steps("For the carrots:", "Now blend:")))
    assert read.sections("steps") == [("For the carrots:", ROAST), (None, BLEND)]
    assert "Now blend:" in lines_left_out(read) and "lines_left_out" in read.reasons


def test_where_the_page_and_its_data_disagree():
    # The data knows the sections: they stay, and the page's name is not lost.
    steps = [{"@type": "HowToSection", "name": name, "itemListElement": [{"@type": "HowToStep", "text": text}]}
             for name, text in zip(("Carrots", "Salsa"), STEPS)]
    told = data([*CARROTS, *SAUCE], steps, "Carrots")
    shown = f"<p>For the carrots:</p>{items([ROAST], 'ol')}<p>For the green sauce:</p>{items([BLEND], 'ol')}"
    read = Import(page("", told=told, steps=shown))
    assert read.sections("steps") == [("Carrots", ROAST), ("Salsa", BLEND)]
    assert lines_left_out(read) == ["For the carrots:", "For the green sauce:"] and read.reasons == ["lines_left_out"]
    # Also when only the name before the first list is another one.
    read = Import(page("", told=told, steps=f"<p>For the roast:</p>{items([ROAST], 'ol')}<p>Salsa</p>{items([BLEND], 'ol')}"))
    assert "For the roast:" in lines_left_out(read)
    # One section around everything in the data says less than the page.
    one = [{"@type": "HowToSection", "name": "Method", "itemListElement": [{"@type": "HowToStep", "text": text} for text in STEPS]}]
    read = Import(page("", told=data([*CARROTS, *SAUCE], one, "Carrots"), steps=shown))
    assert read.sections("steps") == [("For the carrots:", ROAST), ("For the green sauce:", BLEND)]
    # The data has the name as an ingredient.
    read = Import(page(told=data([*CARROTS, SECOND, *SAUCE], STEPS, "Carrots")))
    assert read.sections() == in_parts(FIRST, SECOND) and read.clear


def test_a_page_under_other_headings():
    html = page(told=ALL, between="", carrots=items([*CARROTS, SECOND])).replace("Ingredients</h2>", "What goes in</h2>")
    assert Import(html).sections() == in_parts(None, SECOND)
    html = page("<p>Toast the nuts first:</p>", told=ALL).replace("Ingredients</h2>", "What goes in</h2>")
    assert "Toast the nuts first:" not in {name for name, _ in Import(html).sections()}


def test_a_caption_between_the_name_and_its_list():
    assert Import(page(f"<p>{SECOND}</p><figure><img><figcaption>Capers</figcaption></figure>")).sections() == in_parts(FIRST, SECOND)


@pytest.mark.parametrize("text", ["For the " + "a " * 8000 + ":", "Cook time:", "Servings:", "Yield:", "Step 2:", "For 4 people:", ":", ""])
def test_what_names_no_part(text):
    assert not page_lines.names_section(text)
