"""E04A2 moves a group into a linked child, or changes nothing at all."""

import json

import pytest
from sqlalchemy.exc import IntegrityError
import yaml

from tests import platform_fixtures as fixtures
from tests.platform_fixtures import as_saved, discard_success, fail_after_write, platform, purge_preview, race_writes, recipe
from tests.test_platform_e04a1_shared import give

SAUCE = "Make the sauce"
STEPS = ("Melt 60 g of the butter, then simmer the tomatoes in it.",
         "Stir in the remaining butter to finish the sauce [S].",
         "Layer the pasta with the sauce [S].")


def action(identity, step, *inputs, outputs=(), prerequisites=()):
    return {"id": identity, "step_id": step, "label": identity.title(), "inputs": list(inputs),
            "outputs": list(outputs), "prerequisites": list(prerequisites)}


def taken(source, identity, **amount):
    return {"source": source, "source_id": identity, **amount}


def lasagna():
    """The ticket's fixture. The sauce group is consumed by one action outside it."""
    return {
        "title": "Lasagna",
        "outputs": [{"label": "Lasagna"}],
        "ingredient_groups": [{"id": "temp:g-sauce", "title": "Sauce"}, {"id": "temp:g-pasta", "title": "Pasta"}],
        "ingredients": [{"id": "temp:butter", "text": "100 g butter", "group": "temp:g-sauce"},
                        {"id": "temp:tomatoes", "text": "400 g tomatoes", "group": "temp:g-sauce"},
                        {"id": "temp:pasta", "text": "250 g pasta", "group": "temp:g-pasta"}],
        "instruction_groups": [{"id": "temp:s-sauce", "title": SAUCE}, {"id": "temp:s-assemble", "title": "Assemble"}],
        "steps": [{"id": "temp:melt", "text": STEPS[0], "group": "temp:s-sauce"},
                  {"id": "temp:stir", "text": STEPS[1], "group": "temp:s-sauce"},
                  {"id": "temp:layering", "text": STEPS[2], "group": "temp:s-assemble"}],
        "engineering": {"complete": True, "totals": [{"ingredient_id": "temp:butter", "quantity": "100", "unit": "g"}],
                        "actions": [
            action("simmer", "temp:melt", taken("ingredient", "temp:butter", quantity="60"),
                   taken("ingredient", "temp:tomatoes"), outputs=[{"id": "base", "label": "Tomato base"}]),
            action("finish", "temp:stir", taken("output", "base"), taken("ingredient", "temp:butter", remainder=True),
                   outputs=[{"id": "sauce", "label": "Sauce", "quantity": "400", "unit": "g", "reference": "S"}]),
            action("layer", "temp:layering", taken("ingredient", "temp:pasta"),
                   taken("output", "sauce", quantity="400", reference="S"))]},
    }


HANDOFF = {"source_output_id": "sauce", "action_id": "layer", "amount": "400", "unit": "g"}


def selection(parent, **changes):
    document = parent["document"]
    return {"base_revision": parent["revision_id"],
            "ingredient_group_ids": [g["id"] for g in document["ingredient_groups"] if g["title"] == "Sauce"],
            "instruction_group_ids": [g["id"] for g in document["instruction_groups"] if g["title"] == SAUCE],
            "child_title": "Tomato sauce", "output": {"label": "Sauce", "yield": {"amount": "400", "unit": "g"}},
            "handoffs": [HANDOFF], **changes}


def address(parent, suffix="/promote-group"):
    return "/api/recipes/" + parent["id"] + suffix


def preview(client, parent, **changes):
    return client.post(address(parent, "/promote-group/preview"), json=selection(parent, **changes))


def promote(client, parent, preview_digest=None, operation_id="promote", **changes):
    """Save a selection, taking the digest from its preview unless the test supplies one."""
    if preview_digest is None:
        shown = preview(client, parent, **changes)
        assert shown.status_code == 200, shown.text
        preview_digest = shown.json()["preview_digest"]
    return client.post(address(parent), json={**selection(parent, **changes),
                                              "preview_digest": preview_digest, "operation_id": operation_id})


def everything(app):
    """Every row of every table, for proof that a request changed nothing."""
    with app.state.engine.connect() as db:
        tables = db.exec_driver_sql("SELECT name FROM pragma_table_list WHERE schema='main' AND type<>'shadow' AND name<>'sqlite_schema' ORDER BY name").scalars().all()
        return {name: [tuple(row) for row in db.exec_driver_sql("SELECT * FROM " + name)] for name in tables}


