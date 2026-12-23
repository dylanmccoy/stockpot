import { useEffect, useRef } from "react";
import {
  AnswerSource,
  LatestRequest,
  QueueConnection,
  type LocalJob,
  type LocalSettings,
  type Outcomes,
} from "./LocalRequest";
import {
  assemble,
  decided,
  settled,
  type Action,
  type Decision,
  type Decisions,
  type Span,
} from "./pageReading";
import { PictureRegion } from "./StoredPicture";
import { usePanelRequest } from "./usePanelRequest";
import { usePoll } from "./usePoll";
import { useRecoverableDraft } from "./useRecoverableDraft";
import "./RecognitionPanel.css";

/** The image's latest request to have its page read. */
export type Recognition = LocalJob & {
  image_digest: string;
  outcome: "read" | "abstained" | null;
  reading: {
    spans: Span[];
    /** Null until the reading is accepted. */
    decisions: Array<Decision & { span_id: string }> | null;
    accepted_version: number | null;
  } | null;
};
export type RecognitionSettings = LocalSettings & {
  images: boolean;
  can_recognize: boolean;
};
/** The stored page and what the server knows about reading it. */
export type RecognizedPage = {
  id: string;
  width: number;
  height: number;
  recognition: Recognition | null;
  local: RecognitionSettings;
};
/** What the panel tells the screen around it. */
type Report = {
  /** Asks the server for the page's state again. */
  onLook: () => Promise<unknown>;
  /** Shows what a refused write means for the text, then throws the error to show here. */
  onRefused: (e: unknown) => Promise<never>;
  onAccepted: () => Promise<void>;
};

const outcomes = ({ outcome }: Recognition): Outcomes => ({
  complete:
    outcome === "abstained"
      ? "No reading. The local model could not read this page. Your text is unchanged."
      : "The page was read. Nothing is saved until you accept it.",
  superseded:
    "The answer was not used because the text changed or the image was approved.",
});

const KINDS = {
  text: "text",
  amount: "amount",
  time: "time",
  allocation: "share of an ingredient",
};
const ACTIONS: Record<Action, string> = {
  keep: "Keep this reading",
  correct: "Correct it",
  unreadable: "Mark as unreadable",
  leave_out: "Leave it out",
};

const whole = (value: number) => Math.round(value * 100);
const place = ({ left, right, top, bottom }: Span["region"]) =>
  `${whole(left)}–${whole(right)}% across, ${whole(top)}–${whole(bottom)}% down`;

/** One part of the page with its own decision. */
function Part({
  span,
  number,
  page,
  image,
  decision,
  onDecide,
  disabled,
}: {
  span: Span;
  number: number;
  page: RecognizedPage;
  image: Blob | null;
  decision: Decision | undefined;
  /** Missing when nothing can be decided any more. */
  onDecide?: (decision: Decision) => void;
  disabled: boolean;
}) {
  const name = `part ${number}`;
  const chosen = decision?.action ?? (span.needs_decision ? null : "keep");
  const choices = (Object.keys(ACTIONS) as Action[])
    .filter((action) => action !== "keep" || span.reading !== null)
    .map((action) => (
      <label key={action} className="part-choice">
        <input
          type="radio"
          name={`${page.id}-${span.id}`}
          checked={chosen === action}
          onChange={() =>
            onDecide?.({
              action,
              text: decision?.text ?? span.reading ?? "",
            })
          }
        />
        {ACTIONS[action]}
        <span className="visually-hidden"> for {name}</span>
      </label>
    ));
  return (
    <li>
      <fieldset disabled={disabled}>
        <legend>
          Part {number} · {KINDS[span.kind]}
        </legend>
        {image && (
          <PictureRegion
            image={image}
            size={page}
            region={span.region}
            alt={`The page at ${name}`}
          />
        )}
        <p>
          <small>
            Line {span.line} · {place(span.region)}
          </small>
        </p>
        <p>
          {span.reading === null ? (
            "No reading. The model could not read this part."
          ) : (
            <>
              Reading: <strong>{span.reading}</strong>
            </>
          )}
          {span.reading !== null &&
            span.uncertain &&
            " · The model is not sure."}
        </p>
        {onDecide ? (
          <>
            {span.needs_decision ? (
              choices
            ) : (
              <details open={!!decision}>
                <summary>Change {name}</summary>
                {choices}
              </details>
            )}
            {chosen === "correct" && (
              <label>
                Correct text for {name}
                <input
                  value={decision?.text ?? ""}
                  maxLength={2000}
                  onChange={(e) =>
                    onDecide({ action: "correct", text: e.target.value })
                  }
                />
              </label>
            )}
            {!settled(span, decision) && (
              <p>
                {chosen
                  ? "Type the correct text."
                  : "This part needs a decision."}
              </p>
            )}
          </>
        ) : (
          decision && (
            <p>
              Decision: {ACTIONS[decision.action]}
              {decision.action === "correct" && <> · {decision.text}</>}
            </p>
          )
        )}
      </fieldset>
    </li>
  );
}

