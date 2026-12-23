import { useState } from "react";
import type { Job } from "./api";
import { usePanelRequest } from "./usePanelRequest";
import "./QueuedRun.css";

export type Reason = { code: string; message: string };
export type WorkflowChoice = {
  id: string;
  label: string;
  available: boolean;
  reason: string | null;
};
export type PolicyChoice = {
  id: string;
  available: boolean;
  reasons: Reason[];
};
export type LiveSelection = {
  manifest_id: string;
  workflow: string;
  repetitions: number;
  uncached: boolean;
  model_policy: string;
  /** Only an exact run names its model. */
  model?: string;
};
export type Identity = {
  requested: { model_policy: string; model?: string; priority: number };
  reported_models: string[];
  /** Null unless the queue's own report agrees for every request. */
  executed_model: string | null;
  sha256: string | null;
  exact: { supported: boolean; reasons: Reason[] };
};
export type Spread = {
  known: number;
  unknown: number;
  median: number | null;
  p95: number | null;
};
type Attempt = {
  id: string;
  case_id: string;
  repetition: number;
  state: "pending" | "active" | "complete" | "failed" | "cancelled";
  outcome: string | null;
  raw: string | null;
  output: object | null;
  review: Record<
    "ingredients" | "steps",
    { model_only: number[]; baseline_only: number[] }
  > | null;
  score: {
    passed: boolean;
    ingredient_recall: number | null;
    ingredient_precision: number | null;
    step_recall: number | null;
    step_precision: number | null;
    group_retention: number | null;
  } | null;
  error: Reason | null;
  cached_from: { run_id: string; attempt_id: string } | null;
  job: (Job & { remote_id: string | null; calls: number }) | null;
  active_seconds: number | null;
  queue_seconds: number | null;
};
export type Queued = {
  settings: {
    workflow: string;
    repetitions: number;
    uncached: boolean;
    model_policy: string;
  };
  progress: {
    total: number;
    pending: number;
    active: number;
    complete: number;
    failed: number;
    cancelled: number;
  };
  attention: {
    attempt_id: string;
    case_id: string;
    repetition: number;
    message: string;
  } | null;
  cases: Array<{
    id: string;
    split: string;
    versions: Record<string, string>;
    messages: Array<{ role: string; content: string }>;
    blocked: string | null;
    independent: number;
    consistency: "same" | "changed" | "not_measured";
  }>;
  attempts: Attempt[];
  measurements: {
    independent: number;
    calls: number;
    failures: number;
    active: Spread;
    queue: Spread;
  };
  identity: Identity;
};

export const workflowNames: Record<string, string> = {
  "constrained-selection": "Constrained selection",
  "structured-generation": "Validated generation",
  "hybrid-verification": "Hybrid verification",
};
export const policyNames: Record<string, string> = {
  default: "default model",
  auto: "any model the queue picks",
  exact: "one exact model",
};
/** The most requests one run may send. The server refuses more. */
const REQUEST_LIMIT = 100;
export const consistencyWords = {
  same: "Same in every pass",
  changed: "Changed between passes",
  not_measured: "Not measured",
};

/** A cancelled request the queue has not yet answered about. */
export const awaitingCancel = (queued: Queued) =>
  queued.attempts.some((a) => a.state === "cancelled" && a.job?.cancelling);

function cancelledWords(queued: Queued) {
  if (awaitingCancel(queued)) return "Cancelled. Asking the queue to stop.";
  const jobs = queued.attempts.flatMap((a) =>
    a.state === "cancelled" && a.job ? [a.job] : [],
  );
  if (
    jobs.some(
      (job) =>
        job.problem === "remote_unconfirmed" ||
        job.problem === "uncertain_submission",
    )
  )
    return "Cancelled, but the queue may still run it.";
  if (
    jobs.some(
      (job) =>
        job.problem === "remote_cancelled" ||
        job.problem === "finished_after_cancel",
    )
  )
    return "Cancelled. The queue confirmed it.";
  return "Cancelled. Nothing was waiting at the queue.";
}

export const seconds = (spread: Spread) =>
  (spread.median === null
    ? "Unknown"
    : `median ${spread.median} s, p95 ${spread.p95} s`) +
  ` (${spread.known} known, ${spread.unknown} unknown)`;

function attemptWords(attempt: Attempt) {
  if (attempt.state === "pending") return "Waiting";
  if (attempt.state === "active") return "Running";
  if (attempt.state === "cancelled") return "Cancelled";
  if (attempt.state === "failed")
    return "Failed: " + (attempt.error?.message ?? "No reason reported");
  return attempt.score?.passed ? "Passed" : "Not passed";
}

/** What was asked for. An exact run names its model. */
export const requestedModel = ({ requested }: Identity) =>
  policyNames[requested.model_policy] +
  (requested.model ? `, ${requested.model}` : "");

export function ran(identity: Identity) {
  if (identity.executed_model && identity.sha256)
    return `Ran: ${identity.executed_model}, file ${identity.sha256.slice(0, 12)}, as the queue reported.`;
  const models = identity.reported_models;
  return models.length
    ? `Ran: unknown. The queue reported ${models.join(", ")}, which is not verified.`
    : "Ran: unknown. The queue reported no model.";
}

