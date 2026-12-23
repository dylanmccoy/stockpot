# What Stockpot needs from the local AI queue

The queue is a separate project in `D:\idlellm`. This file keeps the agreed requirements of 18 December 2026.
[`queue_client.py`](../backend/platform_app/queue_client.py) shows what the platform uses today.

## Requirements

### Reliable asynchronous work

- A client can submit while paused, receive a durable acknowledgement, disconnect and poll later. Separate queue wait from execution timeout. Hours in the queue are normal. A transient poll failure must not trigger another submission.
- Scope each idempotency key to its client. Enforce uniqueness transactionally. Return the original job for a matching retry and a conflict for changed input under the same key. Retain deduplication records at least as long as their jobs. Existing callers without keys still work.
- Keep one logical job ID across attempts. Distinguish preemption from backend failure. Preemption consumes no failure retry budget. Recover interrupted work after restart, tolerate repeated execution and publish only one terminal result. Protect terminal states against late writes.
- Expose client, task, group, priority, attempt history, wait reason, timestamps and machine-readable errors. Support queued cancellation and group cancellation. Specify running cancellation, completion races and what happens when cancellation is requested during preemption.
- Keep ordinary synchronous and streaming clients working. Wake synchronous waiters only on terminal outcomes or their own timeout. Define a clear interruption error after streaming starts so a retry cannot duplicate emitted text.

### Model and resource policy

- Default to one loaded model. Centralize scheduling in the service. Client requests never override gaming, desktop pause, manual pause or resource limits. Recheck eligibility before dispatch. Pause must be able to interrupt a cold start as well as generation.
- Support `auto` for any permitted profile, `default` for the configured primary model and `exact` for a pinned model revision. Preserve legacy auto behavior. Permit alternatives only when explicitly allowed. Wait for temporarily unavailable profiles while running other eligible jobs. Return an actionable error for unknown or removed models.
- Resolve and record a model revision for reproducibility. Define the behavior of queued jobs across a monthly model change. Recommended default is to pin the resolved primary at submission and require explicit resubmission if it disappears. Never silently change an exact request.
- Report configured capabilities while unloaded, including context limits and supported operations. Start with structured generation and classification. An adapter can implement classification through constrained generation. Report native decision inference only when available.
- Record the actual model, artifact fingerprint, runtime build, relevant sampling and execution settings, timings and token counts when available. Cache file fingerprints outside the request path. Keep application-specific accuracy judgments in the calling app.
- Keep inference local. Verify WSL connectivity and isolate app permissions from administrative controls. Treat a client label as metadata, not authentication. Restrict job listing, payloads, cancellation and results to authorized callers if access expands.

### Client contract

The platform sends these fields.

```json
{
  "client": "recipe",
  "task": "verify_ingredients",
  "group_id": "import-42",
  "idempotency_key": "import-42:revision-3:verify:v1",
  "priority": 0,
  "model_policy": {"mode": "default"},
  "payload": {
    "stream": false,
    "messages": [{"role": "user", "content": "Example bounded classification task"}]
  }
}
```

Provide a small installable Python client for submit, status/result, cancellation, capabilities and optional polling with backoff. Expose the job ID immediately. Keep HTTP usable by other languages. Document errors, compatibility and cancellation behavior. No recipe-specific dependencies.

## What the recipe application owns

- Run extraction and ordinary parsing without waiting for inference. Persist the import revision, task key and returned job ID. Poll from the backend after browser closure or restart. Reconcile late suggestions against the submitted revision and preserve manual corrections.
- Use the primary model for normal imports and exact revisions for controlled comparisons. During monthly upgrades, compare verified examples against the previous model. Qualification is advisory. Keep experiments out of household learning and approved recipes.
- Apply loose, configurable outlier limits to input size, generated tasks, repeated failures and active compute. Preserve partial results and allow an explicit continuation. Exclude queue delay. Set thresholds from actual usage and log which limit fired.
- Keep source snapshots, reviewed results, corrections and evaluation data in the recipe app. Allow indefinite retention initially with configurable policies later. The AI queue must not become the only archive. Exclude secrets from stored requests.
