"""Every refusal carries a fixed `code` and a `message`. See platform_app/refusals.py."""
import pytest
from fastapi.testclient import TestClient

from platform_app.database import write_transaction
from platform_app.refusals import STATUS_CODES
from tests.platform_fixtures import platform, recipe


def refused(response):
    detail = response.json()["detail"]
    assert detail["message"]
    return response.status_code, detail["code"]


@pytest.fixture
def alice(platform):
    return platform.register("alice")


def test_a_refusal_without_a_code_gets_one_for_its_status(platform, alice):
    assert refused(alice.get("/api/recipes/missing")) == (404, "not_found")
    assert refused(alice.get("/api/nowhere")) == (404, "not_found")
    assert refused(alice.delete("/api/recipes")) == (405, "method_not_allowed")
    assert refused(platform.client().get("/api/recipes")) == (401, "sign_in_required")
    assert all(status >= 400 and code == code.lower() for status, code in STATUS_CODES.items())


def test_a_cause_the_client_can_act_on_has_its_own_code(platform, alice):
    credentials = {"username": "alice", "password": "wrong-password"}
    assert refused(platform.client().post("/api/login", json=credentials)) == (401, "invalid_credentials")
    soup = recipe(alice, "one")
    reused = alice.post("/api/recipes", json={"operation_id": "one", "document": {"title": "Stew"}})
    assert refused(reused) == (409, "key_reused")
    url, base = f"/api/recipes/{soup['id']}", {"base_revision": soup["revision_id"]}
    draft = alice.post(url + "/engineering-conversions", json={
        "operation_id": "draft", "document": soup["document"], **base}).json()
    decision = {"version": draft["version"]}
    path = f"/api/engineering-conversions/{draft['id']}/reject"
    assert alice.post(path, json={"operation_id": "reject", **decision}).status_code == 200
    assert refused(alice.post(path, json={"operation_id": "again", **decision})) == (409, "already_closed")
    assert alice.post(url + "/archive", json={"operation_id": "archive", **base}).status_code == 200
    edit = {"operation_id": "edit", "document": {**soup["document"], "title": "Stew"}, **base}
    assert refused(alice.put(url, json=edit)) == (409, "recipe_archived")


def test_an_invalid_body_names_its_fields_and_repeats_nothing_sent(alice):
    response = alice.post("/api/recipes", json={"operation_id": "one", "document": {"title": "", "secret": "sesame"}})
    assert refused(response) == (422, "invalid_request")
    assert {entry["field"] for entry in response.json()["detail"]["fields"]} == {"document.title", "document.secret"}
    assert "sesame" not in response.text


def test_an_invalid_body_says_what_to_do_when_our_own_rule_refused_it(alice):
    body = {"operation_id": "one", "version": 0, "density": "compact", "theme": "dark", "monochrome": False}
    ours = alice.put("/api/preferences/kitchen-view", json={**body, "text_size": 110})
    assert ours.json()["detail"]["message"] == "Choose a text size of 100, 125, 150 or 200"
    other = alice.put("/api/preferences/kitchen-view", json=body)
    assert other.json()["detail"]["message"] == "Part of this request is missing or not valid."


@pytest.mark.parametrize("method", ["GET", "POST"])
def test_a_fault_is_told_in_the_same_shape_without_its_details(platform, alice, method):
    def broken():
        with write_transaction(platform.app.state.engine):
            pass  # Saved, which the reply cannot know. So it claims nothing about it.
        raise RuntimeError("sesame")

    platform.app.add_api_route("/api/broken", broken, methods=[method])
    with TestClient(platform.app, headers=alice.headers, raise_server_exceptions=False) as client:
        response = client.request(method, "/api/broken")
    assert refused(response) == (500, "server_error")
    assert "sesame" not in response.text
    assert "saved" not in response.json()["detail"]["message"]
    with pytest.raises(RuntimeError, match="sesame"):  # It still reaches the log of the server.
        alice.request(method, "/api/broken")
