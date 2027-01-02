# Implementation roadmap

[Planning index](../README.md) · [Dependency graph](dependency-graph.html) · [Parallel plan](parallel-plan.md) · [Implementation](../implementation.md) · [Testing](../testing.md) · [Acceptance criteria](../acceptance.md) · [Decisions and gaps](../followups.md)

At `origin/main` `ca0a502`, **166 of 202 tickets merged**. None is in progress, 28 tickets are planned and eight are deferred. **[E12](E12.md), [U48](U48.md), [E10](E10.md), [U42](U42.md), [B21](B21.md), [U44](U44.md), [U38](U38.md), [U32](U32.md), [U40](U40.md), [U33](U33.md), [U35](U35.md), [U36](U36.md), [B19](B19.md), [B23](B23.md), [U45](U45.md), [U47](U47.md), [U46](U46.md), [U29](U29.md), [U31](U31.md), [U34](U34.md), [U37](U37.md) and [H15](H15.md) are ready.**

Merged records a landed PR or merge commit. Check the linked handoffs for unfinished acceptance, including [P07 limitations](P07.md#limitations). `E02A` merge `056b8b7` added legacy/v1 coverage only (`frontend/src/pages/` and `frontend/e2e/`); platform slices [E02A1](E02A1.md) to [E02A4](E02A4.md) have since merged. Ready means all direct prerequisites merged. Deferred rows require their individual triggers. On merge the [ticket sync](../testing.md#after-a-merge) updates the ticket header, its row, the snapshot SHA, the counts, the ready list and the [graph data](dependency-graph.html).

During future implementation coordination, create one clickable nested Codex session per top-level ticket under the coordinating session. Fork when available, title it with ID and short name, link it and track status there. Keep review and follow-ups in that same session. These files define work only.

## Available at the merge snapshot

[P22A1a #195](https://github.com/dylanmccoy/stockpot/pull/195), [E03A1 #197](https://github.com/dylanmccoy/stockpot/pull/197) and [E02A1 #194](https://github.com/dylanmccoy/stockpot/pull/194) merged in [schema order](#schema-versions). Those three tickets started before the criteria commit rule.

## Foundation

**F01 → F03 → F04** ran alongside **F02 → F05**, before every ticket below. These five tickets have their own criteria outside the original 16 approved batches.

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [F01 — Map the target schema and shared contracts](F01.md) | P22A1a, E03A1, E02A1 | Merged · #199 · `0981eea` |
| [F02 — Share isolated platform test fixtures](F02.md) | P22A1a, E03A1, E02A1 | Merged · #200 · `1a3623c` |
| [F03 — Create one fresh platform schema and validate restores](F03.md) | F01 | Merged · #201 · `b05e044` |
| [F04 — Automate roadmap and evidence checks](F04.md) | F03 | Merged · #202 · `b923d7c` |
| [F05 — Standardize retryable measurement writes and registration](F05.md) | F02 | Merged · [#203](https://github.com/dylanmccoy/stockpot/pull/203) · `ae8ab5b` |

Follow the [remaining order](parallel-plan.md). See the [implementation audit](../implementation-audit.md) for suggested model assignments and test priorities. F01 maps target storage. F03 creates the shipped schema directly. Later tickets change their own definitions and seed new fixtures.

## Schema versions

[F03](F03.md) replaced the numbered chain with direct creation. The table records the last three numbers for history. No ticket reserves a number.

| Version | Ticket | State |
| --- | --- | --- |
| 15 | [P22A1a](P22A1a.md) | Consolidated by F03 |
| 16 | [E03A1](E03A1.md) | Consolidated by F03 |
| 17 | [E02A1](E02A1.md) | Consolidated by F03 |

Each feature owns its part of the [current schema](../implementation.md#schema-changes). Recreate disposable fixtures on unused paths when definitions change. Test restart and staged restore on the same schema. Introduce versioned migrations when data must be retained across schema changes.

## Reading the splits

Each open row links back to the merged work it builds on. Its **Handoff** names the limitation and the check or decision that carries forward. These references explain context without adding scheduling dependencies.

Open rows include a bounded outcome, source and file pointers, implementation decisions, fixture checks and focused commands. Read the [ticket conventions](../implementation.md#ticket-conventions) before coding. Test commands describe work to add or run. A planned check is not a passing result.

Original IDs remain acceptance indexes. [P22A1b](P22A1b.md) owns the worker extension for food ranking, evaluation and conversion. Numbered slices can split again into lowercase a and b. Only table rows are assignable. Each row is a separate PR with its own tests. Work in dependency order. Siblings may run independently when they do not share edits. Recheck combined schema definitions and worker registration after merging concurrent work.

[E02](E02.md) · [E03](E03.md) · [E04](E04.md) · [E05](E05.md) · [E06](E06.md) · [E07](E07.md) · [E08](E08.md) · [E09](E09.md) · [P07](P07.md) · [P13](P13.md) · [P22](P22.md) · [P23](P23.md) · [P27](P27.md) · [P31](P31.md) · [R01](R01.md) · [B03](B03.md) · [B10](B10.md) · [U03](U03.md) · [U05](U05.md) · [U08](U08.md)

## First usable importer

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [P01 — Save the first revision on a fresh database](P01.md) | None | Merged · #161 · `2bbe6f8` |
| [P02 — Capture and review pasted HTML or text](P02.md) | P01 | Merged · #163 · `d9a3f84` |
| [P03 — Extract real recipe cards and groups](P03.md) | P02 | Merged · #164 · `8e22714` |
| [P04 — Import a public URL safely](P04.md) | P03 | Merged · #166 · `7ca8831` |

## Durability, history and interchange

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [P05 — Back up and restore evidence](P05.md) | P02 | Merged · #168 · `2106028` |
| [P06 — Compare revisions and create variants](P06.md) | P01 | Merged · #170 · `b30338a` |
| [P07A1 — Compare source and household edits](P07A1.md) | P04, P06 | Merged · `f9822af` |
| [P07A2 — Review and apply a source refresh](P07A2.md) | P07A1 | Merged · `f9822af` |
| [P08 — Export and edit versioned YAML and JSON](P08.md) | P01 | Merged · #165 · `2459758` |

## Evaluation baseline and food interpretation

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [P09 — Replay verified extraction examples](P09.md) | P03 | Merged · #167 · `19fb583` |
| [P10 — Interpret ingredient requirements](P10.md) | P08, P09 | Merged · #171 · `a78eabf` |
| [P11 — Convert and display conventional units](P11.md) | P10 | Merged · #172 · `0f570ac` |
| [P12 — Resolve foods through a household catalog](P12.md) | P10 | Merged · #173 · `757c7f3` |
| [P14 — Use package, yield and conversion evidence](P14.md) | P11, P12 | Merged · #174 · `62a34a2` |

## Stock, shopping and recording

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [P15 — Resolve choices and scaling for one cook](P15.md) | P14 | Merged · #175 · `73ff508` |
| [P16 — Track food and recalibrate balances](P16.md) | P12, P11 | Merged · #177 · `68a2674` |
| [P17 — Check stock and shop for the shortfall](P17.md) | P15, P16 | Merged · #178 · `cf66928` |
| [P18 — Receive groceries and learn purchase sizes](P18.md) | P17 | Merged · #180 · `824cc9a` |
| [P19 — Record a cook and review its effects](P19.md) | P17, P06 | Merged · #179 · `e3c76cb` |

## Queued assistance and evaluation

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [P20 — Resume queued local inference](P20.md) | P02 | Merged · #182 · `4c3f0c4` |
| [P21A — Run bounded verification policies](P21A.md) | P20, P09 | Merged · #187 · `d66072c` |
| [P21B — Expand context, retries and supplemental notes](P21B.md) | P21A | Merged · #189 · `7069545` |
| [P07B — Regenerate one import stage](P07B.md) | P07A2, P21B, F04, F05 | Merged · #237 · `6454abc` |
| [P22A1a — Persist and claim owned jobs](P22A1a.md) | P21B | Merged · #195 · `3bedcb0` |
| [P22A1b — Run owned jobs alongside imports](P22A1b.md) | P22A1a, F04, F05 | Merged · #208 · `61befe9` |
| [P22A2 — Review ranked food candidates](P22A2.md) | P22A1b, P14 | Merged · #224 · `ca70598` |
| [P22B — Review measurement spans and unknowns](P22B.md) | P22A2, P16 | Merged · #234 · `e2afa45` |
| [P23A1 — Compare frozen offline runs](P23A1.md) | P21B, P05, F04, F05 | Merged · #216 · `eae961f` |
| [P23A2 — Replay sequential queued evaluations](P23A2.md) | P23A1, P22A1b | Merged · #238 · `9a7447d` |
| [P23A3 — Keep what evaluation will need](P23A3.md) | P23A2, P13B2 | Merged · #358 · `7c55f7b` |
| [P28 — Review portable manual prompt exchanges](P28.md) | P09 | Merged · #169 · `95f460e` |
| [P23B1a — Preview and export redacted bundles](P23B1a.md) | P23A2, P28 | Merged · #295 · `a1a2993` |
| [P23B1b — Validate and import evaluation bundles](P23B1b.md) | P23B1a | Merged · #307 · `358e31e` |
| [P23B2 — Curate and replay challenge sets](P23B2.md) | P23B1b, P22B | Merged · #311 · `a61d152` |
| [P23B3 — Export reviewed training examples](P23B3.md) | P23B1a | Merged · #308 · `ca01161` |
| [P23B4 — Report advisory model qualification](P23B4.md) | P23A2 | Merged · #296 · `469f6e6` |

## Personalization and additional interfaces

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [P25 — Replay observations and rebuild preferences](P25.md) | P18, P19 | Merged · #184 · `2f070ce` |
| [P26 — Apply household defaults and weight-first display](P26.md) | P25, P14 | Merged · #188 · `9610fa2` |
| [P29 — Make contextual interactions accessible](P29.md) | P17, P06 | Merged · #185 · `b492161` |

## Engineering recipes and coordinated meals

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [E01 — Author engineering actions and allocations](E01.md) | P15, P06 | Merged · #176 · `db51ef9` |
| [E02A1 — Read a scaled engineering table](E02A1.md) | E01, P29 | Merged · #194 · `9a28252` |
| [E02A2 — Trace ingredients and switch layouts](E02A2.md) | E02A1, F04, F05 | Merged · #207 · `ff7481e` |
| [E02A3 — Use kitchen display controls](E02A3.md) | E02A2 | Merged · #214 · `1f0c747` |
| [E02A4 — Print both recipe formats](E02A4.md) | E02A2 | Merged · #232 · `9eb4e6b` |
| [E02B1 — Edit diagram connections](E02B1.md) | E02A2 | Merged · #236 · `5c513cd` |
| [E02B2 — Save manual diagram layout](E02B2.md) | E02B1 | Merged · #240 · `265ca80` |
| [E03A1 — Review an engineering proposal](E03A1.md) | E01, P08 | Merged · #197 · `a47bfdb` |
| [E03A2 — Exchange engineering prompts manually](E03A2.md) | E03A1, P28, F04, F05 | Merged · #221 · `d432b49` |
| [E03A3 — Request a local graph conversion](E03A3.md) | E03A1, P22A1b | Merged · #239 · `7091724` |
| [E03B1 — Review images with manual transcription](E03B1.md) | E03A1, P05, F04, F05 | Merged · #218 · `e7bcdd8` |
| [E03B2 — Review local image recognition](E03B2.md) | E03B1, E03A3 | Merged · #294 · `ffb1653` |
| [E04A1 — Link existing recipe outputs](E04A1.md) | E01, P19 | Merged · #196 · `640456c` |
| [E04A2 — Promote a group into a linked child](E04A2.md) | E04A1, F04, F05 | Merged · #219 · `beb668c` |
| [E04B — Scale linked batches by yield](E04B.md) | E04A1, F04, F05 | Merged · #223 · `941db2f` |
| [E04C — Allocate prepared stock before expansion](E04C.md) | E04B | Merged · #233 · `2544b3a` |
| [E05A — Save named and temporary meals](E05A.md) | E04A1, P18, F04, F05 | Merged · #235 · `d6f2462` |
| [E05B — Resolve meal quantities and choices](E05B.md) | E05A, E04C | Merged · #293 · `e4b969f` |
| [E05C — Shop from a resolved meal](E05C.md) | E05B | Merged · #306 · `a2a9ad1` |
| [E06A — Read grouped dishes and meal availability](E06A.md) | E02A2, E05B | Merged · #305 · `8a919d9` |
| [E06B — Use kitchen and print views for meals](E06B.md) | E06A, E02A3, E02A4, E05C | Merged · #312 · `ab4f942` |
| [E07A — Start and resume a pinned cook session](E07A.md) | E05B, E02A2 | Merged · #304 · `2e6c4e7` |
| [E07B — Manage timers and pause cooking](E07B.md) | E07A, E02A3 | Merged · #310 · `72addf3` |
| [E08A1a — Solve a one-cook schedule](E08A1a.md) | E07B | Merged · #314 · `437f9f9` |
| [E08A1b — Save and display dated schedules](E08A1b.md) | E08A1a | Merged · #318 · `75f15ab` |
| [E08A2 — Explain equipment and timing conflicts](E08A2.md) | E08A1b | Merged · #320 · `0bc76f6` |
| [E08B — Reschedule delays and switch guidance modes](E08B.md) | E08A2 | Merged · #330 · `972400c` |
| [E09A — Record a whole meal once](E09A.md) | E07B, P19 | Merged · #313 · `004f516` |
| [E09B — Record partial batches and leftovers](E09B.md) | E09A | Merged · #316 · `3e5aaae` |

## Integrated catalog and readiness check

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [P13A1a — Inventory catalog and stock effects](P13A1a.md) | P26, E09B, E05C | Merged · #317 · `dda926b` |
| [P13A1b — Review all food merge references](P13A1b.md) | P13A1a | Merged · #319 · `d515da8` |
| [P13A2a — Resolve live food IDs across consumers](P13A2a.md) | P13A1b | Merged · #323 · `dfd4128` |
| [P13A2b — Commit a reviewed food merge](P13A2b.md) | P13A2a | Merged · #335 · `fc12cbf` |
| [P13B1 — Undo a separable merge](P13B1.md) | P13A2b | Merged · #340 · `279bd8a` |
| [P13B2 — Reconcile a manual food split](P13B2.md) | P13B1 | Merged · #345 · `80adee9` |
| [R01A — Rehearse supervised worker recovery](R01A.md) | P20, P21B, F04, F05 | Merged · #215 · `18b2d61` |
| [R01B1 — Verify fresh installation and restart](R01B1.md) | R01A, P07B, P13B2, P23B2, P23B3, E02B2, E03A2, E03B2, E06B, E08B, P23B4, E04A2, P23B1b, H03, H08, H09, U18, B13, B14, T10, B17 | Merged · #475 · `6aa356a` |
| [R01B2 — Verify recovery and household isolation](R01B2.md) | R01B1 | Merged · #476 · `73ce739` |
| [R01C1 — Verify import, shopping and evaluation](R01C1.md) | R01B2 | Merged · #488 · `ad28920` |
| [R01C2 — Verify cooking and device coverage](R01C2.md) | R01C1 | Merged · #492 · `740b0f6` |
| [R01D — Independently verify the release candidate](R01D.md) | R01C2 | Merged · #501 · `b34e28c` |

## Household use

Dylan will use only the platform, as soon as it is ready. These tickets cover what the feature tickets leave out: a second person in the household, planning and shopping together, keeping real records, and a deployment. H01 to H03 and H05 to H09 change product code, so they land before [R01B1](R01B1.md) pins the candidate. After R01D an agent makes the switch once Dylan says go. Agents run every rehearsal. H04 waits for that, and started after the switch on 2026-12-28. Dylan added [H10](H10.md) and [H11](H11.md) that day, so that updates of the household app need less of his time, [H12](H12.md) for a shorter address, and [H13](H13.md) so that an update at night cannot reach the rest of the PC.

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [H01 — Share one household and stay signed in](H01.md) | F05 | Merged · #350 · `8d03757` |
| [H05 — Keep a picture with each recipe](H05.md) | E03B1, P05, P06 | Merged · #360 · `d8c6cba` |
| [H06 — Plan a meal for a day](H06.md) | E05B, E07A, E09A, P06 | Merged · #368 · `0c1eeae` |
| [H07 — Keep one household shopping list](H07.md) | E05C, P13B2, P06 | Merged · #370 · `1299e4f` |
| [H02 — Protect real records](H02.md) | H01, P13B2, P23A3, H05, H06, H07, B01, B12 | Merged · #393 · `0903976` |
| [H03 — Prepare the household deployment](H03.md) | H02, R01A | Merged · #402 · `70b09da` |
| [H08 — Add missing food from a recipe](H08.md) | H07 | Merged · #383 · `34664e4` |
| [H09 — Put bought items in stock](H09.md) | H07 | Merged · #384 · `626d384` |
| [H04 — Retire v1](H04.md) | R01D | Merged · #507 · `ba0b756` |
| [H10 — Update the household app every night](H10.md) | R01D | Merged · #526 · `c00a595` |
| [H11 — See and start an update in Settings](H11.md) | H10 | Merged · #531 · `3de5afe` |
| [H12 — A domain of the household’s own](H12.md) | H10 | Merged · #532 · `90a00b3` |
| [H13 — The household app in a Linux of its own](H13.md) | H11, H12 | Deferred |

## Release design

Dylan approved these on 2026-12-23. They rebuild every screen, and add the work behind the screens and dev mode. Read the [release design](../release-design.md) first: it holds the waves, the coverage and what is left out. B tickets have no screen of their own. U tickets are the screens. Only B01 changes tables, and only B01 and B12 change the schema identity, so both land before [H02](H02.md). [R01B1](R01B1.md) waits for U18, B13, B14 and B17. Dylan added [B14](B14.md) on 2026-12-24. [B15](B15.md) was split from [U06A](U06A.md) on 2026-12-25. [U19](U19.md) was added the same day for the small faults that [U18](U18.md) had collected, and [U20](U20.md) for the page of a cook, which no ticket owned. [U21](U21.md) followed on 2026-12-26 for what could still mislead a cook, and [U22](U22.md) for the iPhones of the household. U18 waits for all five. [B17](B17.md) came last, for what the gap sweep before the release checks found.

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [B01 — Personal settings, and the last columns the screens need](B01.md) | None | Merged · #378 · `cf8c4a8` |
| [B12 — Know the common foods](B12.md) | None | Merged · #377 · `4f8c74e` |
| [B02 — Servings and total time on a recipe](B02.md) | None | Merged · #379 · `683e30a` |
| [B06 — Read amounts and times inside steps](B06.md) | None | Merged · #381 · `4838cc9` |
| [B08 — Stock levels in one tap, and undo without a reason](B08.md) | None | Merged · #380 · `8c20a31` |
| [U01 — React 19](U01.md) | None | Merged · #376 · `1a663ff` |
| [B13 — Read more ingredient lines with a checked backup](B13.md) | None | Merged · #387 · `84f0560` |
| [B03A — Match foods when a recipe is saved](B03A.md) | B02, B12 | Merged · #394 · `be7c123` |
| [U02 — One theme and one set of parts](U02.md) | U01 | Merged · #391 · `cabf67a` |
| [B03B — Save an import in one press](B03B.md) | B03A, B06 | Merged · #406 · `d7f3cd9` |
| [B07 — Start a timer from a step, and follow a cook from any page](B07.md) | B01, B06, H06 | Merged · #397 · `c216907` |
| [B09 — What every recipe lacks, in one read](B09.md) | B02, B03A, B08, H05, H08 | Merged · #404 · `e473a39` |
| [U03A — Menu and page addresses](U03A.md) | U02 | Merged · #395 · `ec34f9d` |
| [U04A — Dish drawings](U04A.md) | U02, H05 | Merged · #396 · `0e1f9c4` |
| [B14 — Fix what the real pages show](B14.md) | B03B | Merged · #411 · `5ad0f59` |
| [B04 — Import a link in the background](B04.md) | B03B | Merged · #412 · `e0f8786` |
| [B10A — Finish dinner in one request](B10A.md) | H06, H07, B01, B07, B08, B09 | Merged · #414 · `80fb8a5` |
| [B11B — What to buy soon, and usual items](B11B.md) | B08, B09, H06, H07, H09 | Merged · #415 · `8475ee1` |
| [U03B — Settings and dev mode](U03B.md) | U03A, B01 | Merged · #409 · `591dfa6` |
| [U16 — Foods](U16.md) | U03A | Merged · #410 · `376ebc6` |
| [B05 — Suggest a diagram after each new recipe](B05.md) | B03B, B04 | Merged · #417 · `9b9ac75` |
| [B10B — Take Done back](B10B.md) | B10A | Merged · #419 · `343c9c1` |
| [B11A — Dinner ideas](B11A.md) | B02, B09, B10A, H06 | Merged · #418 · `6c628af` |
| [U04B — The recipe list](U04B.md) | U03B, U04A, B04, B09 | Merged · #421 · `d33210f` |
| [U05A — The recipe page](U05A.md) | U03B, U04A, B02, B06, B09, B10A, H05, H08 | Merged · #422 · `44913fc` |
| [U14 — Shopping](U14.md) | U03A, B11B, H07, H08, H09 | Merged · #427 · `fb96931` |
| [U15 — Stock](U15.md) | U03A, B08, B11B, B12, H07, U16 | Merged · #428 · `0da7025` |
| [U17A — Dev mode: runs and comparing models](U17A.md) | U03B | Merged · #424 · `1b0a4c9` |
| [U05B — Change picture](U05B.md) | U05A, H05 | Merged · #453 · `cba09ab` |
| [B15 — Reading odd ingredient lines](B15.md) | None | Merged · #439 · `84cc678` |
| [U06A — Tapping an ingredient](U06A.md) | U05A | Merged · #438 · `d4cd43f` |
| [U06B — Kitchen view, print and history](U06B.md) | U05A | Merged · #448 · `0ad37d8` |
| [U07 — Editing a recipe](U07.md) | U05A, B02, B03A | Merged · #436 · `1b48fbc` |
| [U08A — Checking an import from a link or text](U08A.md) | U04B, B03B | Merged · #426 · `5fe363d` |
| [U09A — Reading the diagram](U09A.md) | U05A | Merged · #434 · `0373589` |
| [U10 — Cooking](U10.md) | U05A, B07 | Merged · #433 · `9837b5b` |
| [U17B — Dev mode: cases, training and challenges](U17B.md) | U17A | Merged · #430 · `89a7de1` |
| [U08B — Checking an import from a picture](U08B.md) | U08A | Merged · #442 · `3b8752d` |
| [U09B — Checking a suggested diagram](U09B.md) | U09A, B05 | Merged · #444 · `8a9d922` |
| [U11B — Finish together](U11B.md) | U10 | Merged · #449 · `60cb537` |
| [U12 — After dinner](U12.md) | U10, B10B | Merged · #440 · `de76412` |
| [U13 — Meals](U13.md) | U04B, U10, U14, B11A, B11B, H06 | Merged · #446 · `c587994` |
| [U11A — Change what is used](U11A.md) | U10, U12, U14 | Merged · #450 · `2370e00` |
| [U17C — Dev mode: the recipe tools](U17C.md) | U07, U08A, U09B | Merged · #451 · `a08d7fe` |
| [U18 — Motion and the final check](U18.md) | U05B, U06A, U06B, U08B, U11A, U11B, U12, U13, U15, U16, U17B, U17C, B15, U19, U20, U21, U22 | Merged · #473 · `07271fe` |
| [U19 — Small faults before the final check](U19.md) | U06A, U08B, U10, U12, U14, U15 | Merged · #456 · `a9f8d00` |
| [U20 — The cook's own page](U20.md) | U06B, U11B | Merged · #455 · `763c251` |
| [U21 — What could mislead a cook](U21.md) | U08A, U11A, U12, U19 | Merged · #463 · `9db2a46` |
| [U22 — The app on an iPhone](U22.md) | U21 | Merged · #471 · `3b78ac0` |
| [B17 — Five faults before the candidate](B17.md) | U18 | Merged · #474 · `a74de44` |

## Developer tools

Dylan asked for these on 2026-12-23. They change how we build and test, not what the household sees. [T07](T07.md) and [T08](T08.md) followed on 2026-12-26 from a review of the structure of the code, and [T09](T09.md) from an audit of the Law of Demeter. [T10](T10.md) came the same day from a review of how recipes are stored. T stands for tool. **Only T10 blocks another ticket**: [R01B1](R01B1.md) waits for it, as Dylan decided. A T ticket changes the tree that R01B1 pins, so merge it before the pin or after [R01D](R01D.md). The ingredient parsing library has its own ticket, [B13](B13.md).

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [T04 — Measure imports on 1,155 real pages](T04.md) | None | Merged · #398 · `fb3b37b` |
| [T05 — Measure ingredient reading on 75,000 labelled lines](T05.md) | None | Merged · #408 · `29825bc` |
| [T06 — Check cup weights against USDA figures](T06.md) | B12 | Merged · #399 · `ed41347` |
| [T01 — Generate the client's API types from the server](T01.md) | None | Merged · #413 · `f1a72bc` |
| [T02 — Let a tool search for wrong amounts](T02.md) | None | Merged · #400 · `f8d4c63` |
| [T03 — Try TanStack Query on the shopping list](T03.md) | U14 | Deferred |
| [T07 — No import cycles in the server](T07.md) | U21 | Merged · #469 · `a0ba004` |
| [T08 — Rules of a recipe apart from requests and drawings](T08.md) | None | Merged · #466 · `59a43a6` |
| [T09 — Modules ask the owner](T09.md) | None | Merged · #470 · `ec4c74f` |
| [T10 — One way to read the foods of a recipe](T10.md) | None | Merged · #472 · `ed98b01` |

## After the release checks

Dylan added these on 2026-12-26 from a review of how recipes are stored ([ADR 0002](../../adr/0002-recipe-json-is-the-source-of-truth.md)), and put all four after [R01D](R01D.md). They hold up neither the release checks nor the switch. The household switches to the candidate that R01D tested. If one of these is to ship with it, rerun the affected R01 checks first. The order is B16, U23, U24, U25. Dylan added [U26](U26.md), [B18](B18.md) and [U27](U27.md) on 2026-12-27. They need none of the other four. [T10](T10.md) comes from the same review and lands before the checks.

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [B16 — A fast library at 2,500 recipes](B16.md) | R01D | Merged · #503 · `8a937f9` |
| [U23 — Find recipes by food](U23.md) | B16 | Merged · #520 · `4d232e4` |
| [U24 — Search the words of a recipe](U24.md) | U23 | Merged · #522 · `e60b849` |
| [U25 — Tags on recipes](U25.md) | U24 | Merged · #523 · `afbb72a` |
| [U26 — Let ChatGPT or Claude read a recipe](U26.md) | R01D | Merged · #508 · `a9e3e91` |
| [B18 — Cups against grams](B18.md) | R01D | Merged · #521 · `54c89f3` |
| [U27 — The shopping list in the words of the recipe](U27.md) | R01D | Merged · #516 · `6211a48` |

## From using the app

Dylan wrote these notes on 2026-12-29 and 2027-01-02 while using the app at home. The [friction log](../../../.scratch/household-use/issues/01-record-real-use-friction.md#answer) says which note went where. It also has the design sessions and larger features, which wait for Dylan and are not in this table.

The order below is a suggestion: what stands in the way of a cook comes first. Only B20, B22, E11, U41, U43 and H14 need another one of these. [Avoid conflicts](parallel-plan.md#avoid-conflicts) names those that edit the same files.

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [U39 — Steps that follow each tap](U39.md) | None | Merged · #536 · `ca0a502` |
| [E12 — The diagram check reads a line as the recipe does](E12.md) | None | Planned |
| [U48 — The menu goes back to the bottom when iOS loses it](U48.md) | None | Planned |
| [E10 — Counted food never blocks a diagram](E10.md) | None | Planned |
| [U42 — Times start a timer only while cooking](U42.md) | None | Planned |
| [U43 — Ask before a cook starts](U43.md) | U42 | Planned |
| [B21 — Food search finds parts of a name](B21.md) | None | Planned |
| [U41 — The diagram check says what is wrong](U41.md) | E12 | Planned |
| [U44 — What is missing, in one line](U44.md) | None | Planned |
| [U38 — Back to the recipe from a cook](U38.md) | None | Planned |
| [U28 — The edges of an iPhone](U28.md) | None | Merged · #537 · `9aea841` |
| [U32 — Recipe tools close with the tab](U32.md) | None | Planned |
| [U30 — Undo of a dinner without a jump](U30.md) | None | Merged · #538 · `9ac8dbf` |
| [U40 — Why a food is “Not sure”](U40.md) | None | Planned |
| [U33 — Batch size in one tap](U33.md) | None | Planned |
| [U35 — The box on Recipes says what it did](U35.md) | None | Planned |
| [U36 — Two readings that can be told apart](U36.md) | None | Planned |
| [B19 — Notes after a dash or a star](B19.md) | None | Planned |
| [B20 — Notes in brackets](B20.md) | B19 | Planned |
| [B22 — Measures written in other ways](B22.md) | B20 | Planned |
| [B23 — Known foods behind describing words](B23.md) | None | Planned |
| [U45 — A found food on Stock looks like a button](U45.md) | None | Planned |
| [U47 — The cursor stands after what was typed](U47.md) | None | Planned |
| [U46 — Plain words when tracking stays the same](U46.md) | None | Planned |
| [E11 — Counted food shared between steps](E11.md) | E10 | Planned |
| [U29 — Messages that go away by themselves](U29.md) | None | Planned |
| [U31 — Light or dark in Settings](U31.md) | None | Planned |
| [U34 — Show the password](U34.md) | None | Planned |
| [U37 — Units in plain words](U37.md) | None | Planned |
| [H15 — Logs with levels](H15.md) | None | Planned |
| [H14 — See what went wrong on a phone](H14.md) | H15 | Planned |

## Deferred within this backlog

Keep these last. R01D is the internal checkpoint. P27A and P27B share the rendering trigger. P31A and P31B share the retention trigger. Evaluate each trigger independently using fixtures or later experience. Skip an unmet trigger without blocking the next item. Rerun affected R01 checks for any follow-up included before household use.

- P27 when static imports regularly need rendering.
- P30 when a subscription CLI can enforce authentication, isolation and cost controls.
- P31 when retention beyond indefinite storage and explicit deletion is needed.
- P24 once recurring verified failures justify dedicated Codex tooling.
- H13 when Dylan wants nights on for good. It is listed under [Household use](#household-use).
- T03 when several screens need one saved reply and share no provider. It is listed under [Developer tools](#developer-tools). The [trial](T03.md#result) gained nothing.

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [P27A — Prove renderer isolation and limits](P27A.md) | R01D | Deferred |
| [P27B — Review rendered public captures](P27B.md) | P27A | Deferred |
| [P30 — Invoke an approved subscription CLI](P30.md) | R01D | Deferred |
| [P31A — Preview evidence retention by category](P31A.md) | R01D | Deferred |
| [P31B — Apply a retention policy safely](P31B.md) | P31A | Deferred |
| [P24 — Improve deterministic coverage with Codex](P24.md) | R01D | Deferred |
