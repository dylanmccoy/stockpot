import { useState, type ReactNode } from "react";
import type { Job } from "./api";
import { Facts } from "./BundlePanel";
import { Button } from "./parts/Button";
import { More } from "./parts/More";
import { Problem } from "./parts/Section";
import { usePanelRequest } from "./usePanelRequest";

/** One request to the local queue, as the server reports it on the record it belongs to. */
export type LocalJob = Job & {
  attempt: number;
  input_version: number;
  versions: Record<string, string>;
  provider_status: string | null;
  requested: { model_policy: string; priority: number } | null;
  execution: {
    reported_model: string | null;
    queue_seconds: number | null;
    compute_seconds: number | null;
  } | null;
  retries_left: number;
};
/** What a request button needs, from configuration and saved rows. */
export type LocalSettings = {
  configured: boolean;
  destination: string | null;
  reason: string | null;
  worker: { alive: boolean };
};
type Availability = {
  destination: string | null;
  available: boolean;
  message: string;
};
/** The outcomes each kind of request words for itself. */
export type Outcomes = { complete: string; superseded: string };

/** These wait for someone, and can be stopped as well. */
const WAITING = ["uncertain", "needs_attention"];

export function jobStatus(job: LocalJob, outcomes: Outcomes) {
  const reason = job.reason ?? "";
  if (job.cancelling)
    return "Cancelling. Nothing from this request will be used.";
  switch (job.state) {
    case "queued":
      return job.problem === "queue_unreachable"
        ? "Waiting for the local queue to be reachable."
        : "Queued to send.";
    case "sending":
      return "Sending to the local queue.";
    case "submitted":
      if (job.problem === "poll_failed")
        return "Cannot reach the local queue. Still waiting.";
      return job.provider_status === "running"
        ? "Running at the local queue."
        : "Waiting in the local queue.";
    case "complete":
      return outcomes.complete;
    case "uncertain":
      return "Needs attention. The queue may already hold this request. Asking again may run it twice.";
    case "needs_attention":
      return ("Needs attention. " + reason).trim();
    case "cancelled":
      return job.problem === "remote_unconfirmed"
        ? "Request cancelled. The queue did not confirm that it stopped. Nothing from it will be used."
        : "Request cancelled. Nothing from it was used.";
    case "superseded":
      return outcomes.superseded;
    default:
      return (
        (job.problem === "invalid_result"
          ? "The answer was rejected. "
          : "The request failed. ") + reason
      ).trim();
  }
}

const seconds = (value: number | null | undefined) =>
  value === null || value === undefined ? "unknown" : `${value} s`;

/** Where requests go, and one deliberate question about its state. The question sends nothing else. */
export function QueueConnection({
  path,
  local,
  children,
}: {
  path: string;
  local: LocalSettings;
  /** What the queue does with what it gets. */
  children: ReactNode;
}) {
  const [availability, setAvailability] = useState<Availability | null>(null);
  const { read, run, busy, error } = usePanelRequest();
  const test = () =>
    run(async () => {
      setAvailability(null);
      setAvailability(await read<Availability>(path, {}));
    });
  return (
    <>
      <p className="wrap-anywhere">
        Destination: <span>{local.destination || "none configured"}</span>
      </p>
      {children}
      <Button
        className="justify-self-start"
        disabled={!local.configured}
        busy={busy && "Testing the connection…"}
        onClick={() => void test()}
      >
        Test connection to the local queue
      </Button>
      {availability && (
        <p role="status">
          {!availability.available && "Not available. "}
          {availability.message}
        </p>
      )}
      {error && <Problem>{error}</Problem>}
    </>
  );
}

/** How the newest request is doing. */
export function LatestRequest({
  job,
  outcomes,
  open,
  warning,
  workerAlive,
  busy = false,
  cancelling = false,
  onCancel,
}: {
  job: LocalJob;
  outcomes: Outcomes;
  /** The record it belongs to can still change. */
  open: boolean;
  /** What saving a change does to an answer that has not come yet. */
  warning: string;
  workerAlive: boolean;
  busy?: boolean;
  /** Its button is being answered. */
  cancelling?: boolean;
  onCancel: (jobId: string) => void;
}) {
  const live = !job.done;
  return (
    <div
      role="group"
      aria-label="Latest local request"
      className="grid w-full justify-items-start gap-2 rounded-lg border border-line bg-soft p-4 wrap-anywhere"
    >
      <p role="status" className="font-semibold">
        {jobStatus(job, outcomes)}
      </p>
      <p>
        Attempt {job.attempt} · retries left {job.retries_left}
      </p>
      {job.execution && (
        <>
          <p>
            Executed model: unknown
            {job.execution.reported_model
              ? ` (queue reported ${job.execution.reported_model})`
              : ""}
          </p>
          <p>
            Queue delay: {seconds(job.execution.queue_seconds)}. Compute time:{" "}
            {seconds(job.execution.compute_seconds)}.
          </p>
        </>
      )}
      {open && live && <p>{warning}</p>}
      {open && live && !workerAlive && (
        <p>The local worker is not running, so nothing is being sent.</p>
      )}
      {open && (live || WAITING.includes(job.state)) && !job.cancelling && (
        <Button
          disabled={busy}
          busy={cancelling && "Cancelling the request…"}
          onClick={() => onCancel(job.job_id)}
        >
          Cancel the local request
        </Button>
      )}
    </div>
  );
}

/** What an answer was made from and with. */
export function AnswerSource({
  digest,
  job,
}: {
  digest: [label: string, value: string, version: string];
  job: Pick<LocalJob, "input_version" | "attempt" | "versions" | "requested">;
}) {
  const [label, value, version] = digest;
  return (
    <More title="Where the local answer came from" className="w-full">
      <div className="wrap-anywhere">
        <Facts
          rows={[
            [label, value],
            [version, String(job.input_version)],
            ["Attempt", String(job.attempt)],
            [
              "Requested model policy",
              job.requested?.model_policy ?? "unknown",
            ],
            ["Prompt version", job.versions.prompt],
            ["Schema version", job.versions.schema],
            ["Validator version", job.versions.validator],
          ]}
        />
      </div>
    </More>
  );
}
