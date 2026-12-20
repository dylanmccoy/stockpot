# Implementation roadmap

[Planning index](../README.md) · [Dependency graph](dependency-graph.html) · [Implementation](../implementation.md) · [Testing](../testing.md)

At `origin/main` `7069545`, **25 of 75 tickets merged**. Of 45 planned tickets, **7 are ready** and 38 await prerequisites. Five more are deferred. Assign one row per session. Recheck the branch before starting.

Merged records a landed PR. Check the linked handoffs for unfinished acceptance, including [P20 C42](R01A.md#handoff). Ready means all direct prerequisites merged. Deferred rows require their individual triggers. On merge update the ticket header, this row, the ready list and the [graph data](dependency-graph.html) together.

During future implementation coordination, create one clickable nested Codex session per top-level ticket under the coordinating session. Fork when available, title it with ID and short name, link it and track status there. Keep review and follow-ups in that same session. These files define work only.

## Available at the merge snapshot

- [P07A — Review a three-way source refresh](P07A.md)
- [P22A1 — Run queued jobs without an import](P22A1.md)
- [P23A1 — Compare frozen offline runs](P23A1.md)
- [E02A1 — Read a scaled engineering table](E02A1.md)
- [E03A1 — Review an engineering proposal](E03A1.md)
- [E04A — Link reusable recipe components](E04A.md)
- [R01A — Rehearse supervised worker recovery](R01A.md)

## Reading the splits

Each open row links back to the merged work it builds on. Its **Handoff** names the limitation and the check or decision that carries forward. These references explain context without adding scheduling dependencies.

Open rows include a bounded outcome, source and file pointers, implementation decisions, fixture checks and focused commands. Read the [ticket conventions](../implementation.md#ticket-conventions) before coding. Test commands describe work to add or run. A planned check is not a passing result.

Original IDs remain acceptance indexes. [P22A1](P22A1.md) owns the worker extension for food ranking, evaluation and conversion. A further digit splits an existing lettered slice. Each row is a separate PR with its own tests. Work in dependency order. Siblings may run independently when they do not share edits. Recheck migrations and worker registration after merging concurrent work.

[E02](E02.md) · [E03](E03.md) · [E04](E04.md) · [E05](E05.md) · [E06](E06.md) · [E07](E07.md) · [E08](E08.md) · [E09](E09.md) · [P07](P07.md) · [P13](P13.md) · [P22](P22.md) · [P23](P23.md) · [P31](P31.md) · [R01](R01.md)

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
| [P07A — Review a three-way source refresh](P07A.md) | P04, P06 | Ready |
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
| [P07B — Regenerate one import stage](P07B.md) | P07A, P21B | Planned |
| [P22A1 — Run queued jobs without an import](P22A1.md) | P21B | Ready |
| [P22A2 — Review ranked food candidates](P22A2.md) | P22A1, P14 | Planned |
| [P22B — Review measurement spans and unknowns](P22B.md) | P22A2, P16 | Planned |
| [P23A1 — Compare frozen offline runs](P23A1.md) | P21B, P05 | Ready |
| [P23A2 — Replay sequential queued evaluations](P23A2.md) | P23A1, P22A1 | Planned |
| [P28 — Review portable manual prompt exchanges](P28.md) | P09 | Merged · #169 · `95f460e` |
| [P23B1 — Round-trip a redacted bundle](P23B1.md) | P23A2, P28 | Planned |
| [P23B2 — Curate and replay challenge sets](P23B2.md) | P23B1 | Planned |
| [P23B3 — Export reviewed training examples](P23B3.md) | P23B1 | Planned |
| [P23B4 — Report advisory model qualification](P23B4.md) | P23A2 | Planned |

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
| [E02A1 — Read a scaled engineering table](E02A1.md) | E01, P29 | Ready |
| [E02A2 — Trace ingredients and switch layouts](E02A2.md) | E02A1 | Planned |
| [E02A3 — Use kitchen display controls](E02A3.md) | E02A2 | Planned |
| [E02A4 — Print both recipe formats](E02A4.md) | E02A2 | Planned |
| [E02B1 — Edit diagram connections](E02B1.md) | E02A2 | Planned |
| [E02B2 — Save manual diagram layout](E02B2.md) | E02B1 | Planned |
| [E03A1 — Review an engineering proposal](E03A1.md) | E01, P08 | Ready |
| [E03A2 — Exchange engineering prompts manually](E03A2.md) | E03A1, P28 | Planned |
| [E03A3 — Request a local graph conversion](E03A3.md) | E03A1, P22A1 | Planned |
| [E03B1 — Review images with manual transcription](E03B1.md) | E03A1, P05 | Planned |
| [E03B2 — Review local image recognition](E03B2.md) | E03B1, E03A3 | Planned |
| [E04A — Link reusable recipe components](E04A.md) | E01, P19 | Ready |
| [E04B — Scale linked batches by yield](E04B.md) | E04A | Planned |
| [E04C — Allocate prepared stock before expansion](E04C.md) | E04B | Planned |
| [E05A — Save named and temporary meals](E05A.md) | E04A, P18 | Planned |
| [E05B — Resolve meal quantities and choices](E05B.md) | E05A, E04C | Planned |
| [E05C — Shop from a resolved meal](E05C.md) | E05B | Planned |
| [E06A — Read grouped dishes and meal availability](E06A.md) | E02A2, E05B | Planned |
| [E06B — Use kitchen and print views for meals](E06B.md) | E06A, E02A3, E02A4, E05C | Planned |
| [E07A — Start and resume a pinned cook](E07A.md) | E05B, E02A2 | Planned |
| [E07B — Manage timers and pause cooking](E07B.md) | E07A, E02A3 | Planned |
| [E08A1 — Compute a one-cook schedule](E08A1.md) | E07B | Planned |
| [E08A2 — Explain equipment and timing conflicts](E08A2.md) | E08A1 | Planned |
| [E08B — Reschedule delays and switch guidance modes](E08B.md) | E08A2 | Planned |
| [E09A — Record a whole meal once](E09A.md) | E07B, P19 | Planned |
| [E09B — Record partial batches and leftovers](E09B.md) | E09A | Planned |

## Integrated catalog and readiness check

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [P13A1 — Preview a food merge](P13A1.md) | P26, E09B, E05C | Planned |
| [P13A2 — Apply a food merge atomically](P13A2.md) | P13A1 | Planned |
| [P13B1 — Undo a separable merge](P13B1.md) | P13A2 | Planned |
| [P13B2 — Reconcile a manual food split](P13B2.md) | P13B1 | Planned |
| [R01A — Rehearse supervised worker recovery](R01A.md) | P20, P21B | Ready |
| [R01B — Verify installation, recovery and isolation](R01B.md) | R01A, P07B, P13B2, P22B, P23B2, P23B3, E02B2, E03A2, E03B2, E06B, E08B, P23B4 | Planned |
| [R01C — Exercise integrated household journeys](R01C.md) | R01B | Planned |
| [R01D — Independently verify the release candidate](R01D.md) | R01C | Planned |

## Deferred within this backlog

Keep these last. R01D is the internal checkpoint. P31A and P31B share one trigger. Evaluate each trigger independently using fixtures or later experience. Skip an unmet trigger without blocking the next item. Rerun affected R01 checks for any follow-up included before household use.

- P27 when static imports regularly need rendering.
- P30 when a subscription CLI can enforce authentication, isolation and cost controls.
- P31 when retention beyond indefinite storage and explicit deletion is needed.
- P24 once recurring verified failures justify dedicated Codex tooling.

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [P27 — Support rendered public pages](P27.md) | R01D | Deferred |
| [P30 — Invoke an approved subscription CLI](P30.md) | R01D | Deferred |
| [P31A — Preview evidence retention by category](P31A.md) | R01D | Deferred |
| [P31B — Apply a retention policy safely](P31B.md) | P31A | Deferred |
| [P24 — Improve deterministic coverage with Codex](P24.md) | R01D | Deferred |