type Kept = { job: string; version: number };

/** One reading. Its decisions stay in this tab until they are accepted together. */
function Reading({
  page,
  image,
  job,
  reading,
  saved,
  editing,
  blocked,
  onRefused,
  onAccepted,
}: Omit<Report, "onLook"> & {
  page: RecognizedPage;
  image: Blob | null;
  job: string;
  reading: NonNullable<Recognition["reading"]>;
  saved: { version: number; text: string };
  editing: boolean;
  blocked: string;
}) {
  const { spans } = reading;
  const { write, run, busy, error } = usePanelRequest();
  const draft = useRecoverableDraft<Kept, Decisions>({
    scope: (kept) => "reading:" + kept.job,
    revision: (kept) => String(kept.version),
    value: () => ({}),
    prepare: (value) => value,
    adopt: (value) => value,
    // The parts belong to the reading, so newer text leaves every decision as it is.
    merge: (value) => value,
    send: async ({ id, revision, value }) => {
      const done = await write<{ version: number }>(
        `/image-sources/${page.id}/recognize/accept`,
        "POST",
        {
          operation_id: id,
          version: Number(revision),
          job_id: job,
          decisions: decided(spans, value),
        },
      );
      return done && { job, version: done.version };
    },
  });
  const { open, review, keep, discard } = draft;
  const choosing = editing && !reading.decisions;
  const followed = useRef<number | null>(null);
  useEffect(() => {
    if (!choosing) {
      discard();
      return;
    }
    if (followed.current === saved.version) return;
    const kept = { job, version: saved.version };
    if (followed.current === null)
      void run(async () => {
        await open(kept);
        keep();
      });
    else {
      review(kept);
      keep();
    }
    followed.current = saved.version;
  }, [choosing, saved.version, job, open, review, keep, discard, run]);

  const decisions: Decisions = reading.decisions
    ? Object.fromEntries(reading.decisions.map((item) => [item.span_id, item]))
    : (draft.value ?? {});
  const undecided = spans.flatMap((span, i) =>
    settled(span, decisions[span.id]) ? [] : [i + 1],
  );
  const text = assemble(spans, decisions);
  const why =
    blocked ||
    (undecided.length
      ? `Decide part${undecided.length > 1 ? "s" : ""} ${undecided.join(", ")} first.`
      : !text
        ? "These decisions leave no text."
        : "");

  const accept = () =>
    run(async () => {
      if (await draft.save().catch(onRefused)) await onAccepted();
    });

  return (
    <section aria-label="Reading of this page">
      <h4>Reading of this page</h4>
      <p>
        Read by the local model, not checked. Compare each numbered part with
        the page.
      </p>
      {!choosing && (
        <p>
          {reading.decisions
            ? `Accepted as text version ${reading.accepted_version}.`
            : "This reading was not used."}
        </p>
      )}
      <ol className="reading-parts">
        {spans.map((span, i) => (
          <Part
            key={span.id}
            span={span}
            number={i + 1}
            page={page}
            image={image}
            decision={decisions[span.id]}
            disabled={busy}
            onDecide={
              choosing && draft.value
                ? (decision) =>
                    draft.change({ ...draft.value, [span.id]: decision })
                : undefined
            }
          />
        ))}
      </ol>
      {choosing && (
        <>
          <div className="reading-texts">
            <div>
              <h5>Saved text · version {saved.version}</h5>
              <pre aria-label="Saved text">{saved.text || "(empty)"}</pre>
            </div>
            <div>
              <h5>Text that would replace it</h5>
              <pre aria-label="Text that would replace it">
                {text || "(empty)"}
              </pre>
            </div>
          </div>
          <p>
            Accepting replaces all of the saved text. It does not approve the
            recipe.
          </p>
          {!draft.stored && (
            <p>This tab cannot keep your decisions if you reload.</p>
          )}
          {draft.unconfirmed && !busy && (
            <p>The last reply was lost. Accept again to finish it.</p>
          )}
          {error && <p role="alert">{error}</p>}
          <button
            type="button"
            disabled={busy || !!why || !draft.value}
            aria-describedby={why ? "accept-reading-why" : undefined}
            onClick={() => void accept()}
          >
            Accept this reading
          </button>
          {why && <p id="accept-reading-why">Accept unavailable: {why}</p>}
        </>
      )}
    </section>
  );
}

