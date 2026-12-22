"""Conversion review routes."""
from fastapi import Depends

from platform_app import conversion
from platform_app.database import read_transaction


def install(app, authenticate, engine):
    @app.get("/api/recipes/{recipe_id}/conversions")
    def list_conversions(recipe_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return conversion.listing(connection, actor, recipe_id)

    @app.post("/api/recipes/{recipe_id}/conversions", status_code=201)
    def open_conversion(recipe_id: str, payload: conversion.Create, actor=Depends(authenticate)):
        return conversion.create(engine, actor, recipe_id, payload)

    @app.get("/api/conversions/{conversion_id}")
    def read_conversion(conversion_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return conversion.read(connection, actor, conversion_id)

    @app.patch("/api/conversions/{conversion_id}")
    def change_conversion(conversion_id: str, payload: conversion.Change, actor=Depends(authenticate)):
        return conversion.change(engine, actor, conversion_id, payload)

    @app.post("/api/conversions/{conversion_id}/transfer/preview")
    def preview_conversion_transfer(
            conversion_id: str, payload: conversion.TransferPreview, actor=Depends(authenticate)):
        return conversion.preview_transfer(engine, actor, conversion_id, payload)

    @app.post("/api/conversions/{conversion_id}/transfer", status_code=201)
    def transfer_conversion(conversion_id: str, payload: conversion.Transfer, actor=Depends(authenticate)):
        return conversion.transfer(engine, actor, conversion_id, payload)

    @app.post("/api/conversions/{conversion_id}/decision")
    def decide_conversion(conversion_id: str, payload: conversion.Decision, actor=Depends(authenticate)):
        return conversion.decide(engine, actor, conversion_id, payload)
