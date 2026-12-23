"""Stock tracking settings and previews, including bulk category changes."""
from datetime import datetime, timezone
import hashlib

from pydantic import BaseModel, ConfigDict, Field
from typing import Literal

from platform_app.catalog import visible
from platform_app.database import one
from platform_app.persistence import encode, execute, uid
from platform_app.stale import stale_edit
from platform_app.stock import Mode, Mutation, default_mode, setting, tracking_preferences


class SettingChange(Mutation):
    scope: Literal["food", "category"]
    target: str = Field(min_length=1, max_length=128)
    mode: Mode | None
    preview_digest: str = Field(min_length=1, max_length=128)


class Preview(BaseModel):
    model_config = ConfigDict(extra="forbid")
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
    learned = tracking_preferences(c, h)
    for food in foods:
        mode, origin, _ = setting(c, h, food["id"], learned)
        balances = [dict(r) for r in execute(c, """SELECT unit,state,basis,value,estimated,version,stale
            FROM stock_balances WHERE household_id=:h AND food_id=:f ORDER BY unit,state,basis""",
            h=h, f=food["id"]).mappings()]
        own = one(c, "SELECT mode,version FROM stock_settings WHERE household_id=:h AND scope='food' AND target=:t",
                  h=h, t=food["id"])
        category = one(c, "SELECT mode FROM stock_settings WHERE household_id=:h AND scope='category' AND target=:t",
                       h=h, t=food["category_id"]) if food["category_id"] else None
        food_mode = p.mode if p.scope == "food" else own["mode"] if own else None
        category_mode = p.mode if p.scope == "category" else category["mode"] if category else None
        next_mode = food_mode or category_mode or (learned.get(food["category_id"]) or {}).get("value") or default_mode(food)
        snapshot.append([food["id"], mode, next_mode, dict(own) if own else None, balances])
        affected.append(dict(id=food["id"], name=food["name"], mode=mode, next_mode=next_mode, origin=origin,
                             overridden=bool(own and own["mode"]), balance_count=len(balances)))
    digest = hashlib.sha256(encode([h, p.scope, p.target, p.mode, dict(current) if current else None, snapshot]).encode()).hexdigest()
    return dict(preview_digest=digest, current=current["mode"] if current else None, affected=affected)


def apply(c, actor, p):
    h = actor["household_id"]
    result = preview(c, h, p)
    if p.preview_digest != result["preview_digest"]:
        raise stale_edit("preview_changed", "Tracking settings or stock changed. Preview again.")
    execute(c, """INSERT INTO stock_settings(household_id,scope,target,mode,version)
        VALUES (:h,:s,:t,:m,1) ON CONFLICT(household_id,scope,target)
        DO UPDATE SET mode=excluded.mode,version=stock_settings.version+1""",
        h=h, s=p.scope, t=p.target, m=p.mode)
    record_mode_changes(c, actor, result["affected"])
    return dict(id=p.target, scope=p.scope, mode=p.mode,
                alternatives=["quantity", "presence", "always", "untracked", "inherit"])

def tracking_snapshot(c, household):
    learned = tracking_preferences(c, household)
    foods = execute(c, """SELECT id FROM foods WHERE household_id IS NULL OR household_id=:h""", h=household).scalars()
    return [{"id": f, "mode": setting(c, household, f, learned)[0]} for f in foods]


def record_mode_changes(c, actor, affected):
    h = actor["household_id"]
    learned = tracking_preferences(c, h)
    for food in affected:
        new_mode = setting(c, h, food["id"], learned)[0]
        if new_mode == food["mode"]:
            continue
        execute(c, """UPDATE stock_balances SET stale=1,version=version+1
            WHERE household_id=:h AND food_id=:f""", h=h, f=food["id"])
        execute(c, """INSERT INTO stock_changes(id,household_id,food_id,unit,state,basis,mode,action,
            before_value,after_value,before_estimated,estimated,version,actor_id,created_at,reason)
            VALUES (:id,:h,:f,'mode','','',:m,'mode',:before,:after,0,0,0,:a,:time,:reason)""",
            id=uid(), h=h, f=food["id"], m=new_mode, before=food["mode"], after=new_mode,
            a=actor["id"], time=datetime.now(timezone.utc).isoformat(), reason="Tracking mode changed")
