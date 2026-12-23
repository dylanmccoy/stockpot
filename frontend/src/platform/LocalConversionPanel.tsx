import type { Document } from "./api";
import type { Conversion } from "./ConversionReview";
import {
  AnswerSource,
  jobStatus,
  LatestRequest,
  QueueConnection,
  type LocalJob,
  type LocalSettings,
  type Outcomes,
} from "./LocalRequest";
import { usePanelRequest } from "./usePanelRequest";
import { usePoll } from "./usePoll";

/** The review's latest request to the local queue, as the server reports it. */
export type Generation = LocalJob & {
  source_digest: string;
  outcome: "applied" | "abstained" | null;
};
export type LocalQueue = LocalSettings & { can_generate: boolean };
/** Where the last applied proposal came from. */
export type Applied = {
  job_id: string;
  attempt: number;
  input_version: number;
  source_digest: string;
  versions: Record<string, string>;
  requested: { model_policy: string; priority: number };
};

const outcomes = ({ outcome }: Generation): Outcomes => ({
  complete:
    outcome === "abstained"
      ? "No answer. The local model could not tell from these steps. The draft is unchanged."
      : "The local answer was applied to the draft.",
  superseded:
    "The answer was not used because the draft or the recipe changed. Ask again if you still want one.",
});

export const statusText = (generation: Generation) =>
  jobStatus(generation, outcomes(generation));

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
}: {
  review: Conversion;
  /** The screen holds edits the server does not. */
  dirty: boolean;
  /** A draft saved elsewhere is waiting for the cook's choice. */
  choosing: boolean;
  onRequest: () => void;
  onCancel: (jobId: string) => void;
  onPolled: (next: Conversion) => void;
}) {
  const { read } = usePanelRequest();
  const { local, generation, generated } = review;
  const open = review.state === "review";
  const live = !!generation && !generation.done;

  usePoll({
    watch: live ? review.id : null,
    ask: () => read<Conversion>("/engineering-conversions/" + review.id),
    show: onPolled,
  });

  if (!local) return null;
  const why = choosing
    ? "Choose which saved draft to keep first."
    : dirty
      ? "Save the draft first."
      : local.reason;
  return (
    <section aria-label="Local conversion" className="local-request">
      <h3>Local conversion</h3>
      {open && (
        <>
          <QueueConnection
            path={"/engineering-conversions/" + review.id + "/availability"}
            local={local}
          >
            <p>
              The queue runs on this computer. The wording below is sent to it
              unredacted, and it may keep it.
            </p>
          </QueueConnection>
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
        <LatestRequest
          job={generation}
          outcomes={outcomes(generation)}
          open={open}
          warning="Saving a change now means this answer will not be used."
          workerAlive={local.worker.alive}
          onCancel={onCancel}
        />
      )}
      {generated && (
        <AnswerSource
          digest={["Source digest", generated.source_digest, "Draft version"]}
          job={generated}
        />
      )}
    </section>
  );
}
