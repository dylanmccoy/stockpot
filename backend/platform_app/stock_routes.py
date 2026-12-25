"""Authenticated stock API. All mutations are scoped and retry safe."""
from fractions import Fraction
from typing import Annotated, Literal, NotRequired, TypedDict

from fastapi import Depends, Query
from pydantic import Field

from platform_app import food_redirects, groceries, stock, stock_packages, stock_settings
from platform_app.database import read_transaction
from platform_app.persistence import encode, execute

Origin = Literal["food", "category", "manual", "manual_category", "learned", "learned_category", "curated", "unknown"]


# What the routes reply. These only document, as in measurement_evidence.py.
class Balance(TypedDict):
    household_id: str
    food_id: str
    unit: Annotated[str, Field(description="`presence` for a food tracked by level.")]
    state: str
    basis: str
    value: Annotated[str, Field(description="An exact amount, such as 1/3, or the word for a level.")]
    estimated: int
    version: int
    stale: Annotated[int, Field(description="1 when it needs a count.")]
    level: Annotated[float | None, Field(description="How full it is, from 0 to 1. Null for a level and where nobody knows.")]


class RememberedSize(TypedDict):
    unit: str
    state: str
    basis: str
    size: str
    version: int


class StockedFood(TypedDict):
    id: str
    name: str
    form: str
    category_id: str | None
    mode: stock.Mode
    origin: Origin
    balances: list[Balance]
    states: list[stock.Presence]
    package_sizes: list[RememberedSize]
    recorded: Annotated[bool, Field(description="Whether a change to its stock still counts. A change of tracking is none.")]


class Stock(TypedDict):
    foods: list[StockedFood]


class StockEntry(TypedDict):
    sequence: int
    id: str
    household_id: str
    food_id: str
    unit: Annotated[str, Field(description="`mode` for a change of tracking.")]
    state: str
    basis: str
    mode: stock.Mode
    action: Literal["add", "remove", "recalibrate", "reverse", "mode", "transfer", "transfer_back", "split"]
    before_value: str
    after_value: str
    before_estimated: int
    estimated: int
    version: int
    actor_id: str
    created_at: str
    reason: str
    reverses_id: str | None
    merge_id: str | None
    actor: str
    reversed_by: str | None


class StockHistory(TypedDict):
    changes: Annotated[list[StockEntry], Field(description="Newest first.")]


class StockChanged(TypedDict):
    id: str
    value: str
    unit: str
    state: str
    basis: str
    estimated: bool
    version: int
    alternatives: NotRequired[list[stock.Presence]]


class PackageChecked(StockChanged):
    fraction: Literal["1", "3/4", "1/2", "1/4", "0"]


class AffectedFood(TypedDict):
    id: str
    name: str
    mode: stock.Mode
    next_mode: stock.Mode
    origin: Origin
    overridden: bool
    balance_count: int


class TrackingPreview(TypedDict):
    preview_digest: str
    current: stock.Mode | None
    affected: list[AffectedFood]


class TrackingChanged(TypedDict):
    id: str
    scope: Literal["food", "category"]
    mode: stock.Mode | None
    alternatives: list[str]


