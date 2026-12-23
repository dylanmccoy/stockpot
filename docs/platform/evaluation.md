# Evaluation and continuous improvement

[Plan](README.md) · [Import contract](import.md)

## Required for every AI capability

Define the input, expected answer or acceptable alternatives, acceptable abstention, failure cost, capture policy, scorer and replay command in the same change as a capability. Experimental work can start with a small fixture set. Require representative regressions before an automated decision changes reusable knowledge or stock. A model score alone never grants write permission.

### Evidence and datasets

Record original and cleaned inputs, intermediate candidates, executed prompt/template, validated and rejected outputs, per-field sources, corrections and reasons, reviewed target, timing and version manifest. Include stable input hashes, stage versions, parameters, actual model fingerprint when known, relevant catalog/rule snapshot and run ID. Preserve an immutable first result. Record a cache hit as a reference. Never store credentials or unnecessary request headers.

| Review level | Use |
| --- | --- |
| Unreviewed | Discovery, operational failures and candidate challenges |
| Accepted | Normal user approval, correction trends and weak evidence |
| Verified | Explicit source check, eligible for authoritative accuracy scoring |

Mark household changes and preferred substitutions separately from extraction corrections. A personalized revision is never a gold label for source fidelity. Verified unresolved cases can specify exactly which fields must remain unknown.

Freeze a manifest of representative, challenge, regression and held-out cases. Group duplicates, related variants and syndicated source families before splitting. Keep held-out families sealed from development prompts, training export and the coding agent. Track dataset versions and exclusions. A newly found defect becomes a regression after review. Keep challenge results separate so improvement on common sites cannot obscure regressions. Export redacted bundles with versioned inputs, expected results, verification, license/provenance notes and optional artifacts. Default to local storage. Preview external handoff. Re-import into a separate namespace and verify hashes. Training export uses eligible reviewed examples only. No training pipeline is required.

### Scorecard

| Capability | Evidence and scoring |
| --- | --- |
| HTML to core | Align occurrences one-to-one using source spans or reviewed text/order. Report ingredient and step precision and recall, group retention, order violations and unsupported text. Report missing data separately |
| Ingredient interpretation | Per-field exact agreement, fraction and unit equivalence after approved conversions, package basis, ranges, alternatives, optionality and preparation. Wrong quantity or temperature gets a separate critical counter |
| Novel structures | Field preservation, appropriate abstention, unnecessary abstention and invented conversions. A small wineglass must remain unresolved in ml. Track correct partial parses |
| Catalog and substitutions | Top-choice accuracy, candidate recall, false merges, correct direction of satisfaction, explicit alternatives and acceptance of suggestions |
| Conversion and tracking | Numeric error within fixture-specific tolerance, applicability by state and region, estimated versus exact labels and preference corrections |
| Engineering conversion | Valid references, acyclic graph, preserved prose and timing, allocation conservation, critical omissions and manual repair rate |
| Learned defaults | Chronological prediction of the next deliberate choice using only evidence then available. Compare to curated defaults and count overrides and reset violations |
| Rule changes | Verified correct deterministic coverage, abstentions, regressions, improvement on challenges and calls saved |

For coverage use correctly resolved eligible items without model help divided by all eligible reviewed items. Report raw counts, denominators, per-source results, uncertainty and unscorable cases. Treat empty denominators as unavailable. Compare repeated uncached runs for consistency. Report median and tail active time, queue delay, request counts, failure rate and correction effort separately. Never call a one-run cache hit proof of repeatability.

## Replay and promotion

Before household use, seed the suite with curated fixtures and verified challenge examples. Include cold-start choices, stock-constrained decisions and repeated corrections. Keep test installations and their observations separate from household learning. Report fixture results as fixture results. R01 checks capture, scoring, redacted export and replay. The dedicated improvement workflow in P24 follows R01 if examples justify it.

1. Start with synthetic or permission-cleared saved pages. Capture during the first import slice. Include duplicate cards, unrelated prose, partial metadata, malformed fractions, nested packages, scaled cards, unknown units, source conflicts, prompt-like page text and all [measurement examples](measurements.md).
2. Replay a frozen corpus through the existing parser, libraries alone, decision assistance, structured generation and hybrid verification as available. Hold source and configuration constant except for the variable under study. Isolate writes, disable learning and avoid live fetching. Fixtures and fake provider responses cover CI. Explicit live runs are opt-in and queued.
3. Compare old and candidate runs by example and metric. Block new critical numeric inventions, unsafe merges, unauthorized external transmission, overwritten corrections or broken previously fixed cases. Require human review of quality/coverage regressions and a recorded reason for changed expectations. Retain the old version for rollback. Model upgrade comparisons are advisory, typically monthly.
4. Collect disputed, invalid, unfamiliar, expensive and repeatedly corrected cases in a deduplicated developer collection. Rank recurring patterns by frequency, risk and potential savings. A failed interpretation never automatically becomes a rule.
5. Once the corpus is useful, offer a manually invoked Codex improvement workflow using selected redacted development cases. Group patterns, check existing libraries, write a failing regression, implement the smallest parser/config improvement, replay and present a reviewable diff and before/after report. A separate evaluator runs sealed tests. No autonomous deployment or app execution of generated code.
6. Explicit preferences and approved alias corrections can take effect immediately. Review unit spellings, source-derived conversion rules and site selectors. Test arithmetic, parser and generated code changes with counterexamples. Keep site-specific rules declarative, versioned and optional. Roll back when layout drift breaks coverage.

A developer should be able to select a workflow and manifest, start a run, return after inference completes and inspect changed examples. From `backend/`, replay a manifest offline with `uv run python -m platform_app.evaluation replay --manifest tests/fixtures/p09/manifest.json --baseline platform_cards`.
