"""What a cup of a common food typically weighs, and what a household measured for every recipe (B18)."""
import pytest

from tests.platform_fixtures import platform
from tests.test_platform_e04c import count
from tests.test_platform_e09a import complete, recorded, review
from tests.test_platform_h07 import done
from tests.test_platform_h08 import add
from tests.test_platform_h09 import on_hand
from tests.test_platform_stocked_food import cooked, status, weighs, written

AP, FLOUR, BUTTER, SUGAR, RICE, ONION = ("food:" + name for name in ("all-purpose-flour", "flour", "butter", "sugar", "long-grain-rice", "onion"))


@pytest.fixture
def client(platform):
    return platform.register()


def test_two_cups_of_flour_take_250_grams(client):
    count(client, AP, "2000")
    made = written(client, "2 cups all-purpose flour")
    assert status(client, made) == "ready"
    cooked(client, made)
    assert on_hand(client, AP) == {("g", "", ""): "1750"}