def test_preview_names_crossing_consumer(platform):
    client = platform.register()
    parent = recipe(client, document=lasagna())
    before = everything(platform.app)

    response = preview(client, parent, handoffs=[])

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["crossings"] == [{"kind": "output", "action_id": "layer", "source_id": "sauce",
                                  "message": "Layer uses Sauce from the selected group.",
                                  "amount": "400", "unit": "g"}]
    assert body["preview_digest"] is None
    assert body["base_revision"] == parent["revision_id"]
    assert everything(platform.app) == before


def save_parent(client, parent, document, operation="edit"):
    return client.put("/api/recipes/" + parent["id"], json={
        "operation_id": operation, "base_revision": parent["revision_id"], "document": fixtures.whole(document)})


def test_repaired_preview_shows_child_and_handoff(platform):
    client = platform.register()
    parent = recipe(client, document=lasagna())
    before = everything(platform.app)

    body = preview(client, parent).json()

    child, kept = body["child_document"], body["parent_document"]
    assert body["crossings"] == [] and len(body["preview_digest"]) == 64
    assert [line["text"] for line in child["ingredients"]] == ["100 g butter", "400 g tomatoes"]
    assert [line["text"] for line in child["steps"]] == list(STEPS[:2])
    assert child["title"] == "Tomato sauce"
    assert child["outputs"] == [{"id": "temp:output", "label": "Sauce", "yield": {"amount": "400", "unit": "g"}}]
    butter = child["ingredients"][0]["id"]
    assert child["engineering"]["totals"] == [{"ingredient_id": butter, "quantity": "100", "unit": "g"}]
    simmer, finish = child["engineering"]["actions"]
    assert simmer["inputs"][0]["quantity"] == "60" and simmer["inputs"][0]["source_id"] == butter
    assert finish["inputs"][1] == {"source": "ingredient", "source_id": butter, "remainder": True,
                                   "scale_mode": "proportional"}
    assert [line["text"] for line in kept["ingredients"]] == ["250 g pasta"]
    assert [line["text"] for line in kept["steps"]] == [STEPS[2]]
    [layer] = kept["engineering"]["actions"]
    assert [item["source"] for item in layer["inputs"]] == ["ingredient"]
    [used] = kept["components"]
    assert (used["label"], used["amount"], used["unit"], used["action_id"]) == ("Sauce", "400", "g", "layer")
    assert (used["recipe_id"], used["revision_id"], used["output_id"]) == (
        "temp:child", "temp:child-revision", "temp:output")
    assert preview(client, parent).json() == body
    assert everything(platform.app) == before


def with_crossing(kind):
    """The fixture with one more edge across the split, and the crossing it must list."""
    document = lasagna()
    simmer, finish, layer = document["engineering"]["actions"]
    if kind == "ingredient":
        simmer["inputs"].append(taken("ingredient", "temp:pasta"))
        document["engineering"]["complete"] = False
        return document, ("ingredient", "Simmer", "Simmer uses 250 g pasta from outside the selected group.")
    if kind == "input":
        layer["prerequisites"] = []
        document["engineering"]["actions"] = [
            action("boil", "temp:layering", outputs=[{"id": "water", "label": "Water"}]), simmer, finish, layer]
        document["steps"] = [document["steps"][2], *document["steps"][:2]]
        document["engineering"]["complete"] = False
        simmer["inputs"].append(taken("output", "water"))
        return document, ("input", "Simmer", "Simmer uses Water from outside the selected group.")
    if kind == "prerequisite":
        layer["prerequisites"] = ["finish"]
        return document, ("prerequisite", "Layer", "Layer needs Finish first, in the selected group.")
    finish["outputs"].append({"id": "stock", "label": "Stock"})
    layer["inputs"].append(taken("output", "stock"))
    return document, ("output", "Layer", "Layer uses Stock from the selected group.")


@pytest.mark.parametrize("kind", ["ingredient", "input", "prerequisite", "output"])
def test_unresolved_crossings_block_promotion(platform, kind):
    client = platform.register()
    document, (expected, label, message) = with_crossing(kind)
    parent = recipe(client, document=document)
    labels = {a["id"]: a["label"] for a in parent["document"]["engineering"]["actions"]}
    before = everything(platform.app)

    body = preview(client, parent).json()

    assert [(c["kind"], labels[c["action_id"]], c["message"]) for c in body["crossings"]] == [(expected, label, message)]
    assert body["preview_digest"] is None
    refused = promote(client, parent, preview_digest="0" * 64)
    assert refused.status_code == 422, refused.text
    assert everything(platform.app) == before


def test_two_outputs_in_one_promotion_are_refused(platform):
    client = platform.register()
    document, _ = with_crossing("output")
    parent = recipe(client, document=document)
    stock = parent["document"]["engineering"]["actions"][1]["outputs"][1]["id"]
    before = everything(platform.app)
    handoffs = [HANDOFF, {**HANDOFF, "source_output_id": stock}]

    for response in (preview(client, parent, handoffs=handoffs),
                     promote(client, parent, handoffs=handoffs, preview_digest="0" * 64)):
        assert response.status_code == 422, response.text
    assert everything(platform.app) == before


