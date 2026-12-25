"""Routes for reading one stored page with the local queue."""
from fastapi import Depends

from platform_app import image_replies as replies, recognition


def install(app, authenticate, engine, provider):
    @app.post("/api/image-sources/{source_id}/recognize", responses={200: {"model": replies.AskedReading}})
    def recognize_image(source_id: str, payload: recognition.Recognize, actor=Depends(authenticate)):
        return recognition.request(engine, actor, source_id, payload, provider)

    @app.post("/api/image-sources/{source_id}/recognize/cancel", responses={200: {"model": replies.AskedReading}})
    def cancel_recognition(source_id: str, payload: recognition.Cancel, actor=Depends(authenticate)):
        return recognition.cancel(engine, actor, source_id, payload)

    @app.post("/api/image-sources/{source_id}/recognize/accept", responses={200: {"model": replies.AskedReading}})
    def accept_reading(source_id: str, payload: recognition.Accept, actor=Depends(authenticate)):
        return recognition.accept(engine, actor, source_id, payload)

    @app.post("/api/image-sources/{source_id}/availability", responses={200: {"model": replies.QueueAvailability}})
    def check_image_availability(source_id: str, payload: recognition.Probe, actor=Depends(authenticate)):
        return recognition.availability(engine, actor, source_id, provider)
