import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type { Reply } from "../api";
import { DishDrawing } from "../dish/DishDrawing";
import {
  assemble,
  decided,
  settled,
  type Action,
  type Decision,
  type Decisions,
  type Span,
} from "../pageReading";
import { Band } from "../parts/Band";
import { Button } from "../parts/Button";
import { Input } from "../parts/Field";
import { Radio } from "../parts/Radio";
import { Problem } from "../parts/Section";
import { Original } from "../review/Original";
import { useThings } from "../review/useThings";
import { things } from "../review/words";
import { useRecoverableDraft } from "../useRecoverableDraft";
import {
  asImport,
  hasText,
  pathOf,
  readSaved,
  type ImageSource,
  type Recognition,
  type Saved,
} from "./image";
import { PictureStrip } from "./PictureStrip";
import { SENDS } from "./Reading";
import { OVER, titleOf } from "./TypeText";
import type { ImageOnPage } from "./useImage";
import { usePictureUrl } from "./usePictureUrl";

export const KINDS = {
  text: "text",
  amount: "amount",
  time: "time",
  allocation: "share of an ingredient",
};
export const ACTIONS: Record<Action, string> = {
  keep: "Keep this reading",
  correct: "Correct it",
  unreadable: "Mark as unreadable",
  leave_out: "Leave it out",
};

/** One part of the page with its own decision. */
function Part({
  span,
  number,
  source,
  url,
  decision,
  off,
  onDecide,
}: {
  span: Span;
  number: number;
  source: ImageSource;
  url: string | undefined;
  decision: Decision | undefined;
  off: boolean;
  onDecide: (decision: Decision) => void;
}) {
  const [opened, setOpened] = useState(false);
  const name = `part ${number}`;
  const chosen = decision?.action ?? (span.needs_decision ? null : "keep");
  const open = !settled(span, decision);
  if (!span.needs_decision && !opened && !decision)
    return (
      <li className="flex flex-wrap items-center gap-x-3 px-3">
        <span className="wrap-anywhere">{span.reading}</span>
        <Button
          look="link"
          aria-label={`Change ${name}: ${span.reading}`}
          onClick={() => setOpened(true)}
        >
          Change
        </Button>
      </li>
    );
  return (
    <li>
      <fieldset
        disabled={off}
        data-check={open ? "part " + span.id : undefined}
        tabIndex={-1}
        className={
          "grid gap-2 rounded-xl border p-3 focus:outline-3 focus:outline-offset-2 focus:outline-focus " +
          (open ? "border-notice bg-notice" : "border-line")
        }
      >
        <legend className="sr-only">
          Part {number} · {KINDS[span.kind]}
        </legend>
        <p className="font-bold" aria-hidden="true">
          Part {number} · {KINDS[span.kind]}
        </p>
        {url && (
          <PictureStrip
            url={url}
            size={source}
            region={span.region}
            alt={`The page around ${name}`}
          />
        )}
        <p>
          {span.reading === null ? (
            "The local AI could not read this part."
          ) : (
            <>
              It reads <strong className="font-bold">{span.reading}</strong>
              {span.uncertain && ", and the local AI is not sure"}.
            </>
          )}
        </p>
        <div className="flex flex-wrap gap-x-5">
          {(Object.keys(ACTIONS) as Action[])
            .filter((action) => action !== "keep" || span.reading !== null)
            .map((action) => (
              <Radio
                key={action}
                name={`${source.id}-${span.id}`}
                checked={chosen === action}
                onChange={() =>
                  onDecide({
                    action,
                    text: decision?.text ?? span.reading ?? "",
                  })
                }
              >
                {ACTIONS[action]}
                <span className="sr-only"> for {name}</span>
              </Radio>
            ))}
        </div>
        {chosen === "correct" && (
          <Input
            label={`Correct text for ${name}`}
            value={decision?.text ?? ""}
            maxLength={2000}
            error={open && "Type the correct text."}
            onChange={(e) =>
              onDecide({ action: "correct", text: e.target.value })
            }
          />
        )}
        {open && !chosen && (
          <p className="text-sm">This part needs a decision.</p>
        )}
      </fieldset>
    </li>
  );
}