def test_foreign_groups_and_ids_are_hidden(platform):
    alice, bob = platform.register(), platform.register("bob")
    parent = recipe(alice, document=lasagna())
    secret = recipe(bob, "secret", {**lasagna(), "title": "Secret stew"})
    foreign = selection(secret)
    before = everything(platform.app)

    for who, target, changes in (
        (bob, parent, {}),
        (alice, parent, {"ingredient_group_ids": foreign["ingredient_group_ids"]}),
        (alice, parent, {"instruction_group_ids": foreign["instruction_group_ids"]}),
        (alice, parent, {"handoffs": [{**HANDOFF, "action_id": "elsewhere"}]}),
        (alice, parent, {"handoffs": [{**HANDOFF, "source_output_id": "elsewhere"}]}),
    ):
        for response in (preview(who, target, **changes), promote(who, target, preview_digest="0" * 64, **changes)):
            assert response.status_code == 404, response.text
            assert "butter" not in response.text and "Secret" not in response.text
    assert everything(platform.app) == before


def test_signed_out_promotion_is_refused(platform):
    client = platform.register()
    parent = recipe(client, document=lasagna())
    before = everything(platform.app)
    signed_out = platform.client()

    assert preview(signed_out, parent).status_code == 401
    assert promote(signed_out, parent, preview_digest="0" * 64).status_code == 401
    assert everything(platform.app) == before


def test_invalid_handoffs_change_nothing(platform):
    client = platform.register()
    parent = recipe(client, document=lasagna())
    groups = selection(parent)["ingredient_group_ids"]
    before = everything(platform.app)

    for changes in (
        {"child_title": "  "},
        {"output": {"label": " "}},
        {"output": {"label": "Sauce", "yield": {"amount": "0", "unit": "g"}}},
        {"instruction_group_ids": []},
        {"ingredient_group_ids": groups * 2},
        {"handoffs": [{**HANDOFF, "amount": "0"}]},
        {"handoffs": [HANDOFF, HANDOFF]},
        {"handoffs": [{**HANDOFF, "action_id": "finish"}]},
        {"handoffs": [{**HANDOFF, "action_id": None}]},
        {"handoffs": [{**HANDOFF, "source_output_id": None}]},
    ):
        for response in (preview(client, parent, **changes),
                         promote(client, parent, preview_digest="0" * 64, **changes)):
            assert response.status_code == 422, (changes, response.text)
    assert promote(client, parent, preview_digest="0" * 64, handoffs=[]).status_code == 422
    assert promote(client, parent, preview_digest="0" * 64, operation_id="internal:x").status_code == 422
    assert everything(platform.app) == before


def test_a_recipe_without_actions_can_promote(platform):
    client = platform.register()
    document = lasagna()
    del document["engineering"]
    parent = recipe(client, document=document)
    handoff = {"source_output_id": None, "action_id": None, "amount": "400", "unit": "g"}

    body = preview(client, parent, handoffs=[handoff]).json()

    assert body["crossings"] == [] and body["preview_digest"]
    assert "engineering" not in body["child_document"]
    saved = promote(client, parent, handoffs=[handoff], preview_digest=body["preview_digest"])
    assert saved.status_code == 201, saved.text
    [used] = client.get("/api/recipes/" + parent["id"]).json()["document"]["components"]
    assert used["recipe_id"] == saved.json()["child_id"] and "action_id" not in used


def failure_on_parent(app, parent):
    """Abort once the child is written and the parent's new revision is being inserted."""
    with app.state.engine.begin() as db:
        db.exec_driver_sql(f"""CREATE TRIGGER fixture_failure AFTER INSERT ON revisions
            WHEN NEW.recipe_id='{parent["id"]}' BEGIN SELECT RAISE(ABORT,'fixture failure'); END""")


def grown(before, after):
    """How many rows each changed table gained."""
    return {table: len(after[table]) - len(before[table]) for table in after
            if len(after[table]) != len(before[table])}


