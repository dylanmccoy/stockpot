import { useEffect, useId, useRef, useState } from "react";
import {
  readPrivateDraft,
  removePrivateDraft,
  writePrivateDraft,
} from "./draftStorage";
import type { Job } from "./api";
import { useMode } from "./mode";
import { Button } from "./parts/Button";
import { Problem } from "./parts/Section";
import { RegenerateStage } from "./RegenerateStage";
import { tabToken } from "./signIn";
import { errorText, isFinal, usePanelRequest } from "./usePanelRequest";
import { usePoll } from "./usePoll";

type Span = { locator: number; text: string };
type Task = "source-selection" | "supplemental-notes";
type Budget = "calls" | "active_seconds";
type Sides = {
  agreed: number[];
  model_only: number[];
  baseline_only: number[];
};
type Stage = Job & {
  provider_status: string | null;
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
  check: Stage | null;
  notes?: Notes | null;
  guards?: Guards;
  notes_guards?: Guards;
  skip_reason?: string | null;
};
type Extension = {
  operation_id: string;
  job_id: string | null;
  task: Task;
  budget: Budget;
};

const RETRYABLE = ["failed", "cancelled", "needs_attention"];
/** Asking again would fail the same way. */
const UNSENDABLE = ["not_sendable", "unknown_task"];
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

const unsendable = (stage: Stage | Notes) =>
  !!stage.problem && UNSENDABLE.includes(stage.problem);

/** `counts` leaves out how much a limit allows. */
function statusText(stage: Stage | Notes, counts: boolean) {
  switch (stage.state) {
    case "queued":
      return stage.problem === "queue_unreachable"
        ? "Waiting for the local queue to be reachable."
        : "Queued to send.";
    case "sending":
      return "Sending to the local queue.";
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
      return stage.problem === "remote_unconfirmed"
        ? "Cancelled. The queue may still run it."
        : "Cancelled.";
    case "needs_attention":
      if (stage.problem === "uncertain_submission")
        return "Needs attention. The queue may or may not have this check. Retrying may run it twice.";
      if (stage.problem === "unknown_job")
        return "Needs attention. The queue no longer knows this job.";
      if (stage.problem === "limit_reached" && !counts) return "Stopped.";
      return `Stopped. ${stage.reason ?? ""}`.trim();
    default:
      return `${unsendable(stage) ? "Skipped" : "Failed"}. ${stage.reason ?? ""}`.trim();
  }
}

/** Under way. A cancelled check is not, though the queue may still have to answer. */
const running = (stage: Stage | Notes) => !stage.done && !stage.cancelling;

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

