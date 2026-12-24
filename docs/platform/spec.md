# Recipe platform product specification

[Plan](README.md) · [Glossary](../../CONTEXT.md) · [Measurement contract](measurements.md) · [Engineering and meals](engineering.md)

## The daily experience

A household member can paste a page, accept a faithful recipe, see what is missing, purchase it and record dinner without a model, manual catalog maintenance or engineering conversion. Each enrichment can arrive later. An incomplete interpretation leaves the source readable and flags exactly what is uncertain. Nothing about reading, checking a step, changing units or accepting a recipe updates physical stock.

### Capture and edit

1. From the library, create a title-only recipe, paste ingredient lines and steps, or [import a source](import.md). Preserve Unicode, group headings and author order. A title is sufficient for a manual save. A successful automatic extraction has ingredients and instructions. A missing section shows an incomplete draft with manual repair or explicit incomplete save.
2. Preserve independent ingredient and instruction groups. A group can later become a linked recipe with a required yield. Identify unrelated recipes on one page as separate candidates. Keep dough and sauce together when presented as one recipe. Let the user repair grouping before approval.
3. A page without doubts is saved without a review, and its original stays one tap away. In review, show title, yield, counts, flagged conflicts and the editable draft first. Let the user inspect individual source spans, correct fields, accept all, save selected recipes once or reject. Clearly separate article notes, substitutions, storage, freezing, troubleshooting and doneness cues from the method. Preserve equipment when identifiable. Nutrition and ads are outside the core.
4. Maintain captured source, reviewed interpretation and household edits as distinct records. A change to fix extraction belongs to the review. A preference change belongs to a household revision. Resolve ambiguous corrections explicitly before treating them as verified answers.
5. Manual, imported and engineering-enriched recipes share one identity. Existing prose stays complete when adding actions. An ingredient replacement keeps its occurrence ID and triggers review of affected choices, conversion facts and action links. Preview affected references before destructive edits. Allow saving prose with invalidated optional structure marked incomplete. Never use invalid links in calculations.
6. Save meaningful recipe edits as immutable snapshots. Include approved mappings, selected author defaults, structure and references. Autosave of unsaved typing, display settings, checks, feedback, changes to shared knowledge and unapproved AI suggestions do not create revisions. No-op saves create none. Show actor, time, deterministic summary and optional reason. Compare any two revisions by ID, including moves and duplicates. Restore creates a new head. A variant starts a new recipe at any revision with ancestry and independent edits and history. Show related recipes together.
7. Explicit refresh captures a new snapshot. Compare old source interpretation, new proposal and current household edits per field. Keep simultaneous changes for user resolution. Preserve prior revisions and corrections on cancel, invalid input or failure. No background website refresh.

### Archive and restore

Archiving a recipe hides it from ordinary browsing and new selections. Unarchiving returns the same identity. Preview affected meals, linked recipes and variants. Flag an archived dependency on reopening a plan and offer unarchiving, replacement or omission before starting. Existing sessions continue from pinned revisions. Past cooks, independent variants, source references and revision comparisons remain intact.

Permanent removal is a separate advanced action. Preview dependencies and require explicit confirmation. Block removal while a cooking plan, session, history or lineage still requires the record. Planned meals go with their recipe, so the preview counts them. Never cascade into another recipe or erase a shared source. Check references again on commit. Removing a recipe does not request deletion of evaluation evidence.

### Household catalog

- Start with a modest curated category and food collection. Copy or overlay household-specific knowledge privately. Catalog membership is independent of stock. Reuse clear matches, suggest draft identities and allow unresolved saves. Opening a recipe must never silently remap it. Provide a nonblocking attention list and a separate developer failure collection.
- Approve equivalence for aliases such as scallion and green onion. A specific food may satisfy a broader requirement in one direction, so yellow onion satisfies onion. A possible substitution such as garlic powder for garlic requires a choice and a quantity adjustment. Keep explicit recipe requirements above preferences. Prevent loops and transitive substitution. Fresh, dried, canned, ground and cooked forms can differ. Cut or preparation alone usually preserves identity.
- Model generic butter and unsalted butter separately. Do the same for onion varieties and flour types. Garlic cloves can map to garlic with a clove measure. Preserve a distinction between minced fresh garlic and a jarred prepared product.
- Allow custom categories, contextual measures and merges. Preview affected recipes, redirects, stock, aliases, evidence and preferences before merging. Resolve conflicts explicitly. Keep historical IDs readable. Offer undo while later activity is separable, otherwise preview a manual split with reconciliation. No destructive silent reassignment.
- The detail page offers stock, measurements, relationships, purchase defaults, learned preferences, recipe usage and history. Permit common fixes at the point of use. No mandatory catalog setup.

### Tracking and purchases

| Mode | Starter assumption | Behavior |
| --- | --- | --- |
| Quantity | Meat, produce, eggs, dairy, baking staples, grains, canned goods | Compare and optionally deduct compatible quantities. Allow exact or approximate recalibration. |
| Presence | Spices, herbs, oils and condiments | Out, a little, half, plenty, full or unknown. Recipes count a little, half, plenty and full as on hand. A little suggests optional replenishment. Never decrement on cooking. Do not promise a measured amount. |
| Always available | Tap water | Assume available, omit from ordinary shopping and consumption. |
| Untracked | Household opt-out | Make no availability claim. Allow manual shopping. |

Explicit food setting wins over explicit category setting, learned category choice, curated default, permitted AI classification and finally unknown/untracked. Allow individual and bulk category overrides. Preview mode changes. Preserve historical balances and require a current count before reactivating stale quantities.

