import { useEffect, useRef, useState } from "react";
import {
  readPrivateDraft,
  removePrivateDraft,
  writePrivateDraft,
} from "./draftStorage";
import { RegenerateStage } from "./RegenerateStage";
import { errorText, isFinal, usePanelRequest } from "./usePanelRequest";
import "./LocalCheckPanel.css";

type Span = { locator: number; text: string };
type Task = "source-selection" | "supplemental-notes";
type Budget = "calls" | "active_seconds";
type Sides = {
  agreed: number[];
  model_only: number[];
  baseline_only: number[];
};
type Stage = {
  id: string;
  state: string;
  problem: string | null;
  detail: string | null;
  provider_status: string | null;
  remote_cancel: string | null;
  stale: boolean;
  input_changed?: boolean;
  card?: number | null;
  decisions?: Record<string, { state: string }> | null;
  comparison?: { ingredients: Sides; steps: Sides } | null;
  comparison_spans?: Span[];
  result: {
    abstained: boolean;
    recipes: Array<{
      title: Span | null;
      ingredients: Span[];
      steps: Span[];
    }>;
  } | null;
};
type Notes = Omit<Stage, "result"> & { result: { notes: Span[] } | null };
type Guards = {
  calls: { used: number; limit: number };
  attempts: { used: number; limit: number };
  active_seconds: number | null;
  active_limit_seconds: number;
  measured_seconds: number;
  exhausted: Budget[];
  extension: Record<Budget, number>;
};
type Check = {
  configured: boolean;
  verification?: string | null;
  worker: { alive: boolean };
  stage: Stage | null;
  notes?: Notes | null;
  guards?: Guards;
  notes_guards?: Guards;
  skip_reason?: string | null;
};
type Extension = {
  operation_id: string;
  after: string | null;
  task: Task;
  budget: Budget;
};

const ACTIVE = ["pending", "running", "waiting", "submitted"];
const RETRYABLE = ["failed", "cancelled", "needs_attention"];
const POLL_MS = 3000;
const LABELS: Record<Task, string> = {
  "source-selection": "core check",
  "supplemental-notes": "notes",
};
const DECIDED: Record<string, string> = {
  selected: "found",
  unknown: "unknown",
  invalid: "invalid",
};
const SKIPPED: Record<string, string> = {
  confident_draft:
    "No check was queued: the policy checks only uncertain drafts, and this one is complete.",
  regenerated: "No automatic check runs on a regenerated draft.",
};

function statusText(stage: Stage | Notes) {
  switch (stage.state) {
    case "pending":
      return "Queued to send.";
    case "running":
      return "Sending to the local queue.";
    case "waiting":
      return "Waiting for the local queue to be reachable.";
    case "submitted":
      if (stage.problem === "poll_failed")
        return "Cannot reach the local queue. Still waiting.";
      return stage.provider_status === "running"
        ? "Running on the local queue."
        : "Waiting in the local queue.";
    case "complete":
      return stage.result &&
        "abstained" in stage.result &&
        stage.result.abstained
        ? "No recipe selected. The check abstained."
        : "Check complete.";
    case "cancelled":
      return stage.remote_cancel === "unconfirmed"
        ? "Cancelled. The queue may still run it."
        : "Cancelled.";
    case "needs_attention":
      if (stage.problem === "uncertain_submission")
        return "Needs attention. The queue may or may not have this check. Retrying may run it twice.";
      if (stage.problem === "unknown_job")
        return "Needs attention. The queue no longer knows this job.";
      return `Stopped. ${stage.detail ?? ""}`.trim();
    default:
      return `${stage.state === "skipped" ? "Skipped" : "Failed"}. ${stage.detail ?? ""}`.trim();
  }
}

const minutes = (seconds: number) => Math.round((seconds / 60) * 10) / 10;

function budgetName(budget: Budget) {
  return budget === "calls" ? "calls" : "active time";
}

function amount(budget: Budget, value: number) {
  return budget === "calls"
    ? `${value} queue calls`
    : `${minutes(value)} minutes of active time`;
}

