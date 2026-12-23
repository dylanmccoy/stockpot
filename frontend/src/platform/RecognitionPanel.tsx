import { useEffect, useRef, useState, type ReactNode } from "react";
import { RequestError } from "./api";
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
import { PictureStrip, usePictureUrl } from "./StoredPicture";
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
  /** Loads the text an accepted reading saved. */
  onAccepted: () => Promise<void>;
};
/** The panel's requests. A reading uses them, so an error outlives the reading it was about. */
type Requests = Pick<ReturnType<typeof usePanelRequest>, "write" | "busy"> & {
  run: (action: () => Promise<void>) => Promise<void>;
  alert: ReactNode;
};

const outcomes = ({ outcome }: Recognition): Outcomes => ({
  complete:
    outcome === "abstained"
      ? "No reading. The local model could not read this page, so it changed nothing."
      : "The page was read.",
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
  `about ${whole(left)}–${whole(right)}% across, ${whole(top)}–${whole(bottom)}% down`;

/** One part of the page with its own decision. */
function Part({
  span,
  number,
  page,
  picture,
  decision,
  onDecide,
  disabled,
}: {
  span: Span;
  number: number;
  page: RecognizedPage;
  /** The URL of the stored page. Missing when an earlier part shows the same line. */
  picture: string | undefined;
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
        {picture && (
          <PictureStrip
            url={picture}
            size={page}
            region={span.region}
            alt={`The page around ${name}`}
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
  requests,
  onRefused,
  onAccepted,
}: Omit<Report, "onLook"> & {
  requests: Requests;
  page: RecognizedPage;
  image: Blob | null;
  job: string;
  reading: NonNullable<Recognition["reading"]>;
  saved: { version: number; text: string };
  editing: boolean;
  blocked: string;
}) {
  const { spans } = reading;
  const { write, run, busy, alert } = requests;
  const picture = usePictureUrl(image);
  // Known from the reply, so a failed reload cannot make the acceptance look lost.
  const [done, setDone] = useState<{
    version: number;
    decisions: Decisions;
  } | null>(null);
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
  const accepted: typeof done =
    reading.decisions && reading.accepted_version
      ? {
          version: reading.accepted_version,
          decisions: Object.fromEntries(
            reading.decisions.map((item) => [item.span_id, item]),
          ),
        }
      : done;
  const choosing = editing && !accepted;
  const followed = useRef<number | null>(null);
  useEffect(() => {
    if (!choosing) {
      discard();
      return;
    }
    if (followed.current === saved.version) return;
    const kept = { job, version: saved.version };
    if (followed.current === null)
      // It may repeat an acceptance whose reply was lost. If that gets no answer either, the
      // decisions move on to the newer text, and the server refuses a second acceptance.
      void Promise.resolve(open(kept))
        .catch(() => undefined)
        .then(keep);
    else {
      review(kept);
      keep();
    }
    followed.current = saved.version;
  }, [choosing, saved.version, job, open, review, keep, discard]);

  const decisions = accepted?.decisions ?? draft.value ?? {};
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
      const outcome = await draft.save().catch(onRefused);
      if (!outcome) return;
      setDone({ version: outcome.saved.version, decisions });
      await load(outcome.saved.version);
    });
  const load = (version: number) =>
    onAccepted().catch(() => {
      throw new Error(
        `The reading is saved as text version ${version}, but the text could not be loaded.`,
      );
    });

  return (
    <section aria-label="Reading of this page">
      <h4>Reading of this page</h4>
      <p>
        Read by the local model, not checked. Compare each numbered part with
        the page.
        {choosing && " Nothing is saved until you accept it."}
      </p>
      <p>
        The model often places its boxes a few lines away from the words. Each
        picture below therefore shows several lines, and you may need to scroll
        it sideways. Find the words in it before you decide. If they are not
        there, enlarge the whole page.
      </p>
      {!choosing && (
        <p>
          {accepted
            ? `Accepted as text version ${accepted.version}.`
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
            picture={
              span.needs_decision || span.line !== spans[i - 1]?.line
                ? picture
                : undefined
            }
            decision={decisions[span.id]}
            disabled={busy || draft.unconfirmed}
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
              <pre role="group" aria-label="Saved text">
                {saved.text || "(empty)"}
              </pre>
            </div>
            <div>
              <h5>Text that would replace it</h5>
              <pre role="group" aria-label="Text that would replace it">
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
            <p>
              The last reply was lost, so the reading may already be saved.
              Accept again to finish it. Until then the decisions stay as sent.
            </p>
          )}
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
      {alert}
      {editing && !busy && accepted && accepted.version > saved.version && (
        <button
          type="button"
          onClick={() => void run(() => load(accepted.version))}
        >
          Load the saved text
        </button>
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
  const [accepting, setAccepting] = useState(false);
  // A request was saved, but what it did could not be loaded yet.
  const [behind, setBehind] = useState(false);
  const { recognition, local } = page;
  const path = "/image-sources/" + page.id;
  usePoll({
    watch: behind || (recognition && !recognition.done) ? page.id : null,
    ask: onLook,
    show: () => setBehind(false), // `onLook` already showed the rest.
    // The image is gone, so say so instead of waiting for ever.
    fail: (e) => {
      if (e instanceof RequestError && e.status === 404)
        void run(() => onRefused(e));
    },
  });

  const send = (action: string, body: object) =>
    run(async () => {
      setAccepting(false);
      if (!(await write(path + action, "POST", body).catch(onRefused))) return;
      await onLook().catch(() => setBehind(true));
    });
  const why =
    blocked || (behind ? "The last request is loading." : local.reason);
  const reading = recognition?.reading;
  const alert = error && <p role="alert">{error}</p>;
  // Beside the button that caused it, while that is there.
  const beside = accepting && editing && !!reading && !reading.decisions;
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
      {!beside && alert}
      {behind && (
        <p role="status">
          The request was saved. Its state could not be loaded, so it is asked
          for again.
        </p>
      )}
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
            requests={{
              write,
              busy,
              alert: beside && alert,
              run: (action) => {
                setAccepting(true);
                return run(action);
              },
            }}
            onRefused={onRefused}
            onAccepted={onAccepted}
          />
        </>
      )}
    </section>
  );
}