def test_failure_after_child_rolls_back_promotion(platform):
    client = platform.register()
    parent = recipe(client, document=lasagna())
    digest = preview(client, parent).json()["preview_digest"]
    failure_on_parent(platform.app, parent)
    before = everything(platform.app)

    with pytest.raises(IntegrityError, match="fixture failure"):
        promote(client, parent, preview_digest=digest)

    assert everything(platform.app) == before
    [listed] = client.get("/api/recipes").json()["recipes"]
    only = client.get("/api/recipes/" + listed["id"]).json()
    assert only["revision_id"] == parent["revision_id"]
    assert len(only["document"]["ingredients"]) == 3
    assert len(only["document"]["engineering"]["actions"]) == 3
    with platform.app.state.engine.begin() as db:
        db.exec_driver_sql("DROP TRIGGER fixture_failure")

    saved = promote(client, parent, preview_digest=digest)

    assert saved.status_code == 201, saved.text
    assert grown(before, everything(platform.app)) == {
        "recipes": 1, "recipe_words": 1, "revisions": 2, "operations": 1, "observations": 2, "learning_observation_order": 2}
    after = everything(platform.app)
    assert promote(client, parent, preview_digest=digest).json() == saved.json()
    assert everything(platform.app) == after


def opened(client, identity):
    response = client.get("/api/recipes/" + identity)
    assert response.status_code == 200, response.text
    return as_saved(response.json())


def promoted(client, parent=None, **changes):
    """Save the fixture's promotion and return the reply, the parent and the child."""
    parent = parent or recipe(client, document=lasagna())
    response = promote(client, parent, **changes)
    assert response.status_code == 201, response.text
    saved = response.json()
    return saved, opened(client, saved["id"]), opened(client, saved["child_id"])


def test_promotion_saves_child_and_parent(platform):
    client = platform.register()
    food = fixtures.food(client, "Fixture butter")
    document = lasagna()
    choice = {"food": "Fixture butter", "food_id": food["id"], "amount": {"value": "100", "unit": "g"}}
    document["ingredients"][0]["interpretation"] = {"requirements": [{"choices": [choice]}]}
    document["ingredients"][0]["optional"] = True
    parent = recipe(client, document=document)
    source = parent["document"]
    chosen_before = choices(platform.app)
    before = everything(platform.app)

    saved, kept, child = promoted(client, parent)

    assert grown(before, everything(platform.app)) == {
        "recipes": 1, "recipe_words": 1, "revisions": 2, "operations": 1, "observations": 2, "learning_observation_order": 2}
    assert (kept["number"], child["number"]) == (2, 1)
    assert saved["parent_revision_id"] == kept["revision_id"]
    assert saved["child_revision_id"] == child["revision_id"]
    assert choices(platform.app) == chosen_before
    made = child["document"]
    assert [saved["output_id"]] == [output["id"] for output in made["outputs"]]
    for field, group_field in (("ingredients", "ingredient_groups"), ("steps", "instruction_groups")):
        [group] = made[group_field]
        assert group["id"] != source[group_field][0]["id"] and group["title"] == source[group_field][0]["title"]
        for line, original in zip(made[field], source[field]):
            assert line["text"] == original["text"]
            assert line["id"] != original["id"] and line["group"] == group["id"]
        assert kept["document"][group_field] == source[group_field][1:]
        assert kept["document"][field] == source[field][len(made[field]):]
    butter = made["ingredients"][0]
    assert butter["optional"] is True
    [copied] = butter["interpretation"]["requirements"][0]["choices"]
    original = source["ingredients"][0]["interpretation"]["requirements"][0]["choices"][0]
    assert copied["id"] != original["id"] and copied["food_id"] == food["id"]
    graph = made["engineering"]
    assert graph["totals"] == [{"ingredient_id": butter["id"], "quantity": "100", "unit": "g"}]
    simmer, finish = graph["actions"]
    old_actions = source["engineering"]["actions"]
    assert not {simmer["id"], finish["id"]} & {"simmer", "finish"}
    assert [simmer["step_id"], finish["step_id"]] == [line["id"] for line in made["steps"]]
    assert simmer["inputs"][0] == {**old_actions[0]["inputs"][0], "source_id": butter["id"]}
    assert simmer["inputs"][1]["source_id"] == made["ingredients"][1]["id"]
    assert simmer["outputs"][0]["id"] != "base"
    assert finish["inputs"][0]["source_id"] == simmer["outputs"][0]["id"]
    assert finish["inputs"][1] == {**old_actions[1]["inputs"][1], "source_id": butter["id"]}
    assert finish["outputs"][0]["id"] != "sauce" and finish["outputs"][0]["reference"] == "S"
    [used] = kept["document"]["components"]
    assert saved["use_ids"] == [used["id"]]
    assert used == {"id": used["id"], "label": "Sauce", "amount": "400", "unit": "g",
                    "recipe_id": child["id"], "revision_id": child["revision_id"],
                    "output_id": saved["output_id"], "action_id": "layer"}
    [layer] = kept["document"]["engineering"]["actions"]
    assert layer["inputs"] == [old_actions[2]["inputs"][0]]
    assert kept["document"]["outputs"] == source["outputs"]
    history = client.get(address(kept, "/history")).json()
    assert history["revisions"][1]["document"] == source


