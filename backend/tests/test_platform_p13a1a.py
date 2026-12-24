"""P13A1a: what merging two foods would change, without changing anything."""
from itertools import count, product

from fastapi import HTTPException
import pytest

from platform_app import food_merge
from platform_app.database import read_transaction, write_transaction
from platform_app.food_redirects import resolve
from tests.platform_fixtures import food, measurement, platform, stock, unkeyed, unread_lines
from tests.test_platform_persistence_contract import dump

PRODUCE, HERBS, PANTRY = "category:produce", "category:herbs", "category:pantry"


class Kitchen:
    """One signed-in household with short ways to set up foods and ask for an impact."""

    def __init__(self, platform, name="alice"):
        self.client, self.engine, self.path = platform.register(name), platform.app.state.engine, platform.path
        me = self.query("SELECT id,household_id FROM users WHERE username=?", name)[0]
        self.actor, self.keys = {"id": me[0], "household_id": me[1]}, (f"{name}-{n}" for n in count())

    def query(self, sql, *values):
        with self.engine.connect() as connection:
            return connection.exec_driver_sql(sql, values).all()

    def send(self, url, body):
        response = self.client.post("/api" + url, json={"operation_id": next(self.keys), **body})
        assert response.is_success, response.text
        return response.json()

    def food(self, name, category=PRODUCE, **changes):
        return food(self.client, name, next(self.keys), category_id=category, **changes)["id"]

    def pair(self, **changes):
        return self.food("Scallions A", **changes), self.food("Scallions B", **changes)

    def stock(self, food_id, amount, unit="g", **changes):
        return stock(self.client, food_id, amount, unit, next(self.keys), **changes)

    def track(self, target, mode, scope="food"):
        body = {"operation_id": next(self.keys), "scope": scope, "target": target, "mode": mode}
        seen = self.client.post("/api/stock/settings/preview", json=unkeyed(body)).json()
        self.send("/stock/settings", {**body, "preview_digest": seen["preview_digest"]})

    def present(self, food_id, word):
        return stock(self.client, food_id, None, operation=next(self.keys), presence=word)

    def default(self, food_id, size, unit="g", **changes):
        return self.send("/groceries/purchase-defaults", {
            "food_id": food_id, "unit": unit, "state": "", "basis": "", "size": size, "version": 0, **changes})

    def count_in(self, food_id, name, unit, state="", basis="purchase"):
        self.send("/measurements/accounting", {
            "food": name, "food_id": food_id, "state": state, "basis": basis, "unit": unit})

    def relate(self, source, target, kind="satisfies", **changes):
        return self.send(f"/catalog/foods/{source}/relations", {"target_id": target, "kind": kind, "note": "ok", **changes})["id"]

    def impact(self, source, survivor, redirects=None, **decisions):
        with read_transaction(self.engine) as connection:
            return food_merge.impact(connection, self.actor, source, survivor, redirects=redirects or {},
                                     decisions=decisions)

    def refusal(self, *args, **named):
        with pytest.raises(HTTPException) as refused:
            self.impact(*args, **named)
        return refused.value


@pytest.fixture
def kitchen(platform, unread_lines):
    return Kitchen(platform)


def rows(result, kind):
    return [row for row in result["rows"] if row["kind"] == kind]


def conflicts(result, kind):
    return [conflict for conflict in result["conflicts"] if conflict["kind"] == kind]


def only(items):
    assert len(items) == 1, items
    return items[0]


def totals(result):
    return {(b["unit"], b["state"], b["basis"], b["form"]): (b["active"], b["stale"]) for b in result["buckets"]}


def used(result, kind):
    """The rows of one kind that would count for the survivor."""
    return [row["record"] for row in rows(result, kind) if row["proposed"]]


def test_compatible_balances_add_up(kitchen):
    a, b = kitchen.pair()
    kitchen.stock(a, "100")
    kitchen.stock(b, "150")
    result = kitchen.impact(a, b)
    bucket = only(result["buckets"])
    assert (bucket["active"], bucket["stale"], bucket["unit"]) == ("250", None, "g")
    assert (bucket["estimated"], bucket["needs_count"], bucket["in_use"]) == (False, False, True)
    assert {(amount["food_id"], amount["value"]) for amount in bucket["amounts"]} == {(a, "100"), (b, "150")}
    assert result["conflicts"] == [] and result["confirmable"]


