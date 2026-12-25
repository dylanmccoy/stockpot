"""U19: small faults that a cook can see. What an amount of 0 means, and what a step says beside an amount."""
import pytest

from tests.platform_fixtures import platform
from tests.test_platform_e03a1 import butter_document, butter_split, decide, save, start

BUTTER_AND_SALT = ("100 g butter", "salt")


# A step that says "some"


def accepted(platform, step, ingredients=BUTTER_AND_SALT):
    """What Accept answers to a diagram that takes 60 g of the butter in this step and the rest in the next."""
    cook = platform.register()
    made = save(cook, {}, {**butter_document([step, "Stir in the rest."]), "ingredients": [{"text": line} for line in ingredients]})
    reply = decide(cook, {}, start(cook, {}, made, butter_split(made)).json())
    assert reply.status_code == 200 or "Step 1: 60" in reply.text, reply.text
    return reply.status_code == 200


SAYS_60_G = [
    "Melt 60 g butter with some salt.",
    "Melt 60 g butter and some salt.",
    "Melt 60 g butter with some salt over low heat.",
    "Melt 60 g butter in a pan with some salt.",
]
IN_DOUBT = [
    # Some of the butter
    "Melt some of the 100 g butter.",
    "Melt some of the 100 g butter with some salt.",
    "Melt some of the 60 g butter with salt.",
    "Melt some 60 g butter with salt.",
    "Melt 60 g butter, or some of it, with salt.",
    # More butter
    "Melt 60 g butter with some butter.",
    "Melt 60 g butter with some more.",
    "Melt 60 g butter with some salt and some more butter.",
    "Melt 60 g butter with some salt, then add some more.",
    "Melt 60 g butter with some salt and the rest.",
    "Melt 60 g butter with some salt, plus extra for greasing.",
    # Another food, or none on a line
    "Melt 60 g butter with some salt butter.",
    "Melt 60 g butter with some garlic.",
    # Doubt elsewhere
    "Melt about 60 g butter with some salt.",
    "Melt 60 g butter with some salt in each pan.",
    "Melt 60 g butter with some salt twice.",
    "Melt 60 g butter with some salt or oil.",
    "Melt 60 g butter and some.",
    # Not in the list of the ticket
    "Melt 60 g butter with some salt, leaving some.",
    "Melt 60 g butter in batches with some salt.",
    "Melt 60 g butter in the pans with some salt.",
    "Melt 60 g butter with some salt until the rest is needed.",
    "Melt 60 g butter with some salt in a pan with the remaining butter.",
    "Melt 60 g butter with some salt. Do the same again.",
]


@pytest.mark.parametrize("step", SAYS_60_G)
def test_some_of_another_food_is_no_doubt(platform, step):
    assert accepted(platform, step)


@pytest.mark.parametrize("step", IN_DOUBT)
def test_some_stays_in_doubt(platform, step):
    assert not accepted(platform, step)


def test_some_of_a_food_that_shares_a_word_stays_in_doubt(platform):
    assert not accepted(platform, "Melt 60 g butter with some peanut butter.", ["100 g butter", "50 g peanut butter"])
