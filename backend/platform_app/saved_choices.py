"""What a cook chose for a recipe, as one dish to cook, to judge or to buy for.

A saved plan holds the food that stock picked for a line that nobody decided. That is no choice of the cook, so a dish
leaves the line open and stock picks again. Whether an optional line is in or out counts as decided: the cook saw it so.
"""
from platform_app import component_batches, cook_plan, cook_sessions, food_redirects, meals
from platform_app.ingredient_models import requirements


def dish(household, identity, recipe_id, revision_id, document, scale, chosen):
    """`chosen` has the `selections` and `component_choices` of a plan for this document.

    A choice for a linked recipe that no longer fits is left out, as when a saved meal is cooked. The warnings name that recipe.
    """
    first = {need["id"]: need["choices"][0]["id"] for _, need in requirements(document)}
    optional = cook_plan.optional_lines(document)
    selections = {}
    for name, selection in (chosen.get("selections") or {}).items():
        if name in first and not selection["explicit"]:
            selection = {**selection, "choice_id": first[name], "stock_food_id": None}
        if name in optional:
            selection = {**selection, "inclusion_explicit": True}
        selections[name] = selection
    choices = chosen.get("component_choices") or []
    lost = component_batches.misfits(household, document, choices) if choices else []
    made = meals.Dish.model_validate({
        "id": identity, "recipe_id": recipe_id, "revision_id": revision_id, "selections": selections,
        "component_choices": [choice for choice in choices if choice["path"] not in lost]})
    # The scale was checked before. Written as a fraction it can be longer than what a request may send.
    return made.model_copy(update={"factor": scale})


def saved(connection, actor, recipe_id):
    """This cook's plan for the recipe as it is now, or None. One for an earlier revision never counts."""
    plan = cook_plan.open_plan(connection, actor, recipe_id)
    return plan if plan.version and plan.revision_id == plan.recipe["revision_id"] else None


def of_cook(connection, actor, cook_session_id, recipe_id):
    """The revision and the foods that a cook uses for a recipe, all as if somebody chose them. None without a dish of it."""
    snapshot = cook_sessions.snapshot(connection, actor, cook_session_id)
    made = next((each for each in snapshot["dishes"] if each["recipe_id"] == recipe_id), None)
    if not made:
        return None

    def settled(selections, without=()):
        return {name: {**each, "explicit": True} for name, each in selections.items() if name not in without}
    choices = {tuple(choice["path"]): choice for choice in made["component_choices"]}
    for batch in made["batches"]:
        # Naming a line that waits for its amount would confirm it.
        waiting = {line["requirement_id"] for line in batch["inputs"] if line["pending"]}
        for path in batch["paths"]:
            choice = choices.get(tuple(path)) or {name: batch[name] for name in ("revision_id", "output_id")}
            choices[tuple(path)] = {**choice, "path": path, "selections": {
                **choice.get("selections", {}), **settled(batch.get("selections") or {}, waiting)}}
    redirects = food_redirects.saved(connection, actor["household_id"])
    return food_redirects.live_picks(redirects, {
        "revision_id": made["revision_id"], "selections": settled(made["selections"]), "component_choices": [*choices.values()]})
