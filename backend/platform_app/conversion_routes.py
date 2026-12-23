"""Conversion review routes."""
from fastapi import Depends

from platform_app import conversion, conversion_generate
from platform_app.database import read_transaction


def install(app, authenticate, engine, provider, worker_status):
    """`worker_status()` is passed in because the worker imports the conversion handler."""

    def live(actor, view):
        """Added to every review outside the saved reply, so a replay reports what holds now."""
        return {**view, "local": {**conversion_generate.local(engine, actor, view["id"], provider),
                                  "worker": worker_status()}}

    @app.get("/api/recipes/{recipe_id}/conversions")
    def list_conversions(recipe_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            views = conversion.listing(connection, actor, recipe_id)
        return {"engineering_conversions": [live(actor, view) for view in views]}

    @app.post("/api/recipes/{recipe_id}/conversions", status_code=201)
    def open_conversion(recipe_id: str, payload: conversion.Create, actor=Depends(authenticate)):
        return live(actor, conversion.create(engine, actor, recipe_id, payload))

    @app.get("/api/conversions/{conversion_id}")
    def read_conversion(conversion_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            view = conversion.read(connection, actor, conversion_id)
        return live(actor, view)

    @app.post("/api/conversions/{conversion_id}/generate")
    def generate_conversion(
            conversion_id: str, payload: conversion_generate.Generate, actor=Depends(authenticate)):
        return live(actor, conversion_generate.request(engine, actor, conversion_id, payload, provider))

    @app.post("/api/conversions/{conversion_id}/generate/cancel")
    def cancel_generation(conversion_id: str, payload: conversion_generate.Cancel, actor=Depends(authenticate)):
        return live(actor, conversion_generate.cancel(engine, actor, conversion_id, payload))

    @app.post("/api/conversions/{conversion_id}/availability")
    def check_availability(conversion_id: str, payload: conversion_generate.Probe, actor=Depends(authenticate)):
        return conversion_generate.availability(engine, actor, conversion_id, provider)

    @app.patch("/api/conversions/{conversion_id}")
    def change_conversion(conversion_id: str, payload: conversion.Change, actor=Depends(authenticate)):
        return live(actor, conversion.change(engine, actor, conversion_id, payload))

    @app.post("/api/conversions/{conversion_id}/transfer/preview")
    def preview_conversion_transfer(
            conversion_id: str, payload: conversion.TransferPreview, actor=Depends(authenticate)):
        return conversion.preview_transfer(engine, actor, conversion_id, payload)

    @app.post("/api/conversions/{conversion_id}/transfer", status_code=201)
    def transfer_conversion(conversion_id: str, payload: conversion.Transfer, actor=Depends(authenticate)):
        return live(actor, conversion.transfer(engine, actor, conversion_id, payload))

    @app.post("/api/conversions/{conversion_id}/approve")
    def approve_conversion(conversion_id: str, payload: conversion.Decision, actor=Depends(authenticate)):
        return live(actor, conversion.decide(engine, actor, conversion_id, payload, "approve"))

    @app.post("/api/conversions/{conversion_id}/reject")
    def reject_conversion(conversion_id: str, payload: conversion.Decision, actor=Depends(authenticate)):
        return live(actor, conversion.decide(engine, actor, conversion_id, payload, "reject"))

    @app.post("/api/conversions/{conversion_id}/cancel")
    def cancel_conversion(conversion_id: str, payload: conversion.Decision, actor=Depends(authenticate)):
        return live(actor, conversion.decide(engine, actor, conversion_id, payload, "cancel"))
