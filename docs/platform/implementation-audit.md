# Choosing an implementer for the platform backlog

**Opus 5.6 high can take every open ticket.** [R01D](tickets/R01D.md) needs a fresh session. The leads below say how hard a ticket is and which contract to settle first. Keep both independent reviews on every ticket.

These are judgments from the ticket text and the code on 2026-12-23. The [roadmap](tickets/README.md) controls eligibility. Merged tickets are no longer listed.

| Lead | What it means |
| --- | --- |
| Glimmer | Existing patterns cover most of it. |
| Guided | One contract is tricky. Pin it with an exact failure case before coding. |
| Expert | It owns a core algorithm, data integrity or isolation. Use a strong implementer. |
| Independent | R01D needs a fresh session that built none of the candidate and gathered none of its evidence. |

The [roadmap](tickets/README.md) says which tickets are ready. A ticket marked “Proposed” has its criteria approved in its [Ready check](implementation.md#criteria-and-ready-check). Every other ticket has approved criteria and gets its [Ready check](implementation.md#criteria-and-ready-check) when it starts. The counts below exclude [shared criteria](acceptance.md#shared-criteria).

## Feature

| Ticket | Lead | Checks | Focus for the Ready check and tests |
| --- | --- | ---: | --- |
| [P13B2](tickets/P13B2.md) · Food split | Expert | 23 | Prove exact allocation per bucket, stale rejection and routing of old evidence while keeping history and pending work interpretable. |
| [P23A3](tickets/P23A3.md) · Evaluation records | Expert | 9 | Keep raw answers out of every reply and export. Show that a late answer to a removed recipe is not stored. |

## Household use

| Ticket | Lead | Checks | Focus for the Ready check and tests |
| --- | --- | --- | --- |
| [H01](tickets/H01.md) · Accounts | Expert | 50 | Prove that a join code works once under a race, that no private draft crosses people, and that a late reply never reaches the next person. |
| [H05](tickets/H05.md) · Recipe pictures | Expert | 13 | Count every use before bytes are deleted. Prove that two people changing one picture lose nothing silently, and that no picture reaches a recipe revision. |
| [H06](tickets/H06.md) · Planned meals | Expert | 15 | Prove that removing a recipe or a meal takes its plans and nothing else, and that planning changes no stock, list or cook. |
| [H07](tickets/H07.md) · Shopping list | Expert | 11 | Undo and split a food merge with items on the list. Show that two people never overwrite each other, and that every later column is there. |
| [H08](tickets/H08.md) · Add from a recipe | Expert | 8 | Add twice, at another scale and after a hand edit, and count the rows. Share stock once between recipes. |
| [H09](tickets/H09.md) · Put in stock | Expert | 9 | Repeat and race one receipt, and credit once. Undo everything or nothing after each later change of the stock. |
| [H02](tickets/H02.md) · Real records | Expert | 16 | Kill a migration at every step and show the original file unchanged. Refuse any path that was not given. |
| [H03](tickets/H03.md) · Deployment | Expert | 19 | Fail an update at every step and show the previous release running on its own copy. Leave v1 untouched. |

## Release design

The counts include the screen rules at the end of each screen ticket.

| Ticket | Lead | Checks | Focus for the Ready check and tests |
| --- | --- | ---: | --- |
| [B01](tickets/B01.md) · Personal settings, and the last columns the screens need | Expert | 9 | Move `touched_at` on every write that raises a cook's version, and prove that no other read answers differently by mode. |
| [B12](tickets/B12.md) · Know the common foods | Expert | 6 | Match no line to a wrong food. Show the list to Dylan before it merges. |
| [B02](tickets/B02.md) · Servings and total time on a recipe | Guided | 6 | Keep old digests, and carry both fields through every path that copies a recipe. |
| [B06](tickets/B06.md) · Read amounts and times inside steps | Guided | 6 | Give no amount when it is not certain. Check positions in the browser with accents, fractions and emoji. |
| [B08](tickets/B08.md) · Stock levels in one tap, and undo without a reason | Guided | 7 | Find every place that reads a level, and prove that half and full count as available. |
| [U01](tickets/U01.md) · React 19 | Guided | 2 | Show that no screen changed, in v1 too. |
| [B03A](tickets/B03A.md) · Match foods when a recipe is saved | Expert | 6 | Never record an automatic food as the cook’s choice, and never touch a reading without the mark. |
| [B13](tickets/B13.md) · Read more ingredient lines with a checked backup | Guided | 11 | Show no wrong amount or food on lines neither parser was tuned on. Keep the rules as the only judge of a model’s answer. |
| [U02](tickets/U02.md) · One theme and one set of parts | Expert | 13 | Change one theme value and see it everywhere, while old screens, print and v1 look the same. |
| [B03B](tickets/B03B.md) · Save an import in one press | Expert | 9 | Save a clean import once under a race. Undo removes everything or refuses. |
| [B07](tickets/B07.md) · Start a timer from a step, and follow a cook from any page | Expert | 11 | Start the cook and its timer together or not at all. Race two people, and never guess the minutes left. |
| [B09](tickets/B09.md) · What every recipe lacks, in one read | Expert | 8 | Agree with the stock check for every recipe, with a number of queries that does not grow. Measure first. |
| [U03A](tickets/U03A.md) · Menu and page addresses | Expert | 15 | Open every address signed in, signed out and after reload, in production serving too. |
| [U04A](tickets/U04A.md) · Dish drawings | Guided | 8 | Go through every word by a test, and show Dylan the page. |
| [B14](tickets/B14.md) · Fix what the real pages show | Expert | 13 | Fix by rules about pages, never by site. Read every page that changes, and never weaken the credential check. |
| [B04](tickets/B04.md) · Import a link in the background | Expert | 11 | Keep the worker’s claim and sweep away from local fetches. Kill the process at each step and count the imports. |
| [B10A](tickets/B10A.md) · Finish dinner in one request | Expert | 11 | Fail after each write in turn and show that nothing was saved. Two people press Done. |
| [B11B](tickets/B11B.md) · What to buy soon, and usual items | Guided | 10 | Share stock once between the plans, and count only real purchases. |
| [U03B](tickets/U03B.md) · Settings and dev mode | Guided | 13 | Keep every spec that uses a technical tool working, and drafts private. |
| [U16](tickets/U16.md) · Foods | Guided | 13 | Keep the picker’s props, and merge, undo and split as today. |
| [B05](tickets/B05.md) · Suggest a diagram after each new recipe | Expert | 9 | Never let an automatic request go ahead of a person’s, or start again after a person decided. |
| [B10B](tickets/B10B.md) · Take Done back | Expert | 7 | Undo after each later change of stock, plan, list and merge: everything returns or nothing does. |
| [B11A](tickets/B11A.md) · Dinner ideas | Guided | 6 | Same data and date, same ideas. Never claim what an unsure line cannot support. |
| [U04B](tickets/U04B.md) · The recipe list | Expert | 16 | Keep one line about food at any length, and measure 300 recipes on the slowed-down phone. |
| [U05A](tickets/U05A.md) · The recipe page | Expert | 16 | Keep controls still when replies arrive late, and list where every old control went. |
| [U14](tickets/U14.md) · Shopping | Expert | 17 | Two people on one list: show ticks at once, and roll back a failed one with a message. |
| [U15](tickets/U15.md) · Stock | Guided | 14 | Never let a bar be the only sign of a level. Search 200 foods on a phone. |
| [U17A](tickets/U17A.md) · Dev mode: runs and comparing models | Guided | 11 | Hide the tools in chef mode, also by address. |
| [U05B](tickets/U05B.md) · Change picture | Guided | 14 | Crop by touch, mouse and keyboard, and send only the crop. |
| [B15](tickets/B15.md) · Reading odd ingredient lines | Expert | 15 | Accept only wording that proves the reading. Measure on the real lines after each rule, and leave a doubt where nobody can tell. |
| [U06A](tickets/U06A.md) · Tapping an ingredient | Guided | 12 | Count the taps to choose a food, and update the missing line without a reload. |
| [U06B](tickets/U06B.md) · Kitchen view, print and history | Guided | 12 | Keep saved kitchen settings and the fit of print, in light colours from a dark device. |
| [U07](tickets/U07.md) · Editing a recipe | Expert | 13 | Keep every field of today’s review, unsaved edits and the choice after a conflict. |
| [U08A](tickets/U08A.md) · Checking an import from a link or text | Expert | 15 | Count presses against today on six pages, and never hide a doubt that is left open. |
| [U09A](tickets/U09A.md) · Reading the diagram | Guided | 12 | Show Dylan the layout for three or more branches before building it. |
| [U10](tickets/U10.md) · Cooking | Expert | 17 | Show the same timers on two devices and after a reload. Invent nothing without a diagram. |
| [U17B](tickets/U17B.md) · Dev mode: cases, training and challenges | Guided | 11 | Hide the tools in chef mode, also by address. |
| [U08B](tickets/U08B.md) · Checking an import from a picture | Guided | 14 | Keep reading, correcting and typing a picture’s text possible without a model. |
| [U09B](tickets/U09B.md) · Checking a suggested diagram | Guided | 14 | Keep corrections across a newer revision, and refuse a step that waits for itself in plain words. |
| [U11B](tickets/U11B.md) · Finish together | Guided | 13 | Keep every guided action, and read the schedule on a phone. |
| [U12](tickets/U12.md) · After dinner | Expert | 16 | Say how many amounts are estimates before Done. Keep the answers through leaving, conflict and Undo. |
| [U13](tickets/U13.md) · Meals | Expert | 17 | Stop turning for good at the first touch or focus, without a jump in the page. |
| [U11A](tickets/U11A.md) · Change what is used | Guided | 13 | Keep saved plans working, and never make this a step before cooking. |
| [U17C](tickets/U17C.md) · Dev mode: the recipe tools | Guided | 12 | Keep everything the full engineering editor can do. |
| [U18](tickets/U18.md) · Motion and the final check | Expert | 12 | Automate the whole journey without dev mode, and tick each coverage line in the running app. |
| [U19](tickets/U19.md) · Small faults before the final check | Guided | 12 | Reproduce each row first. Only reads get a time limit, because a write that is cut off may have been saved. |
| [U20](tickets/U20.md) · The cook's own page | Guided | 17 | List every control and message first. Checks that are not saved keep their words, and a poll moves nothing. |
| [U21](tickets/U21.md) · What could mislead a cook | Guided | 20 | Reproduce each row first. One Escape or Back closes one sheet, and only a read is cut off. |
| [U22](tickets/U22.md) · The app on an iPhone | Guided | 21 | Try the swipe back in WebKit before the criteria are settled. The server keeps its limits for photos. |
| [B17](tickets/B17.md) · Five faults before the candidate | Guided | 9 | Write each failing case first. Never guess which old line a new one is, and compare all saved pages. |

## Developer tools

| Ticket | Lead | Checks | Focus for the Ready check and tests |
| --- | --- | ---: | --- |
| [T04](tickets/T04.md) · Import measurement | Guided | 9 | Reproduce the recorded counts, and keep every page out of Git. |
| [T05](tickets/T05.md) · Ingredient reading | Guided | 8 | Keep every line out of Git, and never score the library on what it was trained on. |
| [T06](tickets/T06.md) · Cup weights | Guided | 8 | Match food, state and preparation by hand, and keep the table out of the app. |
| [T01](tickets/T01.md) · Generated API types | Guided | 9 | Describe replies without changing one byte of them, saved replies included. |
| [T02](tickets/T02.md) · Generated amount tests | Guided | 7 | Break each rule on purpose and see its test fail. Keep every run the same and short. |
| [T07](tickets/T07.md) · Import cycles | Guided | 13 | Show that a fresh worker still has every handler, and that each patched name is the one the code calls. |
| [T08](tickets/T08.md) · Rules of a recipe | Glimmer | 9 | Move whole functions and change no expected value. Try the lint rule on real files at each depth. |
| [T09](tickets/T09.md) · Ask the owner | Glimmer | 17 | Rename without changing code. See each check refuse a line that is added for the moment. |
| [T10](tickets/T10.md) · Reading the foods of a recipe | Guided | 9 | Two readings look alike: every line, and only those that need no review. Keep the one each function has. |

## After the release checks

U23 to U27 gain the nine screen rules in their Ready check. They are not in the counts.

| Ticket | Lead | Checks | Focus for the Ready check and tests |
| --- | --- | ---: | --- |
| [B16](tickets/B16.md) · A fast library | Expert | 15 | Compare every kept result with a fresh one after each kind of change, before keeping any. Never show an old “ready”. |
| [U23](tickets/U23.md) · Find by food | Guided | 13 | Show that migration and app write the same rows, also after a merge and its undo. |
| [U24](tickets/U24.md) · Search | Expert | 15 | The schema check refuses a full-text table today. Solve that first, and leave no removed words behind. |
| [U25](tickets/U25.md) · Tags | Guided | 14 | Race two people on one tag and on one recipe. Tags cannot be made again from anything else. |
| [U26](tickets/U26.md) · Read by a chat | Guided | 10 | An answer is a claim. Compare it with the original, also when the page hides an instruction. |
| [B18](tickets/B18.md) · Cups against grams | Expert | 10 | An estimate never passes for exact, and never makes a recipe ready close to the limit. |
| [U27](tickets/U27.md) · Words on the list | Guided | 10 | The words of a recipe are no amount to buy. Try them at another scale and with some at home. |

## Release checks

Keep the same candidate and report across all five tickets. Glimmer can gather evidence on the guided rows. Each reviewer checks what the evidence actually proves.

| Ticket | Lead | Checks | Focus for the Ready check and tests |
| --- | --- | ---: | --- |
| [R01B1](tickets/R01B1.md) · Installation | Guided | 21 | Use a candidate manifest, populated restart and distinct rollback copy. Capture IDs, counts and incompatible-file refusal. |
| [R01B2](tickets/R01B2.md) · Recovery | Guided | 31 | Script interruption, staged restore and replay with the same keys. Check 2 × 500 g less 800 g leaves 200 g and compare cross-household access. |
| [R01C1](tickets/R01C1.md) · Household journeys | Guided | 31 | Map each journey to same-build evidence. Include platform browser runs, actual saved effects and deterministic evaluation replay. |
| [R01C2](tickets/R01C2.md) · Devices and cooking | Guided | 53 | Map all eight scenarios to devices and the same candidate. Plan A44–53 explicitly and leave missing device or visual proof open. |
| [R01D](tickets/R01D.md) · Release verdict | Independent | 23 | Use a fresh independent session, on another model family if available. Reproduce disputed results and the required races on the pinned candidate. |

## From using the app

The Ready check adds the screen rules and shared criteria. They are not in the counts.

| Ticket | Lead | Checks | Focus for the Ready check and tests |
| --- | --- | ---: | --- |
| [U39](tickets/U39.md) · Steps while cooking | Expert | 9 | Hang, lose and refuse a request between taps. The last tap wins, and an old answer never moves the place back. |
| [E12](tickets/E12.md) · One reading in the check | Expert | 7 | The same answer with and without an automatic reading. Nothing slow runs under the lock. |
| [U48](tickets/U48.md) · Menu on iOS | Expert | 7 | The fault is only on a phone. Fake its signs, and show that the step of 1 px disturbs nothing that listens to scrolling. |
| [E10](tickets/E10.md) · Counted food | Expert | 7 | Leave out only what `check_total` refuses, and keep the answer as it came. A draft with somebody’s work stays. |
| [U42](tickets/U42.md) · Times outside a cook | Guided | 6 | A cook of another recipe and a start that still waits for its reply must start nothing. |
| [U43](tickets/U43.md) · Ask before Cook | Guided | 8 | A double tap answers nothing. The alarm still rings, and a running cook goes on without a question. |
| [B21](tickets/B21.md) · Food search | Guided | 6 | Every starter food is first for its own names. The shortlist for the AI uses the same score. |
| [U41](tickets/U41.md) · Words of the check | Guided | 6 | Three reasons that are one sentence today. No blocker without words that name something. |
| [U44](tickets/U44.md) · What is missing | Guided | 7 | One height for every state. The sheet adds exactly what one press adds today. |
| [U38](tickets/U38.md) · Back to the recipe | Guided | 7 | Open both pages every way there is. Going there and back leaves the history as it was. |
| [U28](tickets/U28.md) · Edges of an iPhone | Guided | 7 | Insets as variables that a test can set. Zero insets change nothing. |
| [U32](tickets/U32.md) · Recipe tools | Guided | 7 | Hide a tool and never take it down. Try it with an unsaved choice and a running request. |
| [U30](tickets/U30.md) · Undo of a dinner | Guided | 7 | Measure places before, during and after, in WebKit too, with the day above the view. |
| [U40](tickets/U40.md) · Why not sure | Expert | 9 | One line for each cause. What is missing, unsure or at home stays the same but for the one repair. |
| [U33](tickets/U33.md) · Batch size | Guided | 9 | Exact fractions at each button and typed number. A late reply never overwrites what is typed. |
| [U35](tickets/U35.md) · Box on Recipes | Guided | 9 | Find out first which ways in keep the old search. Back must still keep it. |
| [U36](tickets/U36.md) · Two readings | Guided | 8 | Pairs that must stay different matter more than pairs that become the same. |
| [B19](tickets/B19.md) · Notes after a dash | Expert | 6 | Compare on the measured set. No line that was right becomes wrong, and no word is lost. |
| [B20](tickets/B20.md) · Notes in brackets | Expert | 7 | A bracket with another food never makes a sure line. Sizes in brackets read as before. |
| [B22](tickets/B22.md) · Other measures | Expert | 6 | Count each cause on the measured set first. No line that was right becomes wrong. |
| [B23](tickets/B23.md) · Describing words | Expert | 6 | No match is better than a wrong one. The pairs that must stay apart matter most. |
| [U45](tickets/U45.md) · Found food on Stock | Glimmer | 6 | The button for a new food is not the strongest while a food is found. |
| [U47](tickets/U47.md) · Cursor at the end | Guided | 5 | Once for each focus. Selecting and placing the cursor by hand still work. The proof is on a phone. |
| [U46](tickets/U46.md) · Words of tracking | Glimmer | 4 | Words only. What is saved stays the same. |
| [E11](tickets/E11.md) · Shared counted food | Expert | 6 | A count in the line’s own unit, never a weight. Scaling keeps exact fractions. |
| [U29](tickets/U29.md) · Messages | Glimmer | 7 | Reproduce by touch before any change. Never less than 10 seconds. |
| [U31](tickets/U31.md) · Light or dark | Guided | 8 | The first picture is right before the app has loaded. Blocked storage breaks nothing. |
| [U34](tickets/U34.md) · Show the password | Glimmer | 7 | The button never matches the label of the box, and no password leaves it. |
| [U37](tickets/U37.md) · Units in words | Glimmer | 8 | Words only. Compare stored values, requests and exports before and after. |
| [H15](tickets/H15.md) · Logs with levels | Expert | 13 | Put a secret and a recipe into every fault and look for them at DEBUG. A full disk stops nothing, and one process writes one file. |
| [H14](tickets/H14.md) · Faults on a phone | Guided | 7 | An error can hold a recipe, a name or a token. None may reach the log, and sending never breaks the page. |

## Deferred work

These are estimates for after the [individual triggers](tickets/README.md#deferred-within-this-backlog) hold.

| Ticket | Lead | Checks | Focus for the Ready check and tests |
| --- | --- | ---: | --- |
| [H04](tickets/H04.md) · Retire v1 | Guided | 9 | Move the shared parser first and prove equal results. Leave the v1 files on the PC alone. |
| [H10](tickets/H10.md) · Nightly update | Expert | 13 | End the night at every step and show the old release running with every record. Off until Dylan turns it on. |
| [H11](tickets/H11.md) · Update in Settings | Guided | 9 | The app only asks for an update and cannot change its own release. Two requests make one update. |
| [H12](tickets/H12.md) · Own domain | Expert | 10 | Show the old address still answers, no port opens to the internet, and one command brings the old layout back. |
| [H13](tickets/H13.md) · Own Linux | Expert | 11 | Prove the wall from inside, and that the old and new installation never run at once. |
| [P27A](tickets/P27A.md) · Renderer isolation | Expert | 24 | Prove the disposable network boundary, subrequest limits and teardown before enabling rendering. |
| [P27B](tickets/P27B.md) · Rendered capture | Guided | 20 | Reuse the proven adapter. Check explicit consent, revision binding, quotas and separate inert evidence. |
| [P30](tickets/P30.md) · Subscription adapter | Expert | 33 | Prove the chosen CLI can enforce account mode, isolation and no paid fallback with a fake executable. This ticket concerns the app itself. |
| [P31A](tickets/P31A.md) · Retention preview | Guided | 21 | Use a fixed cutoff and one blob shared by eligible and protected references. Count only actually reclaimable bytes. |
| [P31B](tickets/P31B.md) · Retention execution | Expert | 22 | Recheck policy and protections under lock per batch. Test interruption and a new reference before last-copy removal. |
| [T03](tickets/T03.md) · TanStack Query trial | Expert | 10 | Never show one person's list to the next, and never let an older reply undo a tick. |
| [P24](tickets/P24.md) · Rule evaluation | Guided | 29 | Define a reviewed redacted packet, matching baseline and candidate fixtures, separate sealed evaluation and rollback. Keep sharing manual. |

## Using the plans in Pi

Follow the [Pi workflow](../../.agents/skills/stockpot-implement/SKILL.md#in-pi) and the [project gates](../../.agents/skills/implement/SKILL.md#gates). From the repository root, preview the assignment before launching a ticket.

```sh
.agents/skills/stockpot-implement/scripts/start-ticket.sh R01B1 --dry-run
.agents/skills/stockpot-implement/scripts/start-ticket.sh R01B1
```

The [launcher](../../.agents/skills/stockpot-implement/scripts/start-ticket.sh) reads the lead from column two of each ticket table. Keep that column and the ticket link format intact. A dry run checks the local coding mode, context setting and ticket routing. The real run also checks prerequisites through [`start`](testing.md#ticket-workflow-commands).

- **Criteria.** For Guided tickets, ask the reviewer to supply the plan during the Ready check.
- **Verification.** Glimmer runs the [applicable checks](testing.md#finish-the-ticket) and prepares one packet per revision with commands, results, evidence paths and gaps. Use [platform Playwright](../../frontend/playwright.platform.config.ts) for signed-in journeys. Keep separate ports per worktree and inspect visual evidence.
- **Review.** Use the Pi skill's `round` command once per round. It handles both reviewers and tracks follow-up sessions. Running the standalone review skill as well would duplicate work. Keep missing or failed reviews pending.

Compare similar tickets by **Codex usage per ready PR**, including criteria, coordination, reviewer calls, fixes and escalation. Track Claude usage, elapsed time, review rounds and missed requirements separately. Count delegated work too. Use CLI usage records for attribution and the [account usage dashboard](https://learn.chatgpt.com/docs/pricing) for actual allowance changes. Avoid extrapolating from the first two tickets alone.
