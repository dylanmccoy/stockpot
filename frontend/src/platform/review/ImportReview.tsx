import { useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { Reply } from "../api";
import { useAnswerText } from "../chat/ChatHelp";
import { DishDrawing } from "../dish/DishDrawing";
import { isImage } from "../images/image";
import { useMode } from "../mode";
import { useGo } from "../pages/address";
import { useOnline, useVisible } from "../pages/useOnline";
import { Band } from "../parts/Band";
import { Button, buttonLook } from "../parts/Button";
import { Card } from "../parts/Card";
import { Input } from "../parts/Field";
import { Problem } from "../parts/Section";
import { Loading } from "../parts/States";
import { Tag } from "../parts/Tag";
import { say } from "../parts/Toast";
import { minutesText } from "../recipes/words";
import { useSavedToast } from "../recipes/SavedToast";
import { drawInPlace } from "../steadyPage";
import { usePanelRequest } from "../usePanelRequest";
import { useMedia } from "../useMedia";
import { usePoll } from "../usePoll";
import { ReasonCheck, type Ways } from "./Check";
import {
  closeBox,
  fitting,
  fromOriginal,
  lineOf,
  openLine,
  takenFrom,
  unanswered,
  type Box,
  type Field,
  type Import,
} from "./draft";
import { Earlier } from "./Earlier";
import { AskChat, FromChat } from "./FromChat";
import { ImportTools } from "./ImportTools";
import { boxId, EditedLines, PlainLines } from "./Lines";
import { Original, Texts } from "./Original";
import { Reject } from "./Reject";
import { SamePage } from "./SamePage";
import { useReview, type Review } from "./useReview";
import { useThings } from "./useThings";
import { LeftOver, Newer } from "./Versions";
import {
  cameFrom,
  endedText,
  nameOf,
  needAnswer,
  openOnes,
  reasonOf,
  shortened,
  things,
} from "./words";

type Heard = Pick<NonNullable<Reply<"ImportCheck">["check"]>, "done"> | null;

/**
 * Waits for the server's own check of an import and then shows what it found. The panel in dev mode
 * asks for itself, so there the page only listens.
 */
function useServerCheck(
  { newest, closed, view, setFresh }: Review,
  room: { current: HTMLElement | null },
  dev: boolean,
) {
  const { read } = usePanelRequest();
  const paused = [!useOnline(), !useVisible()].includes(true);
  /** Null until the server first says. A check can end between that and reading the import. */
  const running = useRef<boolean | null>(null);
  const hear = (check: Heard) => {
    const before = running.current ?? !!check;
    running.current = check?.done === false;
    if (before && !running.current && !closed)
      read<Import>("/imports/" + newest.id).then(
        (item) => {
          // Anything else that changed is told when the cook saves, not under their fingers.
          if (item?.state === "review" && item.draft_id === view.draft_id)
            drawInPlace(() => setFresh(item), room.current);
        },
        () => undefined,
      );
    return running.current;
  };
  usePoll({
    // An image has no such check.
    watch: dev || closed || paused || isImage(newest) ? null : newest.id,
    now: true,
    ask: (signal) =>
      read<Reply<"ImportCheck">>(
        `/imports/${newest.id}/check`,
        undefined,
        signal,
      ),
    show: ({ check }) => hear(check),
  });
  return { hear, paused };
}

/** Changes the title in place, as a line does. */
function TitleBox({
  review: { draft, change },
  problem,
  onDone,
}: {
  review: Review;
  problem: string;
  onDone: () => void;
}) {
  return (
    <form
      id={boxId("title")}
      className="grid max-w-dialog gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        change(closeBox);
        onDone();
      }}
    >
      <Input
        label="Name of the recipe"
        maxLength={300}
        error={problem}
        value={draft!.box!.text}
        onChange={(e) =>
          change((now) => ({
            ...now,
            box: { at: "title", text: e.target.value, section: "" },
          }))
        }
      />
      <div className="flex flex-wrap gap-2">
        <Button type="submit">Done</Button>
        <Button
          onClick={() => {
            change((now) => ({ ...now, box: null }));
            onDone();
          }}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** What saving does with what is still open. */
function OpenOnes({ review }: { review: Review }) {
  const words = openOnes(review.found);
  if (!words.length) return null;
  return (
    <ul aria-label="If you save now" className="max-w-text text-sm">
      {words.map((each) => (
        <li key={each}>{each}</li>
      ))}
    </ul>
  );
}

/** What an image has in place of the parts that only an import has. */
export type ImageParts = {
  /** The whole image and where it is from. */
  whole: ReactNode;
  /** What stands above the recipe. */
  above: (review: Review) => ReactNode;
  onChangeText: () => void;
  reject: (review: Review) => ReactNode;
  tools: (review: Review) => ReactNode;
};

/**
 * One import, or the text of an image: as the recipe it will be, with each thing to check at its
 * place, or as it ended.
 */
export function ImportReview({
  item,
  image,
}: {
  item: Import;
  image?: ImageParts;
}) {
  const review = useReview(item);
  const { dev } = useMode();
  const go = useGo();
  const sayHow = useSavedToast();
  const page = useRef<HTMLElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const room = useRef<HTMLDivElement>(null);
  /** The button that the original was opened with. The focus goes back there. */
  const shower = useRef<HTMLElement | null>(null);
  const { next, lead, focusOn } = useThings(page, title);
  const { hear, paused } = useServerCheck(review, room, dev);
  const [original, setOriginal] = useState(false);
  const [earlier, setEarlier] = useState(false);
  const [tapped, setTapped] = useState<string | null>(null);
  const [nameless, setNameless] = useState(false);
  /** Save was pressed while the original lacked lines that nobody had answered for. */
  const [stopped, setStopped] = useState(false);
  const answer = useAnswerText((image ? "image:" : "import:") + item.id);
  const beside = useMedia("(min-width: 44rem)");

  const { draft, newest, newer, closed, found, busy, saving, error } = review;
  const { change, changeWithUndo } = review;
  const { evidence } = newest;
  const recipe = evidence.refresh_of;

  /** Opens the box of a line. `written` changes the words that it opens with. */
  function openBox(at: string, written = (text: string) => text) {
    if (review.unread()) return;
    if (draft && lineOf(draft.document, at)) setTapped(at);
    change((now) => {
      const settled = closeBox(now);
      const { document: doc } = settled;
      const line = lineOf(doc, at);
      const box: Box | null = line
        ? openLine(doc, line)
        : at.startsWith("new:")
          ? { at, text: "", section: "" }
          : at === "title"
            ? { at, text: doc.title, section: "" }
            : null;
      return { ...settled, box: box && { ...box, text: written(box.text) } };
    });
    focusOn(boxId(at));
  }
  const ways: Ways = {
    review,
    openBox,
    showOriginal: () => {
      shower.current = document.activeElement as HTMLElement;
      setOriginal(true);
    },
    showEarlier: () => setEarlier(true),
    openRecipe: () => go("/recipes/" + recipe),
  };

  function saved(made: Import) {
    answer.change(() => "");
    // Only the recipe of an import can be undone.
    if (recipe || image) say(nameOf(made.document.title) + " is saved");
    else sayHow(made);
    // A page with another recipe stays, so that one can be checked next.
    if ((evidence.candidates?.length ?? 0) < 2 && made.recipe_id)
      go("/recipes/" + made.recipe_id, { replace: true });
  }
  function save() {
    if (!draft) return;
    const empty = !closeBox(draft).document.title.trim();
    setNameless(empty);
    if (empty) return openBox("title");
    const first = unanswered(draft, review.view)[0];
    setStopped(!!first);
    if (!first) return void review.save(saved);
    // An open box closes as Save would close it, so that its question shows.
    if (draft.box) change(closeBox);
    lead("doubt " + first.id);
  }
  const add = (field: Field, text: string, locator: number) =>
    changeWithUndo("Added: " + shortened(text), (now) => ({
      ...now,
      document: {
        ...now.document,
        [field]: [
          ...now.document[field],
          ...fitting(text).map((line) => ({
            id: fromOriginal(locator),
            text: line,
            group: null,
          })),
        ],
      },
    }));

  if (!draft)
    return (
      <main data-ui ref={page} className="mx-auto max-w-page px-4 py-5 md:px-6">
        <Loading words={image ? "Loading the image…" : "Loading the import…"} />
      </main>
    );

  const shown = closed ? newest.document : draft.document;
  const count = found.doubts.length + found.reasons.length;
  const waiting = unanswered(draft, review.view).length;
  const facts = [
    shown.servings && "Serves " + shown.servings,
    minutesText(shown.total_minutes ?? null),
  ].filter(Boolean);
  const reasonsAt = (place: string) =>
    found.reasons.filter(({ code }) => reasonOf(code, newest).place === place);
  // A text that the cook has put in the recipe is in it.
  const taken = [...shown.ingredients, ...shown.steps].map(({ id }) =>
    takenFrom(id ?? ""),
  );
  const inOriginal = {
    item: closed || newer ? newest : review.view,
    above: image?.whole,
    // Nobody knows which texts were put in a recipe that is saved.
    unused:
      image && !closed
        ? evidence.unassigned.filter((at) => !taken.includes(at))
        : undefined,
    tapped,
  };
  const showOriginal = (
    <Button
      aria-expanded={original}
      onClick={(event) => {
        shower.current = event.currentTarget;
        setOriginal(!original);
      }}
    >
      {original ? "Hide original" : "Show original"}
    </Button>
  );

  return (
    <main data-ui ref={page}>
      <Band
        over={"New recipe " + cameFrom(newest)}
        title={nameOf(shown.title)}
        titleRef={title}
        drawn
        picture={
          <DishDrawing words={newest.drawing} className="w-full max-w-none" />
        }
      >
        {closed || newer ? (
          <p>{facts.join(" · ")}</p>
        ) : draft.box?.at === "title" ? (
          <TitleBox
            review={review}
            problem={
              nameless && !draft.box.text.trim()
                ? "Give the recipe a name, then save it."
                : ""
            }
            onDone={() => focusOn("change-name")}
          />
        ) : (
          <div className="flex flex-wrap items-center gap-x-3">
            {facts.length > 0 && <p>{facts.join(" · ")}</p>}
            <Button
              id="change-name"
              look="link"
              className="-ml-2"
              onClick={() => openBox("title")}
            >
              Change the name
            </Button>
          </div>
        )}
        {!closed &&
          reasonsAt("title").map((reason) => (
            <div
              key={reason.code}
              className="justify-self-start rounded-xl bg-notice p-1"
            >
              <ReasonCheck reason={reason} ways={ways} />
            </div>
          ))}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {!closed && !newer && (
            <Button
              look="main"
              busy={saving && "Saving…"}
              disabled={busy}
              focusableWhenDisabled
              onClick={save}
            >
              Save recipe
            </Button>
          )}
          {closed && newest.recipe_id && !newest.recipe_removed && (
            <Link
              to={"/recipes/" + newest.recipe_id}
              className={buttonLook({ look: "main" })}
            >
              Open the recipe
            </Link>
          )}
          {!(closed && image) && showOriginal}
          {!closed && !newer && (
            <p role="status" className={count ? "-ml-2" : ""}>
              {count ? (
                <Button look="link" onClick={next}>
                  {things(count, "thing")} to check
                </Button>
              ) : (
                "Nothing left to check"
              )}
            </p>
          )}
        </div>
        {!closed && !newer && <OpenOnes review={review} />}
        {stopped && waiting > 0 && <Problem>{needAnswer(waiting)}</Problem>}
        {error && <Problem>{error}</Problem>}
      </Band>
      <div ref={room} />
      <div className="mx-auto grid max-w-page gap-6 px-4 py-6 md:px-6">
        {!review.stored && (
          <Problem>
            This browser could not keep your last edits. Save before you leave
            this page.
          </Problem>
        )}
        {closed && (
          <Card
            role="status"
            tone={newest.state === "approved" ? "good" : "notice"}
            className="p-4"
          >
            <p className="font-bold">
              {review.late
                ? "The recipe was saved without your last edits. Make them in the recipe itself."
                : endedText(newest)}
            </p>
          </Card>
        )}
        {image?.above(review)}
        <SamePage review={review} ways={ways} />
        {!closed && !newer && <FromChat review={review} />}
        {!closed && !newer && reasonsAt("above").length > 0 && (
          <div className="grid gap-1 rounded-xl bg-notice p-2">
            {reasonsAt("above").map((reason) => (
              <ReasonCheck key={reason.code} reason={reason} ways={ways} />
            ))}
          </div>
        )}
        <div
          className={
            original
              ? "grid items-start gap-6 md:grid-cols-2 lg:grid-cols-3"
              : "grid"
          }
        >
          <div className={"grid gap-8 " + (original ? "lg:col-span-2" : "")}>
            {newer && !closed ? (
              <Newer review={review} />
            ) : closed && image ? (
              <div className="grid items-start gap-8 md:grid-cols-2">
                {image.whole}
                <section className="grid gap-2">
                  <h2 className="px-2 text-xl font-bold">Its text</h2>
                  <Texts {...inOriginal} above={null} />
                </section>
              </div>
            ) : (
              <div
                className={
                  original
                    ? "grid gap-8 lg:grid-cols-2"
                    : "grid gap-8 md:grid-cols-5 lg:gap-12"
                }
              >
                <div className={original ? "" : "md:col-span-2"}>
                  {closed ? (
                    <PlainLines
                      document={shown}
                      field="ingredients"
                      note={(line) =>
                        dev && line.interpretation?.needs_review ? (
                          <Tag>Its reading needs review</Tag>
                        ) : null
                      }
                    />
                  ) : (
                    <EditedLines
                      field="ingredients"
                      ways={ways}
                      dev={dev}
                      focusOn={focusOn}
                    />
                  )}
                </div>
                <div className={original ? "" : "md:col-span-3"}>
                  {closed ? (
                    <PlainLines document={shown} field="steps" />
                  ) : (
                    <EditedLines
                      field="steps"
                      ways={ways}
                      dev={dev}
                      focusOn={focusOn}
                    />
                  )}
                </div>
              </div>
            )}
            {closed && <LeftOver review={review} />}
            {!closed && !newer && (
              <div className="flex flex-wrap gap-2">
                {showOriginal}
                {image && (
                  <Button
                    onClick={() => {
                      if (!review.unread()) image.onChangeText();
                    }}
                  >
                    Change the text
                  </Button>
                )}
              </div>
            )}
          </div>
          <Original
            {...inOriginal}
            open={original && !(closed && image)}
            onClose={() => {
              setOriginal(false);
              shower.current?.focus();
            }}
            returnTo={() => shower.current}
            help={
              !closed &&
              !image && (
                <AskChat
                  review={review}
                  answer={answer}
                  onTaken={() => {
                    // On a phone it lies over the recipe.
                    if (!beside) setOriginal(false);
                  }}
                />
              )
            }
            onAdd={closed || newer ? undefined : add}
          />
        </div>
        {image
          ? (!closed || newest.recipe_removed) && image.reject(review)
          : !closed && !newer && <Reject review={review} />}
        {dev && image?.tools(review)}
        {dev && !image && (
          <ImportTools
            review={review}
            onSaved={saved}
            onCheck={hear}
            paused={paused}
          />
        )}
      </div>
      {evidence.recheck_of && (
        <Earlier
          id={evidence.recheck_of}
          open={earlier}
          onClose={() => setEarlier(false)}
        />
      )}
    </main>
  );
}