/** The same for someone who does not see the limits. */
const DONE: Record<Task, string> = {
  "source-selection":
    "The local AI can do no more for this import. You can check and save this draft without it.",
  "supplemental-notes":
    "The local AI can pick no more notes for this import. You can check and save this draft without them.",
};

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
    <table className="w-full table-fixed border-collapse [&_:is(td,th)]:border [&_:is(td,th)]:border-line [&_:is(td,th)]:p-2 [&_:is(td,th)]:text-left [&_:is(td,th)]:align-top [&_ul]:list-disc [&_ul]:pl-5">
      <caption className="pb-1 text-left font-semibold">
        Conflicting selections
      </caption>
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
  draftId,
  importState,
  onCheck,
  paused = false,
}: {
  importId: string;
  draftId: string;
  importState: string;
  /** Told of the core check with every reply, for a page that shows what it found. */
  onCheck?: (check: Stage | null) => void;
  /** Nobody can see the page now, or the server cannot be reached. */
  paused?: boolean;
}) {
  const stored = `check-extension:${importId}`;
  const about = useId();
  const { dev } = useMode();
  const [check, setCheck] = useState<Check | null>(null);
  const [loadError, setLoadError] = useState("");
  // Kept apart from load errors, so the poll that follows a lost reply does not hide it.
  const { read, write, run, busy, error, setError } = usePanelRequest();
  const [tick, setTick] = useState(0);
  const [extension, setExtension] = useState<Extension | null>(
    () =>
      readPrivateDraft<Extension>(stored, "pending", tabToken())?.value ?? null,
  );
  const path = `/imports/${importId}/check`;
  // A reply for an earlier version of the review changes nothing on screen.
  const version = JSON.stringify([importId, draftId, importState]);
  const shown = useRef(version);
  shown.current = version;

  useEffect(() => setError(""), [setError, version]);

  // Each action asks again at once, since its reply may have been lost.
  usePoll({
    watch: paused ? null : version + tick,
    now: true,
    ask: (signal) => read<Check>(path, undefined, signal),
    show: (value) => {
      setCheck(value);
      onCheck?.(value.check);
      setLoadError("");
      return [value.check, value.notes].some((stage) => stage?.done === false);
    },
    fail: (e) => setLoadError(errorText(e)),
  });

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
    const stage = task === "source-selection" ? check?.check : check?.notes;
    void act(path, {
      job_id: stage?.job_id ?? null,
      ...(task === "source-selection" ? {} : { task }),
    });
  }

  // This route takes no key. Cancelling twice is harmless.
  const cancel = ({ job_id }: Job) =>
    act(path + "/cancel", { operation_id: undefined, job_id });

  function propose(task: Task, budget: Budget) {
    const stage = task === "source-selection" ? check?.check : check?.notes;
    setExtension({
      operation_id: crypto.randomUUID(),
      job_id: stage?.job_id ?? null,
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
    writePrivateDraft(stored, "pending", tabToken(), chosen);
    if (await act(path, { ...chosen, continue: true })) keepStopped();
  }

  const stage = check?.check ?? null;
  const notes = check?.notes ?? null;
  const owed = !!stage && running(stage);
  const notesOwed = !!notes && running(notes);
  const open = importState !== "rejected";
  const off = check?.verification === "disabled";
  const decisions = stage?.decisions;

  /** Past a limit the server only refuses, with the count in its words. */
  const regenerable = (guards: Guards | undefined, current: Stage | Notes) =>
    dev || !stopped(guards, current);

  function actions(task: Task, current: Stage | Notes | null) {
    const guards =
      task === "source-selection" ? check?.guards : check?.notes_guards;
    const reason = stopped(guards, current);
    const underway = !!current && running(current);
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
        {dev && guards && <Limits guards={guards} task={task} />}
        {check?.configured && open && (
          <>
            {(!current ||
              (RETRYABLE.includes(current.state) && !unsendable(current))) && (
              <>
                <Button
                  disabled={busy || !!reason}
                  focusableWhenDisabled
                  aria-describedby={reason ? about + task : undefined}
                  onClick={() => start(task)}
                >
                  {current ? again : first}
                </Button>
                {dev && reason && <p id={about + task}>{reason}</p>}
              </>
            )}
            {!dev && !underway && reason && (
              <p id={about + task}>{DONE[task]}</p>
            )}
            {dev &&
              !underway &&
              !pending &&
              guards?.exhausted.map((budget) => (
                <Button
                  key={budget}
                  disabled={busy}
                  focusableWhenDisabled
                  onClick={() => propose(task, budget)}
                >
                  Extend {LABELS[task]} {budgetName(budget)}
                </Button>
              ))}
          </>
        )}
        {dev && pending && guards && open && (
          <section
            aria-label={`Confirm ${LABELS[task]} extension`}
            className="grid justify-items-start gap-2"
          >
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
            <Button
              look="main"
              disabled={busy}
              focusableWhenDisabled
              onClick={() => void extend(pending)}
            >
              Confirm {LABELS[task]} {budgetName(pending.budget)} extension
            </Button>
            <Button onClick={keepStopped}>Keep {LABELS[task]} stopped</Button>
          </section>
        )}
      </>
    );
  }

  return (
    <section
      data-ui
      aria-label="Local AI check"
      className="grid min-w-0 justify-items-start gap-3 wrap-anywhere"
    >
      <h3 className="text-lg font-bold">Local AI check</h3>
      {loadError && <Problem>{loadError}</Problem>}
      {error && <Problem>{error}</Problem>}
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
      {stage && <p role="status">{statusText(stage, dev)}</p>}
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
        <Button
          disabled={busy}
          focusableWhenDisabled
          onClick={() => void cancel(stage)}
        >
          Cancel local AI check
        </Button>
      )}
      {stage && !owed && open && regenerable(check?.guards, stage) && (
        <RegenerateStage
          importId={importId}
          draftId={draftId}
          stage="source-selection"
          onRegenerated={() => setTick((value) => value + 1)}
        />
      )}
      {stage?.result && !stage.result.abstained && (
        <section
          aria-label="Local AI comparison"
          className="grid w-full gap-2 [&_:is(ol,ul)]:pl-6 [&_ol]:list-decimal [&_ul]:list-disc"
        >
          <h4 className="font-bold">Local AI comparison</h4>
          <p>Suggestion only. Your draft is unchanged.</p>
          {stage.stale && <p>Made from an earlier version of this review.</p>}
          {stage.state !== "complete" && (
            <p>Partial result: only the lines below were validated.</p>
          )}
          {stage.result.recipes.map((recipe, index) => (
            <div key={index}>
              <h5 className="font-semibold">
                {recipe.title?.text ?? "Untitled selection"}
              </h5>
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
        <section
          aria-label="Supplemental notes"
          className="grid w-full justify-items-start gap-2"
        >
          <h4 className="font-bold">Supplemental notes</h4>
          <p>
            Advice picked from the page. It is not part of the recipe steps.
          </p>
          {notes && <p role="status">Notes: {statusText(notes, dev)}</p>}
          {notes?.input_changed && (
            <p>The inputs of these notes changed since they were picked.</p>
          )}
          {notes?.result &&
            (notes.result.notes.length ? (
              <ul className="list-disc pl-6">
                {notes.result.notes.map((line) => (
                  <li key={line.locator}>{line.text}</li>
                ))}
              </ul>
            ) : (
              <p>No notes found.</p>
            ))}
          {actions("supplemental-notes", notes)}
          {notesOwed && (
            <Button
              disabled={busy}
              focusableWhenDisabled
              onClick={() => void cancel(notes)}
            >
              Cancel supplemental notes
            </Button>
          )}
          {notes &&
            !notesOwed &&
            open &&
            regenerable(check?.notes_guards, notes) && (
              <RegenerateStage
                importId={importId}
                draftId={draftId}
                stage="supplemental-notes"
                onRegenerated={() => setTick((value) => value + 1)}
              />
            )}
        </section>
      )}
    </section>
  );
}
