"""Household measurement evidence and accounting routes."""
from fastapi import Depends, HTTPException, Query

from platform_app.database import read_transaction
from platform_app.measurement_evidence import (
    AccountingPreference, ObservationInput, list_evidence, read_accounting, recipe_candidates, save_accounting,
    save_evidence,
)
from platform_app.measurements import (
    Presentation, SumRequest, Temperature, present, present_temperature, read_personal_units,
    scoped_display_preferences, sum_amounts,
)
from platform_app.recipes import read_recipe


def install(app, authenticate, engine):
    @app.get("/api/measurements/accounting")
    def accounting_preferences(actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return {"preferences": read_accounting(connection, actor)}

    @app.post("/api/measurements/accounting")
    def remember_accounting(payload: AccountingPreference, actor=Depends(authenticate)):
        return save_accounting(engine, actor, payload)

    @app.get("/api/measurements/evidence")
    def measurement_evidence(food: str | None = Query(default=None, max_length=300), actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return {"evidence": list_evidence(connection, actor, food)}

    @app.post("/api/measurements/evidence")
    def record_measurement_evidence(payload: ObservationInput, actor=Depends(authenticate)):
        return save_evidence(engine, actor, payload)

    @app.get("/api/measurements/candidates")
    def measurement_candidates(actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return {"candidates": recipe_candidates(connection, actor)}

    @app.post("/api/measurements/temperature")
    def convert_temperature(payload: Temperature, actor=Depends(authenticate)):
        try:
            return present_temperature(payload)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc

    @app.post("/api/measurements/sum")
    def sum_measurements(payload: SumRequest, actor=Depends(authenticate)):
        try:
            return sum_amounts(payload.amounts, payload.convention, payload.target)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc

    @app.post("/api/recipes/{recipe_id}/measurements")
    def recipe_measurements(recipe_id: str, payload: Presentation, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            recipe = read_recipe(connection, actor, recipe_id)
            if payload.revision_id is not None and payload.revision_id != recipe["revision_id"]:
                raise HTTPException(409, {"message": "Recipe changed", "current_revision": recipe["revision_id"]})
            records = list_evidence(connection, actor)
            accounting = read_accounting(connection, actor) if payload.accounting else []
            display, categories = scoped_display_preferences(connection, actor)
            if payload.mode == "personal" and payload.personal is None:
                payload = payload.model_copy(update={"personal": read_personal_units(connection, actor)["mode"]})
        try:
            return present(recipe["document"], payload, records, accounting, display, categories)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