def test_amounts_are_added_exactly(kitchen):
    a, b = kitchen.pair()
    kitchen.stock(a, "1/3")
    kitchen.stock(b, "0.1")
    assert only(kitchen.impact(a, b)["buckets"])["active"] == "13/30"


def test_a_bunch_stays_a_separate_balance(kitchen):
    a, b = kitchen.pair()
    kitchen.stock(a, "100")
    kitchen.stock(b, "150")
    kitchen.stock(a, "1", "bunch")
    kitchen.stock(b, "20", "ml")
    result = kitchen.impact(a, b)
    assert totals(result) == {("g", "", "", ""): ("250", None), ("bunch", "", "", ""): ("1", None),
                              ("ml", "", "", ""): ("20", None)}
    assert {row["proposed"] for row in rows(result, "balance")} == {b}


def test_forms_states_and_packages_stay_apart(kitchen):
    a, b = kitchen.pair()
    kitchen.stock(a, "1", state="chopped")
    kitchen.stock(b, "2", state="whole")
    kitchen.stock(a, "3", basis="400 g can")
    kitchen.stock(b, "4", basis="800 g can")
    kitchen.stock(b, "5")
    assert totals(kitchen.impact(a, b)) == {
        ("g", "chopped", "", ""): ("1", None), ("g", "whole", "", ""): ("2", None), ("g", "", "400 g can", ""): ("3", None),
        ("g", "", "800 g can", ""): ("4", None), ("g", "", "", ""): ("5", None)}
    fresh, dried = kitchen.food("Wild chives", form="fresh"), kitchen.food("Wild chives", form="dried")
    kitchen.stock(fresh, "10")
    kitchen.stock(dried, "20")
    assert totals(kitchen.impact(fresh, dried)) == {("g", "", "", "fresh"): ("10", None), ("g", "", "", "dried"): ("20", None)}


def test_two_named_forms_cannot_merge(kitchen):
    fresh, dried = kitchen.food("Wild chives", form="fresh"), kitchen.food("Wild chives", form="dried")
    result = kitchen.impact(fresh, dried)
    assert only(result["conflicts"]) == {"id": "form", "kind": "form", "allowed": [], "decision": None,
                                         "rows": [{"kind": "food", "id": dried}, {"kind": "food", "id": fresh}]}
    assert not result["confirmable"]
    for decision in ("keep", "redirect", "retire"):
        assert kitchen.refusal(fresh, dried, form=decision).status_code == 422


@pytest.mark.parametrize("named", ["source", "survivor"])
def test_a_blank_form_needs_a_choice(kitchen, named):
    plain, fresh = kitchen.food("Scallions A"), kitchen.food("Spring onion bulbs", form="Fresh")
    kitchen.stock(plain, "100")
    kitchen.stock(fresh, "150")
    pair = (fresh, plain) if named == "source" else (plain, fresh)
    result = kitchen.impact(*pair)
    assert only(result["conflicts"])["allowed"] == ["keep"] and not result["confirmable"]
    assert totals(result) == {("g", "", "", ""): ("100", None), ("g", "", "", "fresh"): ("150", None)}
    kept = kitchen.impact(*pair, form="keep")
    assert totals(kept) == {("g", "", "", "" if named == "source" else "fresh"): ("250", None)}
    assert kept["confirmable"]


def test_stale_amounts_need_a_count(kitchen):
    a, b = kitchen.pair()
    kitchen.stock(b, "150", estimated=True)
    kitchen.track(b, "untracked")
    kitchen.track(b, "quantity")
    kitchen.stock(a, "100")
    bucket = only(kitchen.impact(a, b)["buckets"])
    assert (bucket["active"], bucket["stale"], bucket["estimated"], bucket["needs_count"]) == ("100", "150", True, True)
    assert {(amount["food_id"], amount["stale"], amount["estimated"]) for amount in bucket["amounts"]} == {
        (a, False, False), (b, True, True)}


@pytest.mark.parametrize("estimated", ["source", "survivor"])
def test_an_estimate_on_either_side_makes_the_total_one(kitchen, estimated):
    a, b = kitchen.pair()
    kitchen.stock(a, "100", estimated=estimated == "source")
    kitchen.stock(b, "150", estimated=estimated == "survivor")
    bucket = only(kitchen.impact(a, b)["buckets"])
    assert bucket["active"] == "250" and bucket["estimated"] and not bucket["needs_count"]


@pytest.mark.parametrize("words, active, needs_count", [
    (("available", "low"), None, True), (("low", "low"), "low", False)])
