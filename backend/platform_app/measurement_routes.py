"""Household measurement evidence and accounting routes."""
from fastapi import Depends, Query

from platform_app.database import read_transaction
from platform_app.measurement_evidence import (
    AccountingPreference, ObservationInput, list_evidence, read_accounting, save_accounting, save_evidence,
)


def install(app, authenticate, engine):
    @app.get("/api/measurements/accounting")
    def accounting_preferences(actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return read_accounting(connection, actor)

    @app.post("/api/measurements/accounting")
    def remember_accounting(payload: AccountingPreference, actor=Depends(authenticate)):
        return save_accounting(engine, actor, payload)

    @app.get("/api/measurements/evidence")
    def measurement_evidence(food: str | None = Query(default=None, max_length=300), actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return list_evidence(connection, actor, food)

    @app.post("/api/measurements/evidence")
    def record_measurement_evidence(payload: ObservationInput, actor=Depends(authenticate)):
        return save_evidence(engine, actor, payload)
