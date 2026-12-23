"""Personal view, unit and estimate preference routes."""
from fastapi import Depends, Query

from platform_app import view_preferences
from platform_app.database import read_transaction
from platform_app.measurements import (
    PersonalUnits, TrustedEstimates, read_personal_units, remember_personal_units, save_trusted_estimates,
    trusted_estimates,
)


def install(app, authenticate, engine):
    @app.get("/api/preferences/recipe-view")
    def recipe_view_preference(recipe_id: str | None = Query(default=None, max_length=128), actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return view_preferences.read_view(connection, actor, recipe_id)

    @app.patch("/api/preferences/recipe-view")
    def save_recipe_view_preference(payload: view_preferences.RecipeViewWrite, actor=Depends(authenticate)):
        return view_preferences.save_view(engine, actor, payload)

    @app.get("/api/preferences/kitchen-view")
    def kitchen_view_preference(actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return view_preferences.read_kitchen_view(connection, actor)

    @app.put("/api/preferences/kitchen-view")
    def save_kitchen_view_preference(payload: view_preferences.KitchenViewWrite, actor=Depends(authenticate)):
        return view_preferences.save_kitchen_view(engine, actor, payload)

    @app.get("/api/preferences/diagram-layout")
    def diagram_layout_preference(recipe_id: str = Query(max_length=128), actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return view_preferences.read_diagram_layout(connection, actor, recipe_id)

    @app.put("/api/preferences/diagram-layout")
    def save_diagram_layout_preference(payload: view_preferences.DiagramLayoutWrite, actor=Depends(authenticate)):
        return view_preferences.save_diagram_layout(engine, actor, payload)

    @app.get("/api/preferences/display")
    def personal_display(actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return read_personal_units(connection, actor)

    @app.post("/api/preferences/display")
    def save_personal_display(payload: PersonalUnits, actor=Depends(authenticate)):
        return remember_personal_units(engine, actor, payload)

    @app.get("/api/preferences/trusted-estimates")
    def get_trusted_estimates(actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return trusted_estimates(connection, actor["household_id"])

    @app.post("/api/preferences/trusted-estimates")
    def set_trusted_estimates(payload: TrustedEstimates, actor=Depends(authenticate)):
        return save_trusted_estimates(engine, actor, payload)