/** Asks the local queue to read the stored page, and settles what it read part by part. */
export function RecognitionPanel({
  page,
  image,
  saved,
  editing,
  blocked,
  onLook,
  onRefused,
  onAccepted,
}: Report & {
  page: RecognizedPage;
  image: Blob | null;
  saved: { version: number; text: string };
  /** The transcript is still open. */
  editing: boolean;
  /** Why the text on screen must be settled first, or "". */
  blocked: string;
}) {
  const { write, run, busy, error } = usePanelRequest();
  const { recognition, local } = page;
  const path = "/image-sources/" + page.id;
  usePoll({
    watch: recognition && !recognition.done ? page.id : null,
    ask: onLook,
    show: () => undefined, // `onLook` already showed it.
  });

  const send = (action: string, body: object) =>
    run(async () => {
      if (await write(path + action, "POST", body).catch(onRefused))
        await onLook();
    });
  const why = blocked || local.reason;
  const reading = recognition?.reading;
  if (!editing && !recognition) return null;
  return (
    <section aria-label="Local reading" className="local-request">
      <h3>Local reading</h3>
      {editing && (
        <>
          <QueueConnection path={path + "/availability"} local={local}>
            <p>
              Sent: the stored picture, fixed instructions and why an earlier
              answer was rejected. Everything visible in the picture is sent as
              it is.
            </p>
            <p>Not sent: your text, the attribution and the origin URL.</p>
            <p>
              The queue runs on this computer and may keep its own copy.
              Rejecting the image here does not remove that copy.
            </p>
            <p>
              Stockpot cannot check that the model reads pictures. It may answer
              without seeing the page.
            </p>
          </QueueConnection>
          {reading && !reading.decisions && (
            <p>Reading the page again replaces the reading below.</p>
          )}
          <button
            type="button"
            disabled={busy || !!why}
            aria-describedby={why ? "read-page-why" : undefined}
            onClick={() => void send("/recognize", { version: saved.version })}
          >
            Read this page
          </button>
          {why && <p id="read-page-why">Request unavailable: {why}</p>}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {recognition && (
        <LatestRequest
          job={recognition}
          outcomes={outcomes(recognition)}
          open={editing}
          warning="Saving text now means this answer will not be used."
          workerAlive={local.worker.alive}
          busy={busy}
          onCancel={(jobId) =>
            void send("/recognize/cancel", { job_id: jobId })
          }
        />
      )}
      {recognition && reading && (
        <>
          <AnswerSource
            digest={["Image digest", recognition.image_digest, "Text version"]}
            job={recognition}
          />
          <Reading
            key={recognition.job_id}
            page={page}
            image={image}
            job={recognition.job_id}
            reading={reading}
            saved={saved}
            editing={editing}
            blocked={blocked}
            onRefused={onRefused}
            onAccepted={onAccepted}
          />
        </>
      )}
    </section>
  );
}