def install(app, authenticate, engine):
    @app.get("/api/stock", responses={200: {"model": Stock}})
    def inventory(q: str = Query(default="", max_length=300),
                  view: Literal["available", "low", "out", "unknown", "all"] = "available",
                  actor=Depends(authenticate)):
        h = actor["household_id"]
        with read_transaction(engine) as c:
            tracking = stock.tracking_preferences(c, h)
            named = execute(c, """SELECT id FROM foods WHERE (household_id IS NULL OR household_id=:h)
                AND instr(lower(name),lower(:q))>0""", h=h, q=q).scalars()
            # The name of a retired food finds the one it stands for now.
            foods = execute(c, """SELECT * FROM foods WHERE id IN (SELECT value FROM json_each(:ids)) ORDER BY name,id""",
                            ids=encode([food_redirects.resolve(tracking.redirects, food) for food in named])).mappings()
            held, sizes = {}, {}
            balances = stock.balances(c, h, redirects=tracking.redirects)
            fullness = stock.fullness(c, h, [row for row in balances if row["unit"] != "presence"], tracking.redirects)

            def level_of(row):
                level = fullness.get((row["food_id"], row["unit"], row["state"], row["basis"]))
                return None if level is None else float(level)

            recorded = {food_redirects.resolve(tracking.redirects, entry["food_id"])
                        for change in stock.standing_changes(c, h) for entry in change if entry["action"] != "mode"}
            for row in balances:
                held.setdefault(row["food_id"], []).append(row)
            for (food, *_), row in sorted(groceries.defaults(c, h).items()):
                sizes.setdefault(food, []).append({name: row[name] for name in ("unit", "state", "basis", "size", "version")})
            result = []
            for food in foods:
                mode, origin, _ = stock.setting(c, h, food["id"], tracking)
                rows = held.get(food["id"], [])
                active = [{**r, "level": level_of(r)} for r in rows if (r["unit"] == "presence") == (mode == "presence")]
                if mode not in ("quantity", "presence"):
                    active = []
                current = [r for r in active if not r["stale"]]
                if mode == "quantity":
                    states = {"available" if Fraction(r["value"]) > 0 else "out" for r in current}
                elif mode == "presence":
                    states = {r["value"] for r in current}
                else:
                    states = set()
                if mode in ("quantity", "presence") and (not current or any(r["stale"] for r in active)):
                    states.add("unknown")
                visible = view == "all" or (view == "available" and bool(states & {*stock.ON_HAND, "low"})) or view in states
                if visible:
                    result.append(dict(id=food["id"], name=food["name"], form=food["form"], category_id=food["category_id"],
                                       mode=mode, origin=origin, balances=active, states=sorted(states),
                                       package_sizes=sizes.get(food["id"], []), recorded=food["id"] in recorded))
            return {"foods": result}

    @app.get("/api/stock/history/{food_id}", responses={200: {"model": StockHistory}})
    def history(food_id: str, actor=Depends(authenticate)):
        h = actor["household_id"]
        with read_transaction(engine) as c:
            stock.setting(c, h, food_id)
            foods = food_redirects.alike(food_redirects.saved(c, h), food_id)
            # `first_id` only joins the entries of one change for an undo.
            return {"changes": [{name: value for name, value in r.items() if name != "first_id"}
                                for r in execute(c, """SELECT sc.*,u.username AS actor,
                (SELECT id FROM stock_changes rev WHERE rev.reverses_id=sc.id) AS reversed_by
                FROM stock_changes sc JOIN users u ON u.id=sc.actor_id
                WHERE sc.household_id=:h AND sc.food_id IN (SELECT value FROM json_each(:foods))
                ORDER BY sc.sequence DESC""", h=h, foods=encode(foods)).mappings()]}

    @app.post("/api/stock/change", responses={200: {"model": StockChanged}})
    def change(payload: stock.Change, actor=Depends(authenticate)):
        return stock.mutate(engine, actor, payload, "stock." + payload.action,
                            lambda c: stock.change(c, actor, payload))

    @app.post("/api/stock/recalibrate-package", responses={200: {"model": PackageChecked}})
    def recalibrate_by_package(payload: stock_packages.Recalibrate, actor=Depends(authenticate)):
        return stock.mutate(engine, actor, payload, "stock.recalibrate-package",
                            lambda c: stock_packages.package_check(c, actor, payload))

    @app.post("/api/stock/settings/preview", responses={200: {"model": TrackingPreview}})
    def preview(payload: stock_settings.Preview, actor=Depends(authenticate)):
        with read_transaction(engine) as c:
            return stock_settings.preview(c, actor["household_id"], payload)

    @app.post("/api/stock/settings", responses={200: {"model": TrackingChanged}})
    def setting(payload: stock_settings.SettingChange, actor=Depends(authenticate)):
        return stock.mutate(engine, actor, payload, "stock.setting",
                            lambda c: stock_settings.apply(c, actor, payload))