- The inventory view shows positive stock and relevant presence states. Surface out/unknown filters and low supplies without requiring creation of zero rows. Store current balances plus automatic history. Record before/after, reason, actor, time, quantity basis, estimate, and originating purchase or cook whenever applicable. Record removals as changes.
- Recalibration replaces working truth. Offer full, three quarters, half, quarter or empty for known package sizes. A physical check resets prior uncertainty to the certainty of the check. Reversing an older event must not shift a later physical count. Explain that conflict and offer a present-day adjustment. Preserve both records.
- Optional ingredients start selected until a learned preference or explicit selection changes that. Mark them optional, distinguish essential readiness from selected extras, and include selected extras in shopping and proposed deductions. Deselecting removes them everywhere for that run.
- Keep explicit choices fixed. Treat automatic choices as provisional until the entire plan is checked. Allocate mandatory and constrained requirements first, then choose among author-approved alternatives jointly across the remaining needs. Prefer feasible coverage before learned preferences. Never substitute without permission. If a conflict is unresolved, show the competing uses instead of a false shortage. Share one resolved selection across instructions, shopping and deduction. Recompute provisional choices on plan edits before starting. Never silently change a pinned cook.
- With 100 g each of butter and oil, a fixed 100 g butter need and a 100 g butter-or-oil choice consume butter and oil respectively in either dish order. Explicitly selecting butter for both creates a 100 g butter shortfall. Show that difference before confirmation.
- Aggregate compatible needs across all dishes before consuming any stock. Allocate constrained needs first and reuse no stock twice. When competing eligible foods could change coverage, find a feasible assignment or flag the unresolved choice. Keep positive incompatible amounts visible. A partial shortfall with potentially useful incompatible stock remains uncertain. Missing means no positive qualifying stock under a tracked mode. Unresolved lines show original text in shopping and make completeness uncertain.
- Show exact shortfall separately from proposed purchase packages. Suggest commonly purchased sizes, round purchase packages up and permit edits. A 350 g shortfall can suggest 1 kg. Checking a grocery item marks purchase intent. One explicit submit credits only purchased amounts once, sets presence items to plenty unless they are full, and leaves the rest outstanding. Repeated submission returns the original outcome.
- Mark as cooked shows proposed deductions, skipped lines and discrepancies. Allow editing, one confirmation for compatible amounts or recording without deduction. Flag estimates unless a household setting permits trusted ones. For a single recipe, each needs explicit acceptance. For a cook session, Done accepts every estimate that its review lists, unless the cook declines one ([B10A](tickets/B10A.md)). Recheck inside the transaction. Never go negative. Show requested, actual and skipped amounts with reasons. Record the exact plan, revisions and evidence used, including consumed substitutes and retained outputs. Feedback and actual deviations can seed an editable new revision. Show recent feedback when reopening. Never auto-edit.

### Learning without maintenance

Define the observation envelope in P01. Each producing ticket records the event in the same transaction as its successful action, keyed by operation and event identity. Include actor scope, time, schema version, action, source and revision, suggestion, alternatives actually available, result and whether the choice was automatic, passive or deliberate. Distinguish unknown availability from an empty set. Keep corrections, purchase sizes, substitutions, tracking changes, display choices, measurements and AI outcomes. No clickstream. Passive acceptance is weak evidence. An automatic choice supplies none. P25 reads earlier evidence without reconstructing missing alternatives from present stock.

Keep rule definitions independently switchable and versioned by capability. Tune evidence weights, minimum deliberate observations, confidence thresholds and decay outside the UI. Rebuild scores from retained observations into a candidate set, compare chronologically, then activate or roll back. A reset excludes earlier evidence for that scope even after replay. Keep manual overrides above any derived choice. Show origin, relevant counts, rationale, change and forget controls. Disabling a capability stops its learning and application. Allow export and deletion.

Household defaults cover purchases, identities, measurements and tracking. Personal defaults cover presentation and assistance. Learn a preference for yellow onions when the recipe says onion, never replace red onion explicitly requested. Learn approved aliases within their confirmed context. Suggest substitution rankings without promoting equivalence. Count only actual comparable measurements toward household estimates. AI classifications can suggest defaults, never silently approve permanent conversions.

## Interaction contract

| Screen | Primary action | Quantity and detail behavior |
| --- | --- | --- |
| Import review, only for a page with doubts | Compare and correct flagged content | Show source and interpretation beside each other |
| Traditional reference | Read, scale or inspect | Quantity opens quick conversion, original available |
| Engineering reference | Select ingredient to trace uses | Distinct quantity control preserves highlighting |
| Active cooking | Check off and manage timers | Large targets, no incidental edits or progress loss |
| Inventory | Add or recalibrate | Show stock basis, history and separate edit action |
| Grocery | Select purchased items | Edit purchase size separately from need |
| Food details | Manage knowledge | Show evidence, calculations and defaults inline |

Use a checkbox for selection, an interactive quantity for presentation, a pencil for underlying edits, an ellipsis for secondary actions and an approximate mark with text for estimates. Warnings link to actionable issues. Keep explanations one level below quick conversion. Provide keyboard, touch, visible focus, accessible names and non-color cues. Never require long press. Keep technical logs in developer tools and advanced YAML editing optional.

Keep loaded content readable during brief outages. Preserve unsaved edits locally when easy, scoped to signed-in user and revision, and clear private caches at sign-out. Indicate unsynced progress and offer retry. Never show success for an unconfirmed stock write. Server snapshots support normal resume. Full offline editing and synchronization are excluded.
