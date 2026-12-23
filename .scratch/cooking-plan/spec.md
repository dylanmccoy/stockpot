# One place to open a cooking plan

Status: done 2026-12-23 (#286) · Candidate 2 of the 2026-12-23 architecture review · Scope `backend/platform_app/`

Reading, previewing and saving a [cooking plan](../../CONTEXT.md), making a grocery list from it
and starting a cook review each loaded the plan and checked it by hand, and the copies had
drifted. `cook_plan.open_plan` now loads and refuses for all of them. `draw_down.py` owns what
a cook takes out of stock.

Plain refactor PR, not a platform ticket.

## Faults this fixes

Reproduced over HTTP at `49684da6`.

| Fault | Now |
| --- | --- |
| Previewing a plan on an archived recipe answers `blocked`. Saving it answers `recipe_archived` | Both answer `recipe_archived` |
| With a saved plan on an earlier revision, preview answers `recipe_changed` and names the latest revision, which may be the one just sent. Save answers `blocked` and names nothing | Both answer `cooking_plan_changed` with the plan's `version` and `revision_id` |
| A cook review started from an old revision, with no saved plan, answers `cooking_plan_changed` | `recipe_changed` with `current_revision`, as for a preview or save |
| A stale grocery list request on an archived recipe says to reload, which cannot help | Archived is checked first everywhere |

## Interface

```python
plan = cook_plan.open_plan(connection, actor, recipe_id, before="changing its plan", version=…, base_revision=…)
plan.show()                          # the saved plan, against current stock
plan.show(asked, confirming=False)   # other choices in its place

draw_down.stored_sources(resources, order)  # what a stock row keeps about its balances
draw_down.proposed(rows)             # what a cook review shows
draw_down.edited(row, edit)          # whether the cook decided anything about a line
draw_down.take(connection, actor, rows, edits, operation_id=…, reason=…, deduct=True)
```

- `open_plan` returns the recipe, the saved version, the pinned revision and its document, or refuses.
- `before` names the action in the archived refusal. Leave it out for an action an archived recipe allows, which is reading or discarding the plan.
- `show` runs the resolution steps in order: check linked choices, supply linked uses, allocate what is left to the recipe's own lines.
- `take` deducts reviewed rows on the caller's connection and returns one effect per row.
- `plan_lines.py` holds the pure rules that scale lines and apply choices. It needs no database, so linked batches and the stock check no longer import it from inside functions.

## Rules

**Refusals**

- The order is archived, plan version, then revision. Linked choices, the checklist and the line choices follow, in that order for preview and save.
- With a saved plan, `base_revision` must be the revision it is pinned to. Without one, it must be the latest.
- A plan on an earlier revision still previews and saves. Moving it to the latest means discarding it.
- Preview and save share every check but one. A linked recipe that moved since its review stops a save only ([E04B](../../docs/platform/tickets/E04B.md#request)). Preview is how the cook reviews it.

**Draw-down**

- Balances are read when the cook is recorded, not when it is reviewed.
- Take no more than a balance holds, and nothing from one that is waiting for a count.
- Use an estimate only if the household or this cook approved it.
- Lines take stock in the order the check allocated it, so an optional line never displaces a required one.

**Saved reviews**

- A review keeps each source as `{"key": [food, unit, state, basis], "factor", "conversion", "estimated"}`. That shape is unchanged. Only `draw_down.py` writes and reads it.
- A review without `deduction_priority`, `conversion` or `estimated` still completes, as before.

## Room for planned tickets

None of these is built here.

| Ticket | What it can use |
| --- | --- |
| [E05B](../../docs/platform/tickets/E05B.md) | `plan_lines` per dish, then one `stock_check.check`. `check` still takes one document, so allocating across dishes starts there |
| [E05C](../../docs/platform/tickets/E05C.md) | The same `suggestions` a recipe's list is made from |
| [E07A](../../docs/platform/tickets/E07A.md) | The [E05B](../../docs/platform/tickets/E05B.md) preview is the snapshot to pin. A saved cooking plan starts as a one-dish meal, so its preview must match `open_plan(...).show()` |
| [E09A](../../docs/platform/tickets/E09A.md) | `draw_down.take` for every dish, in one transaction |

## Left out

- How preferences are read. That is candidate 1 of the same review.
- `resolve_checked` and `resolve_linked`, which only `cook_plan` calls.
- The observations a completed cook records.
- Browser code. `CookPlanPanel` offers to compare the latest plan on any 409 without `paths`. `CookReviewPanel` shows the message.
