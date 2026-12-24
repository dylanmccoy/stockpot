"""B11B: what to buy soon and why, what the household usually buys, and foods that typed items name."""
from datetime import datetime
from itertools import count as numbers

import pytest

from platform_app import stock
from tests.platform_fixtures import platform
from tests.test_platform_b09 import EGG, eggs
from tests.test_platform_e04c import count
from tests.test_platform_e05b import BUTTER, OIL, butter, choice, cook, either, line
from tests.test_platform_h06 import plan as plan_meal

URL = "/api/shopping-offers"
THURSDAY, FRIDAY, SATURDAY = "2026-12-24", "2026-12-25", "2026-12-26"
RICE = "food:jasmine-rice"
keys = numbers()


def read(client, today=THURSDAY, zone="UTC"):
    response = client.get(URL, params={"today": today, "time_zone": zone})
    assert response.status_code == 200, response.text
    return response.json()


def planned(client, made, day=FRIDAY, slot="dinner", **body):
    """Plan a recipe or a saved meal."""
    subject = {"recipe_id": made["id"]} if "revision_id" in made else {"meal_id": made["id"]}
    return plan_meal(client, f"plan {next(keys)}", **subject, planned_on=day, slot=slot, **body)


def soon(client, **when):
    """Each food to buy soon, with its status and the day it runs out."""
    return [(each["food"]["name"], each["status"], each["runs_out_on"]) for each in read(client, **when)["buy_soon"]]


# What the week needs


def test_two_dinners_share_the_stock_once(platform):
    alice = platform.register()
    count(alice, EGG, "4", "unit")
    rice, toast = cook(alice, "Egg fried rice", eggs("3 eggs", "3")), cook(alice, "Egg toast", eggs("3 eggs", "3"))
    first, second = planned(alice, toast, slot="lunch"), planned(alice, rice)
    [entry] = read(alice)["buy_soon"]
    assert (entry["food"]["name"], entry["status"], entry["runs_out_on"]) == ("Egg", "short", FRIDAY)
    assert entry["reason"] == "Not enough for Egg fried rice on Friday"
    assert [(each["amount"], each["unit"]) for each in entry["left"]] == [("4", "unit")]
    assert entry["needed"] == [{"amount": "6", "unit": "unit", "estimated": False}]
    assert [each["id"] for each in entry["planned_meals"]] == [first["id"], second["id"]]
