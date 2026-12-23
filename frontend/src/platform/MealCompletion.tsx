import { useEffect, useRef, useState } from "react";
import { startedAt, type CookReview, type ReviewLine } from "./cookSessionApi";
import { kept, measured, TooManyLinks, unusedText } from "./MealRecord";
import { exact, readable, toNumber } from "./readableAmount";
import type { useCookSession } from "./useCookSession";
import { errorText, usePanelRequest } from "./usePanelRequest";
import "./MealCompletion.css";

/** What the cook changed about one line. The amount is as typed. */
type Edit = {
  amount?: string;
  skip?: boolean;
  accept?: boolean;
  note?: string;
};
const NONE: Edit = {};
/** The amounts the server takes. */
const AMOUNT = /^\d+([./]\d+)?$/;
const keyOf = (scope: string, line: string) => JSON.stringify([scope, line]);
const listed = (review: CookReview) =>
  review.scopes.flatMap((scope) =>
    scope.lines.map((line) => ({
      scope: scope.scope_id,
      line,
      key: keyOf(scope.scope_id, line.line_id),
    })),
  );
/** Whether an edit changes what is taken, and not only the note. */
const moves = (line: ReviewLine, edit: Edit) =>
  !!edit.skip || !!edit.accept || amountOf(line, edit) !== line.requested;
const amountOf = (line: ReviewLine, edit: Edit) =>
  edit.amount === undefined
    ? line.requested
    : exact(edit.amount.trim(), line.requested, line.unit);

/** An edit moved to the same line of a newer review, and what to tell the cook about it. */
function carried(
  edit: Edit,
  was: ReviewLine,
  line: ReviewLine,
): { edit: Edit; said: string } {
  if (line.available === null)
    return {
      edit: { note: edit.note },
      said:
        was.available !== null && moves(was, edit)
          ? ` Your change to ${line.food} no longer applies: ${line.reason}.`
          : "",
    };
  if (edit.amount === undefined || was.unit === line.unit)
    return { edit, said: "" };
  // Stock can be counted in another unit by now, so the number alone would mean something else.
  const typed = amountOf(was, edit)!;
  if (typed === was.requested)
    return { edit: { ...edit, amount: undefined }, said: "" };
  const share = toNumber(typed) / toNumber(was.requested!);
  const amount = String(
    Number((share * toNumber(line.requested!)).toPrecision(6)),
  );
  if (!AMOUNT.test(typed) || !AMOUNT.test(amount))
    return {
      edit: { ...edit, amount: undefined },
      said: ` ${line.food} is now measured another way, so enter your amount again.`,
    };
  return {
    edit: { ...edit, amount },
    said: ` ${line.food} is now measured ${line.unit === "unit" ? "by count" : "in " + line.unit}, so your ${measured(typed, was.unit)} became ${measured(amount, line.unit)}.`,
  };
}

/** What recording takes for this line, as far as this screen can tell. */
function taking(line: ReviewLine, edit: Edit, shared: boolean) {
  if (edit.skip) return "Takes nothing, because you skip it.";
  if (line.needs_approval && !edit.accept)
    return "Takes nothing, because an estimate is involved. Accept the estimate to take it.";
  const asked = amountOf(line, edit)!;
  if (!AMOUNT.test(asked)) return "Enter an amount, such as 80.";
  // Another change of the same food can leave this line more or less.
  if (shared)
    return `Takes up to ${measured(asked, line.unit)}, depending on your other changes to ${line.food}.`;
  if (!moves(line, edit)) {
    const short = toNumber(asked) - toNumber(line.actual);
    return (
      `Takes ${measured(line.actual, line.unit)}.` +
      (short > 1e-9 ? ` ${line.reason}.` : "")
    );
  }
  if (toNumber(asked) <= toNumber(line.available!))
    return `Takes ${measured(asked, line.unit)}.`;
  // The review says why it came short, unless it did not, or only lacked an approval.
  const short = toNumber(line.actual) < toNumber(line.requested!);
  return (
    `Takes ${measured(line.available!, line.unit)}. ` +
    (short && !line.needs_approval
      ? line.reason + "."
      : "That is all this line can use.")
  );
}

