# Engineering recipes and coordinated meals

Planning history. The [platform plan](../../docs/platform/README.md) now owns delivery.
Retain the 51 stories and eight acceptance scenarios subject to the
[reconciliation](../../docs/platform/engineering.md). The adjacent issue files are
historical inputs, including any earlier ready status. Use the new ticket index.

## Problem Statement

When cooking, I have to keep matching ingredients to instructions, remember what I set aside, and work out which tasks can overlap. With several dishes I also have to add up shared ingredients, account for what I already have, and work backwards from dinner time. Four separate recipes can each turn out well and still arrive at the table half an hour apart.

Sometimes I want help keeping track. Often I just want the entire recipe or meal in front of me, readable across the kitchen, with no buttons I have to press while cooking.

## Solution

Give every recipe an optional Cooking for Engineers–style view alongside its traditional instructions. Read from ingredients on the left to finished food on the right. Merged cells show what comes together. A short linked reference shows where a reserved portion goes. Both views use the same quantities and instructions.

**Full meals ship in the initial release.** Assemble a one-off dinner or save a named combination of recipes. Adjust each dish, shop for the combined shortfall, and read the whole meal in one table or by dish. Choose a finish time to see how to coordinate the work. A meal can be as simple as opening a saved dinner and reading it.

Reference is the default. Self-paced cooking adds optional tracking and timers. Guided cooking adds a coordinated schedule that adapts to progress. All three work with either recipe format.

## User Stories

### Reading and cooking from the page

1. As a cook, I want to switch instantly between traditional and engineering views so that I can read the method first and cook from the table.
2. As a cook, I want a personal default format and per-recipe overrides so that familiar recipes open the way I like.
3. As a cook, I want the whole recipe or meal visible without mandatory confirmations so that I can cook with both hands occupied.
4. As a cook, I want ingredients and amounts pinned beside horizontally scrolling stages so that I can follow a long row.
5. As a cook, I want merged actions and shaded waiting cells so that I can see when ingredients join and which work can happen in parallel.
6. As a cook, I want to trace an ingredient through every branch so that I can check where I use it.
7. As a cook, I want matching references beside reserve and reuse steps so that I can follow divided mixtures on screen or paper.
8. As a cook, I want the action, time, temperature and equipment visible at a glance so that I can work without opening a timer.
9. As a learner, I want to expand a concise action into its full instruction so that I can check technique without losing my place.
10. As a phone user, I want a vertical layout and a manual table override so that I can choose how much context to see.
11. As a kitchen tablet user, I want fullscreen, density controls, large text, dark mode and screen-awake support so that I can read from across the counter.
12. As a reader, I want labels and a monochrome option so that color is never required to understand a recipe.
13. As a cook, I want printable traditional and engineering layouts with PDF output so that I can cook away from a screen.

### Authoring and conversion

14. As a recipe collector, I want to save a title, ingredients or ordinary prose quickly so that I can structure a recipe later.
15. As an author, I want to choose ingredients and earlier results with selectors or inline mentions so that I can write structured instructions efficiently.
16. As a visual editor, I want to drag inputs onto actions so that I can make the same connections directly.
17. As an author, I want to name intermediate products such as batter or ragù so that I can reference them in later steps.
18. As an author, I want to allocate one ingredient across steps and see any remainder or excess so that my shopping quantities stay correct.
19. As an author, I want to describe hands-on and unattended work separately so that other tasks can fit into waiting time.
20. As an author, I want to specify tools, temperatures and scaling rules so that doubling servings preserves sensible cooking instructions.
21. As an editor, I want to reorder rows, position independent branches and adjust widths so that unusual recipes remain readable.
22. As an editor, I want to see exactly which connections an edit breaks so that I can repair them without rebuilding the recipe.
23. As a collector, I want to convert an existing recipe or pasted text into a draft so that I can reuse recipes I already own.
24. As a collector, I want to import a website, photo, screenshot or scanned page so that I can review a recipe from another source.
25. As a cook, I want to compare a proposed recipe with its source, attribution and flagged ambiguities so that I can correct mistakes before saving.
26. As a household member, I want a choice of local, explicitly configured hosted or manual prompt-based conversion so that I control where recipe data goes.
27. As a manual author, I want to create and cook every kind of recipe without an AI provider so that I can work independently of a service.

