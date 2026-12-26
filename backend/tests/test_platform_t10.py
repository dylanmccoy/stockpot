"""One place reads the ingredients, needs and choices of a recipe (T10)."""
import pytest

from platform_app.ingredient_models import choices_in, every_requirement, needs_in, needs_no_review, requirements
from platform_app.measurements import Presentation, present


def reading(*needs, **more):
    """A reading with these needs, each a list of foods to choose from."""
    return {"requirements": [{"id": f"need {foods[0]}", "choices": [{"id": food, "food": food, "amount": {"kind": "to_taste"}}
                                                                    for food in foods]} for foods in needs], **more}


def line(identity, interpretation=None, **more):
    return {"id": identity, "text": identity, "interpretation": interpretation, **more}


def foods(read, document):
    return [(each["id"], [choice["food"] for choice in need["choices"]]) for each, need in read(document)]


def test_two_readings_of_one_recipe():
    document = {"ingredients": [
        line("salt or soy sauce, and rice", reading(["salt", "soy sauce"], ["rice"], source_text="salt or soy sauce, and rice")),
        line("asks", reading(["flour"], needs_review=True)),
        line("open", reading(["oil"]), unresolved=True),
        line("new words", reading(["butter"], source_text="old words")),
        line("no words kept", reading(["milk"])),
    ]}
    sure = [("salt or soy sauce, and rice", ["salt", "soy sauce"]), ("salt or soy sauce, and rice", ["rice"])]
    assert foods(requirements, document) == [*sure, ("no words kept", ["milk"])]
    assert foods(every_requirement, document) == [
        *sure, ("asks", ["flour"]), ("open", ["oil"]), ("new words", ["butter"]), ("no words kept", ["milk"])]
    assert [needs_no_review(each) for each in document["ingredients"]] == [True, False, False, False, True]


@pytest.mark.parametrize("document", [
    {}, {"ingredients": None}, {"ingredients": []},
    {"ingredients": [{"id": "a", "text": "For the sauce"}]},
    {"ingredients": [line("a")]},
    {"ingredients": [line("a", {})]},
    {"ingredients": [line("a", {"requirements": None})]},
    {"ingredients": [line("a", {"requirements": []})]},
])
def test_the_readers_give_nothing_for_missing_parts(document):
    assert [*requirements(document)] == [*every_requirement(document)] == []
    for each in document.get("ingredients") or []:
        assert needs_no_review(each)
        assert needs_in(each.get("interpretation")) == [] and choices_in(each.get("interpretation")) == {}


def test_choices_have_their_place_in_the_order_of_the_line():
    found = choices_in(reading(["salt", "soy sauce"], ["rice"]))
    assert [(place, choice["food"]) for place, choice in found.items()] == [((0, 0), "salt"), ((0, 1), "soy sauce"), ((1, 0), "rice")]


def test_the_readers_give_the_document_itself():
    document = {"ingredients": [line("a", reading(["salt"], ["rice"])), line("b", reading(["oil"], needs_review=True))]}
    saved = [each["interpretation"] for each in document["ingredients"]]
    for _, need in requirements(document):
        need["choices"][0]["food_id"] = "sure"
    assert [choice.get("food_id") for each in saved for choice in choices_in(each).values()] == ["sure", "sure", None]
    for each, need in every_requirement(document):
        need["choices"][0]["food_id"] = each["id"]
    needs_in(saved[0]).pop()
    choices_in(saved[1])[0, 0]["food"] = "butter"
    assert document == {"ingredients": [
        line("a", {"requirements": [{"id": "need salt", "choices": [{"id": "salt", "food": "salt", "amount": {"kind": "to_taste"}, "food_id": "a"}]}]}),
        line("b", {"requirements": [{"id": "need oil", "choices": [{"id": "oil", "food": "butter", "amount": {"kind": "to_taste"}, "food_id": "b"}]}],
                   "needs_review": True})]}


def test_a_line_without_needs_keeps_its_empty_list():
    document = {"ingredients": [{"id": "a", "text": "For the sauce"}, line("b"), line("c", {"requirements": []}),
                                line("d", {"requirements": [], "needs_review": True}), line("e", {"requirements": []}, unresolved=True)]}
    assert present(document, Presentation())["lines"] == {"a": [], "b": [], "c": []}