def test_presence_words_are_not_added(kitchen, words, active, needs_count):
    a, b = kitchen.pair(category=HERBS)
    kitchen.present(a, words[0])
    kitchen.present(b, words[1])
    bucket = only(kitchen.impact(a, b)["buckets"])
    assert (bucket["active"], bucket["needs_count"], bucket["in_use"]) == (active, needs_count, True)
    assert {(amount["food_id"], amount["value"]) for amount in bucket["amounts"]} == {(a, words[0]), (b, words[1])}


def test_a_changed_mode_is_flagged_and_keeps_amounts(kitchen):
    a, b = kitchen.food("Scallions A", HERBS), kitchen.food("Scallions B")
    kitchen.present(a, "low")
    kitchen.stock(b, "150")
    result = kitchen.impact(a, b)
    assert result["tracking"] == {"source": "presence", "survivor": "quantity", "proposed": "quantity",
                                  "kept": "quantity", "open": True, "changed": [a]}
    assert totals(result) == {("g", "", "", ""): ("150", None), ("presence", "", "", ""): (None, "low")}
    assert {b["unit"]: (b["needs_count"], b["in_use"]) for b in result["buckets"]} == {
        "g": (False, True), "presence": (True, False)}
    # Taking the source's category changes how the survivor is tracked, so its own amount goes stale.
    moved = kitchen.impact(a, b, category="redirect")
    assert (moved["tracking"]["proposed"], moved["tracking"]["changed"]) == ("presence", [b])
    assert totals(moved) == {("g", "", "", ""): (None, "150"), ("presence", "", "", ""): ("low", None)}


@pytest.mark.parametrize("survivor_mode", ["inherited", "saved"])
def test_a_different_saved_mode_needs_a_choice(kitchen, survivor_mode):
    a, b = kitchen.pair()
    kitchen.track(a, "presence")
    if survivor_mode == "saved":
        kitchen.track(b, "always")
    before = "always" if survivor_mode == "saved" else "quantity"
    conflict = only(kitchen.impact(a, b)["conflicts"])
    assert (conflict["id"], conflict["allowed"]) == ("tracking:" + a, ["keep", "redirect"])
    kept, moved = (kitchen.impact(a, b, **{conflict["id"]: decision}) for decision in ("keep", "redirect"))
    assert (kept["tracking"]["proposed"], moved["tracking"]["proposed"]) == (before, "presence")
    assert [row["mode"] for row in used(kept, "setting")] == (["always"] if survivor_mode == "saved" else [])
    assert [row["mode"] for row in used(moved, "setting")] == ["presence"]


def test_a_category_setting_is_listed(kitchen):
    """It decides how a food without its own setting is tracked, so a change to it must be seen."""
    a, b = kitchen.food("Scallions A", PANTRY), kitchen.food("Scallions B")
    kitchen.track(PRODUCE, "always", "category")
    kitchen.track(PANTRY, "presence", "category")
    for decision, target, mode in (("keep", PRODUCE, "always"), ("redirect", PANTRY, "presence")):
        result = kitchen.impact(a, b, category=decision)
        assert result["tracking"]["proposed"] == mode
        assert [row["key"] for row in rows(result, "setting")] == [
            {"scope": "category", "target": PANTRY}, {"scope": "category", "target": PRODUCE}]
        assert only(used(result, "setting")) == {"scope": "category", "target": target, "mode": mode, "version": 1}


def test_an_amount_no_tracking_reads_is_not_active(kitchen):
    """A retired food kept grams, but the food it became is tracked by presence."""
    a, b, old = kitchen.food("Scallions A", HERBS), kitchen.food("Scallions B", HERBS), kitchen.food("Scallions C")
    kitchen.stock(old, "100")
    bucket = only(kitchen.impact(a, b, {old: a})["buckets"])
    assert (bucket["active"], bucket["stale"], bucket["needs_count"], bucket["in_use"]) == (None, "100", True, False)


def test_a_category_choice_cannot_drop_a_saved_mode(kitchen):
    """The source is saved as quantity, as the survivor is now, but the source's category means presence."""
    a, b = kitchen.food("Scallions A", HERBS), kitchen.food("Scallions B")
    kitchen.track(a, "quantity")
    assert {conflict["id"] for conflict in kitchen.impact(a, b)["conflicts"]} == {"category", "tracking:" + a}
    for decision, mode in (("redirect", "quantity"), ("keep", "presence")):
        assert kitchen.impact(a, b, category="redirect", **{"tracking:" + a: decision})["tracking"]["proposed"] == mode


