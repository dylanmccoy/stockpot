import { useEffect, useRef, useState } from "react";
import { request } from "./api";

type Span = { locator: number; text: string };
type Stage = {
  id: string;
  state: string;
  problem: string | null;
  detail: string | null;
  provider_status: string | null;
  remote_cancel: string | null;
  stale: boolean;
  result: {
    abstained: boolean;
    recipes: Array<{ title: Span | null; ingredients: Span[]; steps: Span[] }>;
  } | null;
};
type Check = {
  configured: boolean;
  worker: { alive: boolean };
  stage: Stage | null;
};

const ACTIVE = ["pending", "running", "waiting", "submitted"];
const RETRYABLE = ["failed", "cancelled", "needs_attention"];
const POLL_MS = 3000;

function statusText(stage: Stage) {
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
      return stage.result?.abstained
        ? "No recipe selected. The check abstained."
        : "Check complete.";
    case "cancelled":
      return stage.remote_cancel === "unconfirmed"
        ? "Cancelled. The queue may still run it."
        : "Cancelled.";
    case "needs_attention":
      return stage.problem === "uncertain_submission"
        ? "Needs attention. The queue may or may not have this check. Retrying may run it twice."
        : "Needs attention. The queue no longer knows this job.";
    default:
      return `${stage.state === "skipped" ? "Skipped" : "Failed"}. ${stage.detail ?? ""}`.trim();
  }
}

export function LocalCheckPanel({
  importId,
  revision,
  importState,
  requestFn = request,
}: {
  importId: string;
  revision: string;
  importState: string;
  requestFn?: typeof request;
}) {
  const [check, setCheck] = useState<Check | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const operation = useRef<{ after: string | null; id: string } | null>(null);
  const path = `/imports/${importId}/check`;

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      let again = true;
      try {
        const value = await requestFn<Check>(path);
        if (!active) return;
        setCheck(value);
        setError("");
        again =
          !!value.stage &&
          (ACTIVE.includes(value.stage.state) ||
            value.stage.remote_cancel === "requested");
      } catch (e) {
        if (!active) return;
        setError(e instanceof Error ? e.message : "Could not load the check");
      }
      if (again) timer = setTimeout(load, POLL_MS);
    };
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [path, revision, importState, requestFn, tick]);

  async function act(url: string, body: unknown) {
    setBusy(true);
    setError("");
    try {
      setCheck(await requestFn<Check>(url, "POST", body));
      operation.current = null;
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "The check could not be changed",
      );
    } finally {
      setBusy(false);
      setTick((value) => value + 1);
    }
  }

  function start() {
    const after = check?.stage?.id ?? null;
    // A repeated click or a retried request keeps its key.
    if (operation.current?.after !== after)
      operation.current = { after, id: crypto.randomUUID() };
    void act(path, { operation_id: operation.current.id, after });
  }

  const stage = check?.stage;
  const owed = !!stage && ACTIVE.includes(stage.state);
  return (
    <section aria-label="Local AI check">
      <h3>Local AI check</h3>
      {error && <p role="alert">{error}</p>}
      {check && !check.configured && (
        <p>
          Local AI is not configured. You can review and save this draft without
          it.
        </p>
      )}
      {check?.configured && (
        <p>
          A check sends this source text to the local AI queue on this computer,
          which may keep it. You can save the draft without waiting.
        </p>
      )}
      {stage && <p role="status">{statusText(stage)}</p>}
      {owed && check && !check.worker.alive && (
        <p>The background worker is not running, so nothing will progress.</p>
      )}
      {check?.configured && importState !== "rejected" && (
        <>
          {!stage && (
            <button type="button" disabled={busy} onClick={start}>
              Run local AI check
            </button>
          )}
          {stage && RETRYABLE.includes(stage.state) && (
            <button type="button" disabled={busy} onClick={start}>
              Retry local AI check
            </button>
          )}
        </>
      )}
      {owed && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void act(path + "/cancel", { stage_id: stage.id })}
        >
          Cancel local AI check
        </button>
      )}
      {stage?.result && !stage.result.abstained && (
        <section aria-label="Local AI comparison">
          <h4>Local AI comparison</h4>
          <p>Suggestion only. Your draft is unchanged.</p>
          {stage.stale && <p>Made from an earlier version of this review.</p>}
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
        </section>
      )}
    </section>
  );
}
