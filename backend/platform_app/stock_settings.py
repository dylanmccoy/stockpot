"""Stock tracking settings and previews, including bulk category changes."""
from datetime import datetime, timezone
import hashlib

from fastapi import HTTPException
from pydantic import Field
from typing import Literal

from platform_app.catalog import visible
from platform_app.database import one
from platform_app.persistence import encode, execute, uid
from platform_app.stock import Mode, Mutation, default_mode, setting


class SettingChange(Mutation):
    scope: Literal["food", "category"]
    target: str = Field(min_length=1, max_length=128)
    mode: Mode | None
    preview_token: str = Field(min_length=1, max_length=128)


class Preview(Mutation):
    scope: Literal["food", "category"]
    target: str = Field(min_length=1, max_length=128)
    mode: Mode | None


def preview(c, h, p):
    if p.scope == "food":
        foods = [visible(c, "foods", p.target, h)]
    else:
        visible(c, "food_categories", p.target, h)
        foods = list(execute(c, """SELECT * FROM foods WHERE category_id=:t
            AND (household_id IS NULL OR household_id=:h) ORDER BY id""", t=p.target, h=h).mappings())
    current = one(c, "SELECT mode,version FROM stock_settings WHERE household_id=:h AND scope=:s AND target=:t",
                  h=h, s=p.scope, t=p.target)
    affected = []
    snapshot = []
    for food in foods:
        mode, origin, _ = setting(c, h, food["id"])
        balances = [dict(r) for r in execute(c, """SELECT unit,state,basis,value,estimated,version,stale
            FROM stock_balances WHERE household_id=:h AND food_id=:f ORDER BY unit,state,basis""",
            h=h, f=food["id"]).mappings()]
        own = one(c, "SELECT mode,version FROM stock_settings WHERE household_id=:h AND scope='food' AND target=:t",
                  h=h, t=food["id"])
        snapshot.append([food["id"], mode, dict(own) if own else None, balances])
        category = one(c, "SELECT mode FROM stock_settings WHERE household_id=:h AND scope='category' AND target=:t",
                       h=h, t=food["category_id"]) if food["category_id"] else None
        food_mode = p.mode if p.scope == "food" else own["mode"] if own else None
        category_mode = p.mode if p.scope == "category" else category["mode"] if category else None
        next_mode = food_mode or category_mode or default_mode(food)
        affected.append(dict(id=food["id"], name=food["name"], mode=mode, next_mode=next_mode, origin=origin,
                             overridden=bool(own and own["mode"]), balances=len(balances)))
    token = hashlib.sha256(encode([h, p.scope, p.target, p.mode, dict(current) if current else None, snapshot]).encode()).hexdigest()
    return dict(token=token, current=current["mode"] if current else None, affected=affected)


def apply(c, actor, p):
    h = actor["household_id"]
    result = preview(c, h, p)
    if p.preview_token != result["token"]:
        raise HTTPException(409, "Tracking settings or stock changed. Preview again.")
    execute(c, """INSERT INTO stock_settings(household_id,scope,target,mode,version)
        VALUES (:h,:s,:t,:m,1) ON CONFLICT(household_id,scope,target)
        DO UPDATE SET mode=excluded.mode,version=stock_settings.version+1""",
        h=h, s=p.scope, t=p.target, m=p.mode)
    for food in result["affected"]:
        new_mode = setting(c, h, food["id"])[0]
        if new_mode == food["mode"]:
            continue
        rows = list(execute(c, "SELECT * FROM stock_balances WHERE household_id=:h AND food_id=:f",
                            h=h, f=food["id"]).mappings())
        for row in rows:
            execute(c, """UPDATE stock_balances SET stale=1,version=version+1 WHERE household_id=:h
                AND food_id=:f AND unit=:u AND state=:s AND basis=:b""", h=h, f=food["id"],
                u=row["unit"], s=row["state"], b=row["basis"])
            execute(c, """INSERT INTO stock_changes(id,household_id,food_id,unit,state,basis,mode,action,
                before_value,after_value,before_estimated,estimated,version,actor_id,created_at,reason)
                VALUES (:id,:h,:f,:u,:s,:b,:m,'mode',:v,:v,:e,:e,:n,:a,:time,:reason)""",
                id=uid(), h=h, f=food["id"], u=row["unit"], s=row["state"], b=row["basis"],
                m=new_mode, v=row["value"], e=row["estimated"], n=row["version"]+1, a=actor["id"],
                time=datetime.now(timezone.utc).isoformat(), reason="Tracking mode changed")
    return dict(id=p.target, scope=p.scope, mode=p.mode)