def test_an_equal_saved_mode_carries_over(kitchen):
    a, b = kitchen.pair()
    kitchen.track(a, "quantity")
    result = kitchen.impact(a, b)
    assert result["conflicts"] == [] and result["tracking"]["changed"] == []
    assert only(used(result, "setting"))["target"] == a
    kitchen.track(b, "quantity")
    assert only(used(kitchen.impact(a, b), "setting"))["target"] == b


def test_package_defaults_need_a_choice(kitchen):
    a, b = kitchen.pair()
    kitchen.default(a, "50")
    kitchen.default(b, "75")
    result = kitchen.impact(b, a)
    conflict = only(result["conflicts"])
    place = {"unit": "g", "state": "", "basis": ""}
    assert conflict == {"id": f'default:["{b}","g","",""]', "kind": "default", "allowed": ["keep", "redirect"], "decision": None,
                        "rows": [{"kind": "default", "key": {"food_id": b, **place}}, {"kind": "default", "key": {"food_id": a, **place}}]}
    assert not result["confirmable"]
    for decision, size in (("redirect", "75"), ("keep", "50")):
        decided = kitchen.impact(b, a, **{conflict["id"]: decision})
        assert only(used(decided, "default"))["size"] == size
        assert only(decided["conflicts"])["decision"] == decision and decided["confirmable"]


def test_one_open_conflict_prevents_confirming(kitchen):
    a, b = kitchen.food("Scallions A", PANTRY), kitchen.food("Scallions B")
    kitchen.default(a, "50")
    kitchen.default(b, "75")
    size = f'default:["{a}","g","",""]'
    assert not kitchen.impact(a, b, category="keep")["confirmable"]
    assert not kitchen.impact(a, b, **{size: "keep"})["confirmable"]
    assert kitchen.impact(a, b, category="keep", **{size: "keep"})["confirmable"]


def test_accounting_units_conflict_per_state_and_basis(kitchen):
    a, b = kitchen.pair()
    kitchen.count_in(a, "Scallions A", "g")
    kitchen.count_in(b, "Scallions B", "bunch")
    kitchen.count_in(a, "Scallions A", "g", state="chopped")
    kitchen.count_in(b, "Scallions B", "bunch", basis="usable")
    result = kitchen.impact(a, b)
    conflict = only(result["conflicts"])
    assert (conflict["id"], conflict["allowed"]) == (f'accounting_unit:["{a}","","purchase"]', ["keep", "redirect"])
    assert sorted((u["state"], u["basis"], u["unit"]) for u in used(result, "accounting_unit")) == [
        ("", "purchase", "bunch"), ("", "usable", "bunch"), ("chopped", "purchase", "g")]
    moved = kitchen.impact(a, b, **{conflict["id"]: "redirect"})
    assert ("", "purchase", "g") in [(u["state"], u["basis"], u["unit"]) for u in used(moved, "accounting_unit")]


def test_values_of_one_food_carry_over(kitchen):
    a, b = kitchen.pair()
    kitchen.default(a, "50")
    kitchen.default(a, "6", unit="bunch")
    kitchen.default(b, "50")
    kitchen.count_in(a, "Scallions A", "g")
    result = kitchen.impact(a, b)
    assert result["conflicts"] == [] and result["confirmable"]
    assert {(d["food_id"], d["unit"], d["size"]) for d in used(result, "default")} == {(a, "bunch", "6"), (b, "g", "50")}
    assert only(used(result, "accounting_unit"))["unit"] == "g"


def test_learned_values_are_not_listed_as_saved(kitchen):
    """Only a stored row can be moved. A manual preference belongs to the member's own records."""
    a, b = kitchen.pair()
    kitchen.send("/learning/override", {"capability": "measurement.accounting",
                                        "subject": f'accounting:["id:{a}","","purchase"]', "value": "g"})
    assert rows(kitchen.impact(a, b), "accounting_unit") == []


