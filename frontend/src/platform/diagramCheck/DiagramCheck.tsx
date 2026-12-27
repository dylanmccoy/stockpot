import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Document, Line, Recipe } from "../api";
import { useDiagramReading } from "../diagramReading";
import { EngineeringTable, type ScaledInput } from "../EngineeringTable";
import { Button } from "../parts/Button";
import { Card } from "../parts/Card";
import { Select } from "../parts/Field";
import { Problem } from "../parts/Section";
import { lineWords } from "../recipe/lineWords";
import { VerticalStages } from "../VerticalStages";
import { actionWords } from "./actionWords";
import { doubtsOf, type Doubt, type Place } from "./doubts";
import { DoubtWords } from "./DoubtWords";
import { afterWords, HappensAfter } from "./HappensAfter";
import { withoutGone } from "./leftOut";
import { stepNumber, endedText, WHY, type Reason, type Review } from "./review";
import { ARCHIVED, type Check } from "./useCheck";

const placeId = ({ kind, id }: Place) => `${kind}-${id}`;
const isAt = (doubt: Doubt, at: Place) =>
  doubt.places.some((each) => placeId(each) === placeId(at));

/** What the diagram does in one step. */
function Actions({ document: doc, step }: { document: Document; step: Line }) {
  const actions = (doc.engineering?.actions ?? []).filter(
    (action) => action.step_id === step.id,
  );
  return (
    <ul
      aria-label={`What the diagram does in step ${stepNumber(doc, step.id!)}`}
      className="grid gap-2 empty:hidden"
    >
      {actions.map((action) => {
        const { takes, makes, time, more } = actionWords(doc, action);
        const facts: Array<[string, string[]]> = [
          ["Takes", takes],
          ["Makes", makes],
        ];
        return (
          <li key={action.id}>
            <p className="font-bold">{action.label}</p>
            {facts.map(([name, words]) =>
              words.length ? (
                <div key={name}>
                  {name}
                  {words.length === 1 ? (
                    " " + words[0]
                  ) : (
                    <ul className="list-disc pl-5">
                      {words.map((each, i) => (
                        <li key={i}>{each}</li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : null,
            )}
            {time && <p>{time}</p>}
            {more.map((each) => (
              <p key={each}>{each}</p>
            ))}
          </li>
        );
      })}
    </ul>
  );
}

/** The diagram as the recipe would show it. */
function Drawing({ review, drawn }: { review: Review; drawn: Document }) {
  const reading = useDiagramReading(true);
  // It can still have links to what a new version of the recipe left out.
  const whole = withoutGone(drawn, drawn, []);
  const graph = whole.engineering;
  if (!graph?.actions.length) return null;
  const amounts: ScaledInput[] = review.allocations.map(
    ({ quantity, ...share }) => ({ ...share, resolved_quantity: quantity }),
  );
  const props = {
    // It draws only a finished one.
    document: { ...whole, engineering: { ...graph, complete: true } },
    tools: false,
    lineAt: (line: Line) => ({ ...lineWords(line, null, "1"), notes: [] }),
    scaled: amounts.length ? amounts : null,
    selection: reading.selection,
    collapsed: reading.collapsed,
  };
  return reading.layout === "table" ? (
    <EngineeringTable {...props} />
  ) : (
    <VerticalStages {...props} />
  );
}

/** The list of what to look at. A press goes to the place. */
function Things({
  title,
  asked,
  doubts,
  hopeless,
  doc,
  onShow,
}: {
  title: string;
  /** Accept was pressed, so this says what holds it back. */
  asked: boolean;
  doubts: Doubt[];
  /** Something in it cannot be settled on this page. */
  hopeless: boolean;
  doc: Document;
  onShow: (doubt: Doubt) => void;
}) {
  const where = ({ places }: Doubt) =>
    places.map(({ kind, id }) =>
      kind === "step"
        ? `Step ${stepNumber(doc, id)}`
        : (doc.ingredients.find((line) => line.id === id)?.text ?? ""),
    )[0];
  const list = (all: Doubt[]) => (
    <ul className="grid gap-1">
      {all.map((doubt) => {
        const at = where(doubt);
        return (
          <li key={doubt.id}>
            <button
              type="button"
              data-ui
              onClick={() => onShow(doubt)}
              className="presses min-h-11 w-full rounded-lg px-2 py-2 text-left hover:bg-hover motion-safe:transition"
            >
              {at && <b className="font-bold">{at}: </b>}
              <span className="underline underline-offset-4">
                {doubt.words}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
  const holding = doubts.filter((doubt) => doubt.blocks);
  const rest = doubts.filter((doubt) => !doubt.blocks);
  return (
    <Card
      tone="notice"
      role="region"
      aria-label={title}
      className="grid gap-2 p-4"
    >
      <h2 id="things" tabIndex={-1} className="text-xl font-bold">
        {title}
      </h2>
      {list(asked ? holding : doubts)}
      {hopeless && asked && (
        <p className="px-2">
          This cannot be fixed here. Reject it and make a new one, or change it
          in dev mode, which is in Settings.
        </p>
      )}
      {asked && rest.length > 0 && (
        <>
          <h3 className="font-bold">Also worth a look</h3>
          {list(rest)}
        </>
      )}
    </Card>
  );
}

/** One line about what holds the page up, with the ways out. */
const Notice = ({
  words,
  children,
}: {
  words: string;
  children?: ReactNode;
}) => (
  <Card tone="notice" role="alert" className="grid gap-3 p-4">
    <p className="font-bold">{words}</p>
    {children}
  </Card>
);

/**
 * A suggested diagram beside the recipe it was made from: each step with what the diagram does in
 * it, what the app doubts at its place, and the ways to accept, fix or reject it.
 */
export function DiagramCheck({
  check,
  recipe,
  onAccepted,
  onRejected,
  onTransferred,
}: {
  check: Check;
  recipe: Recipe;
  onAccepted: () => Promise<void>;
  onRejected: () => void;
  onTransferred: (draft: Review) => void;
}) {
  const { seen, closed, drawn, newer, step, busy, error } = check;
  const [editing, setEditing] = useState<string | null>(null);
  const [marked, setMarked] = useState<string | null>(null);
  /** How often Accept led to what holds it back. Each time is drawn, so that the focus follows. */
  const [asked, setAsked] = useState(0);
  const [why, setWhy] = useState<Reason | "">("");
  /** Where the focus goes once the page shows it. */
  const target = useRef<string | null>(null);
  useLayoutEffect(() => {
    const place = target.current && document.getElementById(target.current);
    target.current = null;
    if (!place) return;
    place.focus({ preventScroll: true });
    place.scrollIntoView?.({ block: "center" });
  });
  const doc = drawn;
  const doubts = closed ? [] : doubtsOf(seen, check.blockers);
  const holding = doubts.filter((doubt) => doubt.blocks);
  const open = step ?? editing;
  const unsaved = step
    ? `Save or cancel your change to step ${stepNumber(doc, step)} first.`
    : "";
  const undecided = newer
    ? "Choose what to do with your change first."
    : unsaved;
  const { archived } = recipe;

  function show(doubt: Doubt) {
    setMarked(doubt.id);
    target.current = doubt.places.length
      ? placeId(doubt.places[0])
      : "accepting";
  }
  function accept() {
    check.setError("");
    if (undecided) check.setError(undecided);
    else if (archived) check.setError(ARCHIVED);
    else if (holding.length) {
      setAsked((times) => times + 1);
      target.current = "things";
    } else void check.accept(seen.version, onAccepted);
  }
  const { refused: found } = check;
  useEffect(() => {
    if (!found) return;
    setAsked((times) => times + 1);
    target.current = "things";
  }, [found]);
  const at = (place: Place) =>
    doubts
      .filter((doubt) => isAt(doubt, place))
      .map((doubt) => (
        <DoubtWords
          key={doubt.id}
          doubt={doubt}
          check={check}
          marked={marked === doubt.id}
          why={unsaved}
        />
      ));
  const look = (place: Place) =>
    doubts.some((doubt) => doubt.id === marked && isAt(doubt, place))
      ? " outline-3 outline-accent"
      : "";
  const elsewhere = doubts.filter((doubt) => !doubt.places.length);
  const mine = step
    ? `Step ${stepNumber(doc, step)} happens after: ${afterWords(doc, check.mine)}`
    : "";
  const replaces =
    !!recipe.document.engineering?.complete &&
    "Accepting this replaces the diagram it has now.";
  const refused = asked > 0 && holding.length > 0;
  const title = refused
    ? "Before you can accept this"
    : doubts.length === 1
      ? "1 thing to look at"
      : doubts.length + " things to look at";

  return (
    <div className="mx-auto grid max-w-page gap-8 px-4 py-5 md:px-6">
      {closed && (
        <Notice words={endedText(seen)}>
          {mine && (
            <div className="grid justify-items-start gap-2">
              <h2 className="font-bold">This was not saved</h2>
              <p>{mine}</p>
              <Button onClick={check.drop}>Put it away</Button>
            </div>
          )}
        </Notice>
      )}
      {!closed && (newer || check.changedBy) && (
        <Notice words="Someone changed this diagram. Look at it again.">
          {newer && mine && (
            <>
              <p>Your change is not saved. {mine}</p>
              <div className="flex flex-wrap gap-2">
                <Button onClick={check.keep}>Keep mine</Button>
                <Button
                  onClick={() => {
                    check.drop();
                    setEditing(null);
                  }}
                >
                  Use theirs
                </Button>
              </div>
            </>
          )}
        </Notice>
      )}
      {!closed && !newer && check.unconfirmed && !busy && !error && (
        <Notice words="Your last change got no answer. Press “Save step” to find out." />
      )}
      {doubts.length > 0 && (
        <Things
          title={title}
          asked={refused}
          doubts={doubts}
          // While something is left out, that can be the reason for the others too.
          hopeless={
            !doubts.some((doubt) => doubt.conflict) &&
            holding.some((doubt) => !doubt.fixable)
          }
          doc={doc}
          onShow={show}
        />
      )}
      <section aria-label="Ingredients" className="grid gap-2">
        <h2 className="text-xl font-bold">Ingredients</h2>
        <ul className="grid gap-1 md:grid-cols-2 md:gap-x-12">
          {doc.ingredients.map((line) => {
            const place: Place = { kind: "ingredient", id: line.id! };
            return (
              <li
                key={line.id}
                id={placeId(place)}
                tabIndex={-1}
                className={"-mx-1 grid gap-1 rounded-lg p-1" + look(place)}
              >
                <span>{line.text}</span>
                {at(place)}
              </li>
            );
          })}
        </ul>
      </section>
      <section aria-label="The diagram" className="grid gap-3">
        <h2 className="text-xl font-bold">The diagram</h2>
        <Drawing review={seen} drawn={doc} />
      </section>
      <section aria-label="Step by step" className="grid gap-3">
        <h2 className="text-xl font-bold">Step by step</h2>
        <ol className="grid gap-4">
          {doc.steps.map((line, i) => {
            const place: Place = { kind: "step", id: line.id! };
            const inDiagram = doc.engineering?.actions.some(
              (action) => action.step_id === line.id,
            );
            return (
              <li
                key={line.id}
                id={placeId(place)}
                tabIndex={-1}
                className={
                  "grid gap-3 rounded-xl border border-line p-4 md:grid-cols-2 md:gap-8" +
                  look(place)
                }
              >
                <div className="flex gap-3">
                  <span className="grid size-8 flex-none place-items-center rounded-round bg-band font-bold">
                    {i + 1}
                  </span>
                  <p className="flex-1 text-lg">{line.text}</p>
                </div>
                <div className="grid content-start gap-3">
                  <Actions document={doc} step={line} />
                  {at(place)}
                  {inDiagram && (
                    <HappensAfter
                      check={check}
                      step={line.id!}
                      open={!closed && !newer && open === line.id}
                      onOpen={
                        closed || newer ? undefined : () => setEditing(line.id)
                      }
                      onClose={() => setEditing(null)}
                      why={open === line.id ? "" : unsaved}
                    />
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </section>
      {!closed && (
        <section
          id="accepting"
          tabIndex={-1}
          aria-label="Accept or reject"
          className="grid gap-5"
        >
          {elsewhere.map((doubt) => (
            <DoubtWords
              key={doubt.id}
              doubt={doubt}
              check={check}
              marked={marked === doubt.id}
              why={unsaved}
            />
          ))}
          <p className="max-w-text">
            The app cannot check the names, which step uses a food, the order,
            or whether a time is hands-on. Compare each step first.
          </p>
          {replaces && <p>{replaces}</p>}
          {error && <Problem>{error}</Problem>}
          {seen.stale ? (
            <div className="grid justify-items-start gap-2">
              <p className="font-bold">The recipe changed.</p>
              <p>
                Your corrections move to a new diagram of the recipe as it is
                now.
              </p>
              <Button
                look="main"
                size="big"
                busy={busy && "Working…"}
                disabled={newer || check.loops || !!archived}
                focusableWhenDisabled
                onClick={() => void check.transfer(onTransferred)}
              >
                Use the latest recipe
              </Button>
              {(newer || check.loops) && <p>{undecided}</p>}
              {archived && <p>{ARCHIVED}</p>}
            </div>
          ) : (
            <Button
              look="main"
              size="big"
              className="justify-self-start max-md:w-full"
              busy={busy && "Working…"}
              onClick={accept}
            >
              Accept
            </Button>
          )}
          <div className="flex flex-wrap items-end gap-3 border-t border-line pt-5">
            <Select
              label="Why (optional)"
              className="w-full max-w-72"
              value={why}
              onChange={(e) => setWhy(e.target.value as typeof why)}
            >
              <option value="">No reason</option>
              {WHY.map(([reason, words]) => (
                <option key={reason} value={reason}>
                  {words}
                </option>
              ))}
            </Select>
            <Button
              look="danger"
              size="field"
              disabled={busy}
              focusableWhenDisabled
              onClick={() => void check.reject(seen.version, why, onRejected)}
            >
              Reject
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}