### Components and meals

28. As a cook, I want to link a saved sauce or dough recipe by required yield so that I can reuse it at the correct scale.
29. As a cook, I want a unified diagram and collapsible component tables so that I can move between the whole dish and one component.
30. As a cook, I want to assemble a one-off meal from household recipes so that I can coordinate tonight’s dinner without saving a template.
31. As a household member, I want to save, reopen and edit named meals so that our favorite combinations survive closing the app.
32. As a cook, I want to adjust the whole meal or just one dish so that I can make four steaks and six portions of potatoes.
33. As a cook, I want to add, omit or replace a dish for one dinner so that the saved meal stays reusable.
34. As a cook, I want to see each dish’s identity in a unified meal and focus on a single dish so that I can follow simultaneous work.
35. As a shopper, I want shared ingredients combined across all dishes so that I check stock once and buy only the shortfall.
36. As a cook, I want optional ingredients and substitutions to propagate everywhere so that instructions, shopping and deductions agree.
37. As a cook, I want to see availability on demand so that a clean reference sheet can also answer what I am missing.
38. As a cook, I want to use prepared stock, make more or buy a component so that I avoid making the same food twice.
39. As a batch cook, I want to record actual yields and keep leftovers in inventory so that future meals can use them.

### Scheduling and recording

40. As a cook, I want to start self-paced cooking with optional checks and timers so that I can track only what helps me.
41. As a cook, I want to toggle guidance during cooking so that changing assistance preserves work already done.
42. As a cook, I want to start now or choose a ready-by time so that I can coordinate every dish around serving.
43. As a solo cook, I want parallel passive tasks and sequential hands-on work so that the plan is physically achievable.
44. As a cook, I want warnings about competing equipment or oven temperatures so that I can adjust before a conflict.
45. As a cook, I want future tasks and the expected finish recalculated when I run late so that active timers remain trustworthy.
46. As a cook, I want to resume on another device after a refresh or interruption so that progress and timer deadlines survive.
47. As a cook, I want a stable copy of what I started so that later edits cannot change my plan or consumption.
48. As a cook, I want to pause, abandon or record only finished components so that postponed work does not consume stock.
49. As a household member, I want Mark as cooked with optional deduction so that I control whether cooking changes inventory.
50. As a household member, I want a reliable history of what was made, consumed and retained so that I can reconcile inventory after a meal.
51. As a cook using two devices, I want repeated completion requests handled once so that the same dinner cannot deduct stock twice.

## Implementation Decisions

### Release boundary

- The first complete release includes standalone recipes, reusable linked components, named and one-off multi-recipe meals, all three assistance modes, integrated inventory and grocery behavior, and reviewed conversion. Deliver vertical slices internally. A single-recipe-only build does not satisfy release acceptance.
- Start authoring with selectors and inline mentions, then add visual drag-and-drop over the same operations. Start conversion with saved recipes and pasted text, then add URL and image inputs. Exercise the same review flow for every source. These are implementation sequences within scope.
- Follow ADR 0001. All saved recipes, sources, meals, sessions, inventory and history belong to the private household. Keep the current single-household deployment model. Personal viewing preferences belong to the signed-in user.
- Extend “make this recipe now” to “make this meal now.” A ready-by time coordinates one cooking event. The previous exclusion of hosted AI is revised narrowly for opt-in conversion. Reflect both decisions in live product guidance when implementing them.

### One recipe, two presentations

