import { useCallback, useEffect, useRef, useState } from "react";
import { readPrivateDraft } from "../draftStorage";
import { useMode } from "../mode";
import { Band } from "../parts/Band";
import { Button } from "../parts/Button";
import { Problem } from "../parts/Section";
import { Loading } from "../parts/States";
import { say } from "../parts/Toast";
import { ImportReview } from "../review/ImportReview";
import type { Review } from "../review/useReview";
import { tabToken } from "../signIn";
import { asImport, hasText, type ImageSource, type Saved } from "./image";
import { ImageTools } from "./ImageTools";
import { PageReading } from "./PageReading";
import { FinishedReading, ReadingProgress } from "./Reading";
import { unusedReading } from "./readingState";
import { RemoveImage } from "./RemoveImage";
import { TypeText } from "./TypeText";
import { useImage } from "./useImage";
import { WholeImage } from "./WholeImage";

const opens = (origin: string) => /^https?:\/\//i.test(origin);

/** Where an image is from, with its address as a link if a browser can open it. */
export function Attribution({
  source: { attribution, origin },
}: {
  source: Pick<ImageSource, "attribution" | "origin">;
}) {
  if (!attribution && !origin) return null;
  return (
    <p className="wrap-anywhere">
      From {attribution}
      {attribution && origin && " · "}
      {origin &&
        (opens(origin) ? (
          <a
            href={origin}
            target="_blank"
            rel="noreferrer"
            className="inline-block min-h-7 underline underline-offset-4"
          >
            {origin}
          </a>
        ) : (
          origin
        ))}
    </p>
  );
}

/** What someone typed before the image was saved as a recipe elsewhere. */
const UnusedText = ({ text, onAway }: { text: string; onAway: () => void }) => (
  <section
    aria-label="Your text that was not used"
    className="grid justify-items-start gap-3 rounded-xl border border-line p-4"
  >
    <h2 className="text-xl font-bold">Your text that was not used</h2>
    <p className="whitespace-pre-wrap wrap-anywhere">
      {text || "It is empty."}
    </p>
    <Button onClick={onAway}>Put this text away</Button>
  </section>
);

/** Whether this tab holds decisions about a reading, and no edits of the recipe that is there now. */
const wasDeciding = (source: ImageSource) => {
  const job = unusedReading(source)?.job_id;
  const kept = (scope: string) => !!readPrivateDraft(scope, "", tabToken());
  return !!job && kept("reading:" + job) && !kept("image-review:" + source.id);
};

/**
 * One image. First its text: typed beside it, or made of what the local AI read. Then the recipe of
 * that text, which one press saves.
 */
