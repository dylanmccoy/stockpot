"""Private platform application. Run with an explicit, new database path."""

import os
import time
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from platform_app import (
    account_routes,
    buy_soon,
    catalog_routes,
    challenges,
    conversion_routes,
    cook_routes,
    cook_sessions_routes,
    dinner_ideas,
    evaluation_bundle,
    evaluation_import,
    evaluation_runs,
    food_resolution,
    groceries,
    health,
    image_source,
    import_links,
    import_routes,
    ingredient_backup,
    interchange_routes,
    kept_results,
    learning,
    line_food,
    meal_completion_routes,
    meals_routes,
    measurement_routes,
    planned_meals,
    preference_routes,
    promotion,
    prompt_exchange_routes,
    qualification,
    queue_client,
    recipe_pictures,
    recipe_routes,
    recipe_tags,
    recognition_routes,
    refusals,
    regeneration,
    shopping,
    shopping_purchases,
    shopping_recipes,
    stock_routes,
    training_export,
    updates,
)
from platform_app.database import open_database
from platform_app.worker import worker_status

def create_app(path: Path, registration_code: str | None = None, frontend_dist: Path | None = None, *,
               inference: queue_client.Provider | None = None, clock=time.time, updates_folder: Path | None = None):
    path = path.resolve()
    engine = open_database(path)
    ingredient_backup.load()  # Now, so that no cook waits for it.
    app = FastAPI(title="Stockpot platform", lifespan=import_links.running)
    app.state.engine = engine
    app.state.kept = kept = kept_results.KeptResults()
    refusals.install(app)

    authenticate = account_routes.install(app, engine, registration_code, clock)
    # Each feature module registers its own routes. Add a feature with one line here.
    health.install(app, engine, registration_code)
    recipe_routes.install(app, authenticate, engine, kept)
    recipe_pictures.install(app, authenticate, engine)
    recipe_tags.install(app, authenticate, engine)
    preference_routes.install(app, authenticate, engine)
    measurement_routes.install(app, authenticate, engine)
    promotion.install(app, authenticate, engine)
    food_resolution.install(app, authenticate, engine, inference, lambda: worker_status(path))
    line_food.install(app, authenticate, engine, inference, lambda: worker_status(path))
    cook_routes.install(app, authenticate, engine)
    meals_routes.install(app, authenticate, engine)
    planned_meals.install(app, authenticate, engine)
    cook_sessions_routes.install(app, authenticate, engine, clock)
    meal_completion_routes.install(app, authenticate, engine, clock)
    conversion_routes.install(app, authenticate, engine, inference, lambda: worker_status(path))
    import_routes.install(app, authenticate, engine, path, inference, clock)
    regeneration.install(app, authenticate, engine, inference)
    interchange_routes.install(app, authenticate, engine)
    prompt_exchange_routes.install(app, authenticate, engine)
    catalog_routes.install(app, authenticate, engine)
    image_source.install(app, authenticate, engine, inference, lambda: worker_status(path))
    recognition_routes.install(app, authenticate, engine, inference)
    stock_routes.install(app, authenticate, engine)
    groceries.install(app, authenticate, engine)
    shopping.install(app, authenticate, engine)
    shopping_purchases.install(app, authenticate, engine)
    shopping_recipes.install(app, authenticate, engine)
    buy_soon.install(app, authenticate, engine, kept)
    dinner_ideas.install(app, authenticate, engine, kept)
    learning.install(app, authenticate, engine)
    evaluation_runs.install(app, authenticate, engine, inference, lambda: worker_status(path))
    evaluation_bundle.install(app, authenticate, engine)
    evaluation_import.install(app, authenticate, engine)
    qualification.install(app, authenticate, engine)
    training_export.install(app, authenticate, engine)
    challenges.install(app, authenticate, engine)
    updates.install(app, authenticate, engine, updates_folder, clock)

    if frontend_dist is not None:
        if not (frontend_dist / "platform.html").is_file():
            raise RuntimeError("Build the platform frontend before serving it")
        app.mount("/assets", StaticFiles(directory=frontend_dist / "assets"), name="platform-assets")

        def page():
            # Asked again each time, as an old copy would name files that an update has replaced.
            return FileResponse(frontend_dist / "platform.html", headers={"Cache-Control": "no-cache"})

        app.get("/", include_in_schema=False)(page)
        missing = app.router.default

        async def frontend(scope, receive, send):
            """What no route answers. A route for every path would change what a wrong method or a slash gets."""
            place = scope["path"].split("/")[1:2]
            is_page = scope["type"] == "http" and scope["method"] == "GET" and place not in (["api"], ["assets"])
            await (page() if is_page else missing)(scope, receive, send)

        app.router.default = frontend

    return app


def from_environment():
    path = os.environ.get("STOCKPOT_PLATFORM_DB")
    if not path:
        raise RuntimeError("Set STOCKPOT_PLATFORM_DB to a separate platform database path")
    dist, folder = os.environ.get("STOCKPOT_PLATFORM_FRONTEND"), os.environ.get("STOCKPOT_PLATFORM_UPDATES")
    return create_app(Path(path), os.environ.get("STOCKPOT_PLATFORM_REGISTRATION_CODE"), Path(dist) if dist else None,
                      inference=queue_client.from_environment(), updates_folder=Path(folder) if folder else None)