def test_categories_need_a_choice(kitchen):
    a, b = kitchen.food("Scallions A", PANTRY), kitchen.food("Scallions B")
    conflict = only(kitchen.impact(a, b)["conflicts"])
    assert (conflict["id"], conflict["allowed"]) == ("category", ["keep", "redirect"])
    assert [c["id"] for c in used(kitchen.impact(a, b, category="keep"), "category")] == [PRODUCE]
    assert [c["id"] for c in used(kitchen.impact(a, b, category="redirect"), "category")] == [PANTRY]
    none = kitchen.food("Scallions C", None)
    assert only(kitchen.impact(b, none)["conflicts"])["allowed"] == ["keep", "redirect"]
    assert used(kitchen.impact(b, none), "category") == []
    curated = only(conflicts(kitchen.impact(a, "food:green-onion"), "category"))
    assert curated["allowed"] == ["keep"]


def test_evidence_of_both_foods_is_listed(kitchen):
    a, b = kitchen.pair()
    first = measurement(kitchen.client, {"id": a, "name": "Scallions A"}, "one", source="kitchen scale")
    second = measurement(kitchen.client, {"id": b, "name": "Scallions B"}, "two", source="shop label",
                         to_amount={"value": "110", "unit": "g"})
    result = kitchen.impact(a, b)
    assert [(e["id"], e["source"], e["to_amount"]["value"]) for e in used(result, "evidence")] == [
        (first["id"], "kitchen scale", "120"), (second["id"], "shop label", "110")]
    assert [row["binding"] for row in rows(result, "evidence")] == [a, b]
    assert result["confirmable"]


def test_every_affected_row_is_identified(kitchen):
    a, b = kitchen.food("Scallions A", PANTRY), kitchen.food("Scallions B")
    other = kitchen.food("Wild leek")
    alias = kitchen.send(f"/catalog/foods/{a}/aliases", {"name": "Salad onion"})["id"]
    relation = kitchen.relate(a, other)
    kitchen.default(a, "50")
    kitchen.count_in(a, "Scallions A", "g")
    evidence = measurement(kitchen.client, {"id": a, "name": "Scallions A"})["id"]
    kitchen.track(a, "quantity")
    kitchen.stock(a, "100")
    result = kitchen.impact(a, b)
    place = {"unit": "g", "state": "", "basis": ""}
    named = {row["kind"]: row for row in result["rows"] if row["binding"] != b}
    assert {kind: row.get("id") or row["key"] for kind, row in named.items()} == {
        "food": a, "category": PANTRY, "alias": alias, "relationship": relation, "evidence": evidence,
        "setting": {"scope": "food", "target": a}, "default": {"food_id": a, **place}, "balance": {"food_id": a, **place},
        "accounting_unit": {"food_key": "id:" + a, "state": "", "basis": "purchase"}}
    versioned = {kind for kind, row in named.items() if "version" in row}
    assert versioned == {"setting", "default", "balance"}
    assert all(len(row["hash"]) == 64 for kind, row in named.items() if kind not in versioned)
    assert named["relationship"]["proposed"] == {"source_id": b, "target_id": other}


def test_a_version_or_hash_follows_its_row(kitchen):
    a, b = kitchen.pair()
    kitchen.stock(a, "100")
    kitchen.count_in(a, "Scallions A", "g")
    before = kitchen.impact(a, b)
    assert kitchen.impact(a, b) == before
    kitchen.stock(a, "90", version=1)
    kitchen.count_in(a, "Scallions A", "kg")
    kitchen.send(f"/catalog/foods/{a}/approve", {})
    after = kitchen.impact(a, b)
    assert only(rows(after, "balance"))["version"] == 2
    for kind in ("food", "accounting_unit"):
        assert {row["hash"] for row in rows(after, kind)} != {row["hash"] for row in rows(before, kind)}


def test_curated_rows_are_marked(kitchen):
    a = kitchen.food("Scallions A")
    mine = kitchen.send("/catalog/foods/food:green-onion/aliases", {"name": "Salad onion"})["id"]
    kitchen.stock("food:green-onion", "150")
    result = kitchen.impact("food:green-onion", a, form="keep")
    assert {row["id"]: row["curated"] for row in rows(result, "food")} == {"food:green-onion": True, a: False}
    aliases = {row["id"]: (row["curated"], row["proposed"]) for row in rows(result, "alias")}
    assert aliases[mine] == (False, a) and aliases["alias:scallions"] == (True, a)
    assert not only(rows(result, "balance"))["curated"]
    curated = kitchen.impact("food:yellow-onion", "food:onion")
    assert rows(curated, "relationship")[0]["curated"] and not curated["confirmable"]