def choices(app):
    """Deliberate food choices recorded so far."""
    with app.state.engine.connect() as db:
        return sorted(json.loads(row)["action"] for row in db.exec_driver_sql(
            "SELECT envelope FROM observations").scalars() if "food" in json.loads(row)["action"])


def test_stale_parent_or_changed_preview_is_refused(platform):
    client = platform.register()
    parent = recipe(client, document=lasagna())
    digest = preview(client, parent).json()["preview_digest"]

    changed = promote(client, parent, preview_digest=digest, child_title="Ragu")
    assert changed.status_code == 409 and changed.json()["detail"]["code"] == "preview_changed"

    head = save_parent(client, parent, {**parent["document"], "title": "Lasagne"}).json()
    before = everything(platform.app)
    for response in (promote(client, parent, preview_digest=digest), preview(client, parent)):
        assert response.status_code == 409, response.text
        detail = response.json()["detail"]
        assert (detail["code"], detail["current_revision"]) == ("recipe_changed", head["revision_id"])
    assert everything(platform.app) == before


def test_lost_success_replays_the_same_ids(platform):
    client = platform.register()
    parent = recipe(client, document=lasagna())
    digest = preview(client, parent).json()["preview_digest"]
    discard_success(lambda: promote(client, parent, preview_digest=digest))
    head = opened(client, parent["id"])
    saved = promote(client, parent, preview_digest=digest)
    child = opened(client, saved.json()["child_id"])
    save_parent(client, head, {**head["document"], "title": "Lasagne"})
    before = everything(platform.app)

    replay = promote(client, parent, preview_digest=digest)

    assert replay.status_code == 201 and replay.json() == saved.json()
    assert saved.json()["parent_revision_id"] == head["revision_id"]
    assert saved.json()["child_revision_id"] == child["revision_id"]
    assert len(client.get("/api/recipes").json()["recipes"]) == 2
    assert everything(platform.app) == before


@pytest.mark.parametrize("keys", [("same", "same"), ("first", "second")])
def test_two_devices_promote_once(platform, keys):
    phone = platform.register()
    tablet = platform.login()
    parent = recipe(phone, document=lasagna())
    digest = preview(phone, parent).json()["preview_digest"]

    first, second = race_writes(platform.app.state.engine,
                                lambda: promote(phone, parent, preview_digest=digest, operation_id=keys[0]),
                                lambda: promote(tablet, parent, preview_digest=digest, operation_id=keys[1]))

    statuses = sorted([first.status_code, second.status_code])
    assert statuses == ([201, 201] if keys[0] == keys[1] else [201, 409])
    if keys[0] == keys[1]:
        assert first.json() == second.json()
    recipes = phone.get("/api/recipes").json()["recipes"]
    assert sorted(r["number"] for r in recipes) == [1, 2]


def test_a_failure_saving_the_reply_leaves_nothing(platform):
    client = platform.register()
    parent = recipe(client, document=lasagna())
    digest = preview(client, parent).json()["preview_digest"]
    before = everything(platform.app)

    with fail_after_write(platform.app.state.engine), pytest.raises(IntegrityError, match="fixture failure"):
        promote(client, parent, preview_digest=digest)

    assert everything(platform.app) == before


def relinked_to(client, parent, child, identity="temp:use", **fields):
    """A use of the child's first output, as reviewed now."""
    output = child["document"]["outputs"][0]
    return {"id": identity, "label": output["label"], "recipe_id": child["id"], "revision_id": child["revision_id"],
            "output_id": output["id"], "amount": "100", "unit": "g", **fields}


def with_cycle(app, child, parent):
    """Make the child's head link the parent. Saves refuse this, so only SQL can."""
    document = {**child["document"], "components": [relinked_to(None, child, parent, "back")]}
    with app.state.engine.begin() as db:
        owner = db.exec_driver_sql("SELECT actor_id FROM revisions WHERE id=?", (child["revision_id"],)).scalar_one()
        db.exec_driver_sql("""INSERT INTO revisions (id, recipe_id, number, parent_id, actor_id, created_at, document)
            VALUES ('looped', ?, 2, ?, ?, '2026-01-01T00:00:00+00:00', ?)""",
            (child["id"], child["revision_id"], owner, json.dumps(document)))
        db.exec_driver_sql("UPDATE recipes SET head_id='looped' WHERE id=?", (child["id"],))


@pytest.mark.parametrize("consumer, path", [("simmer", "Lasagna → Tomato sauce → Stock → Lasagna"),
                                            ("layer", "Lasagna → Stock → Lasagna")])
