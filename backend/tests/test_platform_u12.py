"""U12: what the finish page and the past cooks read. Every reply is as its route describes it."""

from pydantic import TypeAdapter, ValidationError
import pytest

from tests.platform_fixtures import cook_session, dish_of, platform
from tests.test_platform_b10a import (FLOUR, Dinner, finished, ranged, saved_meal)
from tests.test_platform_b10b import adjust, undo, undone
from tests.test_platform_cook_prepared import record as record_single, review as review_single, sauced
from tests.test_platform_e04c import count, presence
from tests.test_platform_e05b import BUTTER, OIL, butter, choice, cook, line
from tests.test_platform_e07a import opened
from tests.test_platform_e09a import RECORDS, URL
from tests.test_platform_e09b import review

SINGLE = "/api/recipes/{recipe_id}/"


def model_of(app, reply):
    """The place that answered, and what it says that it replies."""
    method, path = reply.request.method, reply.request.url.path
    route = next(route for route in app.routes if method in route.methods and route.path_regex.fullmatch(path))
    return (method, route.path), route.responses.get(reply.status_code, {}).get("model")


# What each route needs, so that a new one without a sample fails.
READ = {("POST", "/api/cook-sessions/{cook_session_id}/cook-reviews"), ("POST", "/api/cook-sessions/{cook_session_id}/complete"),
        ("GET", "/api/cook-sessions/{cook_session_id}"), ("GET", RECORDS), ("GET", RECORDS + "/{record_id}"),
        ("POST", RECORDS + "/{record_id}/undo/preview"), ("POST", RECORDS + "/{record_id}/undo"),
        ("GET", SINGLE + "cook-reviews"), ("GET", SINGLE + "cook-records"),
        ("GET", "/api/cook-records/{record_id}/proposal")}


@pytest.fixture
def replies(platform):
    """A client that keeps every good reply that the two screens read."""
    client, found = platform.register(), {}

    def keep(reply):
        reply.read()
        if reply.is_success:
            place, model = model_of(platform.app, reply)
            if place in READ:
                found.setdefault(place, []).append((model, reply.json()))
    client.event_hooks["response"].append(keep)
    return client, found


def finish_everything(client):
    """A cook with every answer, taken back and done again, with what an undo keeps and refuses."""
    presence(client, OIL, "low")
    dinner = Dinner(client, line("1 tsp oil", choice("olive oil", OIL, "1", "tsp")), {"text": "a pinch of nothing"})
    first = dinner.press().json()["cook_record"]
    for query in ({}, {"recipe_id": dinner.salad["id"]}):
        assert client.get(RECORDS, params=query).json()["cook_records"]
    assert client.get(f"{RECORDS}/{first['id']}").json() == first
    left = first["leftovers"][0]["planned_meal_id"]
    assert client.patch(f"/api/planned-meals/{left}", json={"operation_id": "more", "version": 1, "portions": 4}).status_code == 200
    preview = client.post(f"{RECORDS}/{first['id']}/undo/preview", json={}).json()
    copy = undone(client, first)
    assert copy["kept"] == preview["kept"] and [each["kind"] for each in copy["kept"]] == ["planned_meal"]
    assert opened(client, copy["id"])["answers"] == copy["answers"]
    assert opened(client, dinner.session["id"])["undone"]
    assert client.get(f"{RECORDS}/{first['id']}").json()["undone"]["cook_session_id"] == copy["id"]
    again = finished(client, copy, review(client, copy, operation="again"), "again", **copy["answers"])
    adjust(client, BUTTER, "recalibrate", "7")
    assert client.post(f"{RECORDS}/{again['id']}/undo/preview", json={}).json()["problem"] == "counted"


def finish_alone(client):
    """The smallest cook, one with stock that its line cannot use, and one that nobody answered anything of."""
    count(client, FLOUR, "2", "can", basis="400 g", operation="cans")
    made = cook(client, "Bread", line("500 g flour", choice("flour", FLOUR, "500")))
    session = cook_session(client, [dish_of(made, id="dish")], "bread")
    finished(client, session, review(client, session, operation="review bread"), "bread", deduct=False)


def cook_the_old_way(client):
    _, _, dinner, _ = sauced(client, ingredients=[ranged()])
    old = record_single(client, review_single(client, dinner, "old review"), "old cook", rating=4, feedback="Less salt", retained="Two jars")
    assert client.get(f"/api/cook-records/{old['id']}/proposal").json()["reason"] == "Cook feedback: Less salt"
    review_single(client, dinner, "never finished")
    for kind in ("cook-records", "cook-reviews"):
        assert len(client.get(f"/api/recipes/{dinner['id']}/{kind}").json()[kind.replace("-", "_")]) == 1


def test_the_described_replies_are_the_real_ones(replies):
    client, found = replies
    finish_everything(client)
    finish_alone(client)
    cook_the_old_way(client)
    assert found.keys() == READ
    for kept in found.values():
        for model, reply in kept:
            assert model
            TypeAdapter(model).validate_python(reply, strict=True, extra="forbid")
            for changed in ({**reply, "more": 1}, *({**reply, name: object()} for name in reply)):
                with pytest.raises(ValidationError):
                    TypeAdapter(model).validate_python(changed, strict=True, extra="forbid")


def test_old_records_say_when_and_who(platform):
    client = platform.register("alice")
    made = cook(client, "Toast", butter("50"))
    count(client, BUTTER, "100")
    record = record_single(client, review_single(client, made), rating=2)
    both, = client.get(f"/api/recipes/{made['id']}/cook-records").json()["cook_records"]
    assert both == {**record, "recorded_by": "alice", "created_at": both["created_at"]}
    with platform.app.state.engine.begin() as db:
        assert both["created_at"] == db.exec_driver_sql("SELECT created_at FROM cook_records").scalar()


def test_only_the_household_reads_its_past_cooks(platform):
    client, stranger = platform.register("alice"), platform.register("bob")
    made = cook(client, "Secret toast", butter("50"))
    of_meal = saved_meal(client, made)
    session = cook_session(client, [dish_of(made, id="dish")])
    record = finished(client, session, review(client, session))
    routes = [("GET", f"{URL}/{session['id']}"), ("GET", f"{RECORDS}?recipe_id={made['id']}"), ("GET", f"{RECORDS}?meal_id={of_meal['id']}"),
              ("GET", f"{RECORDS}/{record['id']}"), ("GET", f"/api/recipes/{made['id']}/cook-records"),
              ("GET", f"/api/recipes/{made['id']}/cook-reviews"), ("POST", f"{RECORDS}/{record['id']}/undo/preview")]
    for method, path in routes:
        body = {"json": {}} if method == "POST" else {}
        assert client.request(method, path, **body).status_code == 200
        refused = stranger.request(method, path, **body)
        assert refused.status_code == 404 and "Secret" not in refused.text
        assert platform.client().request(method, path, **body).status_code == 401
    assert stranger.get(RECORDS).json() == {"cook_records": []}
    assert undo(stranger, record).status_code == 404