/** Reviews what a cook session takes from stock, then records the whole meal once. */
export function MealCompletion({
  cook,
  names,
  blocked,
  onRecorded,
}: {
  cook: ReturnType<typeof useCookSession>;
  /** What each dish and batch is called on this screen, by scope. */
  names: Record<string, string>;
  /** Why the meal cannot be reviewed or recorded now, or nothing. */
  blocked: string;
  onRecorded: () => void;
}) {
  const { run, busy, error } = usePanelRequest();
  const [waiting, setWaiting] = useState<CookReview[]>([]);
  const [review, setReview] = useState<CookReview | null>(null);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [deduct, setDeduct] = useState(true);
  /** What each line was going to take in the review this one replaced. */
  const [before, setBefore] = useState<Record<string, ReviewLine>>({});
  const [notice, setNotice] = useState("");
  const [behind, setBehind] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const shown = review?.id;
  const opened = useRef<string | undefined>(undefined);
  useEffect(() => {
    // Opening, replacing or closing a review removes the control that had focus.
    if (shown) heading.current?.focus();
    else if (opened.current) opener.current?.focus();
    opened.current = shown;
  }, [shown]);

  const latest = useRef(cook.readReviews);
  latest.current = cook.readReviews;
  useEffect(() => {
    // Another device may have reviewed or discarded one while this one was open.
    if (shown) return;
    let current = true;
    setBehind("");
    latest.current().then(
      (found) => current && found && setWaiting(found),
      (e) =>
        current &&
        setBehind("Earlier reviews could not be loaded. " + errorText(e)),
    );
    return () => {
      current = false;
    };
  }, [shown]);

  function show(next: CookReview) {
    setReview(next);
    setEdits({});
    setBefore({});
    setDeduct(true);
    setNotice("");
  }
  const open = async () => {
    const next = await cook.review();
    if (next) show(next);
  };
  /** A new review in place of the one that went stale. What the cook entered stays. */
  async function again(why: string) {
    const last = review!;
    const said =
      why + " Nothing was recorded, and nothing was taken from stock. ";
    setNotice(said);
    const next = await cook.review();
    if (!next) return;
    const old = new Map(listed(last).map(({ key, line }) => [key, line]));
    const now = listed(next);
    const moved = now
      .filter(({ key }) => edits[key])
      .map(({ key, line }) => ({
        key,
        ...carried(edits[key], old.get(key) ?? line, line),
      }));
    setBefore(
      Object.fromEntries(
        now
          .filter(({ key, line }) => {
            const was = old.get(key);
            return was && JSON.stringify(was) !== JSON.stringify(line);
          })
          .map(({ key }) => [key, old.get(key)!]),
      ),
    );
    setEdits(Object.fromEntries(moved.map(({ key, edit }) => [key, edit])));
    setReview(next);
    setNotice(
      said +
        "This is a new review with your changes kept. Check it, then record the meal again." +
        moved.map(({ said }) => said).join(""),
    );
  }
  async function complete() {
    setNotice("");
    const refused = await cook.complete({
      review_id: review!.id,
      deduct,
      edits: listed(review!)
        .filter(({ key }) => edits[key])
        .map(({ key, scope, line }) => ({
          scope_id: scope,
          line_id: line.line_id,
          amount:
            edits[key].amount === undefined ? null : amountOf(line, edits[key]),
          skip: !!edits[key].skip,
          accept_estimate: !!edits[key].accept,
          note: edits[key].note?.trim() ?? "",
        })),
    });
    if (!refused) return onRecorded();
    if (refused.because === "progress")
      setNotice(
        `Nothing was recorded, because the ${refused.moved} of this cook session changed in the meantime. This screen shows how things are now. Record the meal again if it is still right.`,
      );
    else
      await again(
        refused.because === "stock"
          ? "Stock changed after this review."
          : "This review was replaced or discarded.",
      );
  }
  const discard = (id: string) =>
    run(async () => {
      if (!(await cook.discardReview(id))) return;
      setWaiting((all) => all.filter((each) => each.id !== id));
      if (review) setReview(null);
      else opener.current?.focus();
    });

  const status = (
    <>
      {blocked && <p id="record-blocked">{blocked}</p>}
      {busy && <p role="status">Sending…</p>}
      {error && <p role="alert">{error}</p>}
    </>
  );
  if (!review)
    return (
      <section aria-label="Record this meal" className="meal-completion">
        <button
          ref={opener}
          type="button"
          aria-disabled={busy || !!blocked}
          aria-describedby={blocked ? "record-blocked" : undefined}
          onClick={() => {
            if (!blocked) void run(open);
          }}
        >
          Review and record this meal
        </button>
        {status}
        {behind && <p>{behind}</p>}
        {waiting.map((each) => {
          const name = `review by ${each.reviewed_by} from ${startedAt(each.reviewed_at)}`;
          return (
            <p key={each.id}>
              A {name} is waiting.{" "}
              <button type="button" disabled={busy} onClick={() => show(each)}>
                Open<span className="visually-hidden"> the {name}</span>
              </button>{" "}
              <button
                type="button"
                disabled={busy}
                onClick={() => void discard(each.id)}
              >
                Discard<span className="visually-hidden"> the {name}</span>
              </button>
            </p>
          );
        })}
      </section>
    );

  const lines = listed(review);
  const update = (key: string, patch: Edit) =>
    setEdits((mine) => ({ ...mine, [key]: { ...mine[key], ...patch } }));
  return (
    <section aria-label="Record this meal" className="meal-completion">
      <h3 ref={heading} tabIndex={-1}>
        Review what this meal takes from stock
      </h3>
      {notice && <p role="alert">{notice}</p>}
      <p>
        Reviewed {startedAt(review.reviewed_at)} by {review.reviewed_by}.
        Nothing is taken from stock until you record the meal.
      </p>
      {review.expansion.problem && <TooManyLinks />}
      <fieldset disabled={busy} className="record-lines">
        <legend className="visually-hidden">Cook review</legend>
        <label>
          <input
            type="checkbox"
            checked={deduct}
            onChange={(e) => setDeduct(e.target.checked)}
          />{" "}
          Take these amounts from stock
        </label>
        {review.scopes.map((scope) => {
          const name = names[scope.scope_id];
          return (
            <section key={scope.scope_id} aria-label={`Stock for ${name}`}>
              <h4>{name}</h4>
              {!scope.lines.length && <p>It uses nothing from stock.</p>}
              {(["prepared", "raw"] as const).map((kind) => {
                const some = scope.lines.filter((line) => line.kind === kind);
                return (
                  !!some.length && (
                    <div key={kind}>
                      <h5>
                        {kind === "prepared"
                          ? "Portions made earlier"
                          : "Ingredients"}
                      </h5>
                      <ul>
                        {some.map((line) => {
                          const key = keyOf(scope.scope_id, line.line_id);
                          return (
                            <LineReview
                              key={key}
                              line={line}
                              where={name}
                              deduct={deduct}
                              edit={edits[key] ?? NONE}
                              was={before[key]}
                              shared={lines.some(
                                (other) =>
                                  other.key !== key &&
                                  other.line.food === line.food &&
                                  !!edits[other.key] &&
                                  moves(other.line, edits[other.key]),
                              )}
                              onEdit={(patch) => update(key, patch)}
                            />
                          );
                        })}
                      </ul>
                    </div>
                  )
                );
              })}
            </section>
          );
        })}
      </fieldset>
      {status}
      <button
        type="button"
        aria-disabled={busy || !!blocked}
        aria-describedby={blocked ? "record-blocked" : undefined}
        onClick={() => {
          if (!blocked) void run(complete);
        }}
      >
        {deduct ? "Record this meal" : "Record without taking from stock"}
      </button>{" "}
      <button
        type="button"
        disabled={busy}
        onClick={() => void discard(review.id)}
      >
        Discard this review
      </button>
    </section>
  );
}