@pytest.mark.parametrize("seeded", ["before preview", "before save"])
def test_promotion_cycle_is_rejected(platform, consumer, path, seeded):
    client = platform.register()
    stock = recipe(client, "stock", {"title": "Stock", "outputs": [{"label": "Stock"}]})
    document = lasagna()
    action_index = ["simmer", "finish", "layer"].index(consumer)
    document["engineering"]["actions"][action_index]["id"] = consumer
    document["components"] = [relinked_to(client, None, stock, action_id=consumer)]
    parent = recipe(client, document=document)
    digest = preview(client, parent).json()["preview_digest"]
    with_cycle(platform.app, stock, parent)
    before = everything(platform.app)

    if seeded == "before preview":
        response = preview(client, parent)
    else:
        response = promote(client, parent, preview_digest=digest)

    assert response.status_code == 422, response.text
    assert response.json()["detail"]["message"] == "Recipe links form a cycle: " + path
    assert everything(platform.app) == before


def test_a_linked_recipe_in_the_group_moves_with_its_link(platform):
    client = platform.register()
    stock = recipe(client, "stock", {"title": "Stock", "outputs": [{"label": "Stock"}]})
    document = lasagna()
    document["components"] = [relinked_to(client, None, stock, "temp:moving", action_id="simmer"),
                              relinked_to(client, None, stock, "temp:staying", action_id="layer")]
    parent = recipe(client, document=document)
    moving, staying = parent["document"]["components"]

    _, kept, child = promoted(client, parent)

    [moved] = child["document"]["components"]
    assert moved["id"] != moving["id"]
    assert moved["action_id"] == child["document"]["engineering"]["actions"][0]["id"]
    for field in ("label", "recipe_id", "revision_id", "output_id", "amount", "unit"):
        assert moved[field] == moving[field]
    assert kept["document"]["components"][0] == staying


def lifecycle(client, recipe, name, key, **fields):
    return client.post(address(recipe, "/" + name),
                       json={"operation_id": key, "base_revision": recipe["revision_id"], **fields})


def removal(client, recipe, key):
    confirmation = purge_preview(client, address(recipe, ""))["preview_digest"]
    return lifecycle(client, recipe, "purge", key, preview_digest=confirmation)


@pytest.mark.parametrize("removed_parent", [0, 1])
def test_promoted_child_archive_restore_and_purge(platform, removed_parent):
    client = platform.register()
    _, parent, child = promoted(client)
    second = recipe(client, "second", {"title": "Pasta bake", "components": [relinked_to(client, None, child)]})
    assert lifecycle(client, child, "archive", "archive").status_code == 200
    warned = client.get(address(child, "/dependencies")).json()["dependent_recipes"]
    assert sorted(p["title"] for p in warned) == ["Lasagna", "Pasta bake"]
    assert removal(client, child, "both").status_code == 409

    gone = (parent, second)[removed_parent]
    assert lifecycle(client, gone, "archive", "archive-parent").status_code == 200
    assert removal(client, gone, "purge-parent").status_code == 200
    refused = removal(client, child, "one")
    assert refused.status_code == 409 and refused.json()["detail"]["message"] == "Other recipes link to this recipe"

    assert lifecycle(client, child, "unarchive", "unarchive").status_code == 200
    [used] = (second, parent)[removed_parent]["document"]["components"]
    [state] = client.post("/api/components/review", json={"components": [used]}).json()["links"]
    assert state["flags"] == [] and state["current"]["title"] == "Tomato sauce"


def test_a_link_added_after_the_removal_preview_blocks_it(platform):
    client = platform.register()
    child = recipe(client, "sauce", {"title": "Sauce", "outputs": [{"label": "Sauce"}]})
    assert lifecycle(client, child, "archive", "archive").status_code == 200
    stale = purge_preview(client, address(child, ""))["preview_digest"]
    recipe(client, "late", {"title": "Pie", "components": [relinked_to(client, None, child)]})

    refused = lifecycle(client, child, "purge", "purge", preview_digest=stale)

    assert refused.status_code == 409, refused.text
    assert opened(client, child["id"])["archived"] is True


def test_a_historical_link_blocks_child_removal(platform):
    client = platform.register()
    _, parent, child = promoted(client)
    document = {**parent["document"]}
    del document["components"]
    assert save_parent(client, parent, document).status_code == 200
    assert lifecycle(client, child, "archive", "archive").status_code == 200

    refused = removal(client, child, "purge")

    assert refused.status_code == 409 and refused.json()["detail"]["message"] == "Other recipes link to this recipe"


def test_replay_after_parent_removal_is_gone(platform):
    client = platform.register()
    parent = recipe(client, document=lasagna())
    digest = preview(client, parent).json()["preview_digest"]
    _, kept, _ = promoted(client, parent)
    assert lifecycle(client, kept, "archive", "archive").status_code == 200
    removed = removal(client, kept, "purge")
    assert removed.status_code == 200, removed.text
    before = everything(platform.app)

    assert promote(client, parent, preview_digest=digest).status_code == 410
    assert everything(platform.app) == before


