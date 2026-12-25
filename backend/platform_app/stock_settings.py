"""Stock tracking settings and previews, including bulk category changes."""
from datetime import datetime, timezone
import hashlib

from pydantic import BaseModel, ConfigDict, Field
from typing import Literal, TypedDict

from platform_app import food_redirects
from platform_app.catalog import visible
from platform_app.persistence import encode, execute, uid
from platform_app.stale import stale_edit
from platform_app.stock import Mode, Mutation, Origin, balances, setting, tracking_preferences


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


# What a preview replies. It only documents, as in measurement_evidence.py.
class AffectedFood(TypedDict):
    id: str
    name: str
    mode: Mode
    next_mode: Mode
    origin: Origin
    overridden: bool
    balance_count: int


class TrackingPreview(TypedDict):
    preview_digest: str
    current: Mode | None
    affected: list[AffectedFood]


class TrackingChanged(TypedDict):
    id: str
    scope: Literal["food", "category"]
    mode: Mode | None
    alternatives: list[str]


def preview(c, h, p):
    redirects = food_redirects.saved(c, h)
    target = _target(c, h, p, redirects)
    if p.scope == "food":
        foods = [visible(c, "foods", target, h)]
    else:
        foods = list(execute(c, """SELECT * FROM foods WHERE category_id=:t
            AND (household_id IS NULL OR household_id=:h) ORDER BY id""", t=target, h=h).mappings())
        foods = [food for food in foods if food["id"] not in redirects]
    affected = []
    snapshot = []
    tracking = tracking_preferences(c, h)
    now = [setting(c, h, food["id"], tracking) for food in foods]
    after = tracking.with_saved(target, p.mode)
    current = tracking.saved_value(target)
    for food, (mode, origin, _) in zip(foods, now):
        held = [{name: row[name] for name in ("unit", "state", "basis", "value", "estimated", "version", "stale")}
                for row in balances(c, h, food["id"], redirects)]
        own = tracking.saved_value(food["id"])
        next_mode = after.choose(food["id"])["value"]
        snapshot.append([food["id"], mode, next_mode, own, tracking.saved_version(food["id"]), held])
        affected.append(dict(id=food["id"], name=food["name"], mode=mode, next_mode=next_mode, origin=origin,
                             overridden=bool(own), balance_count=len(held)))
    digest = hashlib.sha256(encode([h, p.scope, target, p.mode, current, tracking.saved_version(target), snapshot]).encode()).hexdigest()
    return dict(preview_digest=digest, current=current, affected=affected)


def _target(c, h, p, redirects):
    """The category, or the food that the one asked about stands for now."""
    visible(c, "foods" if p.scope == "food" else "food_categories", p.target, h)
    return food_redirects.resolve(redirects, p.target) if p.scope == "food" else p.target


def apply(c, actor, p) -> dict:
    h = actor["household_id"]
    target = _target(c, h, p, food_redirects.saved(c, h))
    result = preview(c, h, p)
    if p.preview_digest != result["preview_digest"]:
        raise stale_edit("preview_changed", "Tracking settings or stock changed. Preview again.")
    execute(c, """INSERT INTO stock_settings(household_id,scope,target,mode,version)
        VALUES (:h,:s,:t,:m,1) ON CONFLICT(household_id,scope,target)
        DO UPDATE SET mode=excluded.mode,version=stock_settings.version+1""",
        h=h, s=p.scope, t=target, m=p.mode)
    record_mode_changes(c, actor, result["affected"])
    return dict(id=target, scope=p.scope, mode=p.mode,
                alternatives=["quantity", "presence", "always", "untracked", "inherit"])

def tracking_snapshot(c, household):
    """The mode of every food that is not retired. A retired one has none of its own."""
    tracking = tracking_preferences(c, household)
    foods = execute(c, """SELECT id FROM foods WHERE household_id IS NULL OR household_id=:h""", h=household).scalars()
    return [{"id": f, "mode": setting(c, household, f, tracking)[0]} for f in foods if f not in tracking.redirects]


def record_mode_changes(c, actor, affected):
    """Ask for a new count of each food whose mode is no longer the one it had, and say so in its history.

    A row that a merge emptied stays as it is. It would only add “0” to the history when the count comes.
    """
    h = actor["household_id"]
    tracking = tracking_preferences(c, h)
    for food in affected:
        new_mode = setting(c, h, food["id"], tracking)[0]
        if new_mode == food["mode"]:
            continue
        execute(c, """UPDATE stock_balances SET stale=1,version=version+1
            WHERE household_id=:h AND food_id IN (SELECT value FROM json_each(:foods))
            AND NOT (food_id<>:f AND value='0' AND estimated=0 AND stale=0 AND EXISTS (SELECT 1 FROM stock_balances own
                WHERE own.household_id=:h AND own.food_id=:f AND own.unit=stock_balances.unit
                AND own.state=stock_balances.state AND own.basis=stock_balances.basis))""", h=h, f=food["id"],
            foods=encode(food_redirects.alike(tracking.redirects, food["id"])))
        log_mode_change(c, actor, food["id"], food["mode"], new_mode)


def log_mode_change(c, actor, food, before, after):
    """Say in a food's stock history that it is tracked in another way."""
    execute(c, """INSERT INTO stock_changes(id,household_id,food_id,unit,state,basis,mode,action,
        before_value,after_value,before_estimated,estimated,version,actor_id,created_at,reason)
        VALUES (:id,:h,:f,'mode','','',:m,'mode',:before,:after,0,0,0,:a,:time,:reason)""",
        id=uid(), h=actor["household_id"], f=food, m=after, before=before, after=after,
        a=actor["id"], time=datetime.now(timezone.utc).isoformat(), reason="Tracking mode changed")