function LineReview({
  line,
  where,
  deduct,
  edit,
  was,
  shared,
  onEdit,
}: {
  line: ReviewLine;
  /** The dish or batch it belongs to. */
  where: string;
  deduct: boolean;
  edit: Edit;
  /** The line in the review this one replaced, if it differs. */
  was?: ReviewLine;
  /** The cook changed another line of the same food. */
  shared: boolean;
  onEdit: (patch: Edit) => void;
}) {
  const about = (
    <span className="visually-hidden">
      {" "}
      for {line.food}, {line.original}, in {where}
    </span>
  );
  const title = (
    <>
      <strong>{line.food}</strong>
      {line.original !== line.food && <> · {line.original}</>}
      {line.optional && <> · Optional</>}
    </>
  );
  const changed = was && (
    <p className="line-changed">
      <strong>Changed since your last review.</strong> It was going to take{" "}
      {measured(was.actual, was.unit)}.
    </p>
  );
  const note = (
    <label>
      <span>Note{about}</span>
      <input
        value={edit.note ?? ""}
        maxLength={1000}
        onChange={(e) => onEdit({ note: e.target.value })}
      />
    </label>
  );
  if (line.available === null)
    return (
      <li>
        <p>
          {title}
          {line.requested !== null && (
            <> · {measured(line.requested, line.unit)}</>
          )}{" "}
          · Not taken from stock. {line.reason}.
        </p>
        {changed}
        {note}
      </li>
    );
  return (
    <li>
      <p>
        {title} · Needs {measured(line.requested!, line.unit)} ·{" "}
        {line.unused.length ? "Can use" : "Available"}{" "}
        {line.estimated ? "about " : ""}
        {measured(line.available, line.unit)}
        {line.on_hand.some(
          (each) => each.state || each.basis || each.unit !== line.unit,
        ) && (
          <>
            {" "}
            (
            {line.on_hand
              .map((each) => measured(each.value, each.unit) + kept(each))
              .join(", ")}
            )
          </>
        )}
        {line.unused.length > 0 && <> · {unusedText(line)}</>}
      </p>
      {changed}
      <p className="line-taking">
        {deduct ? taking(line, edit, shared) : "Takes nothing from stock."}
      </p>
      <div className="line-controls">
        <label>
          <span>
            Amount used{line.unit && line.unit !== "unit" && ` (${line.unit})`}
            {about}
          </span>
          <input
            inputMode="decimal"
            value={edit.amount ?? readable(line.requested!, line.unit)}
            onChange={(e) => onEdit({ amount: e.target.value })}
          />
        </label>
        {deduct && line.needs_approval && (
          <label>
            <input
              type="checkbox"
              checked={!!edit.accept}
              onChange={(e) => onEdit({ accept: e.target.checked })}
            />
            <span>Accept the estimate{about}</span>
          </label>
        )}
        {deduct && (
          <label>
            <input
              type="checkbox"
              checked={!!edit.skip}
              onChange={(e) => onEdit({ skip: e.target.checked })}
            />
            <span>Skip{about}</span>
          </label>
        )}
        {note}
      </div>
    </li>
  );
}
