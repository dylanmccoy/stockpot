# Engineering recipes and coordinated meals

[Plan](README.md) · [Prior stories and acceptance scenarios](../../.scratch/engineering-recipes-and-meals/spec.md) · [Active tickets](tickets/README.md)

The previous 51 stories, presentation details and eight acceptance scenarios remain requirements with the changes below. Preserve the approved interaction examples on branch `codex/engineering-meals-prototype` at `47b44ba` as references. Never ship fixed dishes, comparison controls or hardcoded schedules. Full meals belong in the complete release. An early usable URL importer is an internal milestone.

## Superseded assumptions

| Previous decision | Governing decision |
| --- | --- |
| Upgrade a populated pre-feature database and keep legacy callers | Start from a fresh baseline. Keep title-only and traditional authoring. Verify a populated restart and a staged restore on the same schema under [F03-D1](followups.md#decisions) |
| Website import waits for structured engineering drafts | P02–P04 save a readable core independently. Conversion never holds up a save and changes a recipe only when someone accepts it. After an import the app asks for one by itself ([B05](tickets/B05.md)) |
| Flat lists discard group labels | Preserve independent groups and stable IDs. Approved engineering structure is optional on the same revision |
| Normalize food names as the aggregation key | Match through food identities and compatible measurement evidence. Preserve uncertainty, opaque tokens and nonnegative stock rules |
| No AI, or direct hosted conversion | Optional queued local work, manual authoring and portable exchange through R01. Subscription CLI support moves to P30 when provider guarantees can be enforced. No metered fallback |
| Optional selection unspecified | Initially selected, later influenced by learned preferences. Temporary choices never rewrite the source |
| Mandatory full connectivity or complete offline replication | Persist server sessions and deadlines. Keep already loaded content readable during brief outages where easy |

## Active behavior

**Authoring.** A traditional step can have zero or several actions. Each action has stable identity, compact label, complete prose reference, prerequisites, inputs, named results, optional equipment and temperature, active and passive intervals. Distinguish zero duration from unknown. Support conditional cues and optional steps without arbitrary branching programs. Use selectors, inline references and accessible drag alternatives over the same validated operations. Reject cycles including recursive linked recipes and broken references on completed graphs. Display affected paths before changes. Keep unrelated edits. Validate amount, fraction and explicit remainder allocations against one total. Several steps can take a food that the recipe gives no amount of, such as “salt”, without a share. In doubt about its line, ask for one. Reservations reuse internal outputs. Keep fixed, proportional and custom scaling decisions explicit.

**Presentation.** Switch between traditional and engineering formats independently of assistance mode. Respect personal default and recipe override. Keep scale, selections, progress and deadlines. The horizontal diagram has a pinned ingredient column, stage columns, merges, subtle wait shading and explicit rests. Reserved references such as [A] work in both directions. Trace every downstream use. Offer group collapse, manual width and branch placement, a vertical phone layout and table override. Provide fullscreen, density, text size, dark and monochrome choices. Request wake lock during active cooking where supported and release on exit. Include both formats, repeated headers, references and dish identity in print/PDF.

**Composition.** Named plans link current recipes. Show missing or changed links before starting. Preserve plan choices separately from recipe edits. Allow one-off combinations, dish replacement, omission, reordering and per-dish overrides. Apply a meal multiplier proportionally. Resolve repeated uses as one shared batch or separate batches. Allocate compatible prepared stock across the whole meal first, then expand only the selected remainder by yield or purchase it. Unknown yields need review. Never credit or consume the same output twice. Allow explicitly retained output to reference an existing or new catalog food. A temporary intermediate need not create a food.

**Cooking.** Reading requires no session. Snapshot a resolved plan on start. Self-paced mode supports optional checks and user timers. Guided mode schedules prerequisites, active and passive intervals, preheating, resting, assembly and serving across dishes. Assume one cook. Show oven conflicts and exclusive tool contention. Compute earliest finish or work backward from the requested serving instant. Show date across midnight, unknown durations and late targets explicitly. Recalculate unfinished work on delay without resetting active timers. Pause guidance independently from timers. Resume on another signed-in device. Record individual or complete meals with optional stock deductions. Link partial records to remaining work. Abandonment alone changes no stock.

## Ticket crosswalk

The numbers below refer to the original [issue files](../../.scratch/engineering-recipes-and-meals/issues). Their checklists provide additional test detail under the superseding decisions above. The ownership column names topic indexes. Use the [executable slices](tickets/README.md) for scheduling and their individual issue links for scope.

| Original IDs | Active ownership | Verification focus |
| --- | --- | --- |
| 01 | P01, P06 | Stable occurrence IDs across saves |
| 02–06, 14 | E01 | Action editing, outputs, allocations, scaling, inline links |
| 07–13, 15 | E02 | Diagram, tracing, layout, kitchen mode, print, visual authoring |
| 16–19, 21 | P28, E03, P30 | Reviewed engineering proposals, manual exchange and image intake. Direct subscription invocation follows R01 |
| 20 | P02–P04, P07, P21, P27 | Website capture, review, refresh and independent verification |
| 22, 30 | E04 | Reusable recipes and prepared stock |
| 23, 25–26, 29 | E06 | Component and meal layouts and availability overlays |
| 24, 27–28 | P15, P17, E05 | Named meals, combined needs and optional choices |
| 31 | E07 | Persistent self-paced cooking |
| 32–34 | E08 | Guided, adaptive and meal scheduling |
| 35–37 | P19, E09 | Completion, partial outputs and concurrency |
| 38 | R01 | Complete release acceptance |

## Acceptance ownership

Use the [eight original examples](../../.scratch/engineering-recipes-and-meals/spec.md#acceptance-scenarios) as integrated tests. E01/E02 cover pancakes and carbonara, E04/E06 lasagna, E05 steak dinner, E08 timing, E07/E09 partial cooking, P04/E03 conversion and P29/E02/E06 accessibility. R01 repeats all eight on the new baseline. Add a plain recipe with missing timing, an exact revision restored after a cook, and a cancelled conversion that returns late.