export function LiveRunForm({
  manifests,
  workflows,
  policies,
  eligible,
  workerAlive,
  starting,
  onStart,
}: {
  manifests: string[];
  workflows: WorkflowChoice[];
  policies: PolicyChoice[];
  eligible: Record<string, number | null>;
  workerAlive: boolean;
  starting: boolean;
  onStart: (selection: LiveSelection) => void;
}) {
  const [chosenManifest, setManifest] = useState("");
  const [workflow, setWorkflow] = useState("");
  const [passes, setPasses] = useState("1");
  const [uncached, setUncached] = useState(true);
  const [policy, setPolicy] = useState("default");
  const [model, setModel] = useState("");
  const exact = policy === "exact";
  const manifest = chosenManifest || manifests[0] || "";
  const chosen = workflows.find((w) => w.id === workflow) ?? workflows[0];
  const repetitions = Number(passes);
  const cases = eligible[manifest];
  const requests = (cases ?? 0) * repetitions;
  const blocked = [
    !chosen?.available && (chosen?.reason ?? "No workflow is available."),
    ...(policies.find((p) => p.id === policy)?.reasons ?? []).map(
      (r) => r.message,
    ),
    exact && !model.trim() && "Write the name of the exact model.",
    typeof cases !== "number" && "The manifest cannot be read.",
    !(Number.isInteger(repetitions) && repetitions >= 1 && repetitions <= 10) &&
      "Choose 1 to 10 passes.",
    requests > REQUEST_LIMIT &&
      `A live run can send at most ${REQUEST_LIMIT} requests. Choose fewer passes.`,
  ].filter((reason): reason is string => !!reason);

  return (
    <fieldset>
      <legend>Live run on local AI</legend>
      <p>Imported cases replay offline only, so they are not offered here.</p>
      <label>
        Manifest for the live run
        <select value={manifest} onChange={(e) => setManifest(e.target.value)}>
          {manifests.map((id) => (
            <option key={id}>{id}</option>
          ))}
        </select>
      </label>
      <label>
        Workflow for the live run
        <select
          value={chosen?.id ?? ""}
          onChange={(e) => setWorkflow(e.target.value)}
        >
          {workflows.map((w) => (
            <option key={w.id} value={w.id}>
              {w.label}
              {w.available ? "" : " (unavailable)"}
            </option>
          ))}
        </select>
      </label>
      <label>
        Passes for the live run (1 to 10)
        <input
          type="number"
          inputMode="numeric"
          min={1}
          max={10}
          value={passes}
          onChange={(e) => setPasses(e.target.value)}
        />
      </label>
      <label>
        <input
          type="checkbox"
          checked={uncached}
          onChange={(e) => setUncached(e.target.checked)}
        />
        Ask again instead of using saved answers, in the live run
      </label>
      <label>
        Model policy for the live run
        <select value={policy} onChange={(e) => setPolicy(e.target.value)}>
          {policies.map((p) => (
            <option key={p.id} value={p.id}>
              {policyNames[p.id] ?? p.id}
              {p.available ? "" : " (unavailable)"}
            </option>
          ))}
        </select>
      </label>
      {exact && (
        <>
          <label>
            Model name, as the queue lists it
            <input
              value={model}
              maxLength={128}
              autoComplete="off"
              onChange={(e) => setModel(e.target.value)}
            />
          </label>
          <p>The queue waits until it can load this model.</p>
        </>
      )}
      {blocked.length === 0 && (
        <p>
          Sends up to {requests} requests with synthetic fixture pages to the
          local queue. Nothing leaves this machine.
        </p>
      )}
      {starting && <p role="status">Sending the start request.</p>}
      <button
        type="button"
        disabled={starting || blocked.length > 0}
        onClick={() =>
          onStart({
            manifest_id: manifest,
            workflow: chosen.id,
            repetitions,
            uncached,
            model_policy: policy,
            ...(exact && { model: model.trim() }),
          })
        }
      >
        Start live run
      </button>
      {blocked.map((reason) => (
        <p role="status" key={reason}>
          {reason}
        </p>
      ))}
      {!workerAlive && <p>The worker is not running.</p>}
    </fieldset>
  );
}

/** The two answers to one uncertain request. `onResolve` sends the chosen one. */
function ResolveAttempt({
  runId,
  attention,
  busy,
  onResolve,
}: {
  runId: string;
  attention: NonNullable<Queued["attention"]>;
  busy: boolean;
  onResolve: (send: () => Promise<unknown>) => void;
}) {
  const { write } = usePanelRequest();
  const resolve = (action: "resubmit" | "fail") =>
    onResolve(() =>
      write(
        `/evaluation-runs/${encodeURIComponent(runId)}/attempts/${encodeURIComponent(attention.attempt_id)}/${action}`,
        "POST",
        {},
      ),
    );
  return (
    <>
      <button
        type="button"
        disabled={busy}
        aria-label={`Send again for ${attention.case_id}, pass ${attention.repetition}`}
        onClick={() => resolve("resubmit")}
      >
        Send again
      </button>
      <button
        type="button"
        disabled={busy}
        aria-label={`Mark as failed for ${attention.case_id}, pass ${attention.repetition}`}
        onClick={() => resolve("fail")}
      >
        Mark as failed
      </button>
    </>
  );
}

