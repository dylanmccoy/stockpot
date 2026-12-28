"""U15: what the Stock page reads, how full a food is after several splits, and undoing a change made by hand."""
import pytest
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st
from pydantic import TypeAdapter

from tests.platform_fixtures import fail_after_write, platform
from tests.test_platform_b08 import Kitchen
from tests.test_platform_b10b import adjust, butter_gone, pressed, undo, undone
from tests.test_platform_e04c import count, presence, recount, track
from tests.test_platform_e05a import everything
from tests.test_platform_e05b import BUTTER
from tests.test_platform_e09a import refused

NAMES = ("Garden scallions", "Market scallions", "Spring onions")


@pytest.fixture
def kitchen(platform):
    return Kitchen(platform)


def shared(kitchen, merge, *shares):
    kitchen.split(merge, kitchen.shares(merge, *shares))


# How full a food is after several merges and splits


def test_a_split_after_another_split_keeps_the_levels(kitchen):
    """More was used than B and C ever held, so A does not get back what it brought untouched."""
    a, b, c = kitchen.named(*NAMES)
    for food, amount in ((a, "1000"), (b, "100"), (c, "100")):
        kitchen.count(food, amount)
    first, second = kitchen.merge(a, b), kitchen.merge(c, b)
    kitchen.do(b, "remove", amount="600")
    shared(kitchen, second, "50", "550")
    assert kitchen.level(c) == 0.5
    kitchen.do(b, "add", amount="1000")
    shared(kitchen, first, "1000", "550")
    assert [kitchen.level(food) for food in (a, b, c)] == [1, 1, 0.5]


def test_a_split_of_foods_that_were_merged_again_keeps_the_levels(kitchen):
    a, b, c = kitchen.named(*NAMES)
    for food, amount in ((a, "1000"), (b, "500"), (c, "500")):
        kitchen.count(food, amount)
    first, second = kitchen.merge(a, b), kitchen.merge(b, c)
    kitchen.do(c, "remove", amount="100")
    shared(kitchen, second, "1450", "450")
    shared(kitchen, first, "1000", "450")
    assert [kitchen.level(food) for food in (a, b, c)] == [1, 0.9, 0.9]


def parted(kitchen, foods, day, together):
    """The amounts and levels of A, B and C after one day, on which A was merged into B or never met it."""
    a, b, c = foods
    counts, happened, (kept_b, kept_c) = day
    for food, amount in zip(foods, counts):
        kitchen.count(food, str(amount))
    first = kitchen.merge(a, b) if together else None
    guest = counts[0] if together else 0
    second = kitchen.merge(b, c)
    for amount in happened:
        kitchen.do(c, "add" if amount > 0 else "remove", amount=str(abs(amount)))
    shared(kitchen, second, str(kept_b + guest), str(kept_c))
    if first:
        shared(kitchen, first, str(guest), str(kept_b))
    return [(kitchen.on_hand(food), kitchen.level(food)) for food in foods]


@st.composite
def days(draw):
    """What B and C had, bought and used while they were one, without ever running short, and how they were split."""
    amounts = st.integers(1, 1000)
    counts, happened = [draw(amounts) for _ in NAMES], []
    left = counts[1] + counts[2]
    for _ in range(draw(st.integers(1, 3))):  # Without a change the split asks nothing.
        happened.append(change := draw(st.integers(1 - left, 1000).filter(bool)) if left > 1 else draw(amounts))
        left += change
    kept = draw(st.integers(1, left - 1)) if left > 1 else 1
    return counts, happened, (kept, left - kept)


