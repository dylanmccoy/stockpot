"""B10B: one undo returns stock, plans and the list to before Done, and the cook can be finished again."""
from tests.platform_fixtures import cook_session, dish_of, platform
from tests.test_platform_b10a import (DAY, Dinner, finish, finished, history, on_list, ranged, rest, said, saved_meal, spoken, summary)
from tests.test_platform_e04c import count, presence, quantity_mode, recount, track
from tests.test_platform_e05a import everything, rows
from tests.test_platform_e05b import BUTTER, OIL, butter, choice, cook, line
from tests.test_platform_e07a import member, opened
from tests.test_platform_e09a import RECORDS, URL, balance, refused, toast
from tests.test_platform_e09b import Kitchen, review
from tests.test_platform_h07 import listed as shopping
from tests.test_platform_h06 import listed as planned


def undo(client, record, key="undo"):
    return client.post(f"{RECORDS}/{record['id']}/undo", json={"operation_id": key})


def undone(client, record, key="undo"):
    response = undo(client, record, key)
    assert response.status_code == 200, response.text
    return response.json()


def stock_changes(platform):
    return rows(platform, "SELECT id, action, first_id, reverses_id FROM stock_changes ORDER BY sequence")


# Stock comes back


def test_what_was_taken_and_ran_out_comes_back(platform):
    client = platform.register()
    session, _ = toast(client, amount="60", stocked="100")
    record = finished(client, session, review(client, session), ran_out=[BUTTER])
    assert balance(client) == [("0", False)]
    _, took, emptied = stock_changes(platform)
    copy = undone(client, record)
    assert balance(client) == [("100", False)]
    back = stock_changes(platform)[3:]
    assert {(action, first, reverses) for _, action, first, reverses in back} == {
        ("reverse", None, took[0]), ("reverse", None, emptied[0])}
    assert (copy["state"], copy["version"], copy["undone_record_id"]) == ("active", 1, record["id"])
    assert copy["id"] != session["id"] and opened(client, copy["id"])["state"] == "active"
