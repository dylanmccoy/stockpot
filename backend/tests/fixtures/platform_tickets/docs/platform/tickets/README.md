# Implementation roadmap

[Dependency graph](dependency-graph.html) · [Decisions](../followups.md)

At `origin/main` `3333333`, **3 of 9 tickets merged**. F04 is in progress, three tickets are planned and two are deferred. **[F05](F05.md) is ready.**

Merged records a landed PR. This prose is written by a person.

## Foundation

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [F03 — Create one schema](F03.md) | P21A | Merged · #3 · `3333333` |
| [F04 — Automate checks](F04.md) | F03 | In progress · [#4](https://github.com/example/tracker/pull/4) |
| [F05 — Standardize writes](F05.md) | F03 | Planned |

## Schema versions

| Version | Ticket | State |
| --- | --- | --- |
| 15 | [P21A](P21A.md) | Consolidated by F03 |

## Features

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [P01 — Save a revision](P01.md) | None | Merged · #1 · `1111111` |
| [P21A — Run bounded policies](P21A.md) | P01 | Merged · `2222222` |
| [E02A2 — Trace ingredients](E02A2.md) | P21A, F04, F05 | Planned |
| [R01D — Verify the candidate](R01D.md) | E02A2 | Planned |

## Deferred within this backlog

- P27 when static imports regularly need rendering.
- P30 when a subscription CLI can enforce cost controls.

| Ticket | Direct prerequisites | Status |
| --- | --- | --- |
| [P27A — Prove renderer isolation](P27A.md) | R01D | Deferred |
| [P30 — Invoke an approved CLI](P30.md) | R01D | Deferred |