def test_promotion_survives_restart_and_staged_restore(tmp_path):
    source, target = tmp_path / "source.sqlite", tmp_path / "restored.sqlite"
    with fixtures.installation(source) as original:
        client = original.register()
        _, parent, child = promoted(client)

    def check(instance):
        client = instance.login()
        assert opened(client, parent["id"]) == parent
        assert opened(client, child["id"]) == child
        [used] = parent["document"]["components"]
        [state] = client.post("/api/components/review", json={"components": [used]}).json()["links"]
        assert state["flags"] == []
        assert state["current"]["steps"] == list(STEPS[:2])

    with fixtures.installation(source) as restarted:
        check(restarted)
        fixtures.restore_backup(source, target)
    with fixtures.installation(target) as recovered:
        check(recovered)


def exported(client, recipe, fmt="json"):
    response = client.get(address(recipe, "/export?format=" + fmt))
    assert response.status_code == 200, response.text
    return response.json()["content"]


def edit_in_place(client, recipe, content, operation, fmt="json"):
    return client.put(address(recipe, "/interchange"), json={
        "operation_id": operation, "base_revision": recipe["revision_id"], "format": fmt, "content": content})


def edit_preview(client, recipe, content, fmt="json"):
    return client.post("/api/interchange/preview", json={
        "format": fmt, "content": content, "mode": "edit", "recipe_id": recipe["id"]}).json()


def review(client, *uses):
    return client.post("/api/components/review", json={"components": list(uses)}).json()["links"]


def test_promoted_use_survives_edit_but_copy_needs_relink(platform):
    client = platform.register()
    recipe(client, "other", {"title": "Other", "outputs": [{"label": "Sauce"}]})
    saved, parent, child = promoted(client)
    [original] = parent["document"]["components"]
    content = exported(client, parent, "yaml")
    for private in (child["id"], child["revision_id"], saved["output_id"], "tomatoes", STEPS[0]):
        assert private not in content

    relabelled = content.replace("label: Sauce\n", "label: Filling\n")
    payload = yaml.safe_load(relabelled)
    assert payload["components"] == [{**{k: original[k] for k in ("id", "amount", "unit", "action_id")},
                                      "label": "Filling"}]
    response = edit_in_place(client, parent, relabelled, "relabel", "yaml")
    assert response.status_code == 200, response.text
    head = opened(client, parent["id"])
    [kept] = head["document"]["components"]
    assert kept == {**original, "label": "Filling"}
    assert head["document"]["engineering"] == parent["document"]["engineering"]
    [state] = review(client, kept)
    assert state["flags"] == [] and state["reviewed"]["revision_id"] == child["revision_id"]
    assert state["reviewed"]["output"] == child["document"]["outputs"][0]

    body = {"format": "yaml", "content": relabelled}
    shown = client.post("/api/interchange/preview", json={**body, "mode": "import"}).json()
    assert shown["summary"]["unlinked_components_count"] == 1
    imported = client.post("/api/interchange/import", json={**body, "operation_id": "copy"})
    assert imported.status_code == 201, imported.text
    document = imported.json()["document"]
    [unlinked] = document["components"]
    assert unlinked["id"] != original["id"]
    assert set(unlinked) == {"id", "label", "amount", "unit", "action_id"}
    [layer] = document["engineering"]["actions"]
    assert unlinked["action_id"] == layer["id"] != original["action_id"]
    assert review(client, unlinked)[0]["flags"] == ["unlinked"]


def two_layers(client):
    """Two parent actions take from one group, so one promotion makes two identically labelled uses."""
    document = lasagna()
    document["steps"].append({"id": "temp:topping", "text": "Top with the sauce [S].", "group": "temp:s-assemble"})
    bottom = document["engineering"]["actions"][2]
    bottom.update(id="bottom", label="Bottom")
    bottom["inputs"][1]["quantity"] = "150"
    document["engineering"]["actions"].append(
        action("top", "temp:topping", taken("output", "sauce", quantity="250", reference="S")))
    handoffs = [{**HANDOFF, "action_id": "bottom", "amount": "150"}, {**HANDOFF, "action_id": "top", "amount": "250"}]
    parent = recipe(client, document=document)
    return promoted(client, parent, handoffs=handoffs)


def test_reordered_identical_labels_keep_their_links(platform):
    client = platform.register()
    saved, parent, _ = two_layers(client)
    first, second = parent["document"]["components"]
    assert first["label"] == second["label"] == "Sauce"
    assert saved["use_ids"] == [first["id"], second["id"]]
    payload = json.loads(exported(client, parent))
    payload["components"].reverse()

    response = edit_in_place(client, parent, json.dumps(payload), "reorder")

    assert response.status_code == 200, response.text
    assert opened(client, parent["id"])["document"]["components"] == [second, first]


