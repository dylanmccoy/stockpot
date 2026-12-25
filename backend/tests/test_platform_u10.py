"""U10: what the cooking screens read. Start asks nothing about stock, and every reply is as its route describes it."""
from pydantic import TypeAdapter, ValidationError
import pytest

from tests.platform_fixtures import dish_of, meal, recipe
from tests.test_platform_b07 import URL, cooks, dinner, kitchen, move, noon, press, pressed, scope, soup, still, timed, timer
from tests.test_platform_b10a import finished
from tests.test_platform_b10b import undone
from tests.test_platform_e04b import use
from tests.test_platform_e05a import edit, rows
from tests.test_platform_e05b import BUTTER, butter
from tests.test_platform_e07a import abandon, check, opened, pasta, step
from tests.test_platform_e07b import on, write
from tests.test_platform_e08a1b import UNTIMED, cooking, put as schedule
from tests.test_platform_e08a2 import answer, baked
from tests.test_platform_e08b import amounts, task
from tests.test_platform_e09b import review
from tests.test_platform_e04c import count


def test_cook_starts_whatever_is_missing(kitchen):
    client = kitchen.register()
    red, _ = pasta(client)
    count(client, BUTTER, "10")
    made = recipe(client, "make", {
        "title": "Pasta", "components": [use(red, "200")], "steps": [{"text": "Fry it for 8 minutes."}],
        "ingredients": [butter("500"), {"text": "a handful of something"}, {"text": "2 onions"}]})
    edit(client, red, title="Red sauce again")
    before = rows(kitchen, "SELECT * FROM stock_changes")
    started = pressed(client, recipe_id=made["id"], scale="3/2", timer=timer(step(made)))
    assert (started["state"], started["reused"], len(started["timers"])) == ("active", False, 1)
    assert opened(client, started["id"])["snapshot"]["dishes"][0]["scale"] == "3/2"
    assert len(before) == 1 and rows(kitchen, "SELECT * FROM stock_changes") == before
    assert len(rows(kitchen, f"SELECT id FROM revisions WHERE recipe_id = '{made['id']}'")) == 1


def test_only_the_household_reads_its_cooks(kitchen):
    client, stranger = kitchen.register(), kitchen.register("bob")
    made = soup(client, "Secret soup")
    own = f"{URL}/{pressed(client, recipe_id=made['id'])['id']}"
    assert stranger.get(URL).json()["cook_sessions"] == [] and len(cooks(client)) == 1
    refused = stranger.get(own)
    assert refused.status_code == 404 and "Secret" not in refused.text
    assert [kitchen.client().get(path).status_code for path in (URL, own)] == [401, 401]


def described(app, reply):
    """What the route that answered says that it replies."""
    method, path = reply.request.method, reply.request.url.path
    route = next(route for route in app.routes if method in route.methods and route.path_regex.fullmatch(path))
    model = route.responses.get(reply.status_code, {}).get("model")
    return route.path.removeprefix(URL), model and TypeAdapter(model)


@pytest.fixture
def replies(kitchen):
    """A client that keeps every good reply about cook sessions, by what it asked."""
    client, found = kitchen.register(), {}

    def keep(reply):
        reply.read()
        if reply.is_success and reply.request.url.path.startswith(URL):
            place, model = described(kitchen.app, reply)
            found.setdefault((reply.request.method, place), []).append((model, reply.json()))
    client.event_hooks["response"].append(keep)
    return client, found


def cook_everything(client, noon):
    """A cook in each state that a screen can meet, read after each change."""
    red, plate = pasta(client)
    both = meal(client, [(plate, "2"), (dinner(client), "1")], multiplier="1")
    of_meal = pressed(client, "meal", meal_id=both["id"])["id"]
    cooks(client)
    assert schedule(client, of_meal, 1).status_code == 200
    assert write(client, of_meal, "pause", 2).status_code == 200
    opened(client, of_meal)
    assert write(client, of_meal, "resume", 3).status_code == 200
    made = soup(client)
    first = pressed(client, "one", recipe_id=made["id"], timer=timer(step(made, 1)))
    alone, at = first["id"], scope(client, first["id"])
    running = timed(client, alone, 1, at, step(made, 1), seconds=60)["timer_id"]
    assert on(client, alone, running, "pause", 2).status_code == 200
    cooks(client)
    assert on(client, alone, running, "resume", 3).status_code == 200
    assert on(client, alone, running, "cancel", 4).status_code == 200
    noon.advance(600)
    assert opened(client, alone)["timers"][0]["status"] == "overdue"
    assert on(client, alone, first["timer_id"], "acknowledge", 5).status_code == 200
    assert check(client, alone, 6, (at, "step", step(made, 1))).status_code == 200
    assert move(client, alone, 7, at, step(made, 0)).status_code == 200
    assert still(client, alone).status_code == 200
    # Undo leaves the undone cook and a copy of it.
    copy = undone(client, finished(client, {"id": alone}, review(client, {"id": alone}, version=9), version=9, deduct=False))["id"]
    assert opened(client, alone)["undone"]["cook_session_id"] == copy and opened(client, copy)["answers"]
    assert abandon(client, copy, 1).status_code == 200
    opened(client, copy)
    # A cook that was started from its plan says neither of the two fields of Start.
    body = {"dishes": [dish_of(made, id="a")], "multiplier": "1"}
    digest = client.post("/api/meals/preview", json=body).json()["preview_digest"]
    assert "reused" not in press(client, "plan", **body, preview_digest=digest).json()
    # Two ovens that nobody was asked about yet, two that take turns, and a dish without minutes.
    bakes, _ = cooking(client, baked(), baked("220 °C"), baked(), baked(None), UNTIMED)
    assert schedule(client, bakes, 1, "bakes", equipment_answers=[answer("mash", "sauce")], ready_by_at="2030-01-01T18:30:00Z").status_code == 200
    bake = "mash:action:bake"
    for version, (what, fields) in enumerate((("delay", amounts("5", "5/2")), ("start", {}), ("complete", {}),
                                              ("undo", {"action": "complete"})), 2):
        assert task(client, bakes, bake, what, version, **fields).status_code == 200
    opened(client, bakes)


def test_the_described_replies_are_the_real_ones(kitchen, replies, noon):
    client, found = replies
    cook_everything(client, noon)
    assert not {asked for asked, kept in found.items() if kept[0][0] is None}
    assert found.keys() == {
        (method, route.path.removeprefix(URL)) for route in kitchen.app.routes if route.path.startswith(URL)
        for method in route.methods if any("model" in said for said in route.responses.values())}
    for kept in found.values():
        for model, reply in kept:
            model.validate_python(reply, strict=True, extra="forbid")
            for changed in ({**reply, "more": 1}, *({**reply, name: object()} for name in reply)):
                with pytest.raises(ValidationError):
                    model.validate_python(changed, strict=True, extra="forbid")