def test_no_decision_drops_a_balance(kitchen):
    """Every combination of decisions keeps each amount and offers nothing about a balance."""
    a, b = kitchen.food("Scallions A", HERBS), kitchen.food("Scallions B", form="fresh")
    kitchen.track(a, "quantity")
    for food_id, amount in ((a, "100"), (b, "150")):
        kitchen.stock(food_id, amount)
        kitchen.default(food_id, amount)
        kitchen.stock(food_id, "1", "bunch")
    kitchen.relate(a, b)
    offered = {conflict["id"]: conflict["allowed"] for conflict in kitchen.impact(a, b)["conflicts"]}
    assert len(offered) == 5
    for chosen in product(*([None, *allowed] for allowed in offered.values())):
        result = kitchen.impact(a, b, **{c: d for c, d in zip(offered, chosen) if d})
        kept = sorted((x["food_id"], x["value"]) for bucket in result["buckets"] for x in bucket["amounts"])
        assert kept == sorted([(a, "100"), (a, "1"), (b, "150"), (b, "1")])
        assert all(row["proposed"] == b for row in rows(result, "balance"))
        assert not [row for conflict in result["conflicts"] for row in conflict["rows"] if row["kind"] == "balance"]
        assert result["confirmable"] == all(chosen)


@pytest.mark.parametrize("forward", [True, False])
def test_a_self_link_is_identified(kitchen, forward):
    a, b = kitchen.pair()
    relation = kitchen.relate(a, b) if forward else kitchen.relate(b, a)
    result = kitchen.impact(a, b)
    conflict = only(result["conflicts"])
    assert conflict == {"id": "self_link:" + relation, "kind": "self_link", "allowed": ["retire"], "decision": None,
                        "rows": [{"kind": "relationship", "id": relation}]}
    assert not result["confirmable"]
    retired = kitchen.impact(a, b, **{conflict["id"]: "retire"})
    assert retired["confirmable"] and only(rows(retired, "relationship"))["proposed"] is None


def test_duplicate_relationships_need_a_choice(kitchen):
    a, b = kitchen.pair()
    leek, chive = kitchen.food("Wild leek"), kitchen.food("Wild chives")
    ratio = {"requested_unit": "g", "substitute_unit": "g"}
    ours = kitchen.relate(b, leek, "substitute", quantity_factor="1", **ratio)
    theirs = kitchen.relate(a, leek, "substitute", quantity_factor="2", **ratio)
    kitchen.relate(a, leek)  # Another kind is no duplicate.
    kitchen.relate(a, chive)
    result = kitchen.impact(a, b)
    conflict = only(result["conflicts"])
    assert (conflict["kind"], conflict["allowed"]) == ("duplicate", ["keep", "redirect"])
    assert {row["id"] for row in conflict["rows"]} == {ours, theirs}
    for decision, winner, loser in (("keep", ours, theirs), ("redirect", theirs, ours)):
        used_ids = {r["id"] for r in used(kitchen.impact(a, b, **{conflict["id"]: decision}), "relationship")}
        assert winner in used_ids and loser not in used_ids and len(used_ids) == 3


def test_a_new_cycle_is_identified(kitchen):
    a, b = kitchen.pair()
    leek, chive = kitchen.food("Wild leek"), kitchen.food("Wild chives")
    closing = kitchen.relate(a, leek)
    kitchen.relate(leek, chive)
    kitchen.relate(chive, b)
    harmless = kitchen.relate(a, kitchen.food("Ramps"))
    result = kitchen.impact(a, b)
    conflict = only(result["conflicts"])
    assert (conflict["id"], conflict["kind"], conflict["allowed"]) == ("cycle:" + closing, "cycle", ["retire"])
    retired = kitchen.impact(a, b, **{conflict["id"]: "retire"})
    assert {row["id"]: bool(row["proposed"]) for row in rows(retired, "relationship")}[harmless]
    assert closing not in {r["id"] for r in used(retired, "relationship")} and retired["confirmable"]


def test_an_invalid_decision_is_refused(kitchen):
    a, b = kitchen.pair()
    kitchen.default(a, "50")
    kitchen.default(b, "75")
    size = f'default:["{a}","g","",""]'
    assert kitchen.impact(a, b, **{size: "keep"})["confirmable"]
    for decisions in ({size: "retire"}, {size: None}, {"category": "keep"}, {"no": "keep"}):
        assert kitchen.refusal(a, b, **decisions).status_code == 422