- Preserve the existing traditional recipe contract, including title-only recipes, plain ordered steps, pasted lines and optional amounts. Add optional structured data. Opening an existing recipe must never trigger conversion or rewrite its content. For an unstructured recipe, keep traditional content usable and offer manual linking or a reviewed conversion when engineering view is requested.
- Give ingredient occurrences, steps and named outputs stable identities across saves, including ingredient replacement and reordering. Keep ordered prose, compact labels and structured relationships on the same recipe revision. A presentation change never creates a second recipe.
- Model the method as a directed acyclic graph. Actions consume ingredient allocations, prior outputs or both. Preserve ordering constraints even for actions without food inputs, such as preheating. Support parallel branches, merging, reserving and reusing an output. Reject cycles, dangling links and recursive sub-recipes. Report affected steps and preserve unrelated edits.
- Store total measured quantity once. Allocations may be amounts, proportions or an explicit remainder. Validate in compatible units, flag under- and overallocation and require correction before treating the affected structure as complete. Keep unmeasured and to-taste inputs explicit. A reserved result is internal to the cook, never a second shopping requirement.
- Keep a complete traditional sequence alongside the dependency order. A reorder must preserve valid prerequisites. Manual edits, including inline references and drag-and-drop, resolve to stable identities. Preserve complete instructions when changing compact labels. Show affected references before applying destructive edits. Keep ordinary saves available while a structure needs repair.
- Scale measured ingredients linearly by default. Support author-defined fixed and custom adjustments for seasoning, frying oil, batch size, equipment capacity and durations. Temperatures and times stay fixed unless explicitly adjusted. Scale allocations from the total before rounding for presentation. Use the existing quantity and unit rules.

### Presentation and preferences

- Use the approved classic table with a fixed-width sticky ingredient column. Rows carry names and quantities. Columns are logical stages. Merge cells over the inputs consumed together. Shade waiting cells subtly and distinguish waiting from explicit rest instructions. Keep quantities and first-use actions legible during horizontal scrolling.
- Mark reserved outputs with paired textual references such as [A]. Use distinct references for independent splits and keep them unambiguous across a meal. Selecting either endpoint highlights its related uses and offers navigation. Selecting an ingredient highlights every downstream path. Support tap, keyboard and pointer input, clear selection easily, and bring details into view on long tables.
- Display compact labels with available duration, temperature and equipment. Show full instructions on demand and in traditional view. Use subtle category tints for preparation, combining, heating, resting and finishing. Supply accessible contrast, text cues, visible focus and monochrome rendering.
- Automatically arrange rows for contiguous merges. Respect optional row, branch and width adjustments where valid. Use references when a merge would imply an unrelated ingredient participates. Offer a unified table and expandable groups with final assembly or plating visible. Start simple recipes unified and complex component recipes grouped. Make the full meal available as a continuous table with dish labels and a Group dishes control.
- Default to vertical stages on narrow phones and a table where space permits. Allow manual override. Vertical stages show every action, its inputs, earlier results and dish context. All content remains accessible at large text sizes. Keep overflow inside the table and leave the rest of the page usable.
- Keep format, layout and assistance independent. A global format preference may be overridden per recipe. Switching views preserves scale, selections, ingredient checks, progress and running timers. Reference opens the full content without a required session, prompt, acknowledgement or next-step gate.
- Kitchen view hides navigation, maximizes usable space and supports compact density, adjustable text, light and dark themes, and an obvious exit. Offer screen wake lock in reference and enable it during active cooking where supported. Release it on exit and handle denial or unsupported devices gracefully.
- Print and PDF output cover both formats and whole meals. Fit the chosen content to the page, prefer landscape for wide tables, repeat headers on page breaks, preserve references and avoid clipping. Include all intended groups even if collapsed on screen. Omit interactive controls.

### Meal composition and inventory

- A named meal is a durable, editable combination of linked household recipes with default portions and choices. A one-off meal and temporary variations can be cooked without saving. Save changes to the named meal or as a new meal only by explicit choice. Reference current recipes when opening a plan and flag missing or incompatible revisions for repair before starting.
- Allow adding, replacing, omitting and reordering dishes, independent of the prototype’s four examples. Require at least one included dish for cooking. Apply a whole-meal multiplier proportionally to current dish amounts and support per-dish overrides. Show effective servings per dish. Keep shared recipe definitions independent of meal edits.
- Resolve nested recipes by required yield and compatible units. Distinguish making a component once for several uses from preparing independent batches. Track each use, avoid double counting and surface missing yields or incompatible units for review. A dish without structured steps can participate in totals and traditional reference. Identify missing links or timing in the affected dish and offer manual repair or self-paced cooking.
- Default to prepared stock first when compatible. For 200 g of sauce with 150 g available, allocate 150 g once and expand the remaining 50 g into raw requirements using the sauce yield. Let the cook choose to make or purchase the balance or change the allocation. Reconcile competing uses of prepared stock across the entire meal before expanding raw needs.
- Resolve omitted dishes, optional ingredients, substitutions, scaling and component sourcing once for the working plan. Apply the result to both formats, scheduling, availability, grocery generation and cooking. Keep changes local to this run unless explicitly saved. Preserve per-dish provenance under consolidated totals.
- Use existing food normalization and unit buckets. Combine compatible quantities in canonical units before comparing with positive stock. Preserve the author’s unit for recipe display and the inventory display unit preference. Opaque units combine only with the same token. Keep uncertain stock visibly uncertain, skip arithmetic on to-taste quantities and retain existing grocery shortfall rules. Show availability only when requested.
- Record actual prepared yield, the portion used now and optional remaining stock. For 1 kg of dough made and 400 g used, offer 600 g for inventory. Count raw inputs once. Separate use of existing prepared stock from consumption of newly made output.

