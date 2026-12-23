# Two parallel implementation queues

**24 feature tickets remain, then five release checks.** Start queue A with [E05B](E05B.md) and queue B with [P23B1a](P23B1a.md) or [E03B2](E03B2.md). The [roadmap](README.md) defines prerequisites. The [implementer guide](../implementation-audit.md) says how hard each ticket is.

| Stage | Queue A | Queue B | Done when |
| --- | --- | --- | --- |
| Features | E05B through P13B2 · 14 tickets | E03B2 through P23B4 · 10 tickets | All [R01B1 prerequisites](R01B1.md) merged |
| Household use | H01 → H02 → H03. H02 waits for P13B2 | — | R01B1 can pin the candidate |
| Release | R01B1 → R01B2 → R01C1 → R01C2 → R01D | One candidate, one report | R01D gives its verdict |
| Conditional | P27A → P27B, P31A → P31B | P30, P24 | Each [trigger](README.md#deferred-within-this-backlog) is checked by itself |

Fetch `origin/main` before each ticket. Use one worktree and one pair of free API and web ports per ticket.

## Feature queues

Only **E07B → E08A1a** crosses queues. Arrows show the preferred order.

### A · Meals, cooking and catalog

| Work | Preferred order |
| --- | --- |
| Resolve meals | [E05B](E05B.md) |
| Pin a cook, run timers and record meals | [E07A](E07A.md) → [E07B](E07B.md) → [E09A](E09A.md) → [E09B](E09B.md) |
| Meal shopping and views | [E05C](E05C.md) → [E06A](E06A.md) → [E06B](E06B.md) |
| Food references, merge, undo and split | [P13A1a](P13A1a.md) → [P13A1b](P13A1b.md) → [P13A2a](P13A2a.md) → [P13A2b](P13A2b.md) → [P13B1](P13B1.md) → [P13B2](P13B2.md) |

### B · Evaluation, images and scheduling

| Work | Preferred order |
| --- | --- |
| Image recognition | [E03B2](E03B2.md) |
| Evaluation bundles, challenges and training exports | [P23B1a](P23B1a.md) → [P23B1b](P23B1b.md) → [P23B2](P23B2.md) → [P23B3](P23B3.md) |
| Model qualification | [P23B4](P23B4.md) |
| Schedules, once E07B has merged | [E08A1a](E08A1a.md) → [E08A1b](E08A1b.md) → [E08A2](E08A2.md) → [E08B](E08B.md) |

## Avoid conflicts

- **Meal screen.** E05B, E05C, E06A, E06B and E07A all edit `MealEditor.tsx`. Run them one at a time.
- **Cook sessions.** E07A, E07B, E08A1b, E08A2, E08B, E09A and E09B share `cook_sessions.py` and `CookSession.tsx`. Prefer E08A1b after E09B. E08A1a only adds a pure module, so it can run beside E09.
- **Evaluation panel.** P23B1a, P23B1b, P23B2 and P23B4 all edit `EvaluationPanel.tsx`. P23B4 and E03B2 both edit `queue_client.py`.
- **Food IDs.** P13A2a edits stock, shopping, cooking and preference modules together. Start it with no other ticket open in those files. P13B2 edits `cook_sessions.py`, so keep it apart from E08.
- **If A runs ahead**, start P13 after E05C and E09B, and keep E06A → E06B in reserve.
- **Every Ready check.** Compare the files each open ticket will edit. Keep edits to route, panel and CSS registration small. Coordinate changes to the same table.
- **After merging both sides**, build a fresh combined fixture. Check a restart with data and a staged restore.
- **Tracking.** Use one linked nested session, worktree and PR per ticket. Keep its reviews and fixes there. Keep both branches’ entries in the decisions register.

- **Accounts.** H01 edits `main.py`, `main.tsx` and every reader of the sign-in token. H02 freezes the stored tables, so finish every other table change first.

## Finish together

Check all [R01B1 prerequisites](R01B1.md) on the same candidate. Run the five release tickets in order against that candidate and keep one release report.

[R01B1](R01B1.md) → [R01B2](R01B2.md) → [R01C1](R01C1.md) → [R01C2](R01C2.md) → [R01D](R01D.md)

R01D needs a fresh session that built none of the candidate and gathered none of its evidence. Collect affected evidence again if candidate code changes. Nothing is deployed.

Keep the six [deferred tickets](README.md#deferred-within-this-backlog) after R01D. Skip an unmet trigger without blocking the others. Rerun affected release checks for any that ship before household use.
