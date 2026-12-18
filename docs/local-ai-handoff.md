# idlellm for a shared Windows desktop

Design handoff · 18 December 2026 · Target project `D:\idlellm`

## Prompt for a new project session

> Work in `D:\idlellm`. Read this brief and inspect the current code before proposing changes. Turn the agreed requirements into a short spec and dependency-ordered tickets with acceptance tests. Identify any decisions that still need my input. Keep the work at the planning stage until I ask for implementation.
>
> I use this Windows PC for personal work and gaming. Several apps should be able to submit work, disconnect for hours and recover results later. The desktop takes priority. I normally want one loaded model and change my primary model about monthly. I am willing to change the internals substantially for better reliability and less long-term maintenance. Prefer maintained free tools. Preserve existing clients, queued work, the dashboard, tray controls and manual overrides. Do not introduce metered or automatic hosted inference.
>
> Compare direct llama-server control with a trial of its built-in router behind the existing service. Keep the current implementation as the baseline. Explain which custom code each option would remove and demonstrate how it handles interruption during loading and generation. Separate shared-service work from recipe-specific work. Propose a reversible migration and a minimal Python client.

## Decision to test

Keep one public API, one durable job store and one Windows resource policy. Separate these from the code that starts and stops models. First test whether llama.cpp router mode can own model processes more reliably than the existing Python launcher. Give only one component authority to start models. Avoid running multiple independent queues for the same work.

The important workload is a short request that may wait all afternoon, begin during idle time, get interrupted by a game and finish later without user intervention. A fast response under continuous load is secondary.

## Starting point

Inspection was read-only. The installed Windows binary reports `1.2.0-dev`, build 13435, commit `0c93da0d7`. Its help lists router presets, model count and memory limits, autoload control and idle sleep. Runtime behavior under load remains untested.

| Area | Evidence in the project | Why it matters |
| --- | --- | --- |
| Client API | `server.py` routes and `handle_queue_submit` around line 352 | POST /queue/submit returns 202 and a job ID. GET /queue/jobs/{id} returns status and result. DELETE currently cancels only queued jobs. Use these endpoints for background work. |
| Durability | `queue_db.py` lines 42–145 | SQLite restores running jobs to queued on startup. Priority then age determines order. Each submit creates a fresh ID, including retries after a lost acknowledgement. |
| Selection | `server.py` lines 195–200 and `governor.py` lines 242–247 | The active alias replaces the requested model. Missing files can cause a profile fallback. An exact evaluation request could run on the wrong model. |
| Interruptions | `server.py` lines 182–193, 223–259 and `governor.py` lines 230–239 | An attempt can wake a synchronous waiter after requeue. Backend shutdown starts before the paused state is published. Reproduce both cases with a fake backend. |
| Desktop policy | `config.yaml` and `governor.py` | Active desktop pauses by default. Idle threshold is 180 seconds with 15 seconds of hysteresis. Empty-queue grace is 120 seconds. Full and low profiles use different GPU, CPU, process priority and context settings. |
| Connectivity | `config.yaml` | Windows proxy binds to 127.0.0.1 port 8080 and the backend to port 8081. Verify access from the recipe app in WSL. Keep administrative controls private. |

## Alternatives and trade-offs

Evaluate each against the same desktop interruption and restart tests. The linked documentation establishes features. No comparative performance tests have been run.

