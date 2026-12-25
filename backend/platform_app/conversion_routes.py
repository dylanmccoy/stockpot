"""Conversion review routes."""
from typing import Any

from fastapi import Depends

from platform_app import conversion, conversion_generate
from platform_app.conversion_replies import ReadReview, ReviewList, TransferComparison
from platform_app.database import read_transaction


def install(app, authenticate, engine, provider, worker_status):
    """`worker_status()` is passed in because the worker imports the conversion handler."""
    review: dict[int | str, dict[str, Any]] = {200: {"model": ReadReview}}
    opened: dict[int | str, dict[str, Any]] = {201: {"model": ReadReview}}

    def live(actor, view):
        """Added to every review outside the saved reply, so a replay reports what holds now."""
        return {**view, "local": {**conversion_generate.local(engine, actor, view["id"], provider),
                                  "worker": worker_status()}}

    @app.get("/api/recipes/{recipe_id}/engineering-conversions", responses={200: {"model": ReviewList}})
    def list_conversions(recipe_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return {"engineering_conversions": conversion.listing(connection, actor, recipe_id),
                    "local": {**conversion_generate.for_recipe(connection, actor, recipe_id, provider),
                              "worker": worker_status()}}

    @app.post("/api/recipes/{recipe_id}/engineering-conversions", status_code=201, responses=opened)
    def open_conversion(recipe_id: str, payload: conversion.Create, actor=Depends(authenticate)):
        return live(actor, conversion.create(engine, actor, recipe_id, payload))

    @app.get("/api/engineering-conversions/{engineering_conversion_id}", responses=review)
    def read_conversion(engineering_conversion_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            view = conversion.read(connection, actor, engineering_conversion_id)
        return live(actor, view)

    @app.post("/api/engineering-conversions/{engineering_conversion_id}/generate", responses=review)
    def generate_conversion(
            engineering_conversion_id: str, payload: conversion_generate.Generate, actor=Depends(authenticate)):
        return live(actor, conversion_generate.request(engine, actor, engineering_conversion_id, payload, provider))

    @app.post("/api/engineering-conversions/{engineering_conversion_id}/generate/cancel", responses=review)
    def cancel_generation(engineering_conversion_id: str, payload: conversion_generate.Cancel, actor=Depends(authenticate)):
        return live(actor, conversion_generate.cancel(engine, actor, engineering_conversion_id, payload))

    @app.post("/api/engineering-conversions/{engineering_conversion_id}/availability")
    def check_availability(engineering_conversion_id: str, payload: conversion_generate.Probe, actor=Depends(authenticate)):
        return conversion_generate.availability(engine, actor, engineering_conversion_id, provider)

    @app.patch("/api/engineering-conversions/{engineering_conversion_id}", responses=review)
    def change_conversion(engineering_conversion_id: str, payload: conversion.Change, actor=Depends(authenticate)):
        return live(actor, conversion.change(engine, actor, engineering_conversion_id, payload))

    @app.post("/api/engineering-conversions/{engineering_conversion_id}/transfer/preview",
              responses={200: {"model": TransferComparison}})
    def preview_conversion_transfer(
            engineering_conversion_id: str, payload: conversion.TransferPreview, actor=Depends(authenticate)):
        return conversion.preview_transfer(engine, actor, engineering_conversion_id, payload)

    @app.post("/api/engineering-conversions/{engineering_conversion_id}/transfer", status_code=201, responses=opened)
    def transfer_conversion(engineering_conversion_id: str, payload: conversion.Transfer, actor=Depends(authenticate)):
        return live(actor, conversion.transfer(engine, actor, engineering_conversion_id, payload))

    @app.post("/api/engineering-conversions/{engineering_conversion_id}/approve", responses=review)
    def approve_conversion(engineering_conversion_id: str, payload: conversion.Acceptance, actor=Depends(authenticate)):
        return live(actor, conversion.decide(engine, actor, engineering_conversion_id, payload, "approve"))

    @app.post("/api/engineering-conversions/{engineering_conversion_id}/reject", responses=review)
    def reject_conversion(engineering_conversion_id: str, payload: conversion.Rejection, actor=Depends(authenticate)):
        return live(actor, conversion.decide(engine, actor, engineering_conversion_id, payload, "reject"))

    @app.post("/api/engineering-conversions/{engineering_conversion_id}/cancel", responses=review)
    def cancel_conversion(engineering_conversion_id: str, payload: conversion.Decision, actor=Depends(authenticate)):
        return live(actor, conversion.decide(engine, actor, engineering_conversion_id, payload, "cancel"))
