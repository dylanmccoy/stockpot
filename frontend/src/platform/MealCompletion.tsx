import { useEffect, useRef, useState } from "react";
import {
  startedAt,
  type CookEdit,
  type CookReview,
  type ReviewLine,
} from "./cookSessionApi";
import {
  FreshPortions,
  NEW,
  OutputReview,
  problemOf,
  sentOutput,
  unusable,
  type Split,
} from "./MealOutput";
import { kept, TooManyLinks, unusedText } from "./MealRecord";
import { exact, measured, readable, toNumber } from "./readableAmount";
import { recordedIn, type useCookSession } from "./useCookSession";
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

/** Whether the server takes two food names for one. */
const sameName = (one: string, other: string) => {
  const [a, b] = [one, other].map((name) =>
    name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase(),
  );
  return a === b;
};
/** A list of parts in one sentence. */
const listOf = (scopes: string[], names: Record<string, string>) =>
  scopes.map((scope) => names[scope]).join("; ");

/** Picks parts of a cook session, reviews what they take from stock and records each part once. */
export function MealCompletion({
  cook,
  names,
  blocked,
  onRecorded,
}: {
  cook: ReturnType<typeof useCookSession>;
  /** What each dish and batch is called on this screen, by scope. */
  names: Record<string, string>;
  /** Why nothing can be reviewed or recorded now, or nothing. */
  blocked: string;
  onRecorded: () => void;
}) {
  const { run, busy, error } = usePanelRequest();
  const [waiting, setWaiting] = useState<CookReview[]>([]);
  const [review, setReview] = useState<CookReview | null>(null);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  /** How the cook split what each batch made. A batch without one records no output. */
  const [splits, setSplits] = useState<Record<string, Split>>({});
  /** Outstanding parts the cook left out. All others start selected. */
  const [left, setLeft] = useState<string[]>([]);
  const [deduct, setDeduct] = useState(true);
  /** What each line was going to take in the review this one replaced. */
  const [before, setBefore] = useState<Record<string, ReviewLine>>({});
  const [notice, setNotice] = useState("");
  const [behind, setBehind] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const shown = review?.id;
  const opened = useRef<string | undefined>(undefined);
  const recorded = recordedIn(cook.session!);
  const outstanding = cook
    .session!.snapshot.scopes.map((scope) => scope.scope_id)
    .filter((scope) => !recorded.has(scope));
  useEffect(() => {
    // Opening, replacing or closing a review removes the control that had focus.
    if (shown) heading.current?.focus();
    else if (opened.current) opener.current?.focus();
    opened.current = shown;
  }, [shown]);

  const latest = useRef(cook.readReviews);
  latest.current = cook.readReviews;
  useEffect(() => {
    // Another device may have reviewed, recorded or discarded one while this one was open.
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
  }, [shown, recorded.size]);

  function show(next: CookReview) {
    setReview(next);
    setEdits({});
    setSplits({});
    setBefore({});
    setDeduct(true);
    setNotice("");
  }
  const selected = outstanding.filter((scope) => !left.includes(scope));
  const open = async () => {
    setNotice("");
    const next = await cook.review(selected);
    if (next) show(next);
    else setNotice("What you selected is already recorded.");
  };
  /**
   * A new review of the parts still to record, in place of the one that went stale. What the
   * cook entered for them stays, but for a credit that `refused` says its food cannot take.
   */
  async function again(
    said: string,
    parts: string[],
    refused: (split: Split) => boolean = () => false,
  ) {
    const last = review!;
    const lost = parts.filter((id) => splits[id] && refused(splits[id]));
    const mine = Object.fromEntries(
      parts
        .filter((id) => splits[id])
        .map((id) => [
          id,
          lost.includes(id) ? { ...splits[id], food: "" } : splits[id],
        ]),
    );
    setNotice(said);
    setSplits(mine);
    const next = parts.length ? await cook.review(parts) : null;
    // Nothing of it is left to record, or the cook session is closed.
    if (!next) return setReview(null);
    // A food can have stopped taking stock since, and a new review says so.
    for (const { scope_id, output } of next.scopes) {
      const split = mine[scope_id];
      if (!output || !split?.food || split.food === NEW) continue;
      const food = output.foods.find((each) => each.id === split.food);
      const why = !food
        ? "it can no longer hold it"
        : unusable(food, output.stock_unit);
      if (!why) continue;
      mine[scope_id] = { ...split, food: "" };
      const old = last.scopes
        .find((each) => each.scope_id === scope_id)
        ?.output?.foods.find((each) => each.id === split.food);
      said += `What you kept is no longer added to ${(food ?? old)?.name}, because ${why}. `;
    }
    setSplits(mine);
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
        "This is a new review with your changes kept. Check it, then record it again." +
        moved.map(({ said }) => said).join(""),
    );
  }
  async function complete() {
    setNotice("");
    const parts = review!.scopes.map((scope) => scope.scope_id);
    const refused = await cook.complete(parts, {
      review_id: review!.id,
      deduct,
      // Recording accepts every estimate it is not told to leave, and this screen says which ones it leaves.
      edits: listed(review!)
        .filter(({ key, line }) => edits[key] || line.needs_approval)
        .map(({ key, scope, line }): CookEdit => {
          const edit = edits[key] ?? NONE;
          return {
            scope_id: scope,
            line_id: line.line_id,
            amount: edit.amount === undefined ? null : amountOf(line, edit),
            skip: !!edit.skip,
            ...(line.needs_approval && { accept_estimate: !!edit.accept }),
            note: edit.note?.trim() ?? "",
          };
        }),
      outputs: review!.scopes.flatMap(({ scope_id, output }) =>
        output && splits[scope_id]
          ? sentOutput(scope_id, splits[scope_id], output)
          : [],
      ),
    });
    if (!refused) {
      // Focus goes to the outcome, not back to the button that opened the review.
      opened.current = undefined;
      setReview(null);
      setLeft([]);
      return onRecorded();
    }
    const nothing = "Nothing was recorded, and nothing was taken from stock. ";
    if (refused.because === "progress")
      setNotice(
        `Nothing was recorded, because the ${refused.moved} of this cook session changed in the meantime. This screen shows how things are now. Record it again if it is still right.`,
      );
    else if (refused.because === "recorded") {
      const rest = parts.filter((id) => !refused.scopes.includes(id));
      await again(
        `Already recorded, so not recorded again: ${listOf(refused.scopes, names)}. The cook record on this screen shows what was saved. ` +
          (rest.length ? `Not recorded: ${listOf(rest, names)}. ` : ""),
        rest,
      );
    } else if (refused.because === "food") {
      const { food_id, name, message } = refused;
      await again(
        `${message} ${nothing}Adding what you kept to it is no longer selected. `,
        parts,
        (split) =>
          food_id
            ? split.food === food_id
            : split.food === NEW && sameName(split.name, name!),
      );
    } else
      await again(
        (refused.because === "stock"
          ? "Stock changed after this review. "
          : "This review was replaced or discarded. ") + nothing,
        parts,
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
        {notice && <p role="alert">{notice}</p>}
        {recorded.size + outstanding.length > 1 && (
          <fieldset disabled={busy}>
            <legend>What to record now</legend>
            {cook.session!.snapshot.scopes.map(({ scope_id }) =>
              recorded.has(scope_id) ? (
                <p key={scope_id}>{names[scope_id]} · Already recorded</p>
              ) : (
                <label key={scope_id}>
                  <input
                    type="checkbox"
                    checked={!left.includes(scope_id)}
                    onChange={(e) =>
                      setLeft((out) =>
                        e.target.checked
                          ? out.filter((id) => id !== scope_id)
                          : [...out, scope_id],
                      )
                    }
                  />{" "}
                  {names[scope_id]}
                </label>
              ),
            )}
          </fieldset>
        )}
        {!selected.length && (
          <p id="record-none">Select at least one part to record.</p>
        )}
        <button
          ref={opener}
          type="button"
          aria-disabled={busy || !!blocked || !selected.length}
          aria-describedby={
            blocked
              ? "record-blocked"
              : selected.length
                ? undefined
                : "record-none"
          }
          onClick={() => {
            if (!blocked && selected.length) void run(open);
          }}
        >
          {selected.length < outstanding.length
            ? "Review and record what is selected"
            : recorded.size
              ? "Review and record the rest of this meal"
              : "Review and record this meal"}
        </button>
        {status}
        {behind && <p>{behind}</p>}
        {waiting.map((each) => {
          const parts = each.scopes.map((scope) => scope.scope_id);
          // It cannot be completed any more.
          if (parts.some((scope) => recorded.has(scope))) return null;
          const name = `review by ${each.reviewed_by} from ${startedAt(each.reviewed_at)}`;
          return (
            <p key={each.id}>
              A {name} is waiting
              {parts.length < outstanding.length &&
                ` for ${listOf(parts, names)}`}
              .{" "}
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
  const rest = outstanding.filter(
    (id) => !review.scopes.some((scope) => scope.scope_id === id),
  );
  const wrong = review.scopes
    .filter(
      ({ scope_id, output }) =>
        output && splits[scope_id] && problemOf(splits[scope_id], output),
    )
    .map((scope) => scope.scope_id);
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
        Nothing is taken from stock until you record it.
      </p>
      {!!rest.length && (
        <p>
          Only{" "}
          {listOf(
            review.scopes.map((scope) => scope.scope_id),
            names,
          )}{" "}
          will be recorded. Left for later: {listOf(rest, names)}.
        </p>
      )}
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
              <FreshPortions fresh={scope.fresh} names={names} />
              {scope.output && (
                <OutputReview
                  output={scope.output}
                  name={name}
                  split={splits[scope.scope_id]}
                  onSplit={(split) =>
                    setSplits(({ [scope.scope_id]: _, ...others }) =>
                      split ? { ...others, [scope.scope_id]: split } : others,
                    )
                  }
                />
              )}
            </section>
          );
        })}
      </fieldset>
      {status}
      {!!wrong.length && (
        <p id="record-wrong">
          Put the amounts right first for: {listOf(wrong, names)}.
        </p>
      )}
      <button
        type="button"
        aria-disabled={busy || !!blocked || !!wrong.length}
        aria-describedby={
          blocked ? "record-blocked" : wrong.length ? "record-wrong" : undefined
        }
        onClick={() => {
          if (!blocked && !wrong.length) void run(complete);
        }}
      >
        {!deduct
          ? "Record without taking from stock"
          : rest.length
            ? "Record what was reviewed"
            : "Record this meal"}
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
