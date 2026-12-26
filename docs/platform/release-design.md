# Release design

Dylan approved this design and its tickets on 2026-12-23. [Roadmap rows](tickets/README.md#release-design) · [Order of the rest](tickets/parallel-plan.md)

**Goal** · Less friction for the household to cook. Judge each choice by that.

## Order

| Wave | Tickets | Note |
| --- | --- | --- |
| 1 | [B01](tickets/B01.md), [B12](tickets/B12.md), [B02](tickets/B02.md), [B06](tickets/B06.md), [B08](tickets/B08.md), [U01](tickets/U01.md) | B01 and B12 land before H02 |
| 2 | [B03A](tickets/B03A.md), [B13](tickets/B13.md), [U02](tickets/U02.md) | H08 and H09 run beside them, once H07 is in |
| 3 | [B03B](tickets/B03B.md), [B07](tickets/B07.md), [B09](tickets/B09.md), [U03A](tickets/U03A.md), [U04A](tickets/U04A.md) | B09 also waits for H08. B07 also waits for H06 |
| 4 | [B14](tickets/B14.md), [B04](tickets/B04.md), [B10A](tickets/B10A.md), [B11B](tickets/B11B.md), [U03B](tickets/U03B.md), [U16](tickets/U16.md) | B11B also waits for H09 |
| 5 | [B05](tickets/B05.md), [B10B](tickets/B10B.md), [B11A](tickets/B11A.md), [U04B](tickets/U04B.md), [U05A](tickets/U05A.md), [U14](tickets/U14.md), [U15](tickets/U15.md), [U17A](tickets/U17A.md) | U14 and U15 can start before U05A |
| 6 | [B15](tickets/B15.md), [U05B](tickets/U05B.md), [U06A](tickets/U06A.md), [U06B](tickets/U06B.md), [U07](tickets/U07.md), [U08A](tickets/U08A.md), [U09A](tickets/U09A.md), [U10](tickets/U10.md), [U17B](tickets/U17B.md) | U05A gave each its own file on the recipe page |
| 7 | [U08B](tickets/U08B.md), [U09B](tickets/U09B.md), [U11B](tickets/U11B.md), [U12](tickets/U12.md), [U13](tickets/U13.md) |  |
| 8 | [U11A](tickets/U11A.md), [U17C](tickets/U17C.md), [U19](tickets/U19.md), [U20](tickets/U20.md), [U21](tickets/U21.md), [U22](tickets/U22.md) | U12 takes `CookReviewPanel` out of the plan panel first |
| 9 | [U18](tickets/U18.md) | Then R01B1 |

- [H02](tickets/H02.md) waits for [H06](tickets/H06.md), [H07](tickets/H07.md), B01 and B12, and for nothing else here.
- [R01B1](tickets/R01B1.md) waits for U18, B13 and B14.
- The waves are a guide. “Depends on” in each ticket decides what can start.
- Two tickets that edit `RecipePage.tsx`, `CookSession.tsx`, `ChangeWhatIUse.tsx`, `MealEditor.tsx`, `recipes.py`, `owned_jobs.py` or the theme do not run at the same time. Compare the Files sections before starting one.
- Only B01 changes tables. A builder who finds another value with nowhere to go stops and says so while H02 is still open.

## What waits for Dylan

| Ticket | Dylan looks at | When |
| --- | --- | --- |
| [B12](tickets/B12.md) | The list of starter foods | Before it merges |
| [U02](tickets/U02.md) | The recipe page and the recipe list in dark | Before it merges |
| [U04A](tickets/U04A.md) | The page with all the drawings | Before it merges |
| [U09A](tickets/U09A.md) | The layout for three or more branches | Before it is built |
| [U18](tickets/U18.md) | The app on a phone | Before the release candidate is pinned |

### How to ask

1. Finish everything else first: the other criteria, both reviews and CI.
2. Post what Dylan must look at as one PR comment, with pictures or a table and one question that yes or no answers. Pictures under `frontend/shots/` are not in Git, so also give their full path.
3. Leave that box unticked and the PR a draft. End with **not finished · waiting for Dylan**, the PR and the question. The coordinator asks Dylan and resumes the ticket.
4. After the yes, link it in the proof table, tick the box and run `ready`. A no is new work on the same ticket. Never decide for Dylan, also when told to work unattended.

## Design files

The approved screens are clickable files and pictures in `/home/dylan/projects/dylan/recipe/.scratch/ui-pass/design/`. They are not in Git or in a ticket's worktree, because they hold photos under another licence. Read them there by full path. If the folder is missing, stop and say so.

| Screen | Files |
| --- | --- |
| Meals: rotating ideas for tonight, then the week | `1-tonight` |
| Recipes | `2-recipes` |
| A recipe with an uploaded photo | `3-recipe` |
| A recipe with a drawing, the usual case | `4-recipe-drawing` |
| Diagram, on a phone turned to run downward | `5-diagram` |
| Cooking | `6-cooking` |
| After dinner | `7-after-dinner` |
| Shopping | `8-shopping` |
| Stock | `9-stock` |
| Checking an import that has doubts | `10-import-review` |

When files disagree, the one named for that screen wins.

### Do not copy

- The jars, the "I want this" buttons, "Eat at" in `6-cooking`'s Meals page, and the header colour taken from a photo. The band stays peach (`#ffd3ae`).
- "Fridge", "Pantry", "Spices" and "Freezer" in `9-stock`. The app has categories: Produce, Pantry, Dairy, Herbs and spices, Protein.
- Sample recipes, amounts and reasons, and the labels of the ideas in `1-tonight`. The server sends its own ([B11A](tickets/B11A.md#labels-and-reasons)).
- The markup and code. They are a prototype. The app uses its own components.
- The photos. They stand in for uploads and come from Wikimedia Commons, CC BY-SA 4.0 (curry by Gaurav Dhwaj Khadka). Do not commit them or the files that hold them.

## Rules for every ticket

- Another household’s recipes, cooks, stock and list never count or show.
- A ticket that rebuilds a screen [describes the replies](implementation.md#types-of-the-api) which that screen reads.
- New modules go in the backend map. Only `owned_jobs.py` writes its table.
- Each screen ticket from U02 on repeats the screen rules that apply to it as its last acceptance lines. A ticket without a design file uses only the shared parts.
- Keep native selects. Tests find controls by role and name, so change a test only where the wording or the place changed on purpose.
- Do not copy code from the design files.

## Coverage

[U18](tickets/U18.md) ticks each line in the running app.

| What we agreed | Ticket |
| --- | --- |
| Look J, font, peach band, no colours outside one file | [U02](tickets/U02.md) |
| shadcn/ui, Tailwind v4, React 19 first | [U01](tickets/U01.md), [U02](tickets/U02.md) |
| Dark mode for the whole app | [B01](tickets/B01.md), [U02](tickets/U02.md), all |
| Menu, page addresses, Settings | [U03A](tickets/U03A.md), [U03B](tickets/U03B.md) |
| Chef mode by default, dev mode for each person | [B01](tickets/B01.md), [U03B](tickets/U03B.md), [U17A](tickets/U17A.md), [U17B](tickets/U17B.md), [U17C](tickets/U17C.md) |
| Search or paste a link in one box | [U04B](tickets/U04B.md) |
| Import in the background, with stages | [B04](tickets/B04.md), [U04B](tickets/U04B.md) |
| A clean import saves itself. Doubts under their line. One Save | [B03B](tickets/B03B.md), [B14](tickets/B14.md), [U08A](tickets/U08A.md) |
| See the original beside the recipe | [U08A](tickets/U08A.md), [U08B](tickets/U08B.md) |
| Optional reasons beside Reject | [U08A](tickets/U08A.md), [U09B](tickets/U09B.md) |
| New recipes know their foods | [B03A](tickets/B03A.md), [B12](tickets/B12.md), [B13](tickets/B13.md), [B15](tickets/B15.md) |
| "Can make now", "30 min or less" | [B02](tickets/B02.md), [B09](tickets/B09.md), [U04B](tickets/U04B.md) |
| What is missing, on one line at any length | [B09](tickets/B09.md), [U04B](tickets/U04B.md) |
| Drawings in lists, a photo only on the recipe page | [H05](tickets/H05.md), [B09](tickets/B09.md), [U04A](tickets/U04A.md), [U04B](tickets/U04B.md), [U05A](tickets/U05A.md) |
| Upload, crop, or choose a drawing | [H05](tickets/H05.md), [U05B](tickets/U05B.md) |
| Recipe page: two columns, servings, "…" menu | [B02](tickets/B02.md), [U05A](tickets/U05A.md) |
| Tap an ingredient for units and food | [U06A](tickets/U06A.md) |
| Amounts inside steps | [B06](tickets/B06.md), [U05A](tickets/U05A.md) |
| Add what is missing in one tap | [H08](tickets/H08.md), [U05A](tickets/U05A.md) |
| Diagram made by itself, accepted by the cook | [B05](tickets/B05.md), [U09B](tickets/U09B.md) |
| Checking a diagram beside the recipe, one "Happens after" | [U09B](tickets/U09B.md) |
| Phone diagram in lanes, running down | [U09A](tickets/U09A.md) |
| Tap a time for a timer, on every page and device | [B01](tickets/B01.md), [B07](tickets/B07.md), [U10](tickets/U10.md) |
| Cooking panel: this step, minutes, bars, what to do meanwhile | [B07](tickets/B07.md), [U10](tickets/U10.md) |
| Few presses while cooking. The recipe stays | [U10](tickets/U10.md) |
| Named timers and checks for each dish, on the cook's own page | [U10](tickets/U10.md), [U20](tickets/U20.md) |
| Finish together, substitutes, batches | [U11A](tickets/U11A.md), [U11B](tickets/U11B.md) |
| After dinner: rating, ran out, leftovers, note | [B10A](tickets/B10A.md), [U12](tickets/U12.md) |
| Last note on the next cook | [B10A](tickets/B10A.md), [U05A](tickets/U05A.md) |
| Ideas for tonight that turn, with reasons and "Start by" | [B01](tickets/B01.md), [B11A](tickets/B11A.md), [U13](tickets/U13.md) |
| Week view, "Pick for me", leftovers on a day | [H06](tickets/H06.md), [B11A](tickets/B11A.md), [B11B](tickets/B11B.md), [U13](tickets/U13.md) |
| One shopping list, live for two people | [H07](tickets/H07.md), [U14](tickets/U14.md) |
| "Buy this too", usual items | [B11B](tickets/B11B.md), [U14](tickets/U14.md) |
| Put shopping in stock with one press | [H09](tickets/H09.md), [U14](tickets/U14.md) |
| Buy soon, with the need of this week's dinners | [B11B](tickets/B11B.md), [U15](tickets/U15.md) |
| Dense stock list, levels in one tap | [B08](tickets/B08.md), [U15](tickets/U15.md) |
| Undo: imports, stock, shopping, planning, after dinner | [B03B](tickets/B03B.md), [B08](tickets/B08.md), [H08](tickets/H08.md), [B10B](tickets/B10B.md), [H09](tickets/H09.md), [U02](tickets/U02.md), all |
| Motion and small stockpot touches | [U02](tickets/U02.md), [U18](tickets/U18.md) |
| Every existing screen redesigned | [U03A](tickets/U03A.md) to [U17C](tickets/U17C.md) |

## Left out on purpose

Claude and Codex, "I want this" votes, a kitchen screen, stock as jars, header colour from a photo, photos from web pages, scoring models, more test recipes, storage places for food, a Settings switch for automatic diagrams.