def test_similar_names_prove_nothing(kitchen):
    a, b = kitchen.pair()
    same = kitchen.food("Scallions A", form="dried")
    kitchen.stock(same, "999")
    kitchen.stock(b, "150")
    result = kitchen.impact(a, b)
    assert result["source"]["id"] != result["survivor"]["id"], "Alike names are still two foods"
    assert only(result["buckets"])["active"] == "150"
    assert same not in str(result)


def test_redirects_are_followed_before_comparing(kitchen):
    a, b, c, d = (kitchen.food("Scallions " + letter) for letter in "ABCD")
    kitchen.stock(c, "100")
    kitchen.stock(d, "150")
    result = kitchen.impact(a, d, {a: b, b: c})
    assert result["source"] == {"requested": {"id": a, "name": "Scallions A"}, "id": c, "name": "Scallions C", "form": ""}
    assert result["survivor"] == {"requested": {"id": d, "name": "Scallions D"}, "id": d, "name": "Scallions D", "form": ""}
    assert only(result["buckets"])["active"] == "250"


def test_a_lookup_follows_the_whole_chain():
    redirects = {"a": "b", "b": "c"}
    assert [resolve(redirects, food_id) for food_id in "abcz"] == ["c", "c", "c", "z"]
    assert resolve({}, "a") == "a"


def test_rows_of_an_earlier_merge_are_included(kitchen):
    """The foods already merged into either side can still hold rows of their own."""
    a, b, old_a, old_b = (kitchen.food("Scallions " + letter) for letter in "ABCD")
    for food_id, amount in ((a, "1"), (b, "10"), (old_a, "100"), (old_b, "1000")):
        kitchen.stock(food_id, amount)
    kitchen.default(old_a, "50")
    result = kitchen.impact(a, b, {old_a: a, old_b: b})
    assert {row["binding"] for row in rows(result, "balance")} == {a, b, old_a, old_b}
    bucket = only(result["buckets"])
    assert (bucket["active"], len(bucket["amounts"])) == ("1111", 4)
    assert only(used(result, "default"))["food_id"] == old_a and result["confirmable"]


def test_a_value_left_by_an_earlier_merge_needs_a_choice(kitchen):
    """Nothing says how an earlier merge decided, so a value that disagrees is never used or dropped silently."""
    a, b, old_a, old_b = (kitchen.food("Scallions " + letter) for letter in "ABCD")
    redirects = {old_a: b, old_b: b}
    kitchen.default(old_a, "50")
    kitchen.default(old_b, "75")
    kitchen.track(old_a, "presence")
    kitchen.stock(b, "100")
    result = kitchen.impact(a, b, redirects)
    assert result["tracking"]["proposed"] == "quantity" and only(result["buckets"])["in_use"]
    assert only(conflicts(result, "tracking"))["id"] == "tracking:" + old_a
    sizes = only(conflicts(result, "default"))
    assert {row["key"]["food_id"] for row in sizes["rows"]} == {old_a, old_b}
    # With three sizes, one at most replaces the survivor's.
    kitchen.default(b, "20")
    asked = [conflict["id"] for conflict in conflicts(kitchen.impact(a, b, redirects), "default")]
    assert len(asked) == 2
    assert kitchen.refusal(a, b, redirects, **dict.fromkeys(asked, "redirect")).status_code == 422
    chosen = kitchen.impact(a, b, redirects, **{asked[0]: "keep", asked[1]: "redirect"})
    assert only(used(chosen, "default"))["food_id"] in asked[1]


def test_forms_of_earlier_merges_never_mix(kitchen):
    plain, dried, fresh = (kitchen.food("Wild chives", form=form) for form in ("", "dried", "fresh"))
    kitchen.stock(dried, "5")
    kitchen.stock(fresh, "100")
    for pair in ((fresh, plain), (plain, fresh)):
        result = kitchen.impact(*pair, {dried: plain})
        assert only(result["conflicts"])["allowed"] == [] and not result["confirmable"]
        assert totals(result) == {("g", "", "", "dried"): ("5", None), ("g", "", "", "fresh"): ("100", None)}
    assert kitchen.impact(plain, kitchen.food("Garlic chives"), {dried: plain})["confirmable"]


def test_a_relationship_through_an_earlier_merge_is_compared(kitchen):
    a, b, leek, old_leek = (kitchen.food(name) for name in ("Scallions A", "Scallions B", "Wild leek", "Old leek"))
    kitchen.relate(a, leek)
    kitchen.relate(b, old_leek)
    assert kitchen.impact(a, b)["conflicts"] == []
    assert only(kitchen.impact(a, b, {old_leek: leek})["conflicts"])["kind"] == "duplicate"
    # Two rows of one side need the choice as well, because only one of them can be kept.
    kitchen.relate(a, old_leek)
    c = kitchen.food("Scallions C")
    assert only(kitchen.impact(a, c, {old_leek: leek})["conflicts"])["kind"] == "duplicate"