export function QueuedRunDetails({
  runId,
  name,
  state,
  queued,
  workerAlive,
  busy,
  onCancel,
  onResolve,
}: {
  runId: string;
  name: string;
  state: string;
  queued: Queued;
  workerAlive: boolean;
  busy: boolean;
  onCancel: () => void;
  onResolve: (send: () => Promise<unknown>) => void;
}) {
  const { progress, attention, measurements, identity } = queued;
  const open = state === "pending" || state === "running";
  // A request that has not finished reports nothing yet, and every later one could still change the model.
  const waiting =
    open &&
    identity.exact.reasons.every(
      (reason) => reason.code === "identity_missing",
    );
  return (
    <>
      <p>
        {progress.complete + progress.failed} of {progress.total} done
        {progress.failed ? `, ${progress.failed} failed` : ""}
      </p>
      {state === "cancelled" && <p role="status">{cancelledWords(queued)}</p>}
      {open && !workerAlive && <p role="status">The worker is not running.</p>}
      {open && attention && (
        <div role="group" aria-label={"Uncertain request in " + name}>
          <p role="alert">
            {attention.case_id}, pass {attention.repetition}:{" "}
            {attention.message}
          </p>
          {/* Each submission of an attempt adds a call, and starts a new decision with new keys. */}
          <ResolveAttempt
            key={
              attention.attempt_id +
              ":" +
              queued.attempts.find((item) => item.id === attention.attempt_id)
                ?.job?.calls
            }
            runId={runId}
            attention={attention}
            busy={busy}
            onResolve={onResolve}
          />
        </div>
      )}
      {open && (
        <button
          type="button"
          disabled={busy}
          aria-label={"Cancel run " + name}
          onClick={onCancel}
        >
          Cancel run
        </button>
      )}
      <ul>
        <li>Requested: {requestedModel(identity)}</li>
        <li>{ran(identity)}</li>
        <li>
          Exact verdict:{" "}
          {waiting
            ? "not known until the run ends."
            : (identity.exact.supported ? "supported. " : "not supported. ") +
              identity.exact.reasons.map((r) => r.message).join(" ")}
        </li>
        <li>Independent answers: {measurements.independent}</li>
        <li>Provider calls: {measurements.calls}</li>
        <li>Failed attempts: {measurements.failures}</li>
        <li>Active time: {seconds(measurements.active)}</li>
        <li>Queue delay: {seconds(measurements.queue)}</li>
      </ul>
      <h4>Cases ({queued.cases.length})</h4>
      <ul>
        {queued.cases.map((item) => (
          <li
            key={item.id}
            aria-label={"Case " + item.id}
            className={
              "queued-case" +
              (item.consistency === "changed" ? " evaluation-changed" : "")
            }
          >
            <strong>{item.id}</strong> · {item.split} ·{" "}
            {consistencyWords[item.consistency]}
            <ul>
              {queued.attempts
                .filter((a) => a.case_id === item.id)
                .map((attempt) => (
                  <li key={attempt.id}>
                    Pass {attempt.repetition}: {attemptWords(attempt)}
                    {attempt.cached_from &&
                      `. Saved answer from run ${attempt.cached_from.run_id.slice(0, 8)}, not an independent repeat`}
                  </li>
                ))}
            </ul>
            <details>
              <summary>Request and answers for {item.id}</summary>
              <ul>
                {Object.entries(item.versions).map(([key, version]) => (
                  <li key={key}>
                    {key}: {version}
                  </li>
                ))}
              </ul>
              {item.messages.map((message) => (
                <pre key={message.role}>{message.content}</pre>
              ))}
              {queued.attempts
                .filter((a) => a.case_id === item.id && a.raw !== null)
                .map((attempt) => (
                  <div key={attempt.id}>
                    <h5>Pass {attempt.repetition} answer</h5>
                    <p>
                      Ingredient recall{" "}
                      {attempt.score?.ingredient_recall ?? "Unavailable"}, step
                      recall {attempt.score?.step_recall ?? "Unavailable"}
                      {attempt.review &&
                        `, ${disputed(attempt.review)} lines disputed`}
                    </p>
                    <p>
                      Active time {attempt.active_seconds ?? "Unknown"}
                      {attempt.active_seconds !== null && " s"}, queue delay{" "}
                      {attempt.queue_seconds ?? "Unknown"}
                      {attempt.queue_seconds !== null && " s"}
                    </p>
                    <pre>{attempt.raw}</pre>
                  </div>
                ))}
            </details>
          </li>
        ))}
      </ul>
    </>
  );
}

const disputed = (review: NonNullable<Attempt["review"]>) =>
  [review.ingredients, review.steps].reduce(
    (total, field) =>
      total + field.model_only.length + field.baseline_only.length,
    0,
  );
