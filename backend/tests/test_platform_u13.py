"""U13: what the Meals screen reads, and that adding a whole week to the list keeps nobody waiting."""
import random
from threading import Event, Thread
import time

from pydantic import TypeAdapter, ValidationError
import pytest

from tests.platform_fixtures import dish_of, meal, platform
from tests.test_platform_b09 import fill
from tests.test_platform_e04c import count, prepared_food
from tests.test_platform_e05a import archive, edit, put
from tests.test_platform_e05b import choice, cook, line
from tests.test_platform_e07a import pasta
from tests.test_platform_h06 import DAY, NEXT_DAY, change, cooking, drop, leftovers, link, listed, make, plan, shown

DINNER = "/api/preferences/household"
LONGEST_WAIT = 2


def described(app, reply):
    """What the route that answered says that it replies."""
    path, method = reply.request.url.path, reply.request.method
    route = next(route for route in app.routes if method in route.methods and route.path_regex.fullmatch(path))
    return (method, route.path), TypeAdapter(route.responses[reply.status_code]["model"])


@pytest.fixture
def replies(platform):
    """A client that keeps every good reply about plans, saved meals and the dinner time, by what it asked."""
    client, found = platform.register(), {}

    def keep(reply):
        reply.read()
        path = reply.request.url.path
        if reply.is_success and path.startswith(("/api/planned-meals", "/api/meals", DINNER)) and path != "/api/meals/groceries":
            asked, model = described(platform.app, reply)
            found.setdefault(asked, []).append((model, reply.json()))
    client.event_hooks["response"].append(keep)
    return client, found


def plan_everything(client):
    """A plan and a saved meal in each state that the screen can meet."""
    red, plate = pasta(client)
    soup, stew = make(client), make(client, "Stew")
    lines = [line("1 onion or leek", choice("onion", None, "1", "unit"), choice("leek", None, "1", "unit")),
             line("salt", choice("salt", None, "1", "g"), optional=True)]
    salad = cook(client, "Salad", *lines)
    asked = salad["document"]["ingredients"][0]["interpretation"]["requirements"][0]
    component = {"path": [plate["document"]["components"][0]["id"]], "revision_id": red["revision_id"],
                 "output_id": red["document"]["outputs"][0]["id"]}
    both = meal(client, [
        dish_of(plate, component_choices=[{**component, "sourcing": "make_all", "extra_amount": "50"}]),
        dish_of(salad, "1/2", selections={asked["id"]: {"choice_id": asked["choices"][1]["id"], "explicit": True}}), (stew, "1")])
    client.get("/api/meals")
    assert put(client, both, "rename", name="Sunday").status_code == 200
    edit(client, salad, title="Green salad", ingredients=lines[1:])
    archive(client, stew)
    shown_now = client.get(f"/api/meals/{both['id']}").json()
    assert {flag for dish in shown_now["dishes"] for flag in dish["flags"]} == {"changed", "archived"}
    fresh = {"multiplier": "1", "dishes": [dish_of(plate), dish_of(soup, revision_id="gone")]}
    assert client.post("/api/meals/review", json=fresh).json()["dishes"][1]["flags"] == ["missing"]
    assert client.post("/api/meals/preview", json={"multiplier": "1", "dishes": [dish_of(plate, id="temp:a")]}).json()["plan"]

    first = plan(client, "soup", recipe_id=soup["id"], scale="3/2")
    left = leftovers(client, recipe_id=soup["id"], leftover_of_id=first["id"])
    planned = plan(client, "meal", meal_id=both["id"], slot="lunch")
    moved = change(client, planned, slot="snack").json()
    session = cooking(client, soup)
    started = link(client, first, session=session["id"]).json()
    assert started["status"] == "cooking" and shown(client, left)["kind"] == "leftovers"
    assert link(client, started, "clear").json()["status"] == "planned"
    listed(client, DAY, NEXT_DAY)
    assert drop(client, moved).status_code == 200
    assert client.request("DELETE", f"/api/meals/{both['id']}", json={"operation_id": "gone", "version": 2}).status_code == 200
    client.get(DINNER)
    assert client.put(DINNER, json={"operation_id": "dinner", "version": 0, "dinner_at": "19:00"}).status_code == 200


def test_real_replies_fit_their_models(platform, replies):
    client, found = replies
    plan_everything(client)
    assert found.keys() == {
        (method, route.path) for route in platform.app.routes for method in getattr(route, "methods", None) or ()
        if route.path.startswith(("/api/planned-meals", "/api/meals", DINNER)) and route.path != "/api/meals/groceries"}
    for asked, kept in found.items():
        for model, reply in kept:
            model.validate_python(reply, strict=True, extra="forbid")
            for changed in ({**reply, "more": 1}, *({**reply, name: object()} for name in reply)):
                with pytest.raises(ValidationError):
                    model.validate_python(changed, strict=True, extra="forbid")


def big_kitchen(platform, client):
    """21 recipes of 12 lines, each “100 g A or B” over 40 foods in stock, in a household with 300 recipes."""
    fill(platform, 0, 279)
    foods = [prepared_food(client, f"Food {number}") for number in range(40)]
    for food in foods:
        count(client, food, "600")

    def either(first, second):
        return line(f"100 g food {first} or food {second}",
                    *(choice(f"food {number}", foods[number], "100") for number in (first, second)))

    chosen = random.Random(13)
    return [cook(client, f"Dish {number}", *(either(*chosen.sample(range(40), 2)) for _ in range(12)))
            for number in range(21)]


@pytest.mark.alone
def test_adding_a_week_keeps_no_save_waiting(platform):
    """A write holds the only turn to write, so another cook's save waits for all of it."""
    alice, sam = platform.register(), platform.login()
    week = big_kitchen(platform, alice)
    begun, answers = Event(), []

    def add():
        begun.set()
        answers.append(alice.post("/api/shopping-list/recipes", json={
            "operation_id": "week", "recipes": [{"recipe_id": each["id"], "scale": "1"} for each in week]}))

    adding = Thread(target=add)
    adding.start()
    begun.wait()
    time.sleep(0.1)
    assert adding.is_alive(), "The add was over before the other save"
    before = time.perf_counter()
    saved = sam.post("/api/recipes", json={"operation_id": "other", "document": {"title": "Toast"}})
    waited = time.perf_counter() - before
    adding.join()
    assert (saved.status_code, answers[0].status_code) == (201, 200), answers[0].text[:300]
    assert waited < LONGEST_WAIT