| Option | Work it can take over | Fit for this installation |
| --- | --- | --- |
| Current Python service with direct llama.cpp subprocess | Existing desktop detection, priority, persistent jobs and precise process control | Baseline. A good choice if direct termination gives the quickest reliable VRAM release. We maintain startup, health checks, process cleanup and recovery. |
| [llama.cpp router](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md) | Named presets, child process management, loading and unloading, model count and memory limits | First trial. Already installed. Try one resident model, explicit loading and local presets. Verify Windows process priority, prompt cancellation and unload completion on this build. |
| [llama-swap](https://github.com/mostlygeek/llama-swap) | Windows binaries, launch commands, model switching, health checks, TTL and unload policy across different servers | Strong second trial if multiple runtimes or custom launch commands become important. Adds another process and configuration layer. Check forced interruption separately from graceful unloading. |
| [Ollama](https://docs.ollama.com/faq) | Model library, local serving, keep-alive, memory-aware loading and request queueing | Attractive for model distribution or [decision models](https://ollama.com/library/tev1). Verify exact GGUF settings and desktop preemption before switching. Keep durable client job IDs and restart recovery. |
| [LocalAI](https://localai.io/docs/models/capabilities/text/text-generation/) | Background Responses API, polling, cancellation, database-backed response storage and [memory management](https://localai.io/docs/models/vram-management/) | Closest broader replacement. With database storage, interrupted background runs end as failed when the owner lease expires. A retry policy is still needed. Consider if multiple modalities become important. |
| [LiteLLM](https://docs.litellm.ai/docs/router/api_reference/configuration) | Provider routing, aliases, concurrency limits and priorities | Useful if many independent inference endpoints need centralized routing. Adds little for one local GGUF worker. Windows desktop control and local model lifecycle remain separate. |

## Requirements to carry into the spec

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

### Proposed client contract

This example extends the existing submit body. The new fields need implementation. Preserve the existing nested payload and priority form.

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

## Suggested comparison experiment

1. Capture baseline measurements using a separate test database, test ports and a fake backend first. Keep production jobs and overrides untouched. Use identical model files, prompts, context, GPU layers, cache settings and thread counts for real comparisons.
2. Trial the installed router with local presets, `--models-max 1` and `--no-models-autoload`. Verify explicit load and unload, including wait-for-exit behavior on this build. Keep the backend private. Confirm ordinary requests cannot reload a model during pause.
3. For each backend, simulate a game starting during cold load and during generation. Measure time to release VRAM to the pre-load baseline, desktop responsiveness, orphan processes, lost jobs, duplicated results and resume latency. Verify the low CPU profile and process priority. Check queue-empty unloading and repeated pause/resume.
4. Restart the service between acknowledgement and execution, during inference and after completion before retrieval. Retry a lost acknowledgement. Cancel a job while an attempt is winding down. Change the configured primary with pending work. Verify correct job identity, model and terminal state in each case.
5. Prefer the router if it removes meaningful lifecycle code, preserves the resource policy and matches or improves desktop behavior. Keep direct launch if it wins on interruption or reliability. Trial llama-swap next only for a concrete gap. Preserve a configuration switch back to direct launch and test existing database upgrades on a copy.

## What the recipe application owns

- Run extraction and ordinary parsing without waiting for inference. Persist the import revision, task key and returned job ID. Poll from the backend after browser closure or restart. Reconcile late suggestions against the submitted revision and preserve manual corrections.
- Use the primary model for normal imports and exact revisions for controlled comparisons. During monthly upgrades, compare verified examples against the previous model. Qualification is advisory. Keep experiments out of household learning and approved recipes.
- Apply loose, configurable outlier limits to input size, generated tasks, repeated failures and active compute. Preserve partial results and allow an explicit continuation. Exclude queue delay. Set thresholds from actual usage and log which limit fired.
- Keep source snapshots, reviewed results, corrections and evaluation data in the recipe app. Allow indefinite retention initially with configurable policies later. The AI queue must not become the only archive. Exclude secrets from stored requests.

## Suggested order of work

1. Lock down existing behavior with restart, duplicate submission, cancellation and interruption tests. Run the backend comparison before expanding process-management code.
2. Add durable request identity, client grouping, consistent state transitions and execution provenance with backward-compatible migrations.
3. Implement default and exact selection, capability discovery and the chosen backend adapter. Verify WSL connectivity and access boundaries.
4. Ship the small client and a reference integration. Demonstrate an import submitted while paused, resumed after restart and safely reconciled after a manual edit.
5. Add fairness, richer dashboard controls or other backends only when actual workloads justify them.
