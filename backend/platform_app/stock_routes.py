"""Authenticated stock API. All mutations are scoped and retry safe."""
from fastapi import Depends, Query

from platform_app import stock, stock_settings
from platform_app.database import read_transaction
from platform_app.persistence import execute


def install(app, authenticate, engine):
    @app.get("/api/stock")
    def inventory(q: str = Query(default="", max_length=300), include_empty: bool = False,
                  actor=Depends(authenticate)):
        h = actor["household_id"]
        with read_transaction(engine) as c:
            foods = execute(c, """SELECT * FROM foods WHERE (household_id IS NULL OR household_id=:h)
                AND instr(lower(name),lower(:q))>0 ORDER BY name,id""", h=h, q=q).mappings()
            result = []
            for food in foods:
                mode, origin, _ = stock.setting(c, h, food["id"])
                rows = [dict(r) for r in execute(c, """SELECT * FROM stock_balances
                    WHERE household_id=:h AND food_id=:f ORDER BY unit,state,basis""", h=h, f=food["id"]).mappings()]
                active = [r for r in rows if (r["unit"] == "presence") == (mode == "presence")]
                if include_empty or (mode == "quantity" and any(not r["stale"] and r["value"] != "0" for r in active)) or (
                    mode == "presence" and any(not r["stale"] and r["value"] in ("available", "low", "out", "unknown") for r in active)):
                    result.append(dict(id=food["id"], name=food["name"], form=food["form"], category_id=food["category_id"],
                                       mode=mode, origin=origin, balances=active if mode in ("quantity", "presence") else []))
            return result

    @app.get("/api/stock/history/{food_id}")
    def history(food_id: str, actor=Depends(authenticate)):
        h = actor["household_id"]
        with read_transaction(engine) as c:
            stock.setting(c, h, food_id)
            return [dict(r) for r in execute(c, """SELECT sc.*,u.username AS actor,
                (SELECT id FROM stock_changes rev WHERE rev.reverses_id=sc.id) AS reversed_by
                FROM stock_changes sc JOIN users u ON u.id=sc.actor_id
                WHERE sc.household_id=:h AND sc.food_id=:f ORDER BY sc.sequence DESC""", h=h, f=food_id).mappings()]

    @app.post("/api/stock/change")
    def change(payload: stock.Change, actor=Depends(authenticate)):
        return stock.mutate(engine, actor, payload, "stock." + payload.action,
                            lambda c: stock.change(c, actor, payload))

    @app.post("/api/stock/settings/preview")
    def preview(payload: stock_settings.Preview, actor=Depends(authenticate)):
        with read_transaction(engine) as c:
            return stock_settings.preview(c, actor["household_id"], payload)

    @app.post("/api/stock/settings")
    def setting(payload: stock_settings.SettingChange, actor=Depends(authenticate)):
        return stock.mutate(engine, actor, payload, "stock.setting",
                            lambda c: stock_settings.apply(c, actor, payload))
