"""Household measurement evidence and accounting routes."""
from fastapi import Depends, HTTPException, Query

from platform_app import food_redirects, preferences, stock_check
from platform_app.database import read_transaction
from platform_app.measurement_evidence import (
    AccountingList, AccountingPreference, CandidateList, EvidenceList, ObservationInput, SavedAccounting, SavedEvidence,
    list_evidence, recipe_candidates, save_accounting, save_evidence, usable_evidence,
)
from platform_app.measurements import Presentation, ShownMeasurements, ShownTemperature, SumRequest, Temperature, present, present_temperature
from platform_app.preference_subjects import PERSONAL_UNITS
from platform_app.recipes import read_recipe
from platform_app.stale import recipe_changed
from platform_app.units import sum_amounts


def install(app, authenticate, engine):
    @app.get("/api/measurements/accounting", responses={200: {"model": AccountingList}})
    def accounting_preferences(actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return {"preferences": preferences.accounting_units(connection, actor)}

    @app.post("/api/measurements/accounting", responses={200: {"model": SavedAccounting}})
    def remember_accounting(payload: AccountingPreference, actor=Depends(authenticate)):
        return save_accounting(engine, actor, payload)

    @app.get("/api/measurements/evidence", responses={200: {"model": EvidenceList}})
    def measurement_evidence(food: str | None = Query(default=None, max_length=300), actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return {"evidence": list_evidence(connection, actor, food)}

    @app.post("/api/measurements/evidence", responses={200: {"model": SavedEvidence}})
    def record_measurement_evidence(payload: ObservationInput, actor=Depends(authenticate)):
        return save_evidence(engine, actor, payload)

    @app.get("/api/measurements/candidates", responses={200: {"model": CandidateList}})
    def measurement_candidates(actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return {"candidates": recipe_candidates(connection, actor)}

    @app.post("/api/measurements/temperature", responses={200: {"model": ShownTemperature}})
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

    @app.post("/api/recipes/{recipe_id}/measurements", responses={200: {"model": ShownMeasurements}})
    def recipe_measurements(recipe_id: str, payload: Presentation, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            recipe = read_recipe(connection, actor, recipe_id)
            if payload.base_revision is not None and payload.base_revision != recipe["revision_id"]:
                raise recipe_changed(recipe)
            records = usable_evidence(connection, actor)
            accounting = preferences.accounting_units(connection, actor) if payload.accounting else []
            display = preferences.read(connection, actor, "display.personal_units")
            if payload.personal is not None:
                # Units being tried out stand in for the ones this person saved.
                display = display.with_saved(PERSONAL_UNITS, payload.personal)
            try:
                return present(food_redirects.live_document(display.redirects, recipe["document"]), payload, records, accounting, display,
                               stock_check.shown_conversion)
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from exc