### Cooking and scheduling

- Self-paced cooking adds optional ingredient and step checks and user-controlled timers. Guided cooking adds an optional time-based timeline across every included dish. Preserve the logical engineering layout. Entering or leaving guidance keeps the same session, completed work and timer deadlines. Reading alone never records a cook.
- At session start, snapshot resolved recipe revisions, linked components, quantities, substitutions, equipment, timing and instructions. Persist the session, progress, selected assistance, scheduled instants and actual timer deadlines on the server. Resume from the snapshot after refresh or on another signed-in device. Future recipe edits affect future sessions.
- Schedule by prerequisite and active/passive intervals, assuming one cook by default. Overlap unattended work with hands-on tasks. Include preheating, resting, holding, assembly and serving. Identify optional equipment requirements and warn about overlapping exclusive tools and incompatible oven temperatures. Show unresolved conflicts and their affected dishes.
- Start now computes the earliest feasible finish. Ready by schedules backwards from a common serving instant, showing a start time and date when crossing midnight. Missing durations remain visibly unknown. For an infeasible target, show the earliest feasible estimate and the delay. Never silently compress cooking time to hit a deadline.
- Recalculate unfinished work after progress changes or delays. Preserve completed work, active timers and actual start times. Present the revised finish alongside the target. Pausing a session stops advancing guidance. Already running kitchen timers continue against their deadlines unless explicitly paused or cancelled. Show elapsed deadlines on return.
- Allow pause, resume, abandon and explicit partial recording. Abandoning by itself has no inventory effect. When recording selected components, review actual inputs, outputs and optional deductions. Keep recorded components identifiable so later completion can consume their prepared stock without deducting the original raw inputs again.
- Preserve Mark as cooked with optional deduction for individual recipes and meals. Present current stock discrepancies before recording. Recheck stock transactionally, follow existing deterministic deduction order and clamp at zero. Record requested and actual amounts, canonical units and before/after values. Group history by meal with attributable dish details.
- Use authenticated JSON operations for recipe structure, meal composition, session creation and progress, scheduling, review and completion. Keep the backend authoritative for totals and writes. Use the existing transaction boundary for each mutation. A completion identity and revision check must prevent duplicate history, yield credits and deductions on retry or concurrent devices. A stale conflicting edit should return a recoverable conflict with the current state. Roll back partial writes together.
- Preserve existing household data, legacy callers, backup and restore behavior. Prefer additive storage compatible with existing databases. Verify an upgrade and restore using a populated prior database before rollout.

### Conversion and provenance

- Provide manual entry, configured local and hosted providers, and a portable prompt export with structured response import. Manual authoring and cooking work with all providers disabled. External submission requires explicit configuration and a user-initiated conversion. Show the destination and material being sent. Keep credentials and unrelated household data out of exported prompts.
- Preserve original text or source material, URL where available, attribution and conversion metadata. Make source and proposed structure comparable. Identify uncertain ingredients, allocations, dependencies, durations and yields individually. Ask for correction or leave a clearly incomplete draft. Never invent an amount for “remaining butter.”
- Apply the same validation and approval to every conversion. Treat imported content as data. Keep conversion previews separate from saved recipes until approval. Cancellation, failure, invalid output and retries must preserve the previous recipe and any manual corrections. Allow manual completion when a provider is unavailable.

## Testing Decisions

