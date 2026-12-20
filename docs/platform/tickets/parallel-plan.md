# Two parallel implementation queues

**Next up · [P22A1a #195](https://github.com/dylanmccoy/stockpot/pull/195).** Finish the three open PRs in order. Then start [F01](F01.md) and [F02](F02.md) together. All five [foundation tickets](README.md#foundation) must merge before feature work begins.

| Stage | Queue A | Queue B | Exit condition |
| --- | --- | --- | --- |
| 1 · Current PRs | #195 → #197 → #194 | Resolve draft conflicts against each preceding merge | Three tickets landed · 31 of 90 |
| 2 · Foundation | F01 → F03 → F04 | F02 → F05 | Both lines landed · 36 of 90 |
| 3 · Features | E02A2 through P13B2 | P23A1 through P23B4 | All release prerequisites landed · 79 of 90 |
| 4 · Release | R01B1 → R01B2 → R01C1 → R01C2 → R01D | One candidate, one report | Independent verdict · 84 of 90 if all pass |
| 5 · Conditional | Rendering and retention | Subscription CLI and deterministic coverage | Evaluate six tickets against four triggers |

**Workload across stages 2 and 3** · A has 26 tickets with 626 checks. B has 22 tickets with 631 checks. These are unchecked ticket criteria at the snapshot. They exclude later shared checks and give a rough indication of effort.

## Check the starting point

The 2026-12-20 snapshot at `640456c` includes 28 merged tickets, most recently [E04A1](E04A1.md) in [#196](https://github.com/dylanmccoy/stockpot/pull/196). Fetch the latest `origin/main` before creating each ticket worktree.

| Merge order | Ticket | PR at snapshot | [Transition only](README.md#schema-versions) |
| --- | --- | --- | --- |
| 1 | [P22A1a](P22A1a.md) | [#195](https://github.com/dylanmccoy/stockpot/pull/195) open | 15 |
| 2 | [E03A1](E03A1.md) | [#197](https://github.com/dylanmccoy/stockpot/pull/197) draft, conflicts | 16 |
| 3 | [E02A1](E02A1.md) | [#194](https://github.com/dylanmccoy/stockpot/pull/194) draft, conflicts | 17 |

All three branches currently declare schema 15. The [transition order](README.md#schema-versions) applies only to these PRs.

1. Finish #195 at 15. Check failed and cancelled job states against P22A1a-A7 through A15 before merge.
2. Integrate that merge into #197, resolve conflicts and move proposal storage to 16. Recheck E03A1-A3 through A13 for allocation evidence.
3. Integrate both merges into #194, resolve conflicts and move reader settings to 17. Recheck scaled quantities and personal view settings.

For each PR, confirm fresh creation, restart and staged restore with all preceding features present. Keep tests isolated per worktree. Fetch `origin/main` and verify actual merges. A closed, unmerged PR leaves its ticket outstanding.

## Foundation queues

| Queue | Order | Files to keep separate |
| --- | --- | --- |
| A | [F01](F01.md) target schema and examples → [F03](F03.md) fresh modular schema → [F04](F04.md) roadmap and evidence checks | Data model, database, backup, tracker tooling |
| B | [F02](F02.md) isolated fixtures → [F05](F05.md) retryable writes and registration | Test helpers, measurement routes and panels |

Advance each line as its own prerequisites merge. Use separate worktrees and API/web ports 8019/5179 for A and 8029/5189 for B, or two free pairs.

- **A** maps shipped and proposed storage separately. F03 creates only shipped definitions directly and retires the upgrade chain. F04 checks evidence and task readiness.
- **B** builds fixtures through public operations on fresh paths. F05 reuses those helpers for measurement writes, retries and registration. Keep fixture data independent of historical SQL files.
- **Shared guides** belong to the ticket changing the relevant section. F02 covers fixtures, F03 covers storage, F04 covers evidence and F05 covers authenticated writes. Reconcile roadmap, graph, decisions and any shared guide edits at merge.

After **F04 and F05** merge, verify the combined build against [S18–S20](../acceptance.md#shared-criteria). Create a fresh database, restart with records intact and stage a compatible backup on a second path. Use new paths for incompatible development changes. No further schema number reservations apply.

Start **A with E02A2** and **B with P23A1**. Check the [roadmap](README.md) before assigning each ticket.

## Feature queues

The 43 tickets before the release checks split **23 / 20**. Only **E07B → E08A1a** crosses queues.
A has no ticket dependency on B. B can pull three evaluation tickets forward if cooking runs late.

| Queue | Tickets | Unchecked boxes at the snapshot | First ticket |
| --- | ---: | ---: | --- |
| A · Recipe and meal workflows, catalog | 23 | 587 | [E02A2](E02A2.md) |
| B · Evaluation, worker, conversion, scheduling | 20 | 604 | [P23A1](P23A1.md) |

Advance each queue as soon as its next ticket is ready. Arrows show preferred order. The [roadmap](README.md) defines prerequisites.

### A · Reading, meals, cooking and catalog

| Position | Work | Preferred order |
| --- | --- | --- |
| 1–2 | Trace and kitchen controls | [E02A2](E02A2.md) → [E02A3](E02A3.md) |
| 3–7 | Promote and scale components, resolve meals | [E04A2](E04A2.md) → [E04B](E04B.md) → [E04C](E04C.md) → [E05A](E05A.md) → [E05B](E05B.md) |
| 8–11 | Pin a cook, run timers and record meals | [E07A](E07A.md) → [E07B](E07B.md) → [E09A](E09A.md) → [E09B](E09B.md) |
| 12–17 | Shopping, print, diagrams and meal views | [E05C](E05C.md) → [E02A4](E02A4.md) → [E02B1](E02B1.md) → [E02B2](E02B2.md) → [E06A](E06A.md) → [E06B](E06B.md) |
| 18–23 | Inventory food references, merge, undo and split | [P13A1a](P13A1a.md) → [P13A1b](P13A1b.md) → [P13A2a](P13A2a.md) → [P13A2b](P13A2b.md) → [P13B1](P13B1.md) → [P13B2](P13B2.md) |

### B · Evaluation, worker, conversion and scheduling

| Position | Work | Preferred order |
| --- | --- | --- |
| 1–4 | Offline runs, worker and food review | [P23A1](P23A1.md) → [P22A1b](P22A1b.md) → [P22A2](P22A2.md) → [P22B](P22B.md) |
| 5–6 | Import and queued replay | [P07B](P07B.md) → [P23A2](P23A2.md) |
| 7–11 | Conversion, image review and worker recovery | [E03A2](E03A2.md) → [E03A3](E03A3.md) → [E03B1](E03B1.md) → [E03B2](E03B2.md) → [R01A](R01A.md) |
| 12–13 | Export and import evaluation bundles | [P23B1a](P23B1a.md) → [P23B1b](P23B1b.md) |
| 14–17 | Solve, display and revise schedules | [E08A1a](E08A1a.md) → [E08A1b](E08A1b.md) → [E08A2](E08A2.md) → [E08B](E08B.md) |
| 18–20 | Challenges, training exports and qualification | [P23B2](P23B2.md) → [P23B3](P23B3.md) → [P23B4](P23B4.md) |

## Avoid conflicts when progress differs

Across the two queues, no tickets within two positions of each other list the same source file under **Files** at the snapshot. Shared integration files and different delivery speeds can still cause conflicts.

- **Components.** A owns `components.py`, `ComponentLinks.tsx` and `cook_plan.py`. Finish E04A2's interchange edits early so B can build on them in E03A2.
- **Worker and food.** B owns `worker.py`, `owned_jobs.py`, prompt exchange and conversion throughout. Land P22A2/B early to clear `catalog.py` and `measurement_evidence.py` for A's E09 and P13 work.
- **Cook sessions.** At A9, pass the merged E07B SHA, pinned session fields, timer semantics and fixtures to B. B14 needs E07B. Prefer starting E08 after E09B to keep `cook_sessions.py` and `CookSession.tsx` with one editor at a time. E09B is a scheduling preference. If E07B is in and E09 is active, the pure E08A1a solver can use the frozen snapshot.
- **If B catches A**, pull P23B2, P23B3 and P23B4 ahead of E08 as needed. All three are ready by B13. If E07B is still open after those three, B can take an unassigned E02A4 once E02A2 has landed and A is clear of the reader files.
- **If A runs ahead**, keep E06A → E06B in reserve while starting P13 after E05C and E09B. Use those views if P13B2 would collide with B's session edits.
- **Integration.** Compare the files each ticket will edit at each [Ready check](../implementation.md#criteria-and-ready-check). Keep route, panel, API and CSS registration edits small. Name the owning schema module for each storage change. Independent modules can merge in either order. Coordinate changes to the same table or constraint. After integrating, build a fresh combined fixture and verify populated restart and staged restore.
- **Tracking.** One linked nested session, worktree and PR per ticket when assigned. Keep reviews and fixes there. Reconcile the ticket header, [roadmap](README.md), ready list and [graph](dependency-graph.html) together on merge. Preserve both branches’ entries in the decisions register.

## Finish together

Check all [R01B1 prerequisites](R01B1.md) on the same candidate. Run the five release tickets serially against that candidate and maintain one release report.

[R01B1](R01B1.md) → [R01B2](R01B2.md) → [R01C1](R01C1.md) → [R01C2](R01C2.md) → [R01D](R01D.md)

R01B1 verifies a fresh installation, populated restart and safe rejection of an incompatible file. Keep rollback on the prior build’s own compatible copy. R01B2 proves staged recovery and isolation. R01C1 and R01C2 verify the two sets of journeys with the same candidate. R01D needs a fresh independent Sol High session. Refresh affected evidence if candidate code changes. No deployment.

Keep the six [conditional tickets](README.md#deferred-within-this-backlog) after R01D. Skip unmet triggers independently.
Keep [P27A](P27A.md) → [P27B](P27B.md) and [P31A](P31A.md) → [P31B](P31B.md) on A because both touch imports. B can take [P30](P30.md) and [P24](P24.md) independently. Rerun affected release checks.