/** Whether a further request would be a retry that no extension allows. */
function outOfRetries(guards: Guards, stage: Stage | Notes | null) {
  return (
    !!stage &&
    stage.state !== "complete" &&
    // Changed inputs start a new set of attempts.
    !stage.input_changed &&
    // An unsent or uncertain request is sent again under its own attempt.
    stage.problem !== "uncertain_submission" &&
    stage.problem !== "limit_reached" &&
    guards.attempts.used >= guards.attempts.limit
  );
}

/** Why a further request for this task would be refused, or null. */
function stopped(guards: Guards | undefined, stage: Stage | Notes | null) {
  if (!guards) return null;
  if (outOfRetries(guards, stage))
    return `${guards.attempts.limit} attempts used. Retries cannot be extended.`;
  if (guards.exhausted.length)
    return `Limit reached: ${guards.exhausted.map(budgetName).join(" and ")}. Extend it to continue.`;
  return null;
}

function Limits({ guards, task }: { guards: Guards; task: Task }) {
  const limit = minutes(guards.active_limit_seconds);
  return (
    <p>
      {LABELS[task] === "notes" ? "Notes" : "Core check"} limits: calls{" "}
      {guards.calls.used} of {guards.calls.limit} for this import · attempts{" "}
      {guards.attempts.used} of {guards.attempts.limit} ·{" "}
      {guards.active_seconds === null
        ? `active time unknown, at least ${minutes(guards.measured_seconds)} of ${limit} minutes measured`
        : `active time ${minutes(guards.active_seconds)} of ${limit} minutes`}
    </p>
  );
}

