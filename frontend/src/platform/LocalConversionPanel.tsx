import { useEffect, useRef, useState } from "react";
import type { Document } from "./api";
import type { Conversion } from "./ConversionReview";
import { useGuardedRequest } from "./useGuardedRequest";
import "./LocalConversionPanel.css";

/** The review's latest request to the local queue, as the server reports it. */
export type Generation = {
  job_id: string;
  state:
    | "queued"
    | "sending"
    | "submitted"
    | "uncertain"
    | "needs_attention"
    | "complete"
    | "failed"
    | "cancelled"
    | "superseded";
  attempt: number;
  input_version: number;
  source_digest: string;
  versions: Record<string, string>;
  outcome: "applied" | "abstained" | null;
  problem: string | null;
  reason: string | null;
  provider_status: string | null;
  cancelling: boolean;
  requested: { model_policy: string; priority: number } | null;
  execution: {
    reported_model: string | null;
    queue_seconds: number | null;
    compute_seconds: number | null;
  } | null;
  retries_left: number;
};
/** What the request button needs, from configuration and saved rows. */
export type LocalQueue = {
  configured: boolean;
  destination: string | null;
  reason: string | null;
  can_generate: boolean;
  worker: { alive: boolean };
};
/** Where the last applied proposal came from. */
export type Applied = {
  job_id: string;
  attempt: number;
  input_version: number;
  source_digest: string;
  versions: Record<string, string>;
  requested: { model_policy: string; priority: number };
};
type Availability = {
  destination: string | null;
  available: boolean;
  message: string;
};

const LIVE = ["queued", "sending", "submitted"];
const STOPPABLE = [...LIVE, "uncertain", "needs_attention"];
const POLL_MS = 3000;

export function statusText(generation: Generation) {
  const reason = generation.reason ?? "";
  if (generation.cancelling)
    return "Cancelling. Nothing from this request will be used.";
  switch (generation.state) {
    case "queued":
      return generation.problem === "queue_unreachable"
        ? "Waiting for the local queue to be reachable."
        : "Queued to send.";
    case "sending":
      return "Sending to the local queue.";
    case "submitted":
      if (generation.problem === "poll_failed")
        return "Cannot reach the local queue. Still waiting.";
      return generation.provider_status === "running"
        ? "Running at the local queue."
        : "Waiting in the local queue.";
    case "complete":
      return generation.outcome === "abstained"
        ? "No proposal. The local model could not tell from these steps. The draft is unchanged."
        : "The local answer was applied to the draft.";
    case "uncertain":
      return "Needs attention. The queue may already hold this request. Asking again may run it twice.";
    case "needs_attention":
      return ("Needs attention. " + reason).trim();
    case "cancelled":
      return generation.problem === "remote_unconfirmed"
        ? "Request cancelled. The queue did not confirm that it stopped. Nothing from it will be used."
        : "Request cancelled. Nothing from it was used.";
    case "superseded":
      return "The answer was not used because the draft or the recipe changed. Ask again if you still want one.";
    default:
      return (
        (generation.problem === "invalid_result"
          ? "The answer was rejected. "
          : "The request failed. ") + reason
      ).trim();
  }
}

const seconds = (value: number | null | undefined) =>
  value === null || value === undefined ? "unknown" : `${value} s`;

/** The words that leave the screen for the queue, in the order the source has them. */
function Sent({ source }: { source: Document }) {
  const groups = [
    ...(source.ingredient_groups ?? []),
    ...(source.instruction_groups ?? []),
  ];
  return (
    <>
      <p>
        Sent: the title{groups.length ? ", the group titles" : ""}, the
        ingredient lines and the steps, each with its ID, and why an earlier
        answer was rejected.
      </p>
      <p>
        <strong>{source.title}</strong>
      </p>
      {!!groups.length && (
        <p>Groups: {groups.map((group) => group.title).join(", ")}</p>
      )}
      <ul aria-label="Ingredient lines to send">
        {source.ingredients.map((line) => (
          <li key={line.id}>{line.text}</li>
        ))}
      </ul>
      <ol aria-label="Steps to send">
        {source.steps.map((line) => (
          <li key={line.id}>{line.text}</li>
        ))}
      </ol>
    </>
  );
}