- Prefer externally visible outcomes. Exercise the real signed-in app through Playwright against an isolated backend and database, following the existing recipe integration suite. Verify rendered content and persisted results after reload. Avoid assertions about component state, graph storage, CSS class names or an exact internal scheduling algorithm.
- Use the existing FastAPI application factory and HTTP test client for recipe, meal, session, grocery and cooking contracts. Reuse inventory math and locked cook/grocery examples for unit edge cases. Use the existing file-backed, two-connection concurrency pattern for duplicate submissions, overlapping stock use and stale updates. Check rollback and backup/restore with existing household records.
- Use the existing frontend interaction tests with mocked HTTP for correction flows, import failures and inaccessible device capabilities. Use browser visual checks for merged cells, sticky columns, vertical layout, kitchen display and print. Control time and provider responses at their external boundaries. No live AI account is required for automated acceptance.

### Acceptance scenarios

1. **Pancakes.** Save a plain recipe, add links manually, reorder ingredients, double portions and switch formats. Dry and wet mixtures merge correctly. Times stay fixed. Reference requires zero checks or writes to cooking history.
2. **Carbonara.** Reserve 150 ml of pasta water and follow [A] to emulsification. At double scale the reserved portion is 300 ml, with the same reference at both endpoints. The reserved water creates no additional shopping demand. Trace an ingredient and open details by keyboard and touch.
3. **Lasagna.** Expand and collapse ragù, béchamel and fresh pasta, then inspect unified assembly. Verify independent preparation, divided cheese, scaling, linked recipe edits and cycle rejection. Confirm narrow screens and landscape printing retain every component.
4. **Steak dinner.** Save pan-seared steak, garlic mashed potatoes, roasted asparagus and peppercorn sauce as a named meal. Reopen on another device. Make four steaks and six portions of potatoes, omit asparagus for one run, and verify the saved original remains reusable. With the approved sample quantities, the variation needs 1,350 g potatoes and 130 g butter. With 100 g compatible butter in stock the combined shortfall is 30 g.
5. **Timing.** Use the four-dish 45-minute example with an 18:30 target and verify the 17:45 start under the sample assumptions. Shift the target by 45 minutes and verify the same shift in the plan. Delay a critical task, introduce a tool conflict and toggle guidance. Check revised estimates, uninterrupted timers, midnight rollover and a missing duration.
6. **Partial cooking.** Start a meal, edit its source recipes elsewhere, pause and resume on a second device. Record one batch of dough, retain its unused yield and finish the meal. Retry completion concurrently. Assert one effect per recorded component, correct audit amounts, and no negative stock. Also exercise abandon and completion without deduction.
7. **Conversion.** Preview existing text, a URL and an image with ambiguous allocations. Correct an error, reject a draft and approve a later one. Exercise manual prompt import, invalid responses and provider failure. Verify saved provenance, preserved edits and zero automatic hosted requests.
8. **Accessibility and preferences.** Check phone, tablet and desktop, keyboard-only navigation, monochrome, large text, dark mode, denied wake lock and both print formats. Confirm preference precedence and uninterrupted active sessions when switching formats.

## Out of Scope

- Weekly or calendar-based meal planning, public recipe sharing and expansion to unrelated households.
- A maintained household equipment inventory and automatic resource optimization beyond the agreed equipment warnings.
- Arbitrary alternative method branches such as complete oven versus air-fryer workflows. Optional ingredients and substitutions are included.
- Unreviewed AI changes, required cloud services, automatic deductions from viewing or checking steps, and mandatory cooking checkpoints.
- Shipping prototype fixtures, its layout comparison toolbar or its temporary in-memory storage as production behavior.

## Further Notes

The approved local prototype is preserved on branch **codex/engineering-meals-prototype**, commit **47b44ba**. Pancakes established simple merges, carbonara established textual cross-references, lasagna established grouped components, and steak dinner established full meals as an initial-release requirement. The final decision supersedes the earlier proposal to defer multi-recipe cooking.

Use the prototype as a reference for interactions. Its hard-coded schedule, four fixed dishes and session-only saves illustrate behavior. Production acceptance requires computed timing, arbitrary household recipes and durable named meals. The 45-minute example assumes a single batch with sufficient equipment.