function Comparison({ stage }: { stage: Stage }) {
  const { comparison, comparison_spans: spans } = stage;
  if (!comparison || !spans) return null;
  const fields = ["ingredients", "steps"] as const;
  const differs = fields.some(
    (field) =>
      comparison[field].model_only.length ||
      comparison[field].baseline_only.length,
  );
  if (!differs) return <p>Local AI selected the same lines as extraction.</p>;
  const text = new Map(spans.map((span) => [span.locator, span.text]));
  const side = (field: "ingredients" | "steps", only: keyof Sides) =>
    [...comparison[field].agreed, ...comparison[field][only]]
      .sort((a, b) => a - b)
      .map((locator) => (
        <li key={locator}>
          {text.get(locator)}
          {comparison[field][only].includes(locator) && (
            <strong> (only here)</strong>
          )}
        </li>
      ));
  return (
    <table className="check-comparison">
      <caption>Conflicting selections</caption>
      <thead>
        <tr>
          <th scope="col">Extraction</th>
          <th scope="col">Local AI</th>
        </tr>
      </thead>
      <tbody>
        {fields.map((field) => (
          <tr key={field}>
            <td>
              <p>{field === "ingredients" ? "Ingredients" : "Steps"}</p>
              <ul>{side(field, "baseline_only")}</ul>
            </td>
            <td>
              <p>{field === "ingredients" ? "Ingredients" : "Steps"}</p>
              <ul>{side(field, "model_only")}</ul>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function LocalCheckPanel({
  importId,
  revision,
  importState,
}: {
  importId: string;
  revision: string;
  importState: string;
}) {
  const stored = `check-extension:${importId}`;
  const [check, setCheck] = useState<Check | null>(null);
  const [loadError, setLoadError] = useState("");
  // Kept apart from load errors, so the poll that follows a lost reply does not hide it.
  const { read, write, run, busy, error, setError } = usePanelRequest();
  const [tick, setTick] = useState(0);
  const [extension, setExtension] = useState<Extension | null>(
    () =>
      readPrivateDraft<Extension>(
        stored,
        "pending",
        sessionStorage.getItem("platform-token"),
      )?.value ?? null,
  );
  const path = `/imports/${importId}/check`;
  // A reply for an earlier version of the review changes nothing on screen.
  const version = JSON.stringify([importId, revision, importState]);
  const shown = useRef(version);
  shown.current = version;

  useEffect(() => setError(""), [setError, version]);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      let again = true;
      try {
        const value = await read<Check>(path);
        if (!active || !value) return;
        setCheck(value);
        setLoadError("");
        again = [value.stage, value.notes].some(
          (stage) =>
            !!stage &&
            (ACTIVE.includes(stage.state) ||
              stage.remote_cancel === "requested"),
        );
      } catch (e) {
        if (!active) return;
        setLoadError(errorText(e));
      }
      if (again) timer = setTimeout(load, POLL_MS);
    };
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [path, version, read, tick]);

  /** True when the server settled it, so the request needs no repeat. */
  async function act(url: string, body: object) {
    let settled = false;
    const current = () => version === shown.current;
    await run(async () => {
      try {
        const value = await write<Check>(url, "POST", body);
        if (!value) return;
        settled = true;
        if (current()) setCheck(value);
      } catch (e) {
        settled = isFinal(e);
        if (current()) throw e;
      } finally {
        setTick((value) => value + 1);
      }
    });
    return settled;
  }

  function start(task: Task) {
    const stage = task === "source-selection" ? check?.stage : check?.notes;
    void act(path, {
      after: stage?.id ?? null,
      ...(task === "source-selection" ? {} : { task }),
    });
  }

  // This route takes no key. Cancelling twice is harmless.
  const cancel = ({ id }: { id: string }) =>
    act(path + "/cancel", { operation_id: undefined, stage_id: id });

  function propose(task: Task, budget: Budget) {
    const stage = task === "source-selection" ? check?.stage : check?.notes;
    setExtension({
      operation_id: crypto.randomUUID(),
      after: stage?.id ?? null,
      task,
      budget,
    });
  }

  function keepStopped() {
    removePrivateDraft(stored, "pending");
    setExtension(null);
  }

  async function extend(chosen: Extension) {
    // Kept until answered, so a reload repeats the same request.
    writePrivateDraft(
      stored,
      "pending",
      sessionStorage.getItem("platform-token"),
      chosen,
    );
    if (await act(path, { ...chosen, continue: true })) keepStopped();
  }

  const stage = check?.stage ?? null;
  const notes = check?.notes ?? null;
  const owed = !!stage && ACTIVE.includes(stage.state);
  const notesOwed = !!notes && ACTIVE.includes(notes.state);
  const open = importState !== "rejected";
  const off = check?.verification === "disabled";
  const decisions = stage?.decisions;

  function actions(task: Task, current: Stage | Notes | null) {
    const guards =
      task === "source-selection" ? check?.guards : check?.notes_guards;
    const reason = stopped(guards, current);
    const running = !!current && ACTIVE.includes(current.state);
    const pending = extension?.task === task ? extension : null;
    const first =
      task === "source-selection"
        ? "Run local AI check"
        : "Get supplemental notes";
    const again =
      task === "source-selection"
        ? "Retry local AI check"
        : "Retry supplemental notes";
    return (
      <>
        {guards && <Limits guards={guards} task={task} />}
        {check?.configured && open && (
          <>
            {(!current || RETRYABLE.includes(current.state)) && (
              <>
                <button
                  type="button"
                  disabled={busy || !!reason}
                  onClick={() => start(task)}
                >
                  {current ? again : first}
                </button>
                {reason && <p>{reason}</p>}
              </>
            )}
            {!running &&
              !pending &&
              guards?.exhausted.map((budget) => (
                <button
                  key={budget}
                  type="button"
                  disabled={busy}
                  onClick={() => propose(task, budget)}
                >
                  Extend {LABELS[task]} {budgetName(budget)}
                </button>
              ))}
          </>
        )}
        {pending && guards && open && (
          <section aria-label={`Confirm ${LABELS[task]} extension`}>
            <p>
              Adds {amount(pending.budget, guards.extension[pending.budget])} to
              the {LABELS[task]} only. Attempts, calls and measured time are
              kept.
            </p>
            <p>
              {outOfRetries(guards, current)
                ? "Nothing is sent: the attempts for this check are used up, and retries cannot be extended."
                : guards.exhausted.length > 1
                  ? "Nothing is sent while another limit is reached."
                  : `Confirming also queues the ${LABELS[task]} again, which sends ${typeof current?.card === "number" ? "saved text of this recipe card, and the text around it if needed," : "this source text"} to the local AI queue on this computer.`}
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={() => void extend(pending)}
            >
              Confirm {LABELS[task]} {budgetName(pending.budget)} extension
            </button>
            <button type="button" onClick={keepStopped}>
              Keep {LABELS[task]} stopped
            </button>
          </section>
        )}
      </>
    );
  }

  return (
    <section className="local-check" aria-label="Local AI check">
      <h3>Local AI check</h3>
      {loadError && <p role="alert">{loadError}</p>}
      {error && <p role="alert">{error}</p>}
      {check && !check.configured && (
        <p>
          {off
            ? "Local AI checks are turned off, so no new check can start. Requests already queued stay queued until you cancel them."
            : "Local AI is not configured."}{" "}
          You can review and save this draft without it.
        </p>
      )}
      {check?.configured && (
        <>
          <p>
            A check sends this source text to the local AI queue on this
            computer, which may keep it. You can save the draft without waiting.
          </p>
          <p>
            If verification is turned off, requests already queued stay queued.
            Cancel them first.
          </p>
        </>
      )}
      {!stage && check?.skip_reason && <p>{SKIPPED[check.skip_reason]}</p>}
      {stage && <p role="status">{statusText(stage)}</p>}
      {stage?.input_changed && (
        <p>The inputs of this check changed since it ran.</p>
      )}
      {decisions && (
        <p>
          Decisions:{" "}
          {Object.entries(decisions)
            .map(([field, { state }]) => `${field} ${DECIDED[state] ?? state}`)
            .join(" · ")}
        </p>
      )}
      {(owed || notesOwed) && check && !check.worker.alive && (
        <p>The background worker is not running, so nothing will progress.</p>
      )}
      {actions("source-selection", stage)}
      {owed && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void cancel(stage)}
        >
          Cancel local AI check
        </button>
      )}
      {stage && !owed && open && (
        <RegenerateStage
          importId={importId}
          revision={revision}
          stage="source-selection"
          onRegenerated={() => setTick((value) => value + 1)}
        />
      )}
      {stage?.result && !stage.result.abstained && (
        <section aria-label="Local AI comparison">
          <h4>Local AI comparison</h4>
          <p>Suggestion only. Your draft is unchanged.</p>
          {stage.stale && <p>Made from an earlier version of this review.</p>}
          {stage.state !== "complete" && (
            <p>Partial result: only the lines below were validated.</p>
          )}
          {stage.result.recipes.map((recipe, index) => (
            <div key={index}>
              <h5>{recipe.title?.text ?? "Untitled selection"}</h5>
              <p>Ingredients</p>
              <ul>
                {recipe.ingredients.map((line) => (
                  <li key={line.locator}>{line.text}</li>
                ))}
              </ul>
              <p>Steps</p>
              <ol>
                {recipe.steps.map((line) => (
                  <li key={line.locator}>{line.text}</li>
                ))}
              </ol>
            </div>
          ))}
          <Comparison stage={stage} />
        </section>
      )}
      {check && (check.configured || notes) && (
        <section aria-label="Supplemental notes">
          <h4>Supplemental notes</h4>
          <p>
            Advice picked from the page. It is not part of the recipe steps.
          </p>
          {notes && <p role="status">Notes: {statusText(notes)}</p>}
          {notes?.input_changed && (
            <p>The inputs of these notes changed since they were picked.</p>
          )}
          {notes?.result &&
            (notes.result.notes.length ? (
              <ul>
                {notes.result.notes.map((line) => (
                  <li key={line.locator}>{line.text}</li>
                ))}
              </ul>
            ) : (
              <p>No notes found.</p>
            ))}
          {actions("supplemental-notes", notes)}
          {notesOwed && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void cancel(notes)}
            >
              Cancel supplemental notes
            </button>
          )}
          {notes && !notesOwed && open && (
            <RegenerateStage
              importId={importId}
              revision={revision}
              stage="supplemental-notes"
              onRegenerated={() => setTick((value) => value + 1)}
            />
          )}
        </section>
      )}
    </section>
  );
}
