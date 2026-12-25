import { useState, type ReactNode } from "react";
import type { Job } from "./api";
import { Button } from "./parts/Button";
import { Card } from "./parts/Card";
import { Checkbox } from "./parts/Checkbox";
import { Input, Select } from "./parts/Field";
import { More } from "./parts/More";
import { Tag } from "./parts/Tag";
import { usePanelRequest } from "./usePanelRequest";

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

/** One case of a run or a comparison. A sign marks one that changed, beside the words that say so. */
export const CaseRow = ({
  name,
  changed,
  title,
  children,
}: {
  name: string;
  changed: boolean;
  title: ReactNode;
  children: ReactNode;
}) => (
  <li aria-label={name} className="grid gap-1 border-t border-line pt-3">
    <div className="flex items-start gap-2">
      {changed && (
        <span aria-hidden="true" className="flex-none">
          <Tag strong>≠</Tag>
        </span>
      )}
      <p>{title}</p>
    </div>
    {children}
  </li>
);

/** A prompt or an answer, exactly as it was. Many are one long line. */
const Exact = ({ children }: { children: string }) => (
  <pre className="rounded-md border border-line bg-soft p-3 font-sans text-sm wrap-anywhere whitespace-pre-wrap">
    {children}
  </pre>
);

export function LiveRunForm({
  manifests,
  workflows,
  policies,
  eligible,
  workerAlive,
  starting,
  problem,
  onStart,
}: {
  manifests: string[];
  workflows: WorkflowChoice[];
  policies: PolicyChoice[];
  eligible: Record<string, number | null>;
  workerAlive: boolean;
  starting: boolean;
  /** Why the last start did not work. */
  problem: ReactNode;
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
    <Card className="p-4 md:p-5">
      <fieldset className="grid justify-items-start gap-4">
        <legend className="mb-2">
          <h2 className="text-xl leading-snug font-bold">
            Live run on local AI
          </h2>
        </legend>
        <p>Imported cases replay offline only, so they are not offered here.</p>
        <Select
          label="Manifest for the live run"
          className="w-full"
          value={manifest}
          onChange={(e) => setManifest(e.target.value)}
        >
          {manifests.map((id) => (
            <option key={id}>{id}</option>
          ))}
        </Select>
        <Select
          label="Workflow for the live run"
          className="w-full"
          value={chosen?.id ?? ""}
          onChange={(e) => setWorkflow(e.target.value)}
        >
          {workflows.map((w) => (
            <option key={w.id} value={w.id}>
              {w.label}
              {w.available ? "" : " (unavailable)"}
            </option>
          ))}
        </Select>
        <Input
          label="Passes for the live run (1 to 10)"
          className="w-full"
          type="number"
          inputMode="numeric"
          min={1}
          max={10}
          value={passes}
          onChange={(e) => setPasses(e.target.value)}
        />
        <Checkbox
          checked={uncached}
          onChange={(e) => setUncached(e.target.checked)}
        >
          Ask again instead of using saved answers, in the live run
        </Checkbox>
        <Select
          label="Model policy for the live run"
          className="w-full"
          value={policy}
          onChange={(e) => setPolicy(e.target.value)}
        >
          {policies.map((p) => (
            <option key={p.id} value={p.id}>
              {policyNames[p.id] ?? p.id}
              {p.available ? "" : " (unavailable)"}
            </option>
          ))}
        </Select>
        {exact && (
          <Input
            label="Model name, as the queue lists it"
            hint="The queue waits until it can load this model."
            className="w-full"
            value={model}
            maxLength={128}
            autoComplete="off"
            onChange={(e) => setModel(e.target.value)}
          />
        )}
        {blocked.length === 0 && (
          <p>
            Sends up to {requests} requests with synthetic fixture pages to the
            local queue. Nothing leaves this machine.
          </p>
        )}
        {starting && <p role="status">Sending the start request.</p>}
        <Button
          look="main"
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
        </Button>
        {blocked.map((reason) => (
          <p role="status" key={reason}>
            {reason}
          </p>
        ))}
        {!workerAlive && <p>The worker is not running.</p>}
        {problem}
      </fieldset>
    </Card>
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
    <div className="flex flex-wrap gap-2">
      <Button
        disabled={busy}
        aria-label={`Send again for ${attention.case_id}, pass ${attention.repetition}`}
        onClick={() => resolve("resubmit")}
      >
        Send again
      </Button>
      <Button
        look="danger"
        disabled={busy}
        aria-label={`Mark as failed for ${attention.case_id}, pass ${attention.repetition}`}
        onClick={() => resolve("fail")}
      >
        Mark as failed
      </Button>
    </div>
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
        <Card
          tone="notice"
          role="group"
          aria-label={"Uncertain request in " + name}
          className="grid gap-3 p-4"
        >
          <p role="alert" className="font-semibold">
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
        </Card>
      )}
      {open && (
        <Button
          look="danger"
          className="justify-self-start"
          disabled={busy}
          aria-label={"Cancel run " + name}
          onClick={onCancel}
        >
          Cancel run
        </Button>
      )}
      <ul className="grid gap-1">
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
      <h4 className="text-lg font-bold">Cases ({queued.cases.length})</h4>
      <ul className="grid gap-3">
        {queued.cases.map((item) => (
          <CaseRow
            key={item.id}
            name={"Case " + item.id}
            changed={item.consistency === "changed"}
            title={
              <>
                <strong className="font-bold">{item.id}</strong> · {item.split}{" "}
                · {consistencyWords[item.consistency]}
              </>
            }
          >
            <ul className="grid gap-1">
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
            <More title={"Request and answers for " + item.id}>
              <ul className="grid gap-1">
                {Object.entries(item.versions).map(([key, version]) => (
                  <li key={key}>
                    {key}: {version}
                  </li>
                ))}
              </ul>
              {item.messages.map((message) => (
                <Exact key={message.role}>{message.content}</Exact>
              ))}
              {queued.attempts
                .filter((a) => a.case_id === item.id && a.raw !== null)
                .map((attempt) => (
                  <div key={attempt.id} className="grid gap-2">
                    <h5 className="text-base font-semibold">
                      Pass {attempt.repetition} answer
                    </h5>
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
                    <Exact>{attempt.raw!}</Exact>
                  </div>
                ))}
            </More>
          </CaseRow>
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