export function LocalConversionPanel({
  review,
  dirty,
  choosing,
  onRequest,
  onCancel,
  onPolled,
  onUnauthorized,
}: {
  review: Conversion;
  /** The screen holds edits the server does not. */
  dirty: boolean;
  /** A draft saved elsewhere is waiting for the cook's choice. */
  choosing: boolean;
  onRequest: () => void;
  onCancel: (jobId: string) => void;
  onPolled: (next: Conversion) => void;
  onUnauthorized: () => void;
}) {
  const [availability, setAvailability] = useState<Availability | null>(null);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState("");
  const { send } = useGuardedRequest(onUnauthorized);
  const polling = useRef(false);
  const receive = useRef(onPolled);
  receive.current = onPolled;
  const read = useRef(send);
  read.current = send;
  const { local, generation, generated } = review;
  const open = review.state === "review";
  const live = !!generation && LIVE.includes(generation.state);

  useEffect(() => {
    if (!live) return;
    const timer = setInterval(async () => {
      if (polling.current) return;
      polling.current = true;
      try {
        const next = await read.current<Conversion>(
          "/conversions/" + review.id,
        );
        if (next) receive.current(next);
      } catch {
        // The next poll tries again, and the saved state is unchanged meanwhile.
      } finally {
        polling.current = false;
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [live, review.id]);

  async function test() {
    setTesting(true);
    setError("");
    setAvailability(null);
    try {
      setAvailability(
        await send<Availability>(
          "/conversions/" + review.id + "/availability",
          "POST",
          {},
        ),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
    } finally {
      setTesting(false);
    }
  }

  if (!local) return null;
  const why = choosing
    ? "Choose which saved draft to keep first."
    : dirty
      ? "Save the draft first."
      : local.reason;
  const execution = generation?.execution;
  return (
    <section aria-label="Local conversion" className="local-conversion">
      <h3>Local conversion</h3>
      {open && (
        <>
          <p>
            Destination:{" "}
            {local.destination ? (
              <span className="source-digest">{local.destination}</span>
            ) : (
              "none configured"
            )}
          </p>
          <p>
            The queue runs on this computer. The wording below is sent to it
            unredacted, and it may keep it.
          </p>
          <button
            type="button"
            disabled={testing || !local.configured}
            onClick={() => void test()}
          >
            Test connection to the local queue
          </button>
          {testing && <p role="status">Testing the connection.</p>}
          {availability && (
            <p role="status">
              {availability.available ? "Available. " : "Not available. "}
              {availability.message}
            </p>
          )}
          {error && <p role="alert">{error}</p>}
          <h4>
            Selected source · revision {review.provenance.revision_number}
          </h4>
          <Sent source={review.source} />
          <button
            type="button"
            disabled={!!why}
            aria-describedby={why ? "local-conversion-why" : undefined}
            onClick={onRequest}
          >
            Request a local conversion
          </button>
          {why && <p id="local-conversion-why">Request unavailable: {why}</p>}
        </>
      )}
      {generation && (
        <div role="group" aria-label="Latest local request">
          <p role="status">{statusText(generation)}</p>
          <p>
            Attempt {generation.attempt} · retries left{" "}
            {generation.retries_left}
          </p>
          {execution && (
            <>
              <p>
                Executed model: unknown
                {execution.reported_model
                  ? ` (queue reported ${execution.reported_model})`
                  : ""}
              </p>
              <p>
                Queue delay: {seconds(execution.queue_seconds)}. Compute time:{" "}
                {seconds(execution.compute_seconds)}.
              </p>
            </>
          )}
          {open && live && (
            <p>Saving a change now means this answer will not be used.</p>
          )}
          {open && live && !local.worker.alive && (
            <p>The local worker is not running, so nothing is being sent.</p>
          )}
          {open &&
            STOPPABLE.includes(generation.state) &&
            !generation.cancelling && (
              <button type="button" onClick={() => onCancel(generation.job_id)}>
                Cancel the local request
              </button>
            )}
        </div>
      )}
      {generated && (
        <details>
          <summary>Where the local proposal came from</summary>
          <dl className="source-digest">
            <dt>Source digest</dt>
            <dd>{generated.source_digest}</dd>
            <dt>Review version</dt>
            <dd>{generated.input_version}</dd>
            <dt>Attempt</dt>
            <dd>{generated.attempt}</dd>
            <dt>Requested model policy</dt>
            <dd>{generated.requested.model_policy}</dd>
            <dt>Prompt version</dt>
            <dd>{generated.versions.prompt}</dd>
            <dt>Schema version</dt>
            <dd>{generated.versions.schema}</dd>
            <dt>Validator version</dt>
            <dd>{generated.versions.validator}</dd>
          </dl>
        </details>
      )}
    </section>
  );
}