/** A text as it is, to compare with another one. */
const Plain = ({ title, text }: { title: string; text: string }) => (
  <section aria-label={title} className="grid gap-2">
    <h2 className="text-xl font-bold">{title}</h2>
    <p className="rounded-xl border border-line p-3 whitespace-pre-wrap wrap-anywhere">
      {text || "No text is saved yet."}
    </p>
  </section>
);

type Kept = { job: string; version: number; saved?: Saved };

/** What the local AI read, part by part. The decisions stay in this tab until they are used together. */
export function PageReading({
  page,
  job,
  image,
  whole,
  onUsed,
  onReadAgain,
  onText,
  onRecipe,
  titleRef,
  end,
}: {
  page: ImageOnPage;
  job: Recognition;
  image: Blob;
  whole: ReactNode;
  /** The text of this reading is saved. */
  onUsed: (saved: Saved) => void;
  onReadAgain: () => void;
  /** To the box for the text. */
  onText: () => void;
  onRecipe: () => void;
  titleRef: RefObject<HTMLHeadingElement | null>;
  end: ReactNode;
}) {
  const { saved, typed, act, settle, doing, error } = page;
  const { read, write } = page.requests;
  const { source, transcript } = saved;
  const { version } = transcript;
  const { spans } = job.reading!;
  const { job_id } = job;
  const url = usePictureUrl(image);
  const main = useRef<HTMLElement>(null);
  const shower = useRef<HTMLElement | null>(null);
  const [original, setOriginal] = useState(false);
  const { next } = useThings(main, titleRef);
  const draft = useRecoverableDraft<Kept, Decisions>({
    scope: (kept) => "reading:" + kept.job,
    revision: (kept) => String(kept.version),
    value: () => ({}),
    prepare: (value) => value,
    adopt: (value) => value,
    // The parts belong to the reading, so newer text leaves every decision as it is.
    merge: (value) => value,
    send: async ({ id, revision, value }) => {
      const done = await write<Reply<"AskedReading">>(
        pathOf(source.id) + "/recognize/accept",
        "POST",
        {
          operation_id: id,
          version: Number(revision),
          job_id,
          decisions: decided(spans, value),
        },
      );
      const next = done && (await readSaved(read, source.id));
      return (
        next && { job: job_id, version: next.transcript.version, saved: next }
      );
    },
  });
  const { open, review, keep, close } = draft;
  const followed = useRef<number | null>(null);
  useEffect(() => {
    if (followed.current === version) return;
    const kept = { job: job_id, version };
    if (followed.current === null)
      // It may repeat a request whose reply was lost. If that gets no answer either, the decisions
      // move on to the newer text, and the server refuses to use a reading twice.
      void Promise.resolve(open(kept))
        .catch(() => undefined)
        .then(keep);
    else {
      review(kept);
      keep();
    }
    followed.current = version;
  }, [version, job_id, open, review, keep]);
  useEffect(() => close, [close]);

  const decisions = draft.value ?? {};
  const left = spans.filter(
    ({ id, ...span }) => !settled({ id, ...span }, decisions[id]),
  ).length;
  const text = assemble(spans, decisions);
  const why = typed
    ? "Your own text is not saved yet. Use it or clear it first."
    : left
      ? `Decide ${left} more ${left === 1 ? "part" : "parts"} first.`
      : !text
        ? "These decisions leave no text."
        : "";
  const use = () =>
    act("use", async () => {
      const outcome = await draft.save().catch(settle);
      if (outcome?.saved.saved) onUsed(outcome.saved.saved);
    });
  const mayRead = source.local.can_recognize;
  return (
    <main data-ui ref={main}>
      <Band
        over={OVER}
        title={titleOf(saved)}
        titleRef={titleRef}
        drawn
        picture={
          <DishDrawing
            words={transcript.drawing}
            className="w-full max-w-none"
          />
        }
      >
        <p className="max-w-text">
          The local AI read this, and nobody has checked it. Compare each part
          with the image.
        </p>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button
            look="main"
            busy={doing === "use" && "Saving…"}
            disabled={!!doing || !!why || !draft.value}
            focusableWhenDisabled
            aria-describedby={why ? "use-reading-why" : undefined}
            onClick={() => void use()}
          >
            Use this text
          </Button>
          <Button
            aria-expanded={original}
            onClick={(event) => {
              shower.current = event.currentTarget;
              setOriginal(!original);
            }}
          >
            {original ? "Hide original" : "Show original"}
          </Button>
          <p role="status" className={left ? "-ml-2" : ""}>
            {left ? (
              <Button look="link" onClick={next}>
                {things(left, "thing")} to check
              </Button>
            ) : (
              "Nothing left to check"
            )}
          </p>
        </div>
        {why && (
          <div className="flex flex-wrap items-center gap-x-2">
            <p id="use-reading-why">{why}</p>
            {typed && (
              <Button look="link" onClick={onText}>
                Back to your text
              </Button>
            )}
          </div>
        )}
        {error && <Problem>{error}</Problem>}
      </Band>
      <div className="mx-auto grid max-w-page gap-6 px-4 py-6 md:px-6">
        {!draft.stored && (
          <Problem>
            This browser could not keep your decisions. Use the text before you
            leave this page.
          </Problem>
        )}
        {draft.unconfirmed && !doing && (
          <p>
            It is not known whether your decisions arrived. Press “Use this
            text” again to finish it.
          </p>
        )}
        <div
          className={
            original
              ? "grid items-start gap-6 md:grid-cols-2 lg:grid-cols-3"
              : "grid"
          }
        >
          <div
            className={
              "grid gap-8 " +
              (original ? "lg:col-span-2" : "md:grid-cols-5 lg:gap-12")
            }
          >
            <section
              aria-label="What the local AI read"
              className={
                "grid content-start gap-3 " + (original ? "" : "md:col-span-3")
              }
            >
              <h2 className="text-xl font-bold">What the local AI read</h2>
              <p className="text-sm text-quiet">
                The words of a part can stand a few lines higher or lower in its
                picture, and further to the side.
              </p>
              <ol className="grid gap-2">
                {spans.map((span, i) => (
                  <Part
                    key={span.id}
                    span={span}
                    number={i + 1}
                    source={source}
                    url={url}
                    decision={decisions[span.id]}
                    off={!!doing || draft.unconfirmed || !draft.value}
                    onDecide={(decision) =>
                      draft.change({ ...draft.value, [span.id]: decision })
                    }
                  />
                ))}
              </ol>
            </section>
            <div
              className={
                "grid content-start gap-6 " + (original ? "" : "md:col-span-2")
              }
            >
              <Plain title="The text it makes" text={text} />
              <Plain title="The saved text" text={transcript.text} />
              <p className="text-sm">
                “Use this text” replaces all of the saved text. No recipe is
                saved yet.
              </p>
            </div>
          </div>
          <Original
            item={asImport(saved)}
            above={whole}
            tapped={null}
            open={original}
            onClose={() => {
              setOriginal(false);
              shower.current?.focus();
            }}
            returnTo={() => shower.current}
          />
        </div>
        <section
          aria-label="Other ways"
          className="grid justify-items-start gap-3 border-t border-line pt-5"
        >
          {!typed && (
            <Button onClick={hasText(saved) ? onRecipe : onText}>
              {hasText(saved) ? "Back to the recipe" : "Type the text instead"}
            </Button>
          )}
          {mayRead && (
            <>
              <Button
                busy={doing === "read" && "Asking…"}
                disabled={!!doing || typed}
                focusableWhenDisabled
                aria-describedby="read-again-means"
                onClick={onReadAgain}
              >
                Read it again
              </Button>
              <p id="read-again-means" className="max-w-text text-sm">
                {typed && "Use or clear your text first. "}A new reading takes
                the place of this one and your decisions. Your texts and the
                recipe stay. {SENDS}
              </p>
            </>
          )}
        </section>
        {end}
      </div>
    </main>
  );
}
