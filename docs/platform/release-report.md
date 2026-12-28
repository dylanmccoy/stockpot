# Release report

[Planning index](README.md) · [Candidate rules](tickets/R01.md#candidate-rules) · [Release checks](README.md#release-checks)

One report for all release slices. Each one adds its own section. Only [R01D](tickets/R01D.md) gives the verdict.

| Slice | Result |
| --- | --- |
| [R01B1](tickets/R01B1.md) · installation, restart, recovery | Every check passed on 2026-12-27. No product fault found |
| [R01B2](tickets/R01B2.md) · busy queue, staged restore, replay, isolation | Every check passed on 2026-12-27. No product fault found |
| [R01C1](tickets/R01C1.md) · import, shopping, evaluation | Every check passed on 2026-12-27. Eleven product faults found, five of them fixed in the candidate. The [rest](#faults-that-stay-open) are open |
| [R01C2](tickets/R01C2.md) · cooking and devices | Every check passed on 2026-12-27. Eleven product faults found, six of them fixed in the candidate. The [rest](#faults-that-stay-open) are open |
| [R01D](tickets/R01D.md) · independent check | **[Passed](#verdict)** on 2026-12-28, for `49c5323b`. The earlier candidate `3154fb97` was [blocked](#verdict-on-3154fb97) |

## Candidate

| | Commit | Location |
| --- | --- | --- |
| **Candidate** | `49c5323bc2083d484b5f85a8961527c4ec6862ec`, the seventh | `~/.cache/stockpot/queue/candidate-7`, with the built page |
| **The one before** | `3154fb97ee49f358902fbbd620e7d8cbe84a06e7`, the sixth | `~/.cache/stockpot/queue/candidate-6`, with the built page |
| **Prior build** | `33a31aa77bf01ad955f57bb8b1dbc5041012f13e`, the [fourth candidate](#earlier-candidates) | `~/.cache/stockpot/queue/candidate-4`, with the built page |

- **Which one a section means** · R01D blocked `3154fb97`, and two fixes made a new candidate. [Repeated on `49c5323b`](#repeated-on-49c5323b) has what ran again and what carries over. The [independent check](#independent-check) means `49c5323b`, down to its verdict on `3154fb97`. Everything else in this report that says “the candidate” means `3154fb97`, also below here.
- All are detached worktrees. `3154fb97` is [#495](https://github.com/dylanmccoy/stockpot/pull/495), which changed product code itself.
- The prior build is an earlier candidate and not the commit before the last ticket, because that build has evidence of its own.
- The gap sweep was done at `013cb976` on 2026-12-26. Since then U18, B17 and the fixes [below](#earlier-candidates) merged.
- All have database version 1, with the identity `fbf061440672fca93164161ed04cb3383f5e48945155bb7dba084a9fc958097f`. `3154fb97` and the prior build each opened a file that the other had written to.
- The built page of `3154fb97`, all files together: `b1d3241cd8017ef5b4bd1c39001d2400a94b0f1087a2b8012a994bf21670af25`.
- **CI of the candidate on main** · [CI](https://github.com/dylanmccoy/stockpot/actions/runs/52172103832) passed at the second attempt, [Checks](https://github.com/dylanmccoy/stockpot/actions/runs/52172103809) at the first.
  - Attempt 1 · 1 of 261 tests in `platform-browser (5/5)` failed: `u18.spec.ts` “the rebuilt panels”. It is a [fault of the test](#a-test-that-failed-once), R01C1-G12.
  - Attempt 2 repeated only that job: 261 passed.
  - The pull request at `0073d0f9`, with the same tree, had 21 of 21 jobs green.

| Outcome in CI | Result |
| --- | --- |
| Typecheck, `tsc -b` | Passed |
| Vitest | 3,995 passed in 190 files |
| Full platform browser suite | 1,211 passed, 2 skipped (they need the policy `uncertain`) |
| Backend | 11,645 passed: 11,598 in five shards and 47 in `backend-checks` |
| Integration, production smoke | 59 and 13 passed |

### Repeated on `49c5323b`

From `3154fb97` ten files of the product changed, all below `frontend/src/platform` (224 lines added, 81 removed). No file of the backend, CSS, lock file, deploy file or dataset changed, so database, routes and browser versions are the same.

| Fault | Fixed in | Files |
| --- | --- | --- |
| A second tap on “Take back” in “Bought lately” took back another purchase (part of [R01C2-G6](followups.md#bugs-and-gaps)). A second tap on “Undo” in the history of a food took back another change (R01D-G1) | [#497](https://github.com/dylanmccoy/stockpot/pull/497) | `shopping/BoughtLately.tsx`, `shopping/ShoppingList.tsx`, `pages/Shopping.tsx`, `pages/Stock.tsx`, `stock/Fix.tsx`, `stock/FoodHistory.tsx`, `stock/OpenFood.tsx`, `stock/useCorrections.ts`, and `drawInPlace` in `steadyPage.ts` |
| The tones of a timer sometimes started 10 s late ([R01D-G3](followups.md#bugs-and-gaps)) | [#498](https://github.com/dylanmccoy/stockpot/pull/498) | `cooking/alarm.ts` |

- The built page, all files together: `0dd9ce1e136fcf3b00dec4174bdb10ee703f3adcf43181b77d0acaedc827f806`.
- **CI on main**, both at the first attempt · [CI](https://github.com/dylanmccoy/stockpot/actions/runs/52216360797): Vitest 4,007 passed in 190 files, browser suite 1,261 passed and 2 skipped (they need the policy `uncertain`). [Checks](https://github.com/dylanmccoy/stockpot/actions/runs/52216360832) passed.
- The tests are those of `49c5323b`, in Chromium 151.0.7922.34 and WebKit 26.5, on the built page and with invented data. WebKit ran with one worker. For `shop-sizes.sh` the tests take the size of the screen from outside, as before (`gap-checkout.patch`).
- **Main since then** · [#499](https://github.com/dylanmccoy/stockpot/pull/499) merged after the candidate. It is about CI and tests. One of its files is on the [list](tickets/R01.md#candidate-rules) that pins the candidate, `frontend/vite.platform.config.ts`: an option for builds that are not for production. The page built from `f5e436e6` is the same file for file, with the digest above. No result here comes from its test setup.

**What ran again** on 2026-12-28 from 03:24 UTC, with the page of `candidate-7` and the tests of `49c5323b`. Raw output is in `~/.cache/stockpot/queue/R01C2/runs/c7`, and the last column is a path in it:

| What | Command | Exit | Result | Output |
| --- | --- | --- | --- | --- |
| R01C1, all browser rows (A1 to A23) | `journeys.sh` of R01C1: AI off, `uncertain`, AI on (23 files), and `r01c2g4` with `r01c2g5` | 0 | 2, 2, 122 and 3 passed. 2 skipped, which ran with `uncertain` | `all/r01c1-journeys` |
| R01C1, the walks | `walk.sh`: a dinner, `walk-fixes`, `walk-keep`, `walk-beside`, `walk-look` | 0 | 27, 9, 4, 5 and 7 steps, each on phone and laptop | `all/r01c1-walk*` |
| R01C1, [two weeks](#a-households-first-two-weeks) | `short.sh`, 7 walks on the phone | 0 | 53 steps | `all/r01c1-short` |
| R01C1 on a tablet, in WebKit and at the other size | `shop-sizes.sh` | 0 | 111 passed: tablet 35, WebKit 61, the rest 15 | `rest-2/shop` |
| Shopping, Stock, Meals, cooking, timers, Finish and imports: 35 files | `journeys.sh`, Chromium | 0 | 555 passed | `all/touched` |
| `r01c1g3`, `r01c2g3` to `r01c2g6`, `u14`, `u15` | `journeys.sh`, WebKit | 1 | 81 passed, 2 of `u15` failed, [below](#two-tests-of-u15-in-webkit) | `rest-2/webkit-touched` |
| The whole pass in [WebKit](#webkit) | `webkit-pass.sh`, in nine parts | 1 in “by touch”, else 0 | 385 passed: 47, 42, 32, 24, 47, 65, 53, 30 and 45. 1 failed, `u02`, because the built page has no `parts.html`, as [before](#webkit). The browser never crashed | `rest-2/webkit` |
| `u02` by touch in WebKit, on the development bundle | `u02-webkit.sh` | 0 | 1 passed | `rest-2/u02` |
| A kill and a restart in the evening | `evening.mjs`, phone, tablet, laptop | 0 | 7 steps on each | `all/evening` |
| “Take back” twice, 200, 400, 600 and 900 ms apart | `known.mjs`, three sizes in Chromium and the phone in WebKit | 0 | One purchase came back each time. The second tap found “Taken back” | `all/known-*`, `rest-2/known-webkit` |
| Presses behind a question, double taps, quick presses, the iPhone steps | `c4-first.sh` | – | As [before](#fast-and-stray-taps): `behind`, `beside`, `second-tap`, `quick`, `term` and `conflict` ended with 0. “Remove term” twice still takes two. `greasy`, `greasy-more` and `quick-more` failed in what is below. The first eight iPhone steps passed on an emulated phone in both engines | `rest-2/c4-first` |
| Served files | `assets.sh` | 1 | As [before](#served-files): the same two words, “Next layout” and `prototype` | `all/assets` |
| Pictures | `scenes.mjs`, three sizes, and the phone in WebKit | 0, WebKit 1 | 57 of 63 pictures and the 12 papers are the same. Six differ in the time, the account and the bar of a slide show. Shopping, Stock and the timers of the walks were looked at too | `all/scenes-*`, `pairs` |

**First failures**

| What | Cause | Again |
| --- | --- | --- |
| `walk.sh`, a dinner, never ended | Ours: the new script `c7-all.sh` named the walk as its own part, so it loaded itself without end | Passed |
| `short.sh`, exit 126 | Ours: the copy could not be executed | Passed |
| `known.mjs` in WebKit, and `shop-sizes.sh` on a tablet | Another job had used up the memory, and then Linux restarted. The output is in `starved` | Passed after the restart |
| `greasy.mjs`, 2 of 34 on the phone in Chromium: “a locked phone …” and “stopped on another device while locked …” | Most likely the script. It makes timers of 3 and 2 s behind the page, which looks every 3 s, and then waits for a timer that runs. The pictures show “Eggs is done, 4 s ago” and “Rice is done, 5 s ago”, which is right | Passed, 34 of 34: three times as written, three times with timers of 6 s (`greasy-again-2`) |
| `greasy-more.mjs`, 1 of 30 on the phone in Chromium | Two taps exactly 0.7 s apart, as [before](#fast-and-stray-taps) | Not again |
| `scenes`, `greasy`, `greasy-more` and `quick-more` in WebKit, exit 1 | “ResizeObserver loop …”, as [before](#fast-and-stray-taps) | Not again |

#### Two tests of `u15` in WebKit

They have no “by touch” in their names, so no run in WebKit had them before. As written **both fail in WebKit**, on `49c5323b` (`rest-2/webkit-touched`, `u15/7`) and on `3154fb97` (`u15/6`). In Chromium both pass (`all/touched`). They count as failed above. The tests in the repository are unchanged.

| Test | Why it fails | With that allowed for |
| --- | --- | --- |
| “a correction moves nothing under a finger”, 49 px instead of at most 1. It failed 3 of 4 times, and 3 of 3 on `3154fb97` | The button “Full” lies below the screen. Playwright scrolls it into view before it presses, between the two measurements. A record of each frame shows no move after the press (`u15/probe`) | Passed, with “Full” scrolled into view before the first measurement (`u15/aligned-webkit`) |
| “nothing hides behind what is cooking”, −13.5 px instead of at least 0 | The search field was cut by the top of the screen, not by the bar. WebKit does not scroll to a field that is half in view when it gets the focus, also on an empty page | Passed, starting at the top of the page (`u15/aligned-webkit`). Every control that the test reaches with Tab came into view above the bar |

**What a cook can see** · With three cooks in the bar, a field can stay partly behind it. Tried with the three fields under “Exact change” of a food in Stock, on an emulated phone (`u15/half-webkit`, `u15/half-chromium`, `u15/half-typed-*`):

| “Reason”, 48 px high | WebKit | Chromium |
| --- | --- | --- |
| Tapped while half behind the bar | 24 px stay covered | The same |
| Reached with Tab, or given the focus by a script | 14 px stay covered | Free |
| While typing after that | 14 px stay covered. The words can be read | The same after a tap |
| Scrolled with a wheel | Free | Free |

- “What happened” and “Level” came free by themselves. The end of the page can be scrolled above the bar.
- Limitation, for [R01D](tickets/R01D.md) to take over · **A text field can stay half behind the cooking bar after a tap.** Scroll a little, and it is free. Nothing is lost.
- That is WebKit and Chromium on Linux. A real iPhone, where the keyboard comes up, was not checked.

**What carries over from `3154fb97`**, by the diff:

| Rows | Why |
| --- | --- |
| AI off, conversion and the outside tool (R01C2-A28 to A33, A49 to A53) | No file of the editor, the conversion, the import text or the backend changed. Their tests by touch ran again in WebKit all the same |
| Recovery, update, restart and full disk (R01B1, R01B2) | The backend, the deploy files and the database are the same files. `evening.mjs` killed and restarted the real app again |
| Backend tests of both slices, evaluation, late answer after SIGKILL | They run no file of the frontend. One helper of the tests changed, `fake_queue.py`, by a hook that they do not use. CI passed on `49c5323b` |
| [Data saved by the version before](#data-saved-by-the-version-before) | The backend reads and writes it, and that did not change |
| Paper, pictures of recipes and diagrams | No file of the recipe page, the diagram or print changed. The papers are the same, and the pictures as in the table above |
| The whole suite with one worker (R01C2-A56) | Not repeated here. [R01D](tickets/R01D.md) ran it on this candidate |
| The [iPhone](#iphone) | All steps but four on timers, which Dylan [repeated](#iphone) |

### What holds for R01B1 and R01B2

Their sections below, [Configuration](#configuration) and both of their handoffs belong to `86ca75a7`. There, “candidate” means that build and “prior build” means `6ef3ab1f`.

From `86ca75a7` to the candidate 51 files of the product changed. None is a table, deploy file, lock file, or one of `backup.py`, `admin.py`, `database.py`, `main.py`, `worker.py`, `accounts.py` and `operations.py`. Stock and shopping did change. So every check that reads or writes them on its way ran again on the candidate, with `33a31aa7` as the prior build:

| Check | Exit | Result |
| --- | --- | --- |
| `handoff.sh`: clean start with the built page, first import, purchase, cook, restart, comparison of every table, backup, prior build on a copy | 0 | `different: nothing` after the restart. The prior build shows every page as it was saved, and records a second cook |
| `update.sh`: a household installation moves to the candidate, back, and again | 0 | Every command 0. The app names the right build each time. The session from before works throughout, and both cooks are there |
| `rehearse.sh`: purchase and cook while the queue is held, SIGKILL, restart, staged restore, replay, isolation, AI off, deleted imports, a backup from before sending | 0 | Butter 1,000 → 200 → 50 g, each purchase and cook once. After SIGKILL `different: nothing`. In the copy only `sessions` differ. Damaged backups are refused |
| `fulldisk.sh`: a household installation on a disk that fills up | 0 | As on `86ca75a7`: records stay readable and a save gets 500. After `kill -9` the app and the supervisor come back. With room again a save and a backup succeed. An update that runs out of room exits 1 and leaves nothing behind |
| Backend tests of R01B1, R01B2 and H03, with `stocked_food`: 12 files | 0 | 466 passed |
| Benchmark on `selection_p20.json` | 0 | 5 of 5 as expected |
| The [limitations](#limitations) that were tried before (`limits.py`) | 0 | Unchanged, also both examples of T05-G1 |

These stay from `86ca75a7`, because nothing they run through changed: the development page, disabled AI at the start, refused files, the scheduled backup, the household installation with a backup from before sending, and the worker that is started by hand.

### Repeated on `3154fb97`

From `33a31aa7` 42 files of the product changed: 23 of the backend and 19 of the frontend (590 lines added, 127 removed). They hold [#494](https://github.com/dylanmccoy/stockpot/pull/494), [#495](https://github.com/dylanmccoy/stockpot/pull/495) and [#496](https://github.com/dylanmccoy/stockpot/pull/496). No table, migration, route or reply model changed. All of it is about which food a line means.

| Change | Rows |
| --- | --- |
| “1 onion (, chopped)” is read as “1 onion, chopped”, and saved so by an import | [R01C2-G11](followups.md#bugs-and-gaps) |
| A cut that is made at home, and a size, no longer name another food in stock, on the shopping list and in what is missing | [R01C1-G3 and G4](followups.md#bugs-and-gaps) |
| `1 can (15 oz) black beans` and `1 tbsp vegetable or canola oil` are read | [R01C1-G5 and G6](followups.md#bugs-and-gaps) |

| Check of the change | Result |
| --- | --- |
| `read-lines.py`, `compare-lines.py`: 8,000 texts read by both builds, 6,414 of them from the recipes of all test databases of R01C2 | No text of a recipe is read differently. 43 pieces of test code with `()` differ, and “1 can (14 oz) hominy” and “2 cans (14 oz) hominy” of a dataset are now read |
| `old-db.py`: three databases of `33a31aa7`, opened by the candidate, with a restarted cook, a meal and an import | Each saved revision is unchanged. Every reply is the same but for its time, and for the amount of the line with the stray comma, which is now known. Editing the title reads nothing again, and editing a line reads only that line |

[R01C2](#cooking-and-devices) ran on this candidate as a whole.

All of R01C1 ran again, with the tests of the candidate, Chromium 151.0.7922.34 and the built page:

| Command | Exit | Result | Folder in `runs/` |
| --- | --- | --- | --- |
| Start of the real app, `/api/health` | 0 | `"build":"3154fb97ee49f358902fbbd620e7d8cbe84a06e7"` | each |
| `journeys.sh`, AI off | 0 | 2 passed | `c6/journeys` |
| `journeys.sh`, policy `uncertain` | 0 | 2 passed | `c6/journeys` |
| `journeys.sh`, AI on, 23 files | 0 | 122 passed, 2 skipped (the row above) | `c6/journeys` |
| `journeys.sh`, `r01c2g4` and `r01c2g5` | 0 | 3 passed | `c6/journeys` |
| `late.py`, an answer after SIGKILL | 0 | The draft keeps the cook's words. One job at the queue | `c6/late` |
| `evaluate.sh`, two replays | 0 | `"deterministic": true`, code `3154fb97`, manifest `cab86bf3…`. The invented “2 glugs = 60 ml” is found as critical. P09: 5 scored, 4 excluded, the same totals | `c6/evaluate` |
| `focused.sh`, 14 backend files | 0 | 1,175 passed. Of 330 everyday lines 216 are `read` and 114 `unclear`, no gap | `c6/focused` |
| `walk.sh`, a dinner | 1, then 0 | 27 steps on each size | `c6/walk` |
| `walk-fixes`, `walk-keep`, `walk-beside` | 0 | 9, 4 and 5 steps on each size | `c6` |

**First failure** · The dinner walk still expected eggs to be kept as “2 large”. Since #495 stock has 2 eggs, as wanted. Expectation corrected, passed.

### A household's first two weeks

On the phone size, AI off, in the app as installed. 12 ordinary recipes were imported from pages.

| Walk | Exit | Checked |
| --- | --- | --- |
| `hh-each`, 14 steps | 0 | Each recipe onto the list, bought, and what can be cooked then |
| `hh-cook`, 6 steps | 0 | Five cooks. Each takes the right amounts, and Undo gives them back |
| `hh-more`, 14 steps | 0 | What 12 kinds of stock mean for recipes that write them otherwise |
| `hh-last`, 4 steps | 1, then 0 | 12 eggs cover “2 large eggs”, and 10 are left. The first run looked for “Add to Shopping”, which is rightly gone |
| `hh-asked`, 4 steps | 0 | Cans, beaten eggs, a cup of chopped onion, a balance typed as “drained” |
| `walk-chopped`, 3 steps | 0 | R01C1-G3 |
| `walk-comma`, 8 steps | 0 | R01C2-G11: a pasted link, its review, the split of salt and pepper, stock |
| `walk-look`, 7 steps | 1, then 0 | Cans on the list, a line that is half ticked, buy and Undo, “Can make now”, Stock, Exact change, dinner totals. Its first two runs had wrong expectations of the script |

### Data saved by the version before

A database made with `33a31aa7` was opened with the candidate, `runs/c6-saved`. It held remembered package sizes, accounting units, a cook of one recipe and one of two that were begun and not finished, a merge that only a split can part, an open list, lines for what is left after trimming, a waiting import and a finished diagram.

| Check | Result |
| --- | --- |
| Tables | Only `sessions` differs, from signing in |
| Amount of each food, open list, package sizes, accounting units | The same |
| 27 pages on the phone | Each opens |
| The two open cooks | Finish, and take what they should, but for the line below |
| The split | 100 g and 160 g, one bunch goes back |
| The list | Bought, and undone |
| One difference | Grams bought for a line set by hand to “What is left after trimming” count as plain food now. Its recipe says “Not sure”, and its open cook takes nothing for that line |

### A test that failed once

`u18.spec.ts` “the rebuilt panels” starts to measure colors right after it chose “Metric”. In attempt 1 the answer of the server came 39 ms after the measuring began. “Converting quantity…” then went away and the words below moved up by 64 px, from under the bar with the pages.

| On the built candidate, `runs/c6-u18*` | Failed |
| --- | --- |
| The test as it is | 0 of 16 |
| The answer let go while it measures | 23 of 40. With a CPU 4 times slower 26 of 40 |
| The answer there first | 0 of 20. With a CPU 4 times slower 0 of 20 |

No text lies on text, and after scrolling nothing covers the words. The panel shows only in developer mode.

### Repeated on `33a31aa7`

From `1079a0bc` to `33a31aa7`, the [candidate before](#earlier-candidates), three product files changed: 17 lines added, 2 removed.

| File below `frontend/src/platform` | Change |
| --- | --- |
| `parts/Dialog.tsx` | A question over a sheet has a backdrop of its own, without color |
| `main.tsx` | Notes whether the last input was a key |
| `parts/theme.css` | Focus ring of a radio button after a key |

No product file of the backend, table, deploy file, lock file or dataset changed. So these stay valid from `1079a0bc`: the late answer after SIGKILL, the evaluation, the 14 backend test files, the handoff script, and the household update and back.

What opens a dialog, sheet, menu or question ran again for R01C1 on 2026-12-27, with the tests of `33a31aa7`, Chromium 151.0.7922.34 and the built page `5cc7a21f…`. R01C2 also ran on it as a whole.

| Command | Exit | Result |
| --- | --- | --- |
| Start of the real app, `/api/health` | 0 | `"build":"33a31aa77bf01ad955f57bb8b1dbc5041012f13e"` |
| `journeys.sh`, AI off | 0 | 2 passed |
| `journeys.sh`, policy `uncertain` | 0 | 2 passed |
| `journeys.sh`, AI on, 23 files | 0 | 122 passed, 2 skipped. They need `uncertain`, the row above |
| `journeys.sh`, `r01c2g4` and `r01c2g5` | 0 | 3 passed, on a phone screen |
| `walk.sh`, a dinner | 0 | 27 steps on each size |
| `walk.sh`, `walk-fixes.mjs` | 0 | 9 steps on each size |
| `walk.sh`, `walk-keep.mjs`, the lost section | 0 | 4 steps on each size |
| `walk.sh`, `walk-beside.mjs`, R01C2-G4 | 1, then 0 | 5 steps on each size. A tap beside the question sent nothing, only the question closed, and the edit stayed |

**First failure** · `walk-beside.mjs` first ended with 1, though each step passed: the console said `ERR_FILE_NOT_FOUND`. When a photo replaces a photo, the page asks once more for the old one, which it has just let go ([R01C1-G2](followups.md#bugs-and-gaps)). The script now checks that the new photo shows, and prints this message as known. The same script fails on `1079a0bc`, with `PUT …/picture/photo` and `PATCH /shopping-list/items/…`.

The folders are below `~/.cache/stockpot/queue/R01C1/`: `runs/c4`, `runs/c4-beside-2`, `runs/c3-beside-2` on `1079a0bc`, and `first-failures/c4-walk-beside-console`.

### Earlier candidates

**`3cf0f79b93ee5558403dcc0551e0513fdcbcc690`** ([#494](https://github.com/dylanmccoy/stockpot/pull/494)) was the fifth, in `~/.cache/stockpot/queue/candidate-5`. The handoff script and three walks of R01C1 passed, and 200 browser tests and the backend tests of R01C2. The long runs were stopped when a walk through 12 ordinary recipes found:

| Fault found on it | Fixed in |
| --- | --- |
| [R01C1-G3](followups.md#bugs-and-gaps) · A cut made at home named another food in stock and on the list | [#495](https://github.com/dylanmccoy/stockpot/pull/495) |
| [R01C1-G4](followups.md#bugs-and-gaps) · So did a size: 12 eggs did not cover “2 large eggs” | [#495](https://github.com/dylanmccoy/stockpot/pull/495) |
| [R01C1-G5](followups.md#bugs-and-gaps) · “1 can (15 oz) black beans” was not read | [#496](https://github.com/dylanmccoy/stockpot/pull/496) |
| [R01C1-G6](followups.md#bugs-and-gaps) · “vegetable or canola oil” lost a word | [#496](https://github.com/dylanmccoy/stockpot/pull/496) |

**`33a31aa77bf01ad955f57bb8b1dbc5041012f13e`** was the fourth, in `~/.cache/stockpot/queue/candidate-4`. Every check of R01C2 passed on it, what #493 can touch of R01C1, and [CI](https://github.com/dylanmccoy/stockpot/actions/runs/52132949471). Dylan imported a recipe of a real site on it, which showed one fault:

| Fault found on it | Fixed in |
| --- | --- |
| [R01C2-G11](followups.md#bugs-and-gaps) · A stray comma in a note hid the food of a line | [#494](https://github.com/dylanmccoy/stockpot/pull/494) |

**`1079a0bc09b8085f83a7e888a06af7de5f605a37`** was the third, in `~/.cache/stockpot/queue/candidate-3`. All checks of R01C1 ([#488](https://github.com/dylanmccoy/stockpot/pull/488)) passed on it. [R01C2](tickets/R01C2.md) found two faults:

| Fault found on it | Fixed in |
| --- | --- |
| [R01C2-G4](followups.md#bugs-and-gaps) · A tap beside a question over a sheet pressed what lay behind it | [#493](https://github.com/dylanmccoy/stockpot/pull/493) |
| [R01C2-G5](followups.md#bugs-and-gaps) · In WebKit, no focus ring on a radio button reached by an arrow key | [#493](https://github.com/dylanmccoy/stockpot/pull/493) |

**`86ca75a713b9f47bf28cdf8249c65d063c7077ea`** was the second. All checks of R01B1 and R01B2 ([#489](https://github.com/dylanmccoy/stockpot/pull/489)) and of R01C1 passed on it. Two faults were found beside them:

| Fault found on it | Fixed in |
| --- | --- |
| [R01C1-G1](followups.md#bugs-and-gaps) · “Keep my draft” [lost a section](#a-lost-section) | [#490](https://github.com/dylanmccoy/stockpot/pull/490) |
| [R01C2-G3](followups.md#bugs-and-gaps) · The second tap of a double tap acted on what had come under the finger | [#491](https://github.com/dylanmccoy/stockpot/pull/491) |

**`6ef3ab1f8583e95b70f98a37fd2173d4b075914b`** was the first. All checks of R01B1 ([#475](https://github.com/dylanmccoy/stockpot/pull/475)) and R01B2 ([#476](https://github.com/dylanmccoy/stockpot/pull/476)) passed on it.

Each was replaced because its fixes change product code, and the [rules](tickets/R01.md#candidate-rules) then ask for a new candidate. No table changed.

| Fault found after `6ef3ab1f` | Fixed in |
| --- | --- |
| A worker started by hand sent requests while local AI was off | [#477](https://github.com/dylanmccoy/stockpot/pull/477) |
| Two presses did nothing | [#478](https://github.com/dylanmccoy/stockpot/pull/478) |
| A full disk took the app down, and a failed update kept its room | [#479](https://github.com/dylanmccoy/stockpot/pull/479) |
| Purchase sizes in cans, can sizes under Foods, names merged into a draft food | [#480](https://github.com/dylanmccoy/stockpot/pull/480) |
| After an Undo, a typed amount could double | [#481](https://github.com/dylanmccoy/stockpot/pull/481) |
| Drafts, order of steps and saving in the recipe editor | [#482](https://github.com/dylanmccoy/stockpot/pull/482), [#487](https://github.com/dylanmccoy/stockpot/pull/487) |
| Imports that stopped at half an emoji, a long line or a redirect | [#483](https://github.com/dylanmccoy/stockpot/pull/483) |
| Replies that are not from the app, and two faults in dev mode | [#484](https://github.com/dylanmccoy/stockpot/pull/484) |
| Two balances for one food, and four more faults in stock | [#485](https://github.com/dylanmccoy/stockpot/pull/485) |
| The menu moved from under a tap | [#486](https://github.com/dylanmccoy/stockpot/pull/486) |

### Environment

| Part | Version |
| --- | --- |
| System | Ubuntu 24.04.4 on WSL 2, Linux 6.18.33.2 |
| Backend | Python 3.13.15, SQLite 3.53.1, uv 0.12.5, FastAPI 0.141.1, uvicorn 0.52.4, SQLAlchemy 2.0.52, Pydantic 2.13.5 |
| Frontend | Node 24.19.0, npm 11.17.0, Vite 5.4.21, TypeScript 5.9.3, React 19.3.1 |

The lock files name every other package. From the root of the candidate:

```sh
sha256sum backend/uv.lock frontend/package-lock.json backend/tests/fixtures/selection_p20.json
git rev-parse 3154fb97:backend/tests/fixtures
```

| Input | Digest |
| --- | --- |
| `backend/uv.lock` | `c899d7a4833e1eaaa2acb4005b34f3a9db855f52b898081815b765b89972149e` |
| `frontend/package-lock.json` | `c9e7e96b41f24501b410a6e80a6ca4670fbe99f8f96922ee9c6a3cce0ee029c6` |
| Datasets, all of `backend/tests/fixtures` | Git tree `8348b04a4cda102f51b153ee9d5e5dc0b6671003` |
| `selection_p20.json`, the dataset that this slice ran | `e5b75274323feb827eb7c3ee4b3d763e30b34b80bb7d1db1f7b7bad496368312` |
| The page of the first import | `d422d8e4ff9f94e509d8e3afaa2329d63cd8a7decfff825141a8252f4e0b6395` |

The page is `PAGE` in [`test_platform_r01b1.py`](../../backend/tests/test_platform_r01b1.py). It is invented: two recipes with a story and a comment line around them. From `backend/` of the candidate:

```sh
uv run python -c "import hashlib; from tests.test_platform_r01b1 import PAGE; print(hashlib.sha256(PAGE.encode()).hexdigest())"
```

### Configuration

The first table is for R01B1 and R01B2, on `86ca75a7`. [R01C1](#where-it-ran) has its own. Every path was unused before. All data is synthetic. Ports are on `127.0.0.1` only.

| Installation | Port | Database, below `~/.cache/stockpot/queue/R01B-2/` |
| --- | --- | --- |
| Candidate, with the built page | 9240 | `run1/live/platform.sqlite` |
| Development page of the candidate | 6390, with `PLATFORM_API_TARGET` on 9240 | None |
| Candidate on the staged copy | 9241 | `run1/staged/platform.sqlite` |
| Prior build on its own copy | 9242 | `run1/prior-rerun/platform.sqlite` |
| Candidate as a [household installation](operations.md) | 9243 | `run1/household/data/` |
| Refused files | 9244, never opened | `run1/refused-version/`, `run1/refused-table/` |
| Handoff script: candidate, prior build | 9245, 9246 | `handoff/live/`, `handoff/prior-copy/` |
| Household installation that is updated | 9247 | `update2/household/data/` |
| Household installation on a full disk | 9248 | On a disk in memory, gone since |
| R01B2: stand-in queue, apps, household installation | 9250; 9251, 9253, 9254 and 9256; 9255 | `run2/`, `house/`, `off/` |

| Setting | Value |
| --- | --- |
| `STOCKPOT_PLATFORM_DB` | The path above |
| `STOCKPOT_PLATFORM_REGISTRATION_CODE` | A throwaway code. Not set for the household installation |
| `STOCKPOT_PLATFORM_FRONTEND` | `frontend/dist-platform` of the build, on 9240 and 9245 |
| `STOCKPOT_PLATFORM_INFERENCE_URL` and the other inference settings | Not set for R01B1. The stand-in queue for R01B2 |
| `STOCKPOT_TAILSCALE` | `/bin/false`, so that nothing could reach the real one |

## Installation, restart and recovery

[R01B1](tickets/R01B1.md), run on 2026-12-27 from 10:12 UTC. “Fixture” is `uv run python -m tests.test_platform_r01b1`, with the arguments under [Handoff](#handoff-to-r01b2). The [transcripts and scripts](https://github.com/dylanmccoy/stockpot/pull/489) are in comments of the pull request, without lists of packages. The backup of [Recovery](#recovery) was made after the restart and before the second cook.

| Check | Result |
| --- | --- |
| [Startup](#startup) | Passed |
| [Disabled AI and first import](#disabled-ai) | Passed |
| [Restart with records](#restart) | Passed |
| [Recovery into a copy](#recovery) | Passed |
| [Prior build](#prior-build) | Passed |
| [Refused files](#refused-files) | Passed |
| [Scheduled backup](#scheduled-backup) | Passed |
| [Update of a household installation, and back](#update-and-back) | Passed |
| [Full disk and failed updates](#full-disk-and-failed-updates) | Passed |
| [Tests](#tests) | 126 passed |

### Startup

The [installation guide](install.md) on an unused path.

| Command | Exit | Result |
| --- | --- | --- |
| `uv sync --frozen` | 0 | 85 packages |
| `npm ci`, then `npx vite build --config vite.platform.config.ts` | 0 | `dist-platform/platform.html` |
| `uv run uvicorn platform_app.main:from_environment --factory --host 127.0.0.1 --port 9240` | Runs | “Application startup complete” |
| `curl /api/health` | 0 | 200, `"build":"86ca75a7…"` |
| `curl /` and each file that it names | 0 | 200 |
| `curl /api/recipes`, signed out | 0 | 401 |
| `npx vite --config vite.platform.config.ts --port 6390` | Runs | The page answers and reaches the API |

Chromium signed in at phone width on 9240 and 6390 and showed the recipe. It sent nothing to another address, and the page had no error.

**First failure, on the earlier candidate** · Without `npm ci`, `npx vite build --config vite.platform.config.ts` exits 1: “Cannot find package `@tailwindcss/vite`”. The guide did not say to run it first. It does now, and the steps above follow it.

### Disabled AI

| Command | Exit | Result |
| --- | --- | --- |
| Fixture `fill` | 0 | See below |
| `deploy/platform-worker.sh start --root <folder>` | 0 | `inference disabled; no worker started` |
| `uv run python -m platform_app.worker` | 1 | It names the two settings that it needs |

`fill` stops at the first difference. It checked:

1. **Cold start** · A new household gets chef mode, dinner at 18:30, original units, the traditional recipe view and no trusted estimates. No preference has any evidence behind it, and nothing is learned yet.
2. **Import** · The page with two recipes waits for the cook. The title is corrected and the recipe saved. It has its two groups, three steps in order and its address, and the page can still be read.
3. **No provider** · The import says that no check is set up, and no job waits.
4. **Purchase** · 500 g butter and 1,000 g flour go from the shopping list to stock.
5. **Cook** · The first cook takes 200 g butter and 300 g flour. 300 g and 700 g are left.

### Restart

| Command | Exit | Result |
| --- | --- | --- |
| Fixture `inventory`, before the stop | 0 | The counts below |
| `kill -TERM` of the app | 0 | “Application shutdown complete”, and nothing answers on the port |
| The same start command | Runs | Another process on the same file |
| Fixture `compare`, before anyone signed in | 0 | `different: nothing`, for every row of every table |
| Fixture `read`, after a new sign-in | 0 | Every page is as it was saved |
| Fixture `cook-again` | 0 | One new cook |

| Category | Before | After the restart | After the second cook |
| --- | --- | --- | --- |
| Recipes, revisions | 1, 1 | 1, 1 | 1, 2 |
| Imports, sources | 1, 1 | 1, 1 | 1, 1 |
| Bought items | 2 | 2 | 2 |
| Stock balances, changes | 2, 4 | 2, 4 | 2, 6 |
| Cook sessions, cook records | 1, 1 | 1, 1 | 2, 2 |
| Observations | 13 | 13 | 18 |
| Saved replies | 9 | 9 | 13 |
| Foods, other names of foods | 379, 500 | 379, 500 | 379, 500 |
| Users, sessions | 1, 1 | 1, 1 | 1, 3 |

- `read` opens the purchase, stock with its history, the recipe, the import with its page, and the first cook. IDs, items and amounts are the same.
- `cook-again` first changes the recipe to 100 g butter and a new title. The new cook shows that. The first cook still shows its own revision, with 200 g butter.
- **Nothing ends with age** · No code deletes a source, record or observation because of its age. After a sign-in and a second cook ten years later, only the old session was gone (`test_nothing_goes_away_with_age`). Sessions end 30 days after their last use and join codes after a day.

### Recovery

With the app on 9240 running. Commands are `uv run python -m platform_app.admin <command>`, from `backend/` of the candidate.

| Command | Exit | Result |
| --- | --- | --- |
| `sha256sum` of the running file | 0 | `7a920773…` |
| `backup`, made before the second cook | 0 | `version: 1`, `build: 86ca75a7…` |
| `status --max-age-hours 30` | 0 | `age_hours: 0.00` |
| `verify` | 0 | The same archive |
| `restore --to <unused path>` | 0 | `sessions_ended: 2` |
| Candidate on the copy, 9241, then fixture `read` and `cook-again` | 0 | Every page is as it was saved. The copy takes a new cook |
| `sha256sum` of the running file, after this and the [prior build](#prior-build) | 0 | `7a920773…`, and no other file beside it |
| `reset-password` and `migrate` on the copy | 0 | `sessions_ended: 2`, `version: 1` |

**Operator gap** · No page of the app makes, shows or restores a backup. Whoever runs the installation uses the [commands](install.md#operator-commands).

### Prior build

As in [Go back to an earlier build](install.md#go-back-to-an-earlier-build), from `backend/` of the prior build. The fixture ran from the branch of this report, because `--one-build-only` is new there, and the last `restore` from the candidate.

| Command | Exit | Result |
| --- | --- | --- |
| `git worktree add --detach <folder> 6ef3ab1f`, `uv sync --frozen` | 0 | The build |
| `verify` of the candidate's archive | 0 | `version: 1` |
| `restore --to <unused path>` | 0 | Its own copy |
| Start on 9242, then `curl /api/health` | 0 | `"build":"6ef3ab1f…"` |
| Fixture `read` and `cook-again`, with `--one-build-only asked` | 0 | Every page is as it was saved, apart from `asked`. The copy takes a new cook |
| And back: `backup` of that copy, `restore` with the candidate, start on 9241 | 0 | It lists both cooks |

**First failure** · Without that option `read` exits 1 at the page of the cook session. Since [#481](https://github.com/dylanmccoy/stockpot/pull/481) that page has the field `asked`, which the prior build does not know. A comparison of all ten pages found no other difference. It is no fault: `asked` is worked out for each reply and not stored. The step of the test now takes the name of a field that only one build has.

### Refused files

Both builds share a database version, so these files are synthetic. Each is a copy of the backup with one change.

| Change | Start on 9244 | The file afterwards |
| --- | --- | --- |
| Another version name | Exit 1: “Refusing an unrecognized or incompatible database”, with the path. Nothing listens | `d18f6140…` before and after. No other file beside it |
| One table more | The same, with “unexpected table another” | `5d404a1a…` before and after. No other file beside it |

### Scheduled backup

The app keeps this schedule itself: `run` of [`deploy/platform.sh`](operations.md#commands) makes the backup at `STOCKPOT_BACKUP_TIME`. Windows would only start `run`, so here it was started by hand. No timer, task or address of this PC was changed.

| Command, as in [Household operation](operations.md) | Exit | Result |
| --- | --- | --- |
| `install --checkout <candidate> --commit 86ca75a7…` | 0 | `state: stopped` |
| `restore --archive <the backup from Recovery>` | 0 | A database with the records of the first cook |
| `run`, with `STOCKPOT_BACKUP_TIME=05:52` | Runs | `keeping … running` |
| `start` | 0 | `state: running` at 05:15:25, and one backup at once, because the restored database had none yet. That one does not count |
| `status`, after 05:52 | 0 | `backup: …/platform-20261227T105200312460Z.manifest.json` |
| `cat run/backup.json` | 0 | `"tried"` and `"good"` at `2026-12-27T05:52:00-05:00`, `"problem": null` |
| `verify` of that backup | 0 | `version: 1`, `build: 86ca75a7…`. It has the recipe, both bought items and the cook |
| `stop --all` | 0 | Nothing runs any more |

A backup that is due within half an hour of the last one waits until that time is over.

### Update and back

A household installation of the prior build, on 9247 with throwaway paths. Its records are the backup in `~/.cache/stockpot/queue/R01B1/handoff/archives/`, which the prior build made after its first cook. Commands are those of [Household operation](operations.md). One session was opened before the update and used after each step.

| Command | Exit | Result |
| --- | --- | --- |
| `install --commit 6ef3ab1f…`, `run`, `restore`, `start` | 0 | It runs the prior build. Every page is as it was saved |
| `update --commit 86ca75a7…` | 0 | The app names `86ca75a7…`, on the same database file, after one more backup. The session still opens it |
| Fixture `read` and `cook-again`, with `--one-build-only asked` | 0 | Every page is as it was saved. One new cook |
| `rollback` | 0 | The app names `6ef3ab1f…`. The session still opens it, and it lists both cooks |
| `update` to `86ca75a7…` again | 0 | “is built already”. The session and both cooks are there |

**`run` stays the old one** · `update` changes the app and what supervises it. `run` itself, which Windows starts, stays until it ends:

| Moment | `run` | Supervisor | App |
| --- | --- | --- | --- |
| After the update | `6ef3ab1f` | `86ca75a7` | `86ca75a7` |
| After `stop --all`, `run` and `start` | `86ca75a7` | `86ca75a7` | `86ca75a7` |

So an installation made with the earlier candidate gets all of [#479](https://github.com/dylanmccoy/stockpot/pull/479) only after `stop --all` or a restart of Linux.

**First failure** · The first run listed no processes, because the script did not find them. Everything else passed. These tables are the rerun, on a new installation.

### Full disk and failed updates

**Full disk** · A household installation on a disk of 2.5 GB in memory, with the same backup. The disk was then filled up. The last block of each log was filled too. `kill -9` hit the app, and later its supervisor. Each look came 25 s after that.

| Moment | Prior build `6ef3ab1f` | Candidate |
| --- | --- | --- |
| The disk is full | Saved records can be read. A save gets 500 | The same. The 500 now says “Something went wrong on the server.” |
| `backup` | Exit 1, “database or disk is full” | The same |
| `kill -9` of the app | **`run`, the supervisor and the app are gone** | The app is back. Records can be read, and a save gets 500 |
| `kill -9` of the supervisor | Already gone | Both are back. `status` still shows the old start time of the app, until there is room |
| Room again | Nothing runs | A save and a `backup` succeed without a restart by hand |

**Failed updates** · On the candidate, with `run` of the candidate.

| `update` | Exit | Result |
| --- | --- | --- |
| To a commit whose page cannot be built | 1 | `releases` holds what it held before, and the size of the installation is unchanged. The app goes on, and so does the session |
| With 150 MB left, to a release that needs more | 1 | “No space left on device”. 150 MB are free again, nothing of the release is left, and a save succeeds |

**First failure** · In the first run on a full disk the prior build stayed up as well, so that run proved nothing. The last block of each log still had room for a few lines. The table is the rerun, which fills those blocks too.

### Tests

| Command, from `backend/` | Exit | Result |
| --- | --- | --- |
| `uv run pytest -n 6 --dist worksteal -rf -o addopts= tests/test_platform_r01b1.py tests/test_platform_f03.py tests/test_platform_persistence_contract.py tests/test_platform_p05.py tests/test_platform_p18.py tests/test_platform_p19.py` | 0 | 126 passed |
| `uv run pytest -n 6 --dist worksteal -rf -o addopts= tests/test_platform_h03.py`, the household deployment | 0 | 98 passed |
| `uv run python -m platform_app.selection_benchmark tests/fixtures/selection_p20.json` | 0 | 5 of 5 as expected |

The tests ran in the branch of this report, and the benchmark on the candidate. The product code of the branch is that of the candidate: `git diff --stat 86ca75a7 HEAD -- backend frontend deploy` names only `test_platform_r01b1.py`.

### Not checked here

| What | Where |
| --- | --- |
| Busy or interrupted queue, damaged backups, repeated requests, separate households | [R01B2](tickets/R01B2.md) |
| Whole journeys in a browser, evaluation | [R01C1](tickets/R01C1.md) |
| Cooking, tablets, WebKit, accessibility | [R01C2](tickets/R01C2.md) |
| The Windows task, the private address, a start with nobody signed in | The [switch from v1](operations.md#switch-from-v1) |

### Handoff to R01B2

- **Ready to use** · `~/.cache/stockpot/queue/R01B-2/handoff/` is what the script below left. No app runs on it.
  - `live/platform.sqlite` · The candidate's database, after the first cook. It matches `saved.json`, apart from sessions.
  - `archives/` · Its backup.
  - `prior-copy/platform.sqlite` · The same records in the prior build, with a second cook.
  - `candidate/`, `prior/` · Both builds.
- **A new one** · Save this as `handoff.sh`. Run `ROOT=<new folder> CHECKOUT=<checkout of main> bash handoff.sh`, both as absolute paths. The candidate's own copy of the test lacks `--one-build-only`. It ended with exit 0. `PORT` and `PRIOR_PORT` choose other ports.
- **Account** · `alice`, with the password in the test file. The steps `read`, `compare` and `cook-again` need the records as `fill` left them.

```sh
#!/usr/bin/env bash
set -eu
CANDIDATE=86ca75a713b9f47bf28cdf8249c65d063c7077ea
PRIOR=6ef3ab1f8583e95b70f98a37fd2173d4b075914b
: "${ROOT:?a folder that does not exist yet}" "${CHECKOUT:?a checkout with backend/tests/test_platform_r01b1.py}"
[[ $ROOT == /* && $CHECKOUT == /* && ! -e $ROOT ]] || { echo "Use absolute paths, and a new ROOT" >&2; exit 2; }
PORT=${PORT:-9245} PRIOR_PORT=${PRIOR_PORT:-9246}
trap 'kill ${APP:-} ${OLD:-} 2> /dev/null || true' EXIT
for name in $(compgen -e STOCKPOT_ || true); do unset "$name"; done
export STOCKPOT_PLATFORM_REGISTRATION_CODE=fixture-code
mkdir -p "$ROOT"/{live,prior-copy}

# Both builds
git -C "$CHECKOUT" worktree add --detach "$ROOT/candidate" "$CANDIDATE"
git -C "$CHECKOUT" worktree add --detach "$ROOT/prior" "$PRIOR"
for build in candidate prior; do (cd "$ROOT/$build/backend" && uv sync --frozen); done
(cd "$ROOT/candidate/frontend" && npm ci && npx vite build --config vite.platform.config.ts)

serve() {  # <build> <database> <port>
  cd "$ROOT/$1/backend"
  STOCKPOT_PLATFORM_DB="$2" exec .venv/bin/python -m uvicorn platform_app.main:from_environment --factory \
    --host 127.0.0.1 --port "$3" >> "$ROOT/$1.log" 2>&1
}
ready() {  # <port> <process>: the app that answers has to be the one just started
  curl -fsS --retry 40 --retry-delay 1 --retry-connrefused "http://127.0.0.1:$1/api/health"
  echo
  kill -0 "$2"
}
step() { (cd "$CHECKOUT/backend" && uv run python -m tests.test_platform_r01b1 "$@" --saved "$ROOT/saved.json"); }
admin() { (cd "$ROOT/$1/backend" && uv run python -m platform_app.admin "${@:2}"); }

# Clean start with the built page, first import, purchase and first cook
export STOCKPOT_PLATFORM_FRONTEND="$ROOT/candidate/frontend/dist-platform"
serve candidate "$ROOT/live/platform.sqlite" "$PORT" & APP=$!
ready "$PORT" "$APP"
step fill --address "http://127.0.0.1:$PORT"
step inventory --database "$ROOT/live/platform.sqlite"

# Restart
kill "$APP"; wait "$APP" || true
serve candidate "$ROOT/live/platform.sqlite" "$PORT" & APP=$!
ready "$PORT" "$APP"
step compare --database "$ROOT/live/platform.sqlite"
step read --address "http://127.0.0.1:$PORT"

# A copy for the prior build, while the candidate runs. It does not know the field `asked` of a cook session
admin candidate backup --database "$ROOT/live/platform.sqlite" --archives "$ROOT/archives"
unset STOCKPOT_PLATFORM_FRONTEND
admin prior restore --archive "$(ls "$ROOT"/archives/*.manifest.json)" --to "$ROOT/prior-copy/platform.sqlite"
serve prior "$ROOT/prior-copy/platform.sqlite" "$PRIOR_PORT" & OLD=$!
ready "$PRIOR_PORT" "$OLD"
step read --address "http://127.0.0.1:$PRIOR_PORT" --one-build-only asked
step cook-again --address "http://127.0.0.1:$PRIOR_PORT" --one-build-only asked
```

## Busy queue, staged restore, replay and isolation

[R01B2](tickets/R01B2.md), run on 2026-12-27 from 10:17 UTC, with real processes. “Step” is `uv run python -m tests.test_platform_r01b2`, from `backend/`. The [transcripts and scripts](https://github.com/dylanmccoy/stockpot/pull/489) are in comments of the pull request. The queue is a stand-in of the test on port 9250. No request went to the real one.

| Evidence | Result |
| --- | --- |
| [Prior build](#prior-build-on-its-copy) | Passed |
| [Purchase and cook while the queue is held](#purchase-while-the-queue-is-held) | Passed |
| [Crash and restart](#crash-and-restart) | Passed |
| [Staged restore](#staged-restore) | Passed |
| [Replay in the copy](#replay-in-the-copy) | Passed |
| [Isolation in the copy](#isolation-in-the-copy) | Passed |
| [AI off, and deleted imports](#ai-off-and-deleted-imports) | Passed, also with a [worker started by hand](#a-worker-started-by-hand) |
| [A backup from before sending](#a-backup-from-before-sending) | The risk is real. The guide now has the steps |
| [Learned preferences](#learned-preferences) | Passed |
| [Tests](#tests-of-this-slice) | 151 passed |

**Records** · Alice and Carol share a household. Bob has his own. One page is imported twice and a diagram is asked for, so three requests wait: two import checks and one diagram. The handoff's database already had butter and no request, so this one is new.

| Moment | Butter | Requests |
| --- | --- | --- |
| Imports and diagram saved. **Backup 1** | None | 3 waiting |
| Worker sends, queue holds them | None | 3 `submitted` |
| Two packs of 500 g bought | 1,000 g | Still running |
| Sauce batch cooked. It takes 800 g and saves 600 g of sauce. **Backup 2** | 200 g | Still running |
| In the copy of backup 2, the pasta is cooked too | 50 g | Unchanged |

### Prior build on its copy

`verify` and `restore` with `6ef3ab1f` on the backup of the [handoff](#handoff-to-r01b2) exit 0. It starts on 9256, `/api/health` names `6ef3ab1f…`, and after a new sign-in every page is as it was saved, apart from the field [`asked`](#prior-build).

### Purchase while the queue is held

| Command | Exit | Result |
| --- | --- | --- |
| Step `fill`, then `platform-worker.sh start` | 0 | The queue has 3 jobs, all held as `running` |
| Step `buy` | 0 | 1,000 g butter. All 3 requests still `submitted` |
| Step `cook` | 0 | 200 g butter and 600 g sauce. All 3 still `submitted` |

### Crash and restart

`kill -9` of the app, the supervisor, the worker and its child.

| Command | Exit | Result |
| --- | --- | --- |
| `platform-worker.sh status` | 3 | Stopped |
| Start of the app, then the comparison of every table, before anyone signed in | 0 | `different: nothing` |
| `platform-worker.sh start`, then step `read` | 0 | 200 g butter, and 3 requests `submitted` |
| Jobs at the queue | 0 | The same 3, by ID and key |
| At the end, once the queue let them go | 0 | All 3 `complete`, and still 3 jobs |

### Staged restore

`uv run python -m platform_app.admin restore`, with the app running and each `--to` a path that did not exist.

| Backup | Exit | Result |
| --- | --- | --- |
| One byte changed | 1 | “Snapshot digest/size mismatch”. The folder was not created |
| Cut short | 1 | The same |
| A stored page damaged | 1 | “Corrupt compressed blob”. The folder was not created |
| Another version name | 4 | “Incompatible platform schema … Use the build that created it.” The folder was not created |
| Backup 2 | 0 | `sessions_ended: 13` |
| Backup 1 | 0 | `sessions_ended: 3` |

- The digest of the running file was `cd1a31ba…` before and after all of them.
- **Compared with the running file** · Only the sessions of the copy of backup 2 differ. Recipes, revisions, purchase, stock, the open meal, requests and references are the same.
- **Observations** · 16, as the backup's manifest says.
- **Shared page** · Both imports still refer to the one stored page, and it can be read.
- **Open meal** · The sauce is recorded and the pasta is still to do.
- **Requests** · All 3 name the same job and key as before.

### Replay in the copy

In the copy of backup 2 on 9253, with local AI off.

| Command | Exit | Result |
| --- | --- | --- |
| An old session on the running app, then on the copy | 0 | 200, then 401 |
| Step `read`, after a new sign-in | 0 | 200 g butter and 600 g sauce |
| Step `repeat`: import, purchase and sauce batch with their saved keys | 0 | The first replies again. Still 200 g and 600 g |
| Comparison of every table | 1, as expected | `different: sessions`, from signing in. No import, purchase, credit or observation was added |
| Step `finish` | 0 | The pasta takes 150 g. 50 g left |
| Step `repeat` again | 0 | The first replies. Still 50 g |

The same keys with another request get 409 (`test_repeated_requests_change_nothing_in_the_copy`).

### Isolation in the copy

Step `apart` exits 0 as Bob. It stops at the first answer that is not 404. The other two rows are `test_only_a_new_sign_in_opens_the_copy` and `test_people_and_households_stay_apart_in_the_copy`.

| Who | Gets |
| --- | --- |
| Nobody signed in | 401 for the import, the purchase and the meal |
| Bob, from another household, with Alice's IDs | 404 for the import, its page, its check, the recipe, the diagram, the cook and its record. The same for his writes and cancellations. His own lists are empty |
| Carol, from the same household | The shared records, without Alice's personal choices |

### AI off, and deleted imports

`STOCKPOT_PLATFORM_INFERENCE_VERIFICATION=disabled`, in the copy of backup 2. The waiting requests are those in the copy of backup 1.

| What | What the app says |
| --- | --- |
| `platform-worker.sh start` | `inference disabled; no worker started` |
| A request that waits or was sent | Its state, on the import or diagram, and that AI is off. One that waits can still be cancelled |
| Delete one import of the page | `source_deleted: true`, `blob_deleted: false`, `remaining_blob_references: 1`. Nothing about the queue. Its check answers 404 |
| Delete the second import | The page is removed (`test_a_deleted_import_claims_no_cancellation`) |

**What can still be told** · Only the database keeps the job of a deleted import. Step `jobs` reads it.

| Moment | State here | Job | Cancellation |
| --- | --- | --- | --- |
| Deleted with AI off | `cancelled` | `job-1`, still running at the queue | `requested` |
| Worker on again | `cancelled` | `job-1`, still running at the queue | `unconfirmed` |
| Queue stopped the job before it ran | `cancelled` | Stopped | `confirmed`, only in the test |

### A backup from before sending

Backup 1 was made while all 3 requests waited. The queue has had them since.

| Copy of backup 1 | Jobs at the queue |
| --- | --- |
| AI off: `platform-worker.sh start` starts nothing | 3 |
| Compared: the 3 waiting keys are at the queue already, so all are cancelled in the app. Then the worker starts | 3 |
| **Not compared**: the worker starts at once | 6. Jobs 4 to 6 have the keys of jobs 1 to 3 |

- **Risk** · The queue may do the same work twice. A queue that recognizes a repeated key makes no second job (`test_a_copy_from_before_sending_can_send_twice`). Whether the real one does was not checked.
- **Household installation** · The same on 9255: `restore` and `start` sent 3 requests at once. With AI off in the operator file nothing was sent, all 3 were cancelled in the app, and nothing followed after AI was on again.
- **Guide** · It said to start the worker straight away. It now says to [compare the requests](install.md#compare-the-ai-requests-of-a-backup) first.

### A worker started by hand

On the earlier candidate it sent what waited, although AI was off: [R01B2-G1](followups.md#bugs-and-gaps), fixed in [#477](https://github.com/dylanmccoy/stockpot/pull/477). On this candidate it sends nothing.

Three requests wait. Each row follows the one before.

| Command | Result | Jobs at the queue |
| --- | --- | --- |
| `platform-worker.sh start`, AI off | `inference disabled; no worker started`, exit 0 | 0 |
| `uv run python -m platform_app.worker`, AI off | `inference disabled; no worker started`, exit 0 | 0. On the earlier candidate 3 |
| `platform-worker.sh start`, AI on | Runs | 3 |

### Learned preferences

By the tests. The first row is a new installation. The other two are restored copies.

| Check | Result |
| --- | --- |
| No evidence | Nothing is suggested |
| Rebuild with changed rules | A choice made by hand stays. What was reset does not come back. Both publishers of a cup weight keep their label |
| Stock that was not tracked for a while | The app asks for a count |

### Tests of this slice

| Command, from `backend/` | Exit | Result |
| --- | --- | --- |
| `uv run pytest -n 6 --dist worksteal -rf -o addopts= tests/test_platform_r01b2.py tests/test_platform_r01a.py tests/test_platform_p05.py tests/test_platform_p25.py tests/test_platform_preferences.py tests/test_platform_p18.py` | 0 | 151 passed |
| `uv run python -m platform_app.selection_benchmark tests/fixtures/selection_p20.json` | 0 | 5 of 5 as expected |
| All backend tests, in CI on the candidate | 0 | 11,422 passed: 11,375 in the five `backend` shards of [CI](https://github.com/dylanmccoy/stockpot/actions/runs/52093048863) and 47 in `backend-checks` of [Checks](https://github.com/dylanmccoy/stockpot/actions/runs/52093048786) |

The tests ran in the branch of this report, like [those of R01B1](#tests). The benchmark is the run named there. CI ran on main at the candidate itself.

### First failures

None of these was a fault of the product. All but the last are from the earlier candidate, and their corrections were in the scripts from the start this time.

| First | Then |
| --- | --- |
| The first rehearsal passed each check but did not end, because its stand-in queue waited for itself. It had no diagram | Script corrected |
| The first comparison of two builds of the worker stopped, because the app of the first still had the port | The script waits for it |
| On this candidate: the prior build lacks the field `asked` | See [Prior build](#prior-build). The rehearsal ran once, after that correction |

### Handoff to R01C1

- **Candidate** · `86ca75a713b9f47bf28cdf8249c65d063c7077ea`, as under [Candidate](#candidate). Its built checkout is `~/.cache/stockpot/queue/R01B-2/candidate`. Use it read-only.
- **Same candidate** · The [command](tickets/R01.md#candidate-rules) from `86ca75a7` to `origin/main` named no file on 2026-12-27. If it names one, use the detached checkout.
- **Ready to use** · In `~/.cache/stockpot/queue/R01B-2/run2/`. No app runs on it. Copy a file before you use it.
  - `live/platform.sqlite` · 200 g butter, the open meal, and the 3 requests `complete`.
  - `archives-before/`, `archives-after/` · Backups 1 and 2.
  - `candidate/`, `prior/` · Both builds, without a built page.
  - A simpler database, with one cook and no request, is in [`handoff/`](#handoff-to-r01b2).
- **Accounts** · `alice`, `carol` and `bob`, with the password in the test file of [R01B1](../../backend/tests/test_platform_r01b1.py).
- **Late answers** · `queue --port <port>` is the stand-in queue. It reads `hold`, `release` and `show` from its input.
- **A new one** · From `backend/`:

  ```sh
  uv run python -m tests.test_platform_r01b2 queue --port <queue port>
  uv run python -m tests.test_platform_r01b2 fill --address http://127.0.0.1:<port> --saved <file>
  ```

  The app needs `STOCKPOT_PLATFORM_REGISTRATION_CODE=fixture-code` and `STOCKPOT_PLATFORM_INFERENCE_URL` on the queue's port. `buy` and `cook` follow with the same arguments.

| Still open | Where |
| --- | --- |
| A late AI answer after an edit, whole journeys in a browser, evaluation | [R01C1](tickets/R01C1.md) |
| Cooking, tablets, WebKit, accessibility | [R01C2](tickets/R01C2.md) |
| The independent repeat and the verdict | [R01D](tickets/R01D.md) |
| Whether the real queue recognizes a repeated key | Not planned. Nobody may use it here |

## Import, shopping and evaluation

[R01C1](tickets/R01C1.md), on 2026-12-27, on `1079a0bc09b8085f83a7e888a06af7de5f605a37`, the [third candidate](#earlier-candidates). There “candidate” means that build. All of it was [repeated](#repeated-on-3154fb97) on the candidate. Every criterion passed. One [product fault](#a-lost-section) was found on the candidate before it, and is fixed since.

| Same for every journey | |
| --- | --- |
| Build | The candidate's own built page (`dist-platform`, all files together `7e7bc6e3…`), and its backend |
| Browser | Chromium 151.0.7922.34, from Playwright, without a window |
| System | As under [Environment](#environment) |
| Phone | 390 × 844 |
| Desktop | 1280 × 720 |
| Account | New for each test, in a household of its own: `fixture_<random>`. In `p20` it is `p20_done_<random>`. `isolation` has two, `alice_<random>` and `bob_<random>`, in two households |
| AI | A stand-in in the test server. No model ran |

### Where it ran

Each run had a new database, on `127.0.0.1` only. The folders are below `~/.cache/stockpot/queue/R01C1/runs/`.

| Run | Ports | Folder |
| --- | --- | --- |
| Browser journeys, test server and built page | 9261, 6401 | `c3-4` |
| `late.py`: stand-in queue, real app | 9262, 9263 | `c3/late` |
| `evaluate.sh`, test server and built page | 9264, 6404 | `c3/evaluate` |
| Walks, real app. The first try is in `c3` | 9265 | `c3-2`, `c3/keep` |
| Handoff script: candidate, prior build | 9266, 9267 | `c3-handoff` |
| Household installation that is updated | 9268 | `c3-update` |
| Backend tests | None | `c3-3/focused` |

### Journeys

The tests are from `d9d2775b`. “Both” is phone and desktop.

| Criteria | Test in `frontend/platform-e2e` | Size | Expected and observed |
| --- | --- | --- | --- |
| A1–A5, S12, S15 | `p03.spec.ts` “one corrected card of a noisy page …”, with AI off | Both | “Local AI is not configured.” Two candidates. One corrected card gives one recipe, which reopens with its origin, groups and steps in order. “First reading” still shows 2 onions after the correction to 3 |
| A6, A7, S14 | `p20.spec.ts` “shows a late comparison beside an unchanged draft” | Both | The cook wrote 25 g sugar and the page says 30 g. The draft keeps 25 g, also after a reload. The comparison shows 30 g |
| A7, S10 | `p07b.spec.ts` “regenerate and merge” | Both | “Apply regenerated fields” waits for a choice for Ingredients |
| A8, S27 | `p07b.spec.ts` “policy skip”, with the policy `uncertain` | Both | “No check was queued: the policy checks only uncertain drafts, and this one is complete.” |
| A9, A11 | `p07b.spec.ts` “check, notes and policy” | Both | Notes stand apart from the method. The core attempts stay 1 after two requests for notes |
| A13 | `p07b.spec.ts` “by touch at 390 px” | Phone | A used-up limit goes on only after the cook says so |
| A13 | `p07b.spec.ts` “by keyboard”, “extend after reload” | Desktop | The same |
| A14, A15, A18, S5, S30 | `r01c1.spec.ts` “a chosen alternative is bought once …” | Both | 60 g and the chosen 100 g are one line of 160 g butter. The garnish that was left out is absent. A lost reply is sent again with the same key, and the later count of 90 g stays |
| A16, S28 | `p18.spec.ts` “checked purchases are received once …” | Both | Each package counts once, also after a reload |
| A16, S25, S28 | `e05c.spec.ts` “the steak dinner is shopped by keyboard on desktop” | Desktop | Shopped with the keyboard alone, with a visible focus |
| S26, S28 | `e05c.spec.ts` “a one-off is shopped by touch at 390 px” | Phone | Shopped by touch, without a long press |
| A17 | `e09a.spec.ts` “edit and finish a dinner by keyboard” | Both | 40 g and 30 g were reviewed, and 70 g left stock |
| S34 | `r01c1.spec.ts` “a count, a purchase and a cook stand in one history of the food” | Both | Counted 80 g, added 500 g, removed 60 g, in one list |
| A19 | `p06.spec.ts` “history, independent variants and reversible archive” | Both | The comparison names the changed field. A variant is made, archived and brought back |
| A19–A21 | `r01c1.spec.ts` “restoring and editing recipes …” | Both | A cook that has begun keeps its step after the recipe was brought back to version 1. A new step in the variant leaves the original as it was |
| A22 | `p25.spec.ts` “learning controls …” | Both | A reset stays after the replay. Nothing had been learned here. The backend test below resets a learned value |
| A23, S1, S2, S24 | `isolation.spec.ts` “private drafts and conflicts clear on cancel and sign out” | Both | Register worked at the first try. The other household gets “Page not found” and 404, the old sign-in 401. The pasted words of an unsaved recipe are gone from the tab |
| A24, S13 | `p23b2.spec.ts` “joins a copied line …” | Desktop | Only reviewed cases are in the file |
| A24, S13 | `p23b2.spec.ts` “works on a phone by touch and by keyboard” | Phone | The file downloads by touch and by keyboard. [`evaluate.sh`](#evaluation) checks the content of a file of its own |

Two more ran by script, in the same browser:

| Criteria | Script and account | Where | Expected and observed |
| --- | --- | --- | --- |
| A6, A7, S14 | `late.py`, `alice` | The real app with `platform-worker.sh`, both sizes | The app and its 3 worker processes got SIGKILL while the queue held the request. After the restart the answer came. The draft said 25 g, the comparison 30 g. The queue had one job |
| A24–A26, S11, S13 | `evaluate.sh`, `eval_<random>` | The test server with the built page, phone only. Then the commands on the file | See [Evaluation](#evaluation) |

### By test only

No page shows these fully. The names are in the [ticket](tickets/R01C1.md#verification).

| Criteria | Result |
| --- | --- |
| A10 | Only the bad decision was sent again |
| A12, S27, S29 | An unknown active time is said to be unknown, and a reached limit says why nothing runs |
| A22 | A learned value that was reset does not come back |
| S17 | A replay changes no recipe and no learned preference |

### Evaluation

One page and one line were reviewed and exported on a phone. The file held no username, token or record ID.

| Check | Result |
| --- | --- |
| Two offline replays | The same scores for each case, `"deterministic": true` |
| Named in each report | Dataset `stockpot-challenges-1`, manifest `002acb74…`, baseline `recipe-cards/6`, code `1079a0bc`, offline |
| `2 glugs milk` as reviewed | 0 invented numbers, no critical failure |
| The same with “2 glugs = 60 ml” | 1 invented number, `invented_number` as critical failure |

`replay` ends with 0 also when a case fails. Read `critical_failures` and `passed` in its report.

The [P09](tickets/P09.md) comparison accounts for all 9 cases for each baseline: 5 scored and 4 excluded. The totals are those that P09 recorded.

| Baseline | Representative | Challenge | Regression |
| --- | --- | --- | --- |
| `platform_cards` | 2/2 | 2/2 | 1/1 |
| `library_recipe_scrapers` 15.14.0 | 1/2 | 0/2 | 0/1 |
| `existing_website_import` | 1/2 | 0/2 | 0/1 |

Excluded: `excl_unreviewed`, `excl_accepted_not_verified`, `excl_household_pref`, `sealed_pasta`.

### Walks of a cook

Not a criterion. The faults fixed before this candidate were near these journeys, so a script went through them on both sizes, in the app as installed. No page error, no request to another address and no 5xx.

| Walk | Steps | What it checked |
| --- | --- | --- |
| A dinner from page to leftovers of stock | 27 | Two recipes on a page, a corrected line, shopping, usual package sizes, stock with three spellings of a state, cook, Undo and Done again, history, versions, a variant, sign-out |
| Faults fixed in #480 to #485 | 9 | Half an emoji, Undo of an answer, order of steps, a long reason, a can under Needs attention, a first count, tracking, merging into a draft food |

### Tests

Typecheck, Vitest and the browser suite are jobs of the [CI run of `1079a0bc`](https://github.com/dylanmccoy/stockpot/actions/runs/52118765108) on main. Those of the last candidate are under [Candidate](#candidate). The pull request of this slice adds only tests and docs, and its own run is there.

| Outcome | Job | Result |
| --- | --- | --- |
| Typecheck, `tsc -b` | `frontend-checks` | Passed |
| Vitest | `frontend` | 3,934 passed in 189 files |
| Full platform browser suite | `platform-browser`, 5 shards | 1,204 passed, 2 skipped |

The two skipped tests are “policy skip” on both sizes. They need another policy and ran [above](#journeys).

| Run here | Exit | Result |
| --- | --- | --- |
| Browser, AI off | 0 | 2 passed |
| Browser, policy `uncertain` | 0 | 2 passed |
| Browser, AI on, 23 files | 0 | 122 passed, 2 skipped as above |
| Backend, 14 files | 0 | 1,164 passed |

### First failures

| First | Then |
| --- | --- |
| `p07b` “check, notes and policy” failed 6 of 6 times on a new assertion: it expected the second attempt at notes to count on. A new request starts a new count | Assertion corrected, passed |
| `r01c1` “one history” failed 14 times before it was finished. It looked for a link, and then pressed “Finish” within a second of “Cook”, which the app takes for a second press of “Cook” | The test presses again, passed 10 of 10. These counts were read on screen, and no log was kept |
| `late.py` ended twice with “never: the late answer is in”. Its page had the step in a paragraph, so the stand-in's answer led to a second reading | Page corrected, passed |
| `evaluate.sh` stopped at a key that the replay report has one level deeper | Script corrected, passed |
| The walks needed several tries for their selectors and for two expected values. Four of their steps could not fail | Corrected, passed |
| On this candidate, on the phone, one step of each walk did nothing where the script tapped twice at one place within 0.7 s: “…” of a line where a message had just been closed, and an answer just after a field was filled without a key. The [new rule](followups.md#bugs-and-gaps) takes that for a double tap | The script waits 0.8 s between taps, as a person does. Passed. Eight quick ticks in a row all counted |

None of these was a fault of the product.

### A lost section

On the earlier candidate `86ca75a7`, with a phone and a second device:

1. A recipe has “200 g flour”, “50 g sugar” in the section “Topping”, and the step “Bake.”
2. The phone opens Edit recipe and changes only the title.
3. The other device renames “Topping” to “Glaze”, gives the flour the section “Crust” and the step the section “Oven”, and saves.
4. The phone saves, presses “Keep my draft against this revision” and saves.

| Build | Then |
| --- | --- |
| `86ca75a7` | No line has a section, and the page does not say so |
| `1079a0bc`, with [#490](https://github.com/dylanmccoy/stockpot/pull/490) | Each line has its new section on both sizes, and the page names the lines |

It is [R01C1-G1](followups.md#bugs-and-gaps), and one reason for the new candidate.

### Limitations met here

- **Lines nobody can read for sure** · Of 325 everyday lines, 210 are `read` and 115 `unclear`. On `3154fb97` it is 216 and 114 of 330. No line has a `gap`. An unclear line waits for the cook and is not guessed.
- **Two quick taps at one place** · Within 0.7 s the second does nothing on something that was not there at the first. So “…” of a line does not open right after a message was closed on top of it. Tap again.
- **Reasons of the AI check** · Why a check was skipped, its limits and its time are shown only in dev mode, under Tools.

### Run it again

The scripts that changed for `3154fb97`, and the new ones, are in two comments of another pull request, [checks](https://github.com/dylanmccoy/stockpot/pull/492#issuecomment-8131314684) and [walks](https://github.com/dylanmccoy/stockpot/pull/492#issuecomment-8131315102). The rest are in [journeys](https://github.com/dylanmccoy/stockpot/pull/488#issuecomment-8122434150) and [walks](https://github.com/dylanmccoy/stockpot/pull/488#issuecomment-8122434495) of theirs. All are with their output in `~/.cache/stockpot/queue/R01C1/`. `CANDIDATE=<folder of a build>` and `CHECKOUT=<checkout with the tests>` choose others. Each command needs a new folder.

```sh
bash scripts/journeys.sh <folder>
python3 scripts/late.py <folder>
bash scripts/evaluate.sh <folder>
bash scripts/walk.sh <folder>
WALK=./walk-fixes.mjs bash scripts/walk.sh <folder>
WALK=./walk-keep.mjs bash scripts/walk.sh <folder>
WALK=./walk-beside.mjs bash scripts/walk.sh <folder>
LINK=1 WALK=./walk-comma.mjs bash scripts/walk.sh <folder>
bash scripts/short.sh <folder>
WALK=./walk-look.mjs bash scripts/walk.sh <folder> phone
WALK=./walk-u18.mjs bash scripts/walk.sh <folder> phone
bash scripts/repeat.sh <folder>
bash scripts/focused.sh <folder>
CANDIDATE=<sha, not a folder> CHECKOUT=<checkout of main> ROOT=<folder> bash scripts/handoff.sh
bash scripts/r01b.sh <log>
bash scripts/old-archive.sh <build before> <folder>
OLD=<sha> OLDDIR=<build before> SAVED=<folder of old-archive.sh> NEW=<sha> CHECKOUT=<checkout of main> bash scripts/update.sh <folder>
CANDIDATE=<sha> PRIOR=<sha> HANDOFF=<folder of old-archive.sh> CHECKOUT=<checkout of main> ROOT=<folder> bash scripts/rehearse.sh
```

### Handoff to R01C2

- **Candidate** · `3154fb97ee49f358902fbbd620e7d8cbe84a06e7`, in `~/.cache/stockpot/queue/candidate-6`. Use it read-only.
- **Same candidate** · The [command](tickets/R01.md#candidate-rules) from `3154fb97` to `origin/main` and to the branch of R01C2 named no file on 2026-12-27.
- **Engineering scenarios** · All eight are pending. None ran here.

| Not run here | Note |
| --- | --- |
| WebKit, on every size | iPhones use it, so it matters most |
| Tablet, for every journey above but `e09a` | `e09a` passed on it |
| Phone, for the dinner shopped by keyboard. Desktop, for the one-off meal shopped by touch | One size each |
| Real devices and accessibility tools | Also U22-G1 |
| Recovery from a conflict in the editor | Only [this one](#a-lost-section) ran |

## Cooking and devices

[R01C2](tickets/R01C2.md), on 2026-12-27, on the [candidate](#candidate) `3154fb97ee49f358902fbbd620e7d8cbe84a06e7`. Every criterion passed. Eleven product faults were found on the way. Six are fixed in this candidate: R01C2-G1 and G2 before the first one, and [G3, G4, G5 and G11](#faults-found-by-r01c2) since. Five stay [open](#faults-that-stay-open): G6 to G10. The [verdict](tickets/R01D.md) is open: R01C2 checked its own journeys, and R01D repeats them on its own.

### Where these ran

| | |
| --- | --- |
| Build | The candidate's own built page (`dist-platform`, all files together `b1d3241c…`), and its backend |
| Chromium | 151.0.7922.34 |
| WebKit | 26.5, Playwright build 2336, for Linux. Safari and Chrome for iOS are built on this engine, but this is neither of them and not iOS |
| Both | From Playwright 1.62.1, without a window, on the system under [Environment](#environment) |
| Phone, tablet, desktop | 390 × 844, 768 × 1024, 1280 × 720. Touch on all three, unless a row says keyboard |
| Account | A new one in a new household for each test. Two accounts where a row says two readers or two households |
| AI | A stand-in in the test server, or off where a row says so. No model ran |
| Phone in the hand | Dylan's iPhone 17 Pro with iOS 27.4, in Chrome for iOS 159.0.8154.57. The household uses that browser and not Safari |

### Eight scenarios

“All” is phone, tablet and desktop in Chromium. The tests are in `frontend/platform-e2e`, from `5e4d00c0`. Five of them and their helper `keyboard.ts` changed after that, only in how they press and choose. They [ran again](#changed-tests).

| Scenario | Criteria | Test | Size | Expected and observed |
| --- | --- | --- | --- | --- |
| Pancakes | A1, A2 | `e02a1` “reads, scales and saves the engineering view” | All, desktop by keyboard | At 2×, 250 g flour and 400 ml milk. The wait stays 5 minutes. Wet and dry still meet in one step after the reorder |
| Pancakes | A3 | `e01` “60 g of 100 g are given to one action by touch, and the other takes 40 g” | All | 60 g of 100 g flour is used, and the rest says 40 g |
| Carbonara | A4 | `e02a2` “layout follows width and keeps trace and scale” | Tablet, desktop | Both ends of [A] say 300 ml at 2× |
| Carbonara | A4 | `e02a2` “the reserve and a trace are followed by keyboard alone” | All, by keyboard | The same |
| Carbonara | A5, S31 | `e02a2` “reading by touch writes nothing and adds no shopping demand” | All | The reserved water is on no shopping list. No request writes |
| Lasagna | A6 | `e06a` “linked lasagna by touch” and “linked lasagna by keyboard” | All | Ragù, béchamel and pasta each keep their steps up to the assembly |
| Steak dinner | A7 | `e05b` “the steak dinner is totalled, doubled and saved by keyboard” | All, by keyboard | 130 g butter needed, 100 g in stock, “Short 30 g” |
| Steak dinner | A11 | `e05b` “dishes share stored sauce …” | All | The stored sauce counts once for two dishes |
| Timing | A13–A15 | `r01c2` “a dinner starts at 17:45 …” | All | 17:45 for 18:30, 18:30 for 19:15, and 18:40 after a delay of 10 minutes |
| Timing | A13, A14 | `e08a1b` “a reload and a second device in another zone show the same schedule” | Desktop | A dinner at 00:15 starts at 23:30 the day before, and each time has its date |
| Timing | A16 | `e08a2` “an oven conflict answered by keyboard” | All, by keyboard | Pie at 180 °C and Roast at 220 °C are both named |
| Timing | A16 | `e08a2` “a conflict answered by touch” | All | Pie at 180 °C and Bread, whose recipe only says “hot”, are both named |
| Timing | A17 | `e08a1b` “a recipe without a diagram never gets a finish, by touch” | All | No finish time, also with a target |
| Partial cooking | A23, A24, S5 | `e09b` “finish dough, reload and finish the rest by keyboard” | All, by keyboard | 1 kg dough, 400 g for the pizza: 600 g is credited once and 300 g flour stays, also after a lost reply and after the pizza is finished |
| Partial cooking | A25 | `e09b` “finish a batch by touch” | All | 50 g is thrown away, so 550 g is credited. Then the pizza is dropped: 300 g flour and 550 g dough stay |
| Partial cooking | A26 | `u12` “finished without lowering stock, by touch” | All | Every balance stays |
| Conversion | A28, S12 | `e03a2` “prompt to recipe …” and `r01c2` “a copied recipe has no link …”, AI off | Desktop, all | A bad answer keeps its text and names the place. A corrected one gives the recipe |
| Conversion | A29, A31, S15 | `r01c2` “a recipe from a URL keeps its origin …” | All | A rejected draft changes nothing. After approval the origin still says `https://recipes.example/soup` |
| Conversion | A30 | `u08b` “a disputed page, part by part, up to the recipe” | Desktop | “Use this text” waits until all four disputed readings are decided |
| Conversion | A30 | `e03b2` “correct a disputed page and approve by touch” | All | The conversion starts from the four decided readings and is approved |
| Conversion | A32, S14 | `e03a3` “a saved correction outlives a late answer to a cancelled request, by touch” | All | The correction stays |
| Accessibility and preferences | A34 | `r01c2` “two readers of one household keep their own format” | All | Two readers of one household, one format each, also after a reload |
| Accessibility and preferences | A37 | `e02a3` “settings follow the reader …” by touch, and `e06b` “amounts are reached by keyboard at 200% text” | All | Every step of the recipe and of the steak dinner can be brought into view |
| Accessibility and preferences | A38, A39 | `e02a3` “themes and monochrome keep focus and references readable” | All | See [Pictures](#pictures) |
| Accessibility and preferences | A40 | `r01c2` “switching format while guided …”, and `e06b` “a refused wake lock …” | All, and desktop | The refusal is said in words, and every step still works |
| Accessibility and preferences | A41 | `e02a4` and `e06b`, PDFs | Desktop | The last step is on paper in both formats |

### Nested meal, restart and recovery

| Criteria | What | Size | Expected and observed |
| --- | --- | --- | --- |
| A8–A11, S10, S26 | `r01c2` “a nested meal keeps each dish’s choices …” | All | One dish at ×2 leaves the others. Salt ×5 and the olive oil stay. The shared sauce counts once |
| S25 | `r01c2` “a nested meal is changed and saved by keyboard”: each field reached with Tab, each list changed with the arrow keys | All | The same, and each control shows its focus |
| A12, A18–A21, S28 | `evening.mjs`: Pasta ×1, Pizza ×1, Greens ×2 saved, then Pizza ×2 and no Greens tried without saving. SIGKILL and a new start of the real app | All | Factors 1, 1 and 2, Greens is there, Pasta says “50 g salt”. Then cooked with a change of format, a second kill and a running timer: amounts, trace, ticks and the end of the timer are the same |
| A22, A27 | `r01c2` “… an edited recipe leaves the paused cook alone” | All, two devices | The paused cook keeps its steps. After the restore, the cook still names the version it used |
| A49, S22 | `r01c2` “a recipe recovers from another device’s edit” | All, two devices | Both edits are in the recipe |
| A50 | `r01c2` “a relabelled file keeps the link of a recipe and its meal” | All | The meal still gets the sauce |
| A51–A53, S2 | `r01c2` “a copied recipe has no link …” | All, two households | A copy cannot expand before it is linked. The open use is named. The recipe of the other household is refused, and its title appears nowhere |
| A57 | `u11a` “choices changed on the phone”, and `RecipeCooking.test.tsx` | Phone | One more press starts the cook with the new choices |

A49 to A53 use three recipes of the same shape, not one recipe from start to end.

All three sizes passed at the first try on this candidate. On `33a31aa7` the evening on the desktop failed once first: “Show totals” did nothing. The script had pressed “Save meal” at the same place 0.3 s before, and the [rule against double taps](followups.md#bugs-and-gaps) (R01C2-G6) took the second press. A cook types a factor in between, and a key ends the rule. The script now types too. It failed 3 of 3 times without keys, and passed 3 of 3 with them and 3 of 3 after a pause.

### Served files

`assets.sh` fetched each file from the running candidate and searched it (A42, A43). It ended with 1, because it counts each word it finds, and all of them are explained here.

- None has a control or a dish of the old prototype. The search ignores capitals and found two words that are something else: “Your next layout save removes them.” under the settings of the diagram, and `prototype`, a word of JavaScript.
- `parts.html` gives the app itself, which says that there is no such page.
- `18:30` is in none of them.

### WebKit

One worker, without CI: the tests by touch, `u18`, `u22`, `r01c2` and the scenarios (A54, A35).

| Part | Files | Passed | Failed |
| --- | --- | --- | --- |
| Release | `r01c2`, `e01`, `e07a`, `e07b` | 47 | 0 |
| Schedule | `e08a1b`, `e08a2`, `e08b`, `e09a`, `e09b` | 42 | 0 |
| Back and places | `u22`, `b17` | 32 | 0 |
| Dinner on a phone | `u18` | 24 | 0 |
| Diagrams | `e02a1`, `e02a2`, `e02a3`, `e02b1`, `e02b2` | 47 | 0 |
| Meals | `e05a`, `e05b`, `e05c`, `e06a`, `cook-prepared`, `u12`, `u20` | 65 | 0 |
| Every other test “by touch” | The rest of the suite | 53 | 1, `u02` below |
| Conversion | `p04`, `e03a1`, `e03a3`, `e03b1`, `e03b2`, `e04a1`, `e04a2`, `e04b`, `e04c` | 30 | 0 |
| Paper and outside tool | `e02a4`, `e03a2`, `e06b` | 45 | 3, below |
| Journeys of R01C1 | The 11 files under [Journeys](#journeys), with AI off and the policy `uncertain` where it says so | 61 | 0 |

Left out, because this WebKit cannot do it: “copy a prompt and paste an answer”, by touch and by keyboard, which reads the clipboard with a permission that WebKit does not know. “everything by touch at 390 px” of `u05b`, which pinches through the debugger of Chromium. And the PDFs.

`webkit-left.py` compared the list of all tests with what passed. No other test with “by touch” in its name is missing. Tests that tap without saying so, such as “a swipe” of `u13`, did not run in WebKit. The browser never crashed.

`npm run test:e2e:webkit` alone misses `r01c2`, `e01`, `e02a1`, `e02a3` and a touch test of `e05b`, because it goes by “by touch” in the name. They ran by name.

| First failure in WebKit | Cause | Again |
| --- | --- | --- |
| `e02a3` by keyboard, phone and tablet | A page has no full screen on a phone in this WebKit. The app hides the button on purpose. [Apple's forum](https://developer.apple.com/forums/thread/133248) and [WebKit bug 206854](https://bugs.webkit.org/show_bug.cgi?id=206854) say the same of iPhones | Passed. The test now asks for the button only where there is full screen |
| `e08a2` by keyboard, all | WebKit does not go from the last radio button to the first. Its [source](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/html/RadioInputType.cpp) stops at the end of the group | The test now goes through the group. It then found R01C2-G5 |
| `e08a2` by keyboard, all | **Ours**: [R01C2-G5](#faults-found-by-r01c2) | Passed on this candidate, on all three |
| `e08a1b` by keyboard, all | This WebKit takes no typed parts in a field for date and time. The same on an empty page | The rest passed. In WebKit the test fills that field without keys |
| `e02b1` by keyboard, desktop | This WebKit chooses another option of a list by its first letters. The same on an empty page | Passed with the arrow keys |
| `u12` “half of what the recipe asks” | A race in the test. It also failed 4 of 16 times on main in Chromium | Passed 5 of 5 in each engine after the fix of the test |
| `e02a4` “prints the chosen format and cancel …” and `e06b` “cancelling print …”, desktop | This WebKit has no print window and sends neither `beforeprint` nor `afterprint`. The same on an empty page (`blank-print.mjs`) | Not again. The tests of printing by touch and by keyboard passed in WebKit. Dylan printed and cancelled on the [iPhone](#iphone) |
| `e03a2` “prompt to recipe …”, desktop | It asks for the clipboard permission that WebKit does not know, before its first step | Not again. The outside tool passed in WebKit in `r01c2` “a copied recipe has no link …” |
| `u02` “every part by touch at 390 px” | The built page has no `parts.html` on purpose | Passed in WebKit on the development bundle, which has it (`u02-webkit.sh`) |

An empty page without the app was tried with the same keys (`blank.mjs`, `blank-radio.mjs`, `blank-ring.mjs`). Neither Safari nor Chrome for iOS was tried with a keyboard.

### Changed tests

After these runs the review found presses that were not what the test said. Only tests changed, in `aa9568c7`:

- `r01c2` and `e02b1` · A list is changed with the arrow keys. `r01c2` had set it by script in the test by keyboard.
- `e02a2`, `e03a3` and `e03b2` · More of each test by touch is tapped. Some steps had pressed Enter, or ticked by script. Before the part that they check, `e03a3` still makes its recipe with Enter, and `e02a2` opens it and sets 2× so.

Each of the five files ran again on the built page of the candidate, at every size:

| Engine | Files | Result |
| --- | --- | --- |
| Chromium, each test three times | The five | 159 passed at the first try |
| WebKit, one worker | The five, `r01c2g3`, `r01c2g4`, `r01c2g5` and `r01c1g3` | 69 passed at the first try |

### Faults found by R01C2

| Fault | Found on | Steps | Now |
| --- | --- | --- | --- |
| [R01C2-G3](followups.md#bugs-and-gaps) · the second tap of a double tap acted on what had come under the finger | `86ca75a7` | Two alarms ring, tap “Stop” of the upper one twice | Fixed in [#491](https://github.com/dylanmccoy/stockpot/pull/491) |
| [R01C2-G4](followups.md#bugs-and-gaps) · a tap beside a question over a sheet pressed what lay behind it. “Save photo” replaced the saved photo for good | `1079a0bc` | Change picture, choose another photo, ×, then tap “Save photo” behind “Close without saving?” | Fixed in [#493](https://github.com/dylanmccoy/stockpot/pull/493) |
| [R01C2-G5](followups.md#bugs-and-gaps) · the focus ring went away after an arrow key on radio buttons, in WebKit | `1079a0bc` | Tab to an answer under Tools, then ArrowUp | Fixed in [#493](https://github.com/dylanmccoy/stockpot/pull/493) |
| [R01C2-G11](followups.md#bugs-and-gaps) · a stray comma in the note of an ingredient hid its food | `33a31aa7` | Import a page whose data says `1 medium onion (, chopped)` | Fixed in [#494](https://github.com/dylanmccoy/stockpot/pull/494) |
| Part of [R01C2-G6](followups.md#bugs-and-gaps) · a second tap on “Take back” took back another purchase, and one on “Undo” in the history of a food another change | `1079a0bc`, and “Undo” by R01D on `3154fb97` | Shopping, “Bought lately”, tap “Take back” twice, 0.45 s apart | Fixed in [#497](https://github.com/dylanmccoy/stockpot/pull/497), so in `49c5323b` |
| [R01D-G3](followups.md#bugs-and-gaps) · the tones of a timer could start 10 s late. Found during R01D | `740b0f6f`, with the product of `3154fb97` | Let a timer end. It says so on time, and now and then no tone comes for 10 s | Fixed in [#498](https://github.com/dylanmccoy/stockpot/pull/498), so in `49c5323b` |

### Faults that stay open

None of them fails a criterion. What a cook meets is under [Limitations](#limitations).

| Found by | Open | Owner |
| --- | --- | --- |
| R01C1 | [G8](followups.md#bugs-and-gaps) cups against grams | [B18](tickets/B18.md) |
| R01C1 | [G9](followups.md#bugs-and-gaps) grams and milliliters on the list | [U27](tickets/U27.md) |
| R01C1 | [G7, G10, G13](followups.md#bugs-and-gaps) heads and stalks, old cans, small words of Stock | None. Proposed in [#492](https://github.com/dylanmccoy/stockpot/pull/492) |
| R01C1 | [G2](followups.md#bugs-and-gaps) a line in the console, which nobody sees | None. The row says when to look again |
| R01C2 | [G6 to G10](followups.md#bugs-and-gaps) the rest of the double tap, “+” without servings, “amount unknown · 2 eggs”, cups that two people change, a broken word on a tablet | None. Proposed in [#492](https://github.com/dylanmccoy/stockpot/pull/492) |
| R01D | [G2, G4, G5](followups.md#bugs-and-gaps) “Buy this too” that pushes the list down, an old ring, a field half behind the cooking bar | None. Proposed in [#501](https://github.com/dylanmccoy/stockpot/pull/501) |

R01C1-G11 needs data from an earlier test version, and R01C1-G12 is a fault of a test. Neither is counted.

### Fast and stray taps

They ran on this candidate, on phone, tablet and desktop in Chromium and on the phone in WebKit:

| Script | Result |
| --- | --- |
| `behind.mjs`, `beside.mjs` | Nothing behind any of the four questions can be pressed. A tap beside one closes only the question and sends nothing |
| `second-tap.mjs`, `greasy.mjs` | 6 and 34 of each passed |
| `greasy-more.mjs` | 30 of each, but for one on the phone in Chromium: two taps on “Cook” exactly 0.7 s apart, where the rule ends |
| `quick.mjs`, `quick-more.mjs` | 12 to 15, and 70 of each. No press that a cook means was lost |
| `term.mjs` | “Remove term” twice still takes two ([R01C2-G6](followups.md#bugs-and-gaps)) |

- WebKit logs “ResizeObserver loop completed with undelivered notifications”. The page goes on, and no step failed by it. The scripts count each logged error, so `greasy.mjs`, `greasy-more.mjs`, `quick-more.mjs` and `scenes.mjs` ended with 1 in WebKit for it.
- Two of these scripts also ran before the merge on `ea954dc8`, the branch of #493. That was only a preview, and no result here comes from it.

### Pictures

Looked at by eye at 390, 768 and 1280 px (A58), on `33a31aa7`. `scenes.mjs` made all 75 again on this candidate, in `~/.cache/stockpot/queue/R01C2/shots/`:

- 58 pictures and the 12 papers are the same.
- In 5 only the time, the name of the account and the bar of a slide show differ. They were looked at again.

| Picture, at each size | Result |
| --- | --- |
| Pancakes at 2×, recipe and diagram | Good. On the tablet the table breaks the word “Combine” ([R01C2-G10](followups.md#bugs-and-gaps)) |
| Carbonara, diagram and open steps | Good. The table of a wide screen has no steps to open |
| Lasagna, diagram | Good. On the phone one line says “amount unknown · 2 eggs” ([R01C2-G8](followups.md#bugs-and-gaps)). On the tablet the last step lies to the right, and the table scrolls |
| Steak dinner, totals and reading | Good |
| Steak dinner, plan for 18:30 | Good. The app writes times as the browser does, so “6:30 PM” here |
| Pancakes while cooking, recipe and diagram | Good |
| After dinner, and Meals after it | Good |
| Cheese toast without a diagram | Good. The page says “This recipe has no diagram yet.” |
| Kitchen view, light, dark, monochrome, and dark monochrome | Good. Chosen answers have a tick, steps a number and lines set aside are dashed, so nothing is told by color alone |
| Lasagna and cooking on a dark device | Good |
| Paper, both recipes, written and as a diagram | Good, and the same from each size. The method stands under each diagram. A linked recipe gives its name and amount, not its steps. A count says “Amount unresolved” under “2 eggs” |

Six of them, each on the phone: `phone-1-pancakes-diagram`, `phone-2-carbonara-steps-open`, `phone-3-lasagna-diagram`, `phone-4-dinner-totals`, `phone-8-kitchen-dark-mono` and `phone-paper-Lasagna-diagram`.

### iPhone

Dylan went through these steps on 2026-12-27, on the [phone above](#where-these-ran), over HTTPS in the private network, with a database of invented recipes. The build was `33a31aa7`. No answer had to be given again for `3154fb97`:

- What changed since then on the page is words and boxes:
  - The words for the state of a food, two titles on Shopping, and “(optional)” once instead of twice on Finish.
  - Which two balances of stock count as one.
  - The box for the state of a food: in Stock, in the editor and under the measurements of a food. It keeps a state that it does not know.
- Up to `3154fb97` no CSS changed, and nothing for gestures, history, saving and restoring drafts, photos, timers, sound, kitchen view or print. `49c5323b` did change timers and sound, so those steps were repeated, below.
- “We eat at” did not change. Its file on the server did, for package sizes only.
- The pasted link uses the changed reading, so scripts repeated that step on this candidate with an invented page. Pasted into Search, the link gives a card with “1 thing to check”, on the phone in Chromium and in WebKit (`link.mjs`). R01C1 went on from there: split, save, shopping and stock ([`walk-comma`](#a-households-first-two-weeks)).
- The first eight steps also passed on this candidate, by script on an emulated phone in both engines (`iphone-list.mjs`)

**For `49c5323b`** the four answers on timers did not carry over, because [#498](https://github.com/dylanmccoy/stockpot/pull/498) changed when the tones start (`cooking/alarm.ts`). So Dylan repeated all four on 2026-12-28, on the same phone with that build, and “Take back” as an extra:

| Step | Expected | Answer |
| --- | --- | --- |
| 1 · Low Power Mode and music on, a timer of 1 minute | The screen stays on, it rings at the end, and the music comes back | “all 5 good” |
| 2 · The phone on silent, a timer of 1 minute | It rings on silent too | “all 5 good” |
| 3 · The phone locked while a timer of 1 minute runs | On return the page says that the timer ended | “both 3/4 worked” |
| 4 · Another app open while a timer of 1 minute runs | No sound there. On return the page says that it ended | “both 3/4 worked” |
| 5 · Shopping, “Bought lately”, “Take back” twice, quickly | One purchase comes back | “all 5 good”. The database of that copy also has only one taken back |

- “all 5 good” was first said of 3 and 4 too, but until then no timer had been left alone that long. Dylan first skipped them, and then did them.
- For 3 and 4 two minutes were asked for. The requests of the page show two absences of about one minute, 00:37:43 to 00:38:40 and 00:38:52 to 00:40:00 EST. A timer ended in each, at 00:38:11 and 00:39:50. Which one was the lock and which the other app is not recorded.
- After each of the two Dylan heard the ring again on starting a new timer. That is R01D-G4, which [R01D](tickets/R01D.md) records.

The other answers carry over from `33a31aa7`. Since `3154fb97` only the ten [files above](#repeated-on-49c5323b) changed:

- `alarm.ts` decides when a tone comes. It draws nothing, and does not keep the screen on or pause a timer.
- The rest is Shopping (“Bought lately”, what an empty list shows, and the line that says it could not be read) and Stock (the history of a food, and sending a kept correction again). No step but the extra one depends on them.
- `steadyPage.ts` serves every page. What is new in it works only in those two lists: the row of a button that has gone stays where it was. So swipes, sheets, drafts, photos, Ideas and “We eat at” go the same way as before.
- The page on the phone that does not jump when the PC cancels a timer does not draw through it.

**The answers on `33a31aa7`** · To the first eight steps, word for word: “All good”.

| Step | What it asks | Step of [U18](tickets/U18.md#check-on-a-real-iphone) |
| --- | --- | --- |
| 1 | Sign in and type in the search box: no zoom. “+” five times fast: 4 becomes 9 servings | 2 |
| 2 | Cheese toast, scroll to the end, reload, tap “Recipes” at once: Recipes opens | |
| 3 | Meals, “Add to today”: the page behind stays. Reload and swipe back: only the sheet closes | 6, 7 |
| 4 | As an app from the Home Screen: nothing under the clock or the bottom line. “Change picture” with a new photo, drag and pinch it, swipe back twice: it asks, and the photo stays | 3, 5, 7 |
| 5 | Diagram and kitchen view in dark, “Diagram options” can be read | 14 |
| 6 | Low Power Mode and music on, a timer of 1 minute: a step at the right end of its row is ticked, Stock stays closed, the screen stays on, it rings, the music comes back. “Stop” tapped twice does no more | 10, 11 |
| 7 | The phone locked for 2 minutes: on return the page says that the timer ended | 12 |
| 8 | Print, cancel, print the other format: only the recipe is in the preview | 15 |

| Second part | What was asked | Answer | Step of U18 |
| --- | --- | --- | --- |
| Typed words | Edit a recipe, type, swipe back | “swipe didnt save but no prompt”, “It didn't overwrite but didn't ask”. That is as built: the recipe stays, and the words wait [as a draft](tickets/U07.md) under “Edit recipe”. The step had wrongly said that it asks | 7 |
| A pasted link | Import a recipe of a real site | It was saved, “but the list has some issues (salt and pepper on one line)”. This found [R01C2-G11](followups.md#bugs-and-gaps), fixed since. “Salt and pepper” stays one line until the cook splits it, which the review offers | 4 |
| “Recipe from an image” | Take or choose a photo and upload it: it shows | “All good” | 5 |
| Ideas | Swipe them on Meals, starting on “Cook”: nothing starts to cook | “All good” | 8 |
| “We eat at” | Change it, save, reload: it stays | “All good” | 9 |
| Another app | Open one while a timer of 1 minute runs. No sound, and on return the page says that it ended | “All good” | 12 |
| Two devices | Pause a timer on the phone, cancel it on the PC: the page on the phone does not jump | “All good” | 13 |

With the [nine rows of U18](tickets/U18.md#what-the-iphone-has-shown), every step has an answer. Whether “Tap to turn on sound” showed: not answered.

### With one worker and with several

| Run of the whole suite | Workers | Result |
| --- | --- | --- |
| `c4-one.sh`, development bundle, in five parts | 1 | Exit 0 each: 249, 246, 248, 248 and 248 passed, together 1,239. 2 skipped |
| [CI of the candidate](#candidate) | 4 | 1,211 passed, 2 skipped. In attempt 1 `u18` “the rebuilt panels” failed, a [fault of the test](#a-test-that-failed-once) |

No page froze in either, so [F02-G2](followups.md#bugs-and-gaps) has no new case. The skipped tests are “policy skip” of `p07b`. They need the policy `uncertain`, and ran apart. “Cook counts again” after a refusal ([U18-G1](followups.md#bugs-and-gaps)) held in both.

### Compared with R01C1

R01C1 ran in Chromium on phone and desktop only. This was left, and ran here (A45, A46):

| Left by R01C1 | Here |
| --- | --- |
| Tablet | Every row above that says “All”. The journeys of R01C1 too: 35 passed. On `33a31aa7` one failed first, because the copy of the test for a tablet still held the width of a phone |
| WebKit | [Above](#webkit), on phone, tablet and desktop, the journeys of R01C1 included |
| The dinner shopped by keyboard on a phone, and the one-off meal shopped by touch on desktop | Passed in both engines |
| The eight scenarios | [Above](#eight-scenarios) |
| A real device | [iPhone](#iphone), in Chrome for iOS |
| Conflicts in the editor beside sections | `conflict.mjs`, phone and laptop, and the phone in WebKit: title, servings and time, cups, and lines that were changed, added, removed or belong to steps, each with both answers. Every result is what the page says, but for [R01C2-G9](followups.md#bugs-and-gaps) |

### Release rows

| [Row](README.md#release-checks) | Evidence on this candidate |
| --- | --- |
| First import with providers off | [R01C1](#journeys) A1–A5 |
| Busy PC | [R01C1](#journeys) A6 and A7, and [R01B2](#busy-queue-staged-restore-replay-and-isolation) |
| Shopping through cooking | [R01C1](#journeys) A14 to A18 |
| Revision and learning | [R01C1](#journeys) A19 to A23, and A22 and A27 above |
| Parser evaluation | [R01C1](#evaluation) A24 to A26 |
| Coordinated dinner | [Eight scenarios](#eight-scenarios) and the nested meal |
| Recovery | [R01B1](#recovery) and [R01B2](#staged-restore), and the restart in A12 |

### Not checked here

- Safari itself, on an iPhone or a Mac. Android. A keyboard on an iPhone, and VoiceOver.
- PDFs in WebKit. Only Chromium makes them in a test.
- A screen reader.

### Run it again

The scripts are in `~/.cache/stockpot/queue/R01C2/scripts/` and in three comments of the pull request: [runs](https://github.com/dylanmccoy/stockpot/pull/492#issuecomment-8131995721), [walks](https://github.com/dylanmccoy/stockpot/pull/492#issuecomment-8131996176) and [taps](https://github.com/dylanmccoy/stockpot/pull/492#issuecomment-8131996627). `env.sh` names the candidate and the checkout with the tests. The two that run everything:

```sh
bash scripts/again.sh <new folder>
bash scripts/c4-first.sh <new folder>
```

The first took 2 hours and the second 1 hour. Not both at once, because both use port 9298. The rest, each with a new folder as first word:

| Script | For |
| --- | --- |
| `first-pass.sh`, `new-tests.sh` | The scenarios in Chromium, and the changed tests three times |
| `journeys.sh` | Any of the browser tests on the built page, in either engine, also with AI off |
| `webkit-pass.sh`, `u02-webkit.sh`, `webkit-left.py` | The same and the touch tests in WebKit, and which tests did not run there |
| `evening.mjs`, `scenes.mjs` | The restart, and the pictures |
| `c4-first.sh`: `behind.mjs`, `beside.mjs`, `second-tap.mjs`, `greasy.mjs`, `quick-more.mjs`, `phone-copy.sh` | A press behind a question, double taps, quick presses that a cook means, and the steps of the iPhone check |
| `shop-sizes.sh` | The journeys of R01C1 on a tablet, in WebKit and at the other size |
| `c4-one.sh`, `c4-backend.sh` | The whole browser suite with one worker, and the backend tests that the ticket names |
| `conflict.mjs` | Two devices that change one recipe |
| `assets.sh` | The served files |
| `c7-all.sh`, `c7-rest.sh`, `greasy-again.sh`, `few.sh` | What ran again on [`49c5323b`](#repeated-on-49c5323b). `u15-in-view.spec.ts.txt` and `u15-half.spec.ts.txt` are the changed tests of `u15` |
| `prepare.sh`, `read-lines.py`, `compare-lines.py`, `old-db.py` | What a new candidate reads differently, and databases of an older build |
| `link.mjs` with `link_app.py`, `iphone-list.mjs` | A pasted link of an invented page, and the first eight steps of the iPhone check |
| `same-pictures.py` | Which pictures differ from those looked at before |

## Independent check

[R01D](tickets/R01D.md), 2026-12-27 and 28. Slices: [R01B1](#installation-restart-and-recovery), [R01B2](#busy-queue-staged-restore-replay-and-isolation), [R01C1](#import-shopping-and-evaluation), [R01C2](#cooking-and-devices).

### Verdict

**Passed** · `49c5323bc2083d484b5f85a8961527c4ec6862ec` · 2026-12-28

- **Reviewers** · Claude Opus 5.6 (`claude-opus-5-6`), which owns the verdict, and `gpt-6.2-sol` in Codex at high effort, which judged by itself. Neither built the candidate nor gathered its evidence. Neither has a blocker.
- **Why** · Both blockers of `3154fb97` are cured, and every required check has its proof on this candidate or on code that did not change since. What failed on the way is a fault of a test or a script, and was run again: [here](#first-failures-of-these-runs) and [in the slices](#repeated-on-49c5323b).
- **Before** · The same day it was still blocked, because nobody had tried the changed timers on an iPhone. Dylan then [did](#the-iphone-on-this-candidate).
- **What a cook has to know** · The [limitations](#limitations).
- **Way back** · The [prior build](#candidate) `33a31aa7` opens a backup of the candidate. Restore into an unused path as in [Recovery](#recovery), or use `rollback` of the [operating guide](operations.md#commands).
- **Main has moved** · [#499](https://github.com/dylanmccoy/stockpot/pull/499) changed one file on the [list](tickets/R01.md#candidate-rules) that pins the candidate: `frontend/vite.platform.config.ts`, an option for builds that are not for production. No other file on the list differs up to `9098f6a3`. The production page built from there has the digest of the candidate, so the candidate stays.
- **Not covered** · What waits for the switch from v1 (H03-G1, below the limitations), and [what R01C2 did not check](#not-checked-here).
- Nothing was deployed, no provider was turned on and no later ticket was started.

### What changed since `3154fb97`

Ten product files, all of the frontend. No table, route, backend file, lock file or style changed, and `secondTap.ts` is the same.

| Change | Read against | Watched on the built page |
| --- | --- | --- |
| [#497](https://github.com/dylanmccoy/stockpot/pull/497): the row of a pressed “Take back” or “Undo” stays in place. `drawInPlace` in `steadyPage.ts` holds the row once its button has gone | Every caller of `drawInPlace` and `useSteadyLoad`. It differs only in a list with `data-rooms`: the two lists, the timers of a cook, and those in the bar, which `drawInPlace` leaves alone as before | Both lists, Meals, Recipes, Finish, the check of an import, the timers |
| [#498](https://github.com/dylanmccoy/stockpot/pull/498): one look at the clock decides whether a timer rings and how long to wait | `alarm.ts`. Its new tests fail with the code of `3154fb97` and pass now | 312 turns of timers, a hidden tab, several alarms |

### What was run

Scripts are in `~/.cache/stockpot/queue/R01D/scripts`, output in `~/.cache/stockpot/queue/R01D/seven`. The last column is a path in the second one.

| Check | Command | Outcome | Evidence |
| --- | --- | --- | --- |
| Identity | `git merge-base --is-ancestor`, the comparison of [R01](tickets/R01.md#candidate-rules) | `3154fb97` is an ancestor. From the candidate to `main` at `9098f6a3` one file on the list differs, [that of #499](#verdict) | `logs/diff.txt` |
| The build | `npx vite build --config vite.platform.config.ts`, of the candidate and of `main` at `9098f6a3` | The same digest three times with that of `candidate-7`, `0dd9ce1e…` | `../logs/round7.txt`, `logs/digest-main.txt` |
| The four backend files of the ticket | `uv run pytest tests/test_platform_p05.py tests/test_platform_p09.py tests/test_platform_persistence_contract.py tests/test_platform_write_contract.py` | Exit 0, 262 passed | `logs/focused.txt` |
| P09, all three baselines | `uv run python -m platform_app.evaluation replay --manifest tests/fixtures/p09/manifest.json --baseline platform_cards`, and with the other two | Exit 0. Every case as on `3154fb97`: 2/2, 2/2, 1/1 for `platform_cards`, 1/2, 0/2, 0/1 for the others. 5 scored, 4 left out | `logs/p09-*.json` |
| Staged recovery, own data | `recover.py` | All good, as [before](#what-was-run-then) | `logs/recover.txt` |
| Retry race, signed in | `race.py` | 25 of 25 rounds with one effect | `logs/race.txt` |
| Retest of “Take back” | `back.mjs`, two taps 150, 300, 400, 600 and 900 ms apart | One purchase each time, in Chromium and WebKit | `logs/back*.txt` |
| Retest of “Undo” in the history | `history.mjs`, three rows, 200, 450 and 800 ms | One change each time, in both engines | `logs/history*.txt` |
| Both lists in other ways | `lists.mjs`: by keyboard, three in a row, a lost reply, somebody else at the same time, a refusal, closed and opened | Right in both engines. The row moved by 0 px when somebody else bought something. Enter twice on “Take back” takes back two, because the focus goes to the next one | `logs/lists-*.txt` |
| Timers | `timers.mjs`, `timers2.mjs` | 192 turns in Chromium and 120 in WebKit rang at most 16 ms late. A hidden tab rings for a timer that runs, and not for one that another device cancelled. Two taps on “Stop”, 0.2 to 1.5 s apart, stop one of three | `logs/timers*.txt` |
| The two tests of [`u15`](#two-tests-of-u15-in-webkit) in WebKit | `u15.sh`, with a record of scrolls and presses | Both failed as written, by 49 and −13.5 px. The page scrolled by 49 px 3 ms before the press, by Playwright, and not after it. The field was cut by the top of the screen: started at the top, that test passed. The tests are at fault | `logs/u15-webkit.txt` |
| What `greasy.mjs` failed once | `latepoll.mjs`, on this candidate and on `3154fb97` | When the page hears of a timer only after its end, the button of a running timer that the script waits for never comes. The page says “Eggs is done”, rings, and stays silent on return when it was stopped elsewhere. The same on both. So the script is at fault, for sure | `logs/latepoll-chromium.txt`, `six/` |
| Other pages that use `drawInPlace` | `pages.mjs` on this candidate and on `3154fb97` | The same on both. “Done” does not move, and asks again when the stock changed meanwhile | `logs/pages-chromium.txt`, `six/` |
| My own walk | `walk.mjs` | 14 of 14 steps on phone and laptop in Chromium, and on the phone in WebKit | `logs/walk-*.txt` |
| Places of the same kind | `sweep2.mjs`, `sweep3.mjs`, `rebuy.mjs` | As on `3154fb97`, see [there](#more-places-of-the-same-kind). Ticked things that were taken back were not bought again by a second tap, on either | `logs/sweep*.txt`, `logs/rebuy-chromium.txt`, `six/rebuy-chromium.txt` |
| The whole browser suite | `npx playwright test --config playwright.platform.config.ts --workers=1`, in five parts | 1,261 passed, 2 skipped (they need the policy `uncertain`), none failed. Parts 3 to 5 ran a second time: at the first, on 2026-12-27 from about 23:00, the machine was out of memory, and the servers of parts 3 and 4 did not start within 60 s. Part 5 wrote nothing before Linux restarted | `logs/suite-*.txt` |

#### First failures of these runs

All lie in my scripts or the machine, and are kept in `logs/`.

| Run | What went wrong | Then |
| --- | --- | --- |
| `timers.mjs` in WebKit, `timers-webkit.txt` | The app of the test did not answer, so it has no result | `timers2.mjs`, 120 turns |
| `timers.mjs`, a hidden tab, `timers-chromium.txt` | The fake audio never resumed, so no tone was noted | `timers2.mjs`: 6 ms after the end |
| `lists.mjs`, the history cases, `lists-chromium-shopping.txt` | They timed out, all four | `lists-chromium-history.txt` |
| `lists.mjs`, “first reply lost” in the history | Twice no request was caught, so no reply was lost | The third run lost it. The page says “It is not certain that Egg was taken back”, and one change was undone |
| The browser suite, parts 3 to 5 | Out of memory, as above. The logs are in `shortage/` | Passed |

### The iPhone on this candidate

Dylan, 2026-12-28, EST, on the built page of `49c5323b`. The phone as he gave it the day before: iPhone 17 Pro, iOS 27.4, Chrome 159.0.8154.57.

| Step | Answer | What the database and the requests show |
| --- | --- | --- |
| 1 · Low Power Mode and music, a timer of 1 minute: it rings, the screen stays on, the music comes back | “all 5 good” | 00:26 to 00:27: four timers of 1 minute, all stopped 2 s after the last one ended |
| 2 · On silent: it rings | “all 5 good” | The same timers |
| 3 · The phone locked: on return the page says that the timer ended | “both 3/4 worked” | No request for 57 s, 00:37:43 to 00:38:40. A timer ended after 28 s of it |
| 4 · Another app: no sound, and on return the page says that it ended | “both 3/4 worked” | No request for 68 s, 00:38:52 to 00:40:00. A timer ended 10 s before the return |
| 5 · “Take back” on the top purchase twice: only that one | “all 5 good” | One purchase taken back, two still bought |

- The requests and the database are in `~/.cache/stockpot/queue/phone-check-7/evidence`. They hold addresses of the household, so nothing of them is copied here.
- One batch of four timers served steps 1 and 2. Only his answer tells them apart.
- “all 5 good” first covered 3 and 4 too, but no timer had been left alone for that long. Dylan first skipped them and then did them.
- 2 minutes were asked for, and each absence was about 1. Which one was the lock is not recorded.
- He also noticed that “the done ring plays when I start a new timer after doing each of step 3 / 4”. That is a fault of the app, [R01D-G4](followups.md#bugs-and-gaps), and a [limitation](#limitations).

Scripts with a fake audio, which notes each tone, show the same of the app: `frozen.mjs` stops the process of the page, as a locked phone does, and `timers2.mjs` hides a page that goes on running.

### What the second model found

It read the ten files itself, and ran 16 backend checks, P09 and 194 frontend tests of its own. Its last word, on the whole suite and the [repeat](#repeated-on-49c5323b) of the slices, is a pass without a blocker (`../logs/codex-answer-7d.md`).

| It said | Settled |
| --- | --- |
| The iPhone answers no longer cover the timers | Agreed. It blocked until Dylan had [repeated](#the-iphone-on-this-candidate) every step with a timer |
| The ring at the start of the next timer is a limitation | Agreed. No alarm is missed, and the timer on the page is right. With the real audio of Chromium, `stray.mjs` shows it for “Stop” after an absence, and `stray2.mjs` for “Stop” during the second ring (`logs/stray*.txt`) |
| “Take back” is cured. In the history of a food too | The same in my reruns, at every gap |
| Two purchases within the same millisecond swap places when the newer one is taken back | Its test shows it. Two devices would have to buy at the same moment, and no second purchase was taken back. A [limitation](#limitations) |
| Some rows moved on Meals and Recipes in `pages.mjs` | They were not the control that was used last, and moved as far on `3154fb97` |
| Both `u15` failures and the `greasy.mjs` failure lie in the tests and the script | Agreed, each from its own reading of the output |
| A field half behind the cooking bar is a limitation | Agreed. The field can be used and scrolled free, and no approved criterion asks for more |
| “Take back” forgets the amount that was bought. Five carrots bought for a line of three come back as three | Its test shows it. A [limitation](#limitations) |
| “The backend reads and writes it” is too short a reason for [data saved by the version before](#data-saved-by-the-version-before), because that walk also opened Shopping and Stock. The change in `steadyPage.ts` also reaches the lists of timers | Agreed. Shopping, Stock, the timers and the restart ran again on this candidate, so nothing is missing |
| It could not see the totals of CI | Read in the logs of the [run](https://github.com/dylanmccoy/stockpot/actions/runs/52216360797): 244, 221, 272, 272 and 252 are 1,261, and Vitest 4,007 |

**What stays from `3154fb97`** · The rest of the checks [below](#verdict-on-3154fb97), because nothing they run through changed: the household installation, the scheduled backup, AI off, refused files, the invented lines and the way to the prior build.

### Evidence for each row

| Row or scenario | Accepted because |
| --- | --- |
| The seven [release rows](#release-rows) and the [eight scenarios](#eight-scenarios) | The raw output of the [repeat](#repeated-on-49c5323b) names this build, and its counts and exit codes are those of the report. Each test that the table of scenarios names also passed in my own run of the whole suite. The rows that did not run again go through none of the ten changed files |
| What R01B1 and R01B2 showed: installation, restart, recovery, [busy queue](#busy-queue-staged-restore-replay-and-isolation) | Nothing they run through changed since `3154fb97`. Recovery and the race ran again |
| [iPhone](#iphone) | The timer steps were [repeated](#the-iphone-on-this-candidate). The rest touches nothing that changed |

### Verdict on `3154fb97`

**Blocked** · `3154fb97ee49f358902fbbd620e7d8cbe84a06e7` · 2026-12-27

- **Reviewers** · Claude Opus 5.6 (`claude-opus-5-6`), which owns the verdict, and `gpt-6.2-sol` in Codex at high effort, which judged by itself first. Neither built the candidate nor gathered its evidence.
- **Why** · Two taps on one “Take back” or “Undo” change the stock of two foods. Everything else that was asked for has its proof.
- **Next** · Done: `49c5323b` has both fixes and a [verdict](#verdict) of its own.
- **Way back** · The [prior build](#candidate) `33a31aa7` opens a backup of the candidate. Restore into an unused path as in [Recovery](#recovery), or use `rollback` of the [operating guide](operations.md#commands).
- Nothing was deployed, no provider was turned on and no later ticket was started.

#### Blockers

| Fault | Steps on the built candidate, phone | Shows | Right | Failing ticket and owner | Retest |
| --- | --- | --- | --- | --- | --- |
| R01C2-G6 · “Take back” | Shopping, “Bought lately” with four purchases. Two taps at one place, 400, 600 or 900 ms apart | Lemons 2 → 0 and onions 3 → 0, in Chromium and WebKit. At 150 and 300 ms only the lemons | Only the lemons | [R01C2](tickets/R01C2.md). [#497](https://github.com/dylanmccoy/stockpot/pull/497) | `back.mjs` in both engines |
| R01D-G1 · “Undo” in the history of a food | Stock, Egg, History with additions of 1, 2, 4 and 8. Two taps on the second “Undo” from the top, 450 or 800 ms apart | 15 → 3 eggs, in Chromium and WebKit. At 200 ms 15 → 11 | 15 → 11 | [R01C2](tickets/R01C2.md). #497 | `history.mjs` in both engines |

Both show on the page and can be put right by hand. The first reviewer would have called “Take back” a limitation. The second kept it as a blocker after the rerun, and a pass needs both.

#### What was run then

On the candidate unless the row says more. Scripts, output and databases are in `~/.cache/stockpot/queue/R01D`. The last column is a path in it.

| Check | Command | Outcome | Evidence |
| --- | --- | --- | --- |
| Product code of the four slices | The comparison of [R01](tickets/R01.md#candidate-rules) from `3154fb97` to `8f3fce39` | No output. All five earlier candidates are ancestors. From `86ca75a7` 51 product files changed, none that R01B1 and R01B2 claim unchanged | Git |
| The build | Two builds of my own, of the candidate and of `33a31aa7` | The same digests as in this report, `b1d3241c…` and `5cc7a21f…` | `logs/digest.txt` |
| Fixtures | `git rev-parse` of `backend/tests/fixtures`, and the manifests | Tree `8348b04a…`, P09 manifest `e9a080b4…`, as recorded | `logs/p09-*.json` |
| The four backend files of the ticket | `uv run pytest tests/test_platform_p05.py tests/test_platform_p09.py tests/test_platform_persistence_contract.py tests/test_platform_write_contract.py` | Exit 0, 262 passed | `logs/focused.txt` |
| P09, all three baselines, twice | `uv run python -m platform_app.evaluation replay --manifest tests/fixtures/p09/manifest.json --baseline platform_cards`, and with the other two | Every case as recorded, both times. `platform_cards` 2/2, 2/2, 1/1. `library_recipe_scrapers` and `existing_website_import` 1/2, 0/2, 0/1. 5 scored, 4 left out | `logs/p09-*.json` |
| Retry race, signed in | `race.py`: two devices send one request at the same moment to the real app | 25 of 25 rounds. The same key: both 200 with one reply, one stock change, one operation, one cook. Two keys: 200 and 409 | `logs/race-1.txt` |
| Staged recovery, own data | `recover.py`: backup beside the running app, four damaged copies, restore into an unused path, SIGKILL | Every damaged copy refused and nothing made. Of 90 tables only `sessions` differ. The old sign-in gets 401. A recipe, a purchase and half a meal, each sent twice, count once | `logs/recover-2.txt` |
| Staged recovery, script of the slices | `rehearse.sh` with `33a31aa7` as prior build | Exit 0. The prior build reads every page as saved. After SIGKILL `different: nothing` | `logs/rehearse.txt` |
| What stood from `86ca75a7` only | `off.sh`, `household.sh`, `scheduled.sh`, and a start on two refused files | AI off: no worker starts and no request goes out. Refused files: exit 1, file unchanged. The backup from before sending works as in the guide. The scheduled backup ran by itself at 19:26, and `verify` accepts it | `logs/off.txt`, `household.txt`, `scheduled.txt`, `refused.txt` |
| My own walk | `walk.mjs`: two invented pages, a corrected line, plan, shop, stock, cook, Undo, Done, sign-out | 14 of 14 steps on phone and laptop in Chromium, and on the phone in WebKit. Undo gave back every amount. No request left the app | `walk/2`, `walk/3-webkit` |
| Invented lines | 64 lines through list, purchase, cook and Undo, and 16 tests of shared stock | No wrong amount and no wrong “You have everything”. What is unclear is “Not sure” | `logs/probe1.json` |
| A49 to A53 of R01C2 on one recipe | `r01d-one.spec.ts` | 3 passed: phone, tablet, desktop | `logs/one-recipe.txt` |
| The whole browser suite | `npx playwright test --config playwright.platform.config.ts --workers=1`, in five parts, from `8f3fce39` | 1,238 passed, 2 skipped (they need the policy `uncertain`), 1 failed: [“beside a menu”](#tests-that-failed) | `full-one/` |

#### What two models disagreed on

| The second model said | Rerun | Settled |
| --- | --- | --- |
| “2 cans (400 g)” takes 800 g, a wrong amount | 16 wordings, `logs/disputes.txt` | The usual reading, and tested as such. It dropped the blocker. A [limitation](#limitations) |
| Two old counts of the same carrots add up | The app itself refuses the second count with 409 | Only for data of an older build. It dropped the blocker. A limitation |
| “Take back” takes back two purchases | Both engines, `logs/back.txt` | It stays a blocker |
| A49 to A53 were run on three recipes, not on one | One recipe from start to end, all sizes | Passed. It dropped the blocker |
| The iPhone steps were done on `33a31aa7` | Both read the changes since then | None touches what only a phone can show, and the pasted link was run again on the candidate. Both accept it |

#### More places of the same kind

A fresh session of the second model read the code for other presses that save at once and move another button under the finger. It named 16 places. Those that looked heaviest were tried on the built candidate, in Chromium with two taps 200, 450, 600 and 900 ms apart (`logs/sweep*.txt`):

| Place | Acts twice |
| --- | --- |
| A shopping line of which only a part is ticked, near its lower edge | From 450 ms. A tick, and no stock |
| “Undo” and “Dismiss” of an import, “Cancel code”, the first tick where the bar comes, “By level” near its upper edge | At 900 ms only |
| “You usually buy”, “Buy this too”, Undo of several messages, “Pick for me” today | Never |

Read in the code only: lost edits on Shopping, “Unarchive”, “Use this text” of an image and reordered tasks in guided cooking. All but the last from 0.7 s on.

#### Tests that failed

- `r01c2g3.spec.ts` “beside a menu” failed once in the suite, 1 of 60 times alone and 1 of 180 with a trace. The test measures a line before “Buy this too” arrives and pushes it down from y = 257 to 378. The rule against double taps held each time. #497 corrects the test. What a cook meets is R01D-G2.
- `u18.spec.ts` “the rebuilt panels” (R01C1-G12): the CI runs, their attempts and the 21 green jobs of the pull request are as this report says. It passed here. `u08b.spec.ts` “a lost reply” passed 30 of 30 times.

#### Evidence for each row then

| Row or scenario | Accepted because |
| --- | --- |
| The seven [release rows](#release-rows) | The raw results of R01C1 and R01C2 name the candidate, and hold each test that the tables name. Recovery and the restart were run again here |
| The [eight scenarios](#eight-scenarios) | The same, at each size that the table claims. “A disputed page, part by part” has a result in the run with one worker only |
| [Busy queue](#busy-queue-staged-restore-replay-and-isolation) | `rehearse.sh`, run again here |

## Limitations

For whoever uses this release.

- **It starts empty** · Recipes from v1 are not moved.
- **Recovery needs a terminal** · No page of the app makes or restores a backup.
- **Backups are on the same disk as the data** · A copy on another machine is not included.
- **A restored backup can ask the local AI for the same work twice** · [Compare its requests](install.md#compare-the-ai-requests-of-a-backup) before you turn local AI on. That needs a checkout, because the installed app has no command for it (R01B2-G2). No record is doubled.
- **A second tap can still act now and then** · In the recipe editor, a double tap on “Remove this food” or “Remove term” takes two. Look before you save. With several alarms, wait a moment between two taps on “Stop” ([R01C2-G6](followups.md#bugs-and-gaps)).
- **Enter twice on “Take back” takes back two purchases** · With a keyboard, because the focus goes to the next one. Tapping twice takes back one.
- **“Take back” forgets how much you bought** · The line returns with the amount of the list. When you had bought another amount, type it again before you put it back in stock.
- **Two purchases at the very same moment can swap places** · When two devices buy within one millisecond and you take back the newer one. Look at the name before you press again.
- **The same with two slower taps, about 0.9 s apart** · “Undo” of an import takes back a second one, and “Cancel code” cancels a second code. The first tick of a line at the bottom of the list can press “Put 1 thing in stock”, which then has an Undo. “By level” near its upper edge can set a food to “Out”. “Take back” of several ticked things can take the tick off another line. (R01C2-G6)
- **A line of which only a part is ticked** · Tapped twice near its lower edge, it ticks the next line too. Tap that one once more. (R01C2-G6)
- **The shopping list moves down once after it opens** · “Buy this too” comes a moment later and pushes the lines down by about 120 px, until you have pressed a line. Wait for it, or look at what you ticked. (R01D-G2)
- **A text field can stay half behind the cooking bar** · With several cooks going, a tap on a field at the lower edge, such as “Reason” in Stock, can leave half of it covered. Scroll a little, and it is free. Nothing is lost. With the keyboard of a real iPhone it was not checked. (R01D-G5)
- **No ring while the phone is locked or another app is open** · The page of the cook keeps the screen on, if the phone lets it. Other pages do not. Leave that page open when you count on the sound. When you come back, the page says that the timer ended.
- **“Stop” does nothing in the first second after a timer ends** · The timer then rings again 10 s later. Press “Stop” once more.
- **An old ring can play when you start a timer** · When you press “Stop” during the second ring or a later one, or as the first thing after you come back to the page, the rest of the tones waits and plays with the next timer. Look at the countdown: the new timer runs as it should. (R01D-G4)
- **A very quick tap can do nothing** · Within 0.7 s, on something that has just appeared at the same place. Tap again.
- **“+” of a recipe without servings** · On a phone it moves after the first tap. Look where it is before you tap again ([R01C2-G7](followups.md#bugs-and-gaps)).
- **“Nothing to check” is not “every food is known”** · An import says it when it saved the recipe without a question. A line whose food the app does not know is “Not sure” in the recipe. Open the recipe and choose the food there.
- **Shopping talks in grams and milliliters** · A 15 oz can of beans shows as “425 g black beans”, and a cup and a half of flour as “355 ml all-purpose flour”. The recipe's name is below the line. Look there when the amount surprises you. (R01C1-G9)
- **Cups and grams do not meet for butter, flour and rice** · With 2 kg of flour at home, a recipe in cups says “Not sure” and a cook takes nothing from stock. Look yourself, and lower the stock by hand after the cook. Saving what your cup weighs does not change this by itself. (R01C1-G8)
- **Heads, stalks and pieces** · The app asks how much you bought, and recipes that need them stay “Not sure”. (R01C1-G7)
- **A cup of chopped onion is no onion** · With 6 onions in stock, `1 cup chopped onion` says “Not sure”, because nobody told the app what it weighs.
- **“2 cans (400 g) beans” means two cans of 400 g** · The app takes 800 g from stock. When a recipe means 400 g in all, write `400 g beans`. With a size that no can has, such as “2 cans (800 g)”, it says “Not sure”.
- **Each recipe looks at your stock alone** · With one onion, two recipes that need one each both say “You have everything”. Make them one meal, and its shopping list asks for the second onion.
- **Only the first Undo of two works for one food** · Two dinners or two purchases that changed the same food: after you took back one, the other is refused, and nothing changes. Correct the amount in Stock.
- **A can of one size is no can of another** · Two cans of beans counted as cans do not cover “1 (15 oz) can black beans”, which the app reads as 425 g. It says “Not sure”.
- **Typed gallons and pints** · “1 gallon milk” is asked about again when you buy it, because a US gallon is smaller than a British one.
- **“Not sure” never means “missing”** · The app says it when it cannot tell. In none of these walks did it say “You have everything” when something was missing.
- **Data from an earlier test version** · A recipe or a waiting import that was read before keeps its reading, such as `1 onion (, chopped)`, until someone edits the line. Grams bought for a line “after trimming”, or for a can of sliced food, count as plain food. Old cans of diced tomatoes stay a row of their own beside new ones. The same food counted twice, once as “chopped”, adds up. Count it once more. A new household has none of this. (R01C1-G10, R01C1-G11)
- **Safari was not tried on a phone** · The household uses Chrome on an iPhone. Both are built on the same engine, but swipes back, the bars of the browser, the sound of a timer and the app on the Home Screen can differ. Try them once before anybody uses Safari.
- **Two people who change cups and spoons at once** · When both choose another country for the cups of one recipe and one keeps their draft, the draft wins without a word. Look under “More about this recipe” after you kept a draft ([R01C2-G9](followups.md#bugs-and-gaps)).
- **Small words in Stock** · “3 can”, and “How much of can” above a field. The amounts are right. (R01C1-G13)
- **A broken word in a diagram** · On a tablet the table can part a long word, such as “Combin” and “e”. (R01C2-G10)
- **“amount unknown · 2 eggs”** · In the diagram of a linked recipe on a phone. The amount behind it counts ([R01C2-G8](followups.md#bugs-and-gaps)).

| Gap | What the report says |
| --- | --- |
| [E03A1-G3](followups.md#bugs-and-gaps) | The check of a diagram can refuse an amount that the recipe does give, such as “60 g of Irish butter”. Change the step to plain words, such as “Use 60 g butter, then the rest.” |
| [E03A1-G5](followups.md#bugs-and-gaps) | When a step says “1 cup flour” and the ingredient is in grams, the check of a diagram refuses the share, even if the app knows what a cup weighs. Write the grams in the step, as in “Use 120 g flour, then the rest.” |
| [E03A1-G6](followups.md#bugs-and-gaps) | A suggested diagram can misread an amount: “Melt 60 g butter. Keep back 20 g.” becomes 60 g and 40 g. Compare the amounts with the steps before you approve it. |
| [E03B2-G2](followups.md#bugs-and-gaps) | If pictures are turned on while the local AI cannot see them, it may invent what a picture says. Local AI and pictures are off by default. At the switch both are on, by the choice of Dylan. Compare each number with the picture. |
| [B04-G1](followups.md#bugs-and-gaps) | Text that was removed for good can stay in unused parts of the database file and in backups. No page shows it. Keep both private. |
| [T04-G1](followups.md#bugs-and-gaps) | An imported page can lack steps, ingredients or section names, or have lines that are no part of the recipe. Most such imports wait for a check, but [some losses go unnoticed](tickets/B03B.md#what-no-rule-sees). Compare a new recipe with its page before you cook it. |
| [T05-G1](followups.md#bugs-and-gaps) | Unusual wording can be read wrong: “2 bowls strawberries” becomes 2 of “bowls strawberries”, and “1 and 1/2 onions” becomes 1. Open the ingredient and correct its amount and food. |
| [Credentials](import.md) | A page that is pasted or uploaded is refused when it seems to hold a password or key, as about 13% of public pages do. Import its link, or paste only its text. |
| [U22-G1](followups.md#bugs-and-gaps) | Two very quick swipes back can leave a page without the question about an unsaved photo. After a sheet is closed, Forward does nothing once, or no longer goes where it went before. Save a photo before you go back. |
| [F02-G2](followups.md#bugs-and-gaps) | Now and then a page froze in an automated test. The cause is unknown, and nobody has seen it on a device. Reload the page. |
| [H03-G1](followups.md#bugs-and-gaps) | Three things wait for the switch from v1: the real private address, the start by Windows and a start with nobody signed in. Keep v1 installed until they pass. Nobody rehearses the way back to v1, because Dylan dropped it on 2026-12-27. |

Tried on the candidate, and still true:

- E03A1-G3 and E03A1-G5, with the advice in each.
- E03A1-G6, as far as the check goes: it accepts 60 g and 40 g for that step. No model made the suggestion.
- Both examples of T05-G1.
- A pasted page with a password field is refused, and its text alone, pasted as plain text, is not. Text that itself holds a password is refused too. The 13% was not measured again.
- Pictures are off without a setting.

**First failure, on the earlier candidate** · The first run stopped before any of these checks, because the script registered with the wrong code. On this candidate they ran once.

The rest is taken from the register.