def test_foods_that_resolve_to_one_are_refused(kitchen):
    a, b = kitchen.pair()
    c = kitchen.food("Scallions C")
    assert kitchen.refusal(a, a).status_code == 422
    assert kitchen.refusal(a, b, {a: b}).status_code == 422
    assert kitchen.refusal(a, b, {a: c, b: c}).status_code == 422


@pytest.mark.parametrize("length", [1, 2, 3])
def test_a_redirect_loop_is_refused(kitchen, length):
    foods = [kitchen.food(f"Scallions {n}") for n in range(length)]
    other = kitchen.food("Wild leek")
    loop = dict(zip(foods, [*foods[1:], foods[0]]))
    for pair in ((foods[0], other), (other, foods[0])):
        assert kitchen.refusal(*pair, loop).status_code == 409


def test_a_foreign_food_is_not_found(platform):
    alice, bob = Kitchen(platform), Kitchen(platform, "bob")
    a, b = alice.pair()
    foreign = bob.food("Secret truffle")
    for args in ((foreign, b), (a, foreign), (a, "food:missing"), (a, b, {a: foreign}), (a, b, {b: foreign}),
                 (a, b, {a: foreign, foreign: alice.food("Wild leek")})):
        refused = alice.refusal(*args)
        assert refused.status_code == 404 and foreign not in str(refused.detail) and "truffle" not in str(refused.detail)


def test_another_household_is_never_shown(platform):
    alice, bob = Kitchen(platform), Kitchen(platform, "bob")
    curated = "food:green-onion"
    bob.stock(curated, "999")
    bob.default(curated, "998")
    bob.track(curated, "presence")
    bob.count_in(curated, "Green onion", "bunch")
    hidden = [bob.send(f"/catalog/foods/{curated}/aliases", {"name": "Bob onion"})["id"],
              bob.relate(curated, "food:garlic"), measurement(bob.client, {"id": curated, "name": "Green onion"})["id"]]
    mine = alice.food("Scallions A", form="fresh")
    alice.stock(mine, "100")
    result = alice.impact(mine, curated)
    assert only(result["buckets"])["active"] == "100"
    assert {row["kind"] for row in result["rows"]} == {"food", "category", "alias", "balance"}
    assert not [identity for identity in hidden if identity in str(result)]
    assert result["tracking"]["survivor"] == "quantity" and result["confirmable"]


def test_a_preview_changes_nothing(kitchen):
    a, b = kitchen.food("Scallions A", HERBS), kitchen.food("Scallions B")
    kitchen.track(a, "quantity")
    for food_id, amount in ((a, "100"), (b, "150")):
        kitchen.stock(food_id, amount)
        kitchen.default(food_id, amount)
    kitchen.relate(a, b)
    before = dump(kitchen.path)
    assert before["stock_balances"] and before["observations"] and before["operations"]
    offered = kitchen.impact(a, b)["conflicts"]
    decided = {conflict["id"]: conflict["allowed"][-1] for conflict in offered}
    # Commit, so anything these calls wrote would stay in the file.
    with write_transaction(kitchen.engine) as connection:
        writes = connection.connection.driver_connection.total_changes
        for decisions in ({}, decided):
            result = food_merge.impact(connection, kitchen.actor, a, b, redirects={}, decisions=decisions)
            assert result["confirmable"] == bool(decisions)
        assert connection.connection.driver_connection.total_changes == writes
    assert dump(kitchen.path) == before


def test_no_merge_route_exists(platform):
    paths = platform.app.openapi()["paths"]
    assert "/api/catalog/foods" in paths
    # P13A1b added a preview and P13A2b the merge itself, which needs its digest. P13B1 undoes one the same way, and P13B2 splits one.
    assert sorted(path for path in paths if "merge" in path and path != "/api/imports/{import_id}/merge") == [
        "/api/foods/merges", "/api/foods/merges/preview",
        "/api/foods/merges/{merge_id}/split", "/api/foods/merges/{merge_id}/split/preview",
        "/api/foods/merges/{merge_id}/undo", "/api/foods/merges/{merge_id}/undo/preview"]