@pytest.mark.parametrize("fmt", ["yaml", "json"])
def test_unchanged_export_creates_no_revision(platform, fmt):
    client = platform.register()
    document = lasagna()
    document["ingredients"][2]["optional"] = True
    parent = recipe(client, document=document)
    _, kept, child = promoted(client, parent)

    for target in (kept, child):
        response = edit_in_place(client, target, exported(client, target, fmt), "same-" + target["id"], fmt)
        assert response.status_code == 200, response.text
        assert opened(client, target["id"]) == target
    assert kept["document"]["ingredients"][0]["optional"] is True


def test_duplicate_stale_and_foreign_edits_are_refused(platform):
    client, bob = platform.register(), platform.register("bob")
    theirs = recipe(bob, "bob", {"title": "Stew", "outputs": [{"label": "Stew"}]})
    _, parent, child = promoted(client)
    [used] = parent["document"]["components"]
    payload = json.loads(exported(client, parent))
    before = everything(platform.app)

    twice = json.dumps({**payload, "components": payload["components"] * 2})
    assert edit_preview(client, parent, twice)["valid"] is False
    assert edit_in_place(client, parent, twice, "twice").status_code == 422
    foreign = relinked_to(client, parent, theirs, used["id"], action_id=used["action_id"])
    by_file = json.dumps({**payload, "components": [{**foreign}]})
    assert edit_in_place(client, parent, by_file, "file").status_code == 404
    assert save_parent(client, parent, {**parent["document"], "components": [foreign]}, "put").status_code == 404
    assert everything(platform.app) == before

    newer = save_parent(client, parent, {**parent["document"], "components": [{**used, "amount": "300"}]}).json()
    stale = edit_in_place(client, parent, json.dumps(payload), "stale")
    assert stale.status_code == 409, stale.text
    assert opened(client, parent["id"]) == fixtures.recipe_of(newer)


def test_relink_rejects_a_cycle_then_resolves(platform):
    client = platform.register()
    _, parent, child = promoted(client)
    content = exported(client, parent)
    copy = client.post("/api/interchange/import", json={
        "operation_id": "copy", "format": "json", "content": content}).json()
    copy = opened(client, copy["id"])
    [unlinked] = copy["document"]["components"]
    linked_child = {**child["document"], "components": [relinked_to(client, child, copy)]}
    child = save_parent(client, child, linked_child, "loop").json()
    relinked = {**copy["document"], "components": [relinked_to(client, copy, child, unlinked["id"],
                                                                action_id=unlinked["action_id"])]}

    refused = save_parent(client, copy, relinked, "cycle")
    assert refused.status_code == 422, refused.text
    assert refused.json()["detail"]["message"] == "Recipe links form a cycle: Lasagna → Tomato sauce → Lasagna"

    unlooped = {**child["document"]}
    del unlooped["components"]
    child = save_parent(client, child, unlooped, "unloop").json()
    relinked["components"][0]["revision_id"] = child["revision_id"]
    assert save_parent(client, copy, relinked, "relink").status_code == 200
    [link] = opened(client, copy["id"])["document"]["components"]
    [state] = review(client, link)
    assert state["flags"] == [] and state["current"]["title"] == "Tomato sauce"


@pytest.mark.parametrize("change, message", [
    (lambda payload: payload.pop("components"), "Sauce loses its linked recipe"),
    (lambda payload: payload["components"][0].pop("id"), "Sauce loses its linked recipe"),
    (lambda payload: payload["components"][0].pop("action_id"), "Sauce loses its consuming action"),
])
def test_edit_preview_names_uses_that_lose_links(platform, change, message):
    client = platform.register()
    _, parent, _ = promoted(client)
    payload = json.loads(exported(client, parent))
    change(payload)

    shown = edit_preview(client, parent, json.dumps(payload))

    assert shown["valid"], shown
    assert message in shown["broken_links"]
    assert opened(client, parent["id"]) == parent


def test_restoring_a_foreign_link_is_refused(platform):
    client, bob = platform.register(), platform.register("bob")
    theirs = recipe(bob, "bob", {"title": "Stew"})
    _, parent, child = promoted(client)
    unlinked = {**parent["document"]}
    del unlinked["components"]
    head = save_parent(client, parent, unlinked).json()
    give(platform.app, "recipes", child["id"], theirs["id"])
    before = everything(platform.app)

    refused = lifecycle(client, head, "restore", "restore", revision_id=parent["revision_id"])

    assert refused.status_code == 404 and refused.json()["detail"]["message"] == "Linked recipe not found"
    assert opened(client, parent["id"]) == fixtures.recipe_of(head)
    assert everything(platform.app) == before