@pytest.mark.long
@settings(max_examples=10, suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(day=days())
def test_a_food_that_got_back_what_it_brought_leaves_no_trace(kitchen, day):
    def foods():
        kitchen.met = getattr(kitchen, "met", 0) + 1
        return kitchen.named(*(f"{name} {kitchen.met}" for name in NAMES))

    assert parted(kitchen, foods(), day, together=True) == parted(kitchen, foods(), day, together=False)


# Undoing a change made by hand


def inventory(client, food):
    [found] = [each["balances"] for each in client.get("/api/stock?view=all").json()["foods"] if each["id"] == food]
    return found


def held(client):
    return inventory(client, BUTTER)[0]


def undo_by_hand(client, change, key="by hand"):
    now = held(client)
    return client.post("/api/stock/change", json={"operation_id": key, "food_id": BUTTER, "action": "reverse", "reverse_id": change["id"],
                                                  "version": now["version"], "unit": now["unit"]})


def take_a_cook_back(client, **answers):
    undone(client, butter_gone(client, "30", **answers))


def newest_change(client):
    return client.get(f"/api/stock/history/{BUTTER}").json()["changes"][0]


def half_a_package(client):
    size = client.post("/api/groceries/purchase-defaults", json={
        "operation_id": "size", "food_id": BUTTER, "unit": "g", "state": "", "basis": "", "size": "250", "version": 0})
    assert size.is_success, size.text
    response = client.post("/api/stock/recalibrate-package", json={"operation_id": "half", "food_id": BUTTER, "unit": "g",
                           "fraction": "1/2", "version": held(client)["version"]})
    assert response.is_success, response.text
    return response.json()


def setting(client, food, mode):
    """Change how a food is tracked, as often as a test wants."""
    asked = {"scope": "food", "target": food, "mode": mode}
    shown = client.post("/api/stock/settings/preview", json=asked).json()
    assert client.post("/api/stock/settings", json={
        **asked, "operation_id": shown["preview_digest"], "preview_digest": shown["preview_digest"]}).is_success


def undo_a_count(client):
    assert undo_by_hand(client, adjust(client, BUTTER, "recalibrate", "40", key="count"), "undo the count").status_code == 200


@pytest.mark.parametrize("since", [take_a_cook_back, lambda client: take_a_cook_back(client, ran_out=[BUTTER]), undo_a_count],
                         ids=["a cook", "a cook that ran out", "a count"])
def test_a_change_that_was_undone_stops_no_undo(platform, since):
    client = platform.register()
    count(client, BUTTER, "100")
    added = adjust(client, BUTTER, "add", "50")
    since(client)
    assert held(client)["value"] == "150"
    response = undo_by_hand(client, added)
    assert response.status_code == 200, response.text
    assert (held(client)["value"], held(client)["level"]) == ("100", 1)
    before = everything(platform)
    refused(undo_by_hand(client, added, "twice"), 409, "blocked")
    assert everything(platform) == before


def test_undoing_an_earlier_change_stops_no_undo(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    earlier, later = (adjust(client, BUTTER, "add", amount, key=amount) for amount in ("20", "50"))
    assert undo_by_hand(client, earlier, "earlier").status_code == 200
    assert undo_by_hand(client, later, "later").status_code == 200
    assert held(client)["value"] == "100"


def test_an_undone_cook_stops_no_undo_of_a_level(platform):
    client = platform.register()
    presence(client, BUTTER, "half")
    full = adjust(client, BUTTER, "recalibrate", key="full", unit="presence", presence="full")
    take_a_cook_back(client, ran_out=[BUTTER])
    assert held(client)["value"] == "full"
    assert undo_by_hand(client, full).status_code == 200
    assert held(client)["value"] == "half"


def waits_for_a_count(client):
    [balance] = [each for each in inventory(client, BUTTER) if each["unit"] == held(client)["unit"]]
    return balance["value"], balance["stale"], balance["level"]


@pytest.mark.parametrize("checked", [
    lambda client: adjust(client, BUTTER, "recalibrate", "200", key="check"),
    lambda client: adjust(client, BUTTER, "recalibrate", "0", key="check"), half_a_package,
    lambda client: butter_gone(client, "10", ran_out=[BUTTER]) and newest_change(client)],
    ids=["an amount", "nothing left", "a part of a package", "a cook that ran out"])
def test_undoing_a_count_of_old_stock_asks_for_a_count_again(platform, checked):
    client = platform.register()
    count(client, BUTTER, "500")
    recount(client, BUTTER)
    assert waits_for_a_count(client) == ("500", 1, None)
    undo = undo_by_hand(client, checked(client))
    assert undo.status_code == 200, undo.text
    assert undo.json()["needs_count"] is True
    assert waits_for_a_count(client) == ("500", 1, None)
    # And once more, since the first undo left it waiting.
    again = undo_by_hand(client, adjust(client, BUTTER, "recalibrate", "80", key="later"), "again")
    assert again.json()["needs_count"] is True
    assert waits_for_a_count(client) == ("500", 1, None)


def test_what_an_undo_has_to_know_is_written_once_and_with_the_count(platform):
    client = platform.register()
    count(client, BUTTER, "500")
    recount(client, BUTTER)
    body = {"operation_id": "count", "food_id": BUTTER, "action": "recalibrate", "version": held(client)["version"], "amount": "40", "unit": "g"}
    before = everything(platform)
    with fail_after_write(platform.app.state.engine), pytest.raises(Exception, match="fixture failure"):
        client.post("/api/stock/change", json=body)
    assert everything(platform) == before
    first, second = (client.post("/api/stock/change", json=body) for _ in range(2))
    assert first.json() == second.json()
    assert len([row for row in everything(platform)["observations"] if '"stock.first_count"' in row]) == 1


def test_undoing_a_level_of_old_stock_asks_for_a_count_again(platform):
    client = platform.register()
    presence(client, BUTTER, "full")
    for mode in ("untracked", "presence"):
        setting(client, BUTTER, mode)
    low = adjust(client, BUTTER, "recalibrate", key="low", unit="presence", presence="low")
    assert undo_by_hand(client, low).json()["needs_count"] is True
    assert waits_for_a_count(client) == ("full", 1, None)


def test_undoing_a_count_of_counted_stock_asks_for_nothing(platform):
    client = platform.register()
    count(client, BUTTER, "500")
    recount(client, BUTTER)
    adjust(client, BUTTER, "recalibrate", "200", key="first")
    undo = undo_by_hand(client, adjust(client, BUTTER, "recalibrate", "100", key="second"))
    assert "needs_count" not in undo.json()
    assert waits_for_a_count(client)[:2] == ("200", 0)


def test_what_was_added_since_waits_for_a_count_too(platform):
    client = platform.register()
    count(client, BUTTER, "500")
    recount(client, BUTTER)
    checked = adjust(client, BUTTER, "recalibrate", "200", key="check")
    adjust(client, BUTTER, "add", "50", key="bought")
    assert undo_by_hand(client, checked).status_code == 200
    assert waits_for_a_count(client)[:2] == ("550", 1)


def of_butter(client):
    """What each balance reads: its state, value and whether it needs a count."""
    return [(each["state"], each["value"], each["stale"]) for each in inventory(client, BUTTER)]


def counted(client, amount, key, **place):
    return adjust(client, BUTTER, "recalibrate", amount, key=key, **place)


def test_nothing_is_out_that_nobody_counted_the_present_way(platform):
    """A balance of 0 that an undo leaves is a sum. The level that was set before is no count of an amount."""
    client = platform.register()
    presence(client, BUTTER, "half")
    track(client, BUTTER, "quantity")
    response = undo_by_hand(client, counted(client, "500", "count"))
    assert response.json()["needs_count"] is True
    assert of_butter(client) == [("", "0", 1)]
    assert inventory(client, BUTTER)[0]["level"] is None
    assert recorded(client, BUTTER) == (True, "quantity", ["unknown"])
    # It is no older amount to check first, so what is bought can be added.
    assert adjust(client, BUTTER, "add", "50", key="bought")["value"] == "50"
    assert of_butter(client) == [("", "50", 0)]


@pytest.mark.parametrize("dry", ["500", "0"])
def test_an_undone_count_says_nothing_of_a_food_that_was_counted(platform, dry):
    client = platform.register()
    count(client, BUTTER, dry, state="dry")
    response = client.post("/api/stock/change", json={"operation_id": "cooked", "food_id": BUTTER, "action": "recalibrate",
                           "version": 0, "amount": "200", "unit": "g", "state": "cooked"}).json()
    undone_count = client.post("/api/stock/change", json={"operation_id": "undo", "food_id": BUTTER, "action": "reverse",
                               "reverse_id": response["id"], "version": 1, "unit": "g", "state": "cooked"})
    assert "needs_count" not in undone_count.json()
    assert sorted(of_butter(client)) == [("cooked", "0", 0), ("dry", dry, 0)]


def counted_again(client):
    undo_a_count(client)
    adjust(client, BUTTER, "recalibrate", "60", key="stands")


@pytest.mark.parametrize("since", [
    lambda client: adjust(client, BUTTER, "recalibrate", "40", key="count"), counted_again,
    lambda client: recount(client, BUTTER), lambda client: adjust(client, BUTTER, "remove", "130", key="use")],
    ids=["a count", "a count beside an undone one", "another way of tracking", "too much used"])
def test_what_still_stands_stops_the_undo(platform, since):
    client = platform.register()
    count(client, BUTTER, "100")
    added = adjust(client, BUTTER, "add", "50")
    since(client)
    before = everything(platform)
    refused(undo_by_hand(client, added), 409, "blocked")
    assert everything(platform) == before


@pytest.mark.parametrize("since", [
    lambda k, a, b: k.merge(b, a), lambda k, a, b: k.part(k.merge(b, a)), lambda k, a, b: split_with_more(k, k.merge(b, a), a)],
    ids=["a merge", "a merge that was undone", "a split"])
def test_a_merge_that_moved_stock_stops_the_undo(kitchen, since):
    a, b = kitchen.named(*NAMES[:2])
    kitchen.count(a, "100")
    kitchen.count(b, "10")
    added = kitchen.do(a, "add", amount="50")
    since(kitchen, a, b)
    version = kitchen.held(a)["version"]
    assert kitchen.refused_change(409, a, "reverse", reverse_id=added["id"], version=version, unit="g")["code"] == "blocked"


def split_with_more(kitchen, merge, food):
    kitchen.do(food, "add", amount="5")
    shared(kitchen, merge, "15", "150")


@pytest.mark.parametrize("since", [("add", {}), ("remove", {}), ("recalibrate", {"presence": "full"})], ids=["add", "remove", "check"])
def test_a_later_change_of_a_level_stops_the_undo(platform, since):
    client = platform.register()
    presence(client, BUTTER, "low")
    half = adjust(client, BUTTER, "recalibrate", key="half", unit="presence", presence="half")
    action, fields = since
    adjust(client, BUTTER, action, key="later", unit="presence", **fields)
    before = everything(platform)
    refused(undo_by_hand(client, half), 409, "blocked")
    assert everything(platform) == before


def test_a_cook_and_a_purchase_are_taken_back_as_before(kitchen):
    """A change by hand forgets what was undone since. Taking back a cook does not (B10B-A29)."""
    [food] = kitchen.named(NAMES[0])
    kitchen.count(food, "100")
    first, second = (pressed(kitchen, (food, "20"), key=key) for key in ("one", "two"))
    undone(kitchen.client, second, "undo two")
    before = kitchen.dump()
    detail = refused(undo(kitchen.client, first, "undo one"), 409, "undo_refused")
    assert detail["problem"] == "reversed" and kitchen.dump() == before


# What the page reads


def recorded(client, food):
    [found] = [each for each in client.get("/api/stock?view=all").json()["foods"] if each["id"] == food]
    return found["recorded"], found["mode"], found["states"]


def test_a_food_is_recorded_while_a_change_of_its_stock_counts(platform):
    client = platform.register()
    assert recorded(client, BUTTER) == (False, "quantity", ["unknown"])
    added = adjust(client, BUTTER, "add", "3")
    assert recorded(client, BUTTER)[0]
    undo_by_hand(client, added)
    assert recorded(client, BUTTER) == (False, "quantity", ["unknown"])
    recount(client, BUTTER)
    assert not recorded(client, BUTTER)[0]
    adjust(client, BUTTER, "recalibrate", "0", key="nothing left")
    assert recorded(client, BUTTER) == (True, "quantity", ["out"])
    for mode, states in (("presence", ["unknown"]), ("untracked", [])):
        track(client, BUTTER, mode)
        assert recorded(client, BUTTER) == (True, mode, states)
    assert not recorded(platform.register("bob"), BUTTER)[0]


def test_a_merge_and_its_undo_say_which_food_is_recorded(kitchen):
    a, b = kitchen.named(*NAMES[:2])
    kitchen.count(a, "100")
    merged = kitchen.merge(a, b)
    assert recorded(kitchen.client, b)[0]
    kitchen.part(merged)
    assert [recorded(kitchen.client, food)[0] for food in (a, b)] == [True, False]


def test_real_replies_fit_their_models(platform):
    client = platform.register()
    replies = {}

    def sent(path, response):
        assert response.is_success, response.text
        replies.setdefault((response.request.method, path), []).append((response.status_code, response.json()))
        return response.json()

    def changed(key, **fields):
        now = [each for each in inventory(client, BUTTER) if each["unit"] == ("presence" if "presence" in fields else "g")]
        return sent("/api/stock/change", client.post("/api/stock/change", json={
            "operation_id": key, "food_id": BUTTER, "version": now[0]["version"] if now else 0, **fields}))

    changed("count", action="recalibrate", amount="1/3", estimated=True)
    added = changed("add", action="add", amount="50", reason="Bought")
    changed("undo", action="reverse", reverse_id=added["id"])
    size = client.post("/api/groceries/purchase-defaults", json={
        "operation_id": "size", "food_id": BUTTER, "unit": "g", "state": "", "basis": "", "size": "250", "version": 0})
    assert size.is_success, size.text
    sent("/api/stock/recalibrate-package", client.post("/api/stock/recalibrate-package", json={
        "operation_id": "half", "food_id": BUTTER, "unit": "g", "fraction": "1/2", "version": inventory(client, BUTTER)[0]["version"]}))
    for scope, target, mode in (("food", BUTTER, "presence"), ("category", "category:dairy", "presence"), ("category", "category:dairy", None)):
        asked = {"scope": scope, "target": target, "mode": mode}
        shown = sent("/api/stock/settings/preview", client.post("/api/stock/settings/preview", json=asked))
        sent("/api/stock/settings", client.post("/api/stock/settings", json={
            **asked, "operation_id": f"{scope} {mode}", "preview_digest": shown["preview_digest"]}))
    changed("level", action="recalibrate", presence="half")
    changed("more", action="add", unit="presence", presence=None)
    for mode in ("untracked", "presence"):
        setting(client, BUTTER, mode)
    checked = changed("check", action="recalibrate", presence="low")
    assert changed("uncheck", action="reverse", reverse_id=checked["id"], presence=None)["needs_count"]
    sent("/api/stock", client.get("/api/stock?view=all"))
    history = sent("/api/stock/history/{food_id}", client.get(f"/api/stock/history/{BUTTER}"))["changes"]
    assert {"add", "recalibrate", "reverse", "mode"} == {entry["action"] for entry in history}
    drafted = sent("/api/catalog/foods", client.post("/api/catalog/foods", json={"operation_id": "food", "name": "Fixture spice"}))
    sent("/api/catalog/foods/{identity}/approve", client.post(f"/api/catalog/foods/{drafted['id']}/approve", json={"operation_id": "yes"}))
    sent("/api/catalog/categories", client.get("/api/catalog/categories"))
    for word in ("scallion", "Fixture spice", "butter"):
        sent("/api/catalog/search", client.get("/api/catalog/search", params={"q": word}))
    assert len(replies) == 10
    for (method, path), found in replies.items():
        [route] = [each for each in platform.app.routes if each.path == path and method in each.methods]
        for status, reply in found:
            TypeAdapter(route.responses[status]["model"]).validate_python(reply, strict=True, extra="forbid")