export function OneImage({ first, image }: { first: Saved; image: Blob }) {
  const page = useImage(first);
  const { saved, draft, typed, look } = page;
  const { source, transcript } = saved;
  const { dev } = useMode();
  const box = useRef<HTMLTextAreaElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const root = useRef<HTMLDivElement>(null);
  /** What the cook opened. Otherwise the saved text decides. */
  const [asked, setAsked] = useState<"text" | "reading" | null>(null);

  // In chef mode nothing tells of a local AI that this household has not set up for images.
  const local = dev || (source.local.configured && source.local.images);
  const reading = local ? unusedReading(source) : null;
  const closed = source.state !== "review";
  const typing = draft.value !== null && (typed || !!draft.latest);

  // What was open before a reload opens again, once the typed text is known.
  const [ready, setReady] = useState(false);
  const known = draft.value !== null;
  useEffect(() => {
    if (!known || ready) return;
    setAsked(
      typing
        ? "text"
        : reading && (!hasText(saved) || wasDeciding(source))
          ? "reading"
          : null,
    );
    setReady(true);
  }, [known, ready, typing, reading, saved, source]);

  const view = closed
    ? "recipe"
    : asked === "reading" && reading
      ? "reading"
      : asked === "text" || !hasText(saved)
        ? "text"
        : "recipe";

  const [moves, setMoves] = useState(0);
  /** Opens another part of the page. When the control in use goes with this one, the title gets the focus. */
  const show = useCallback((next: "text" | "reading" | null) => {
    setMoves((before) => before + 1);
    setAsked(next);
  }, []);
  useEffect(() => {
    if (!moves) return;
    // The next part first opens its own draft.
    const later = setTimeout(() => {
      if (document.activeElement === document.body)
        root.current?.querySelector("h1")?.focus();
    });
    return () => clearTimeout(later);
  }, [moves]);

  // The reading that was open is gone, for example through another device. One that ends later is
  // opened below, or by the cook.
  const gone = asked === "reading" && !reading;
  useEffect(() => {
    // The view has changed by now, so this is what puts the focus on the title.
    if (gone) show(null);
  }, [gone, show]);

  // A reading that just ended opens by itself only where nobody is writing.
  const job = reading?.job_id;
  const seen = useRef(job);
  useEffect(() => {
    if (seen.current === job) return;
    seen.current = job;
    if (!job || view !== "text" || typing) return;
    // An open question, such as whether to reject the image, would go with this view.
    if (document.querySelector("[role=dialog]")) return;
    if (document.activeElement !== box.current) show("reading");
  }, [job, view, typing, show]);

  if (!ready)
    return (
      <main data-ui>
        <Band title="Check an image" />
        <div className="mx-auto max-w-page px-4 py-5 md:px-6">
          {page.error ? (
            <Problem>{page.error}</Problem>
          ) : (
            <Loading words="Loading the image…" />
          )}
        </div>
      </main>
    );

  const whole = (
    <div className="grid gap-2">
      <WholeImage image={image} alt="The saved image" />
      <Attribution source={source} />
    </div>
  );
  const reject = (
    version: string,
    onStale: () => Promise<unknown>,
    // The recipe on screen can have been saved elsewhere since this page read the image.
    closed = false,
  ) => (
    <RemoveImage
      source={source}
      closed={closed}
      version={version}
      onStale={onStale}
      onRemoved={() => draft.discard()}
    />
  );
  const tools = (recipe: string | null) =>
    dev && <ImageTools source={source} recipe={recipe} image={image} />;
  const end = (
    <>
      {reject(String(transcript.version), look)}
      {tools(null)}
    </>
  );
  const readAgain = () => void page.askReading(() => show("text"));
  const lookAtIt = () => {
    page.setError("");
    show("reading");
  };

  /** The recipe can know of a newer text than this page, which coming back would then undo. */
  const leaveRecipe = (next: "text" | "reading") =>
    void page.act("open", async () => {
      await look().catch(page.settle);
      show(next);
    });

  function cancel() {
    const mine = draft.value!;
    const changed = draft.changed;
    draft.start(saved);
    page.setError("");
    show(null);
    if (changed)
      say("The text stays as it was.", () => {
        draft.change(mine);
        show("text");
      });
  }

  return (
    <div ref={root}>
      {view === "reading" ? (
        <PageReading
          key={reading!.job_id}
          page={page}
          job={reading!}
          image={image}
          whole={whole}
          titleRef={title}
          onUsed={(next) => {
            page.adopt(next);
            show(null);
          }}
          onReadAgain={readAgain}
          onText={() => show("text")}
          onRecipe={() => show(null)}
          end={end}
        />
      ) : view === "text" ? (
        <TypeText
          saved={saved}
          draft={draft}
          whole={whole}
          local={local}
          progress={
            <ReadingProgress
              source={source}
              behind={page.behind}
              busy={!!page.doing}
              onStop={(id) => void page.stopReading(id)}
              onLook={lookAtIt}
            />
          }
          doing={page.doing}
          error={page.error}
          onUse={() => void page.saveText(() => show(null))}
          onRead={() => void page.askReading(() => undefined)}
          onCancel={cancel}
          boxRef={box}
          titleRef={title}
          end={end}
        />
      ) : (
        <ImportReview
          key={transcript.version}
          item={asImport(saved)}
          image={{
            whole,
            above: (review: Review) => (
              <>
                {page.error && <Problem>{page.error}</Problem>}
                {!review.closed && reading && (
                  <FinishedReading onLook={() => leaveRecipe("reading")} />
                )}
                {typing && (
                  <UnusedText
                    text={draft.value!}
                    onAway={() => draft.start(saved)}
                  />
                )}
              </>
            ),
            // Someone else can have saved another text since.
            onChangeText: () => leaveRecipe("text"),
            reject: (review: Review) =>
              reject(review.newest.draft_id, review.look, review.closed),
            tools: (review: Review) => tools(review.newest.recipe_id),
          }}
        />
      )}
    </div>
  );
}
