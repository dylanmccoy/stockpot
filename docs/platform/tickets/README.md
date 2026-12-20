# Implementation roadmap

[Planning index](../README.md) · 24 of 47 schedulable tickets are done, 19 planned and four deferred. [Interactive dependency graph](dependency-graph.html). Direct prerequisites determine scheduling. The order below is a valid implementation order. IDs remain stable when work moves.

**First internal demonstration** — P01 → P02 → P03 → P04. Paste works at P02. The URL path works at P04 without the catalog, AI or engineering conversion. Source capture starts at P02 and replay at P09.

**Parallel work after the prerequisites** — History and interchange branch from P01. Storage and the queue adapter branch from P02. P09 can progress alongside URL acquisition. P12 and P11 can run together, followed by P14 and P16. E01 can start once plan choices and revision history exist. Check shared editing surfaces before scheduling concurrent work.

During future implementation coordination, create one clickable nested Codex session per top-level ticket under the coordinating session. Fork when available, title it with ID and short name, link it and track status there. Keep review and follow-ups in that same session. These files define work only.

**Vertical slices** — Six larger tickets are split into independently mergeable `A`/`B` slices (`P13`, `P21`, `P23`, `E02`, `E03`, `E08`). Each parent file remains as an index linking both slices; a parent ticket counts complete once both slices merge. `R01` runs as three fresh-context passes under one final acceptance gate.

## First usable importer

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [P01 — Save the first revision on a fresh database](P01.md) | None | Done |
| [P02 — Capture and review pasted HTML or text](P02.md) | P01 | Done |
| [P03 — Extract real recipe cards and groups](P03.md) | P02 | Done |
| [P04 — Import a public URL safely](P04.md) | P03 | Done |

## Durability, history and interchange

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [P05 — Back up and restore evidence](P05.md) | P02 | Done |
| [P06 — Compare revisions and create variants](P06.md) | P01 | Done |
| [P07 — Review a refreshed or regenerated recipe](P07.md) | P04, P06 | Planned |
| [P08 — Export and edit versioned YAML and JSON](P08.md) | P01 | Done |

## Evaluation baseline and food interpretation

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [P09 — Replay verified extraction examples](P09.md) | P03 | Done |
| [P10 — Interpret ingredient requirements](P10.md) | P08, P09 | Done |
| [P11 — Convert and display conventional units](P11.md) | P10 | Done |
| [P12 — Resolve foods through a household catalog](P12.md) | P10 | Done |
| [P14 — Use package, yield and conversion evidence](P14.md) | P11, P12 | Done |

## Stock, shopping and recording

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [P15 — Resolve choices and scaling for one cook](P15.md) | P14 | Done |
| [P16 — Track food and recalibrate balances](P16.md) | P12, P11 | Done |
| [P17 — Check stock and shop for the shortfall](P17.md) | P15, P16 | Done |
| [P18 — Receive groceries and learn purchase sizes](P18.md) | P17 | Done |
| [P19 — Record a cook and review its effects](P19.md) | P17, P06 | Done |

## Queued assistance and evaluation

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [P20 — Resume queued local inference](P20.md) | P02 | Done |
| [P21A — Run bounded verification policies](P21A.md) | P20, P09 | Done |
| [P21B — Expand context, retries and supplemental notes](P21B.md) | P21A | Planned |
| [P22 — Resolve ambiguous food and measurement cases](P22.md) | P21A, P21B, P14 | Planned |
| [P23A — Compare workflows and replay queued runs](P23A.md) | P21A, P21B, P05 | Planned |
| [P23B — Export redacted bundles and challenge sets](P23B.md) | P23A | Planned |

## Personalization and additional interfaces

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [P25 — Replay observations and rebuild preferences](P25.md) | P18, P19 | Done |
| [P26 — Apply household defaults and weight-first display](P26.md) | P25, P14 | Done |
| [P28 — Review portable manual prompt exchanges](P28.md) | P09 | Done |
| [P29 — Make contextual interactions accessible](P29.md) | P17, P06 | Done |

## Engineering recipes and coordinated meals

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [E01 — Author engineering actions and allocations](E01.md) | P15, P06 | Done |
| [E02A — Read diagrams, kitchen mode and print](E02A.md) | E01, P29 | Planned |
| [E02B — Drag-edit diagrams and refine layout](E02B.md) | E02A | Planned |
| [E03A — Author and convert recipes locally](E03A.md) | E01, P28, P21A, P21B, P08 | Planned |
| [E03B — Review image and scanned recipe sources](E03B.md) | E03A | Planned |
| [E04 — Reuse components and prepared stock](E04.md) | E01, P19 | Planned |
| [E05 — Compose and shop for meals](E05.md) | E04, P18 | Planned |
| [E06 — Present grouped dishes and meals](E06.md) | E02A, E05 | Planned |
| [E07 — Resume self-paced cooking](E07.md) | E05, E02A | Planned |
| [E08A — Compute cooking schedules and conflicts](E08A.md) | E07 | Planned |
| [E08B — Reschedule delays and switch guidance modes](E08B.md) | E08A | Planned |
| [E09 — Complete meals and retain leftovers atomically](E09.md) | E07, P19 | Planned |

## Integrated catalog and readiness check

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [P13A — Preview and merge duplicate foods](P13A.md) | P26, E09 | Planned |
| [P13B — Undo merges and split foods safely](P13B.md) | P13A | Planned |
| [R01 — Verify the complete household release](R01.md) | P07, P13A, P13B, P22, P23A, P23B, E02B, E03A, E03B, E06, E08A, E08B | Planned |

## Deferred within this backlog

Keep these last. R01 is an internal checkpoint. Evaluate each trigger independently using fixtures or later experience. Skip an unmet trigger without blocking the next item. Rerun affected R01 checks for any follow-up included before household use.

- P27 when static imports regularly need rendering.
- P30 when a subscription CLI can enforce authentication, isolation and cost controls.
- P31 when retention beyond indefinite storage and explicit deletion is needed.
- P24 once recurring verified failures justify dedicated Codex tooling.

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [P27 — Support rendered public pages](P27.md) | R01 | Deferred |
| [P30 — Invoke an approved subscription CLI](P30.md) | R01 | Deferred |
| [P31 — Configure retention by evidence category](P31.md) | R01 | Deferred |
| [P24 — Improve deterministic coverage with Codex](P24.md) | R01 | Deferred |
