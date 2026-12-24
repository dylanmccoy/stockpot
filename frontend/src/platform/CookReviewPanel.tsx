import { useEffect, useRef, useState } from "react";
import { type Document } from "./api";
import { MealHistory } from "./MealRecord";
import { exact, measured, readable } from "./readableAmount";
import { statusWord } from "./stockLevels";
import { errorText, usePanelRequest } from "./usePanelRequest";

/** What a linked recipe supplies: its titles from this recipe down, and what this recipe calls it. */
type Portion = { recipe: string; original: string };
type Row = Partial<Portion> & {
  requirement_id: string;
  /** Stock made earlier that covers a linked recipe. It is no line of this recipe. */
  prepared?: true;
  /** The amount is exact, but the balance it comes from is an estimate. */
  estimated_stock?: boolean;
  food: string;
  unit: string | null;
  requested: string | null;
  estimated: boolean;
  default_skip: boolean;
  included: boolean;
  /** How stock covers an ingredient. A prepared portion has none. */
  status?: string;
};
/** A portion of a linked recipe that does not come out of stock, and why. */
type NotTaken = Portion & {
  food: string;
  unit: string;
  requested: string | null;
  reason: string;
};
type Review = {
  trusted_estimates?: boolean;
  id: string;
  revision_id: string;
  rows: Row[];
  /** Left out of reviews saved before prepared portions were recorded. */
  not_taken?: NotTaken[];
  expansion?: { problem: string | null };
  unresolved: Array<{ text: string }>;
};
type Change = {
  id: string;
  unit: string;
  before: string;
  after: string;
  amount: string;
  estimated: boolean;
};
type Effect = Partial<Portion> & {
  prepared?: true;
  requirement_id: string;
  food: string;
  unit: string | null;
  requested: string | null;
  actual: string;
  reason: string;
  note: string;
  changes?: Change[];
};
type Result = {
  id: string;
  revision_id: string;
  effects: Effect[];
  rating: number | null;
  feedback: string;
  discrepancies: string;
  retained: string;
};
type Edit = {
  requirement_id: string;
  amount: string;
  accept_estimate: boolean;
  skip: boolean;
  note: string;
  proposed_text: string;
};

/** The linked recipe, with this recipe's own name for it when that says more. */
const linked = ({ recipe, original }: Partial<Portion>) =>
  recipe + (original === recipe ? "" : " (" + original + ")");
const foodOf = (line: Row | Effect) =>
  line.food + (line.prepared ? " · Prepared portion of " + linked(line) : "");

export function CookReviewPanel({
  recipeId,
  revision,
  currentRevision,
  version,
  choices,
  disabled,
  onPropose,
}: {
  recipeId: string;
  revision: string;
  currentRevision: string;
  version: number;
  choices: Record<string, Array<string | null>>;
  disabled: boolean;
  onPropose?: (document: Document, reason: string) => void;
}) {
  const [review, setReview] = useState<Review | null>(null);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [deduct, setDeduct] = useState(true);
  const [rating, setRating] = useState("");
  const [feedback, setFeedback] = useState("");
  const [discrepancies, setDiscrepancies] = useState("");
  const [retained, setRetained] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [history, setHistory] = useState<Result[]>([]);
  const [pending, setPending] = useState<Review[]>([]);
  const { read, write, run, busy, error, setError } = usePanelRequest();
  const changes = useRef(0);
  useEffect(() => {
    let active = true;
    const version = changes.current;
    // A cook recorded since the panel opened is newer than either list.
    const latest = () => active && version === changes.current;
    const load = <T,>(path: string, show: (data: T) => void) =>
      read<T>("/recipes/" + recipeId + path).then(
        (data) => {
          if (data && latest()) show(data);
        },
        (e) => {
          if (latest()) setError(errorText(e));
        },
      );
    void load<{ cook_records: Result[] }>("/cook-records", (saved) =>
      setHistory(saved.cook_records),
    );
    void load<{ cook_reviews: Review[] }>("/cook-reviews", (saved) =>
      setPending(saved.cook_reviews),
    );
    return () => {
      active = false;
    };
  }, [recipeId, read, setError]);
  // This route takes no key. Discarding twice is the same as once.
  const discard = (id: string) =>
    write("/cook-reviews/" + id, "DELETE", { operation_id: undefined });
  async function open() {
    setDeduct(true);
    setRating("");
    setFeedback("");
    setDiscrepancies("");
    setRetained("");
    const data = await write<Review>(
      "/recipes/" + recipeId + "/cook-reviews",
      "POST",
      { base_revision: revision, version, choices },
    );
    if (!data) return;
    changes.current++;
    activate(data);
    setPending((old) => [...old, data]);
  }
  function activate(data: Review) {
    setDeduct(true);
    setRating("");
    setFeedback("");
    setDiscrepancies("");
    setRetained("");
    setReview(data);
    setResult(null);
    setEdits(
      Object.fromEntries(
        data.rows.map((r) => [
          r.requirement_id,
          {
            requirement_id: r.requirement_id,
            amount: readable(r.requested ?? "", r.unit),
            accept_estimate: false,
            skip: r.default_skip,
            note: "",
            proposed_text: "",
          },
        ]),
      ),
    );
  }
  function update(id: string, patch: Partial<Edit>) {
    setEdits((current) => ({ ...current, [id]: { ...current[id], ...patch } }));
  }
  async function complete() {
    if (!review) return;
    const rowsById = Object.fromEntries(
      review.rows.map((r) => [r.requirement_id, r]),
    );
    const body = {
      review_id: review.id,
      deduct,
      edits: Object.values(edits).map((e) => ({
        ...e,
        amount:
          rowsById[e.requirement_id]?.requested !== null
            ? exact(
                e.amount.trim(),
                rowsById[e.requirement_id]?.requested,
                rowsById[e.requirement_id]?.unit,
              )
            : null,
      })),
      rating: rating ? Number(rating) : null,
      feedback,
      discrepancies,
      retained,
    };
    const data = await write<Result>("/cook-records", "POST", body);
    if (!data) return;
    changes.current++;
    setResult(data);
    setReview(null);
    setHistory((old) => [data, ...old]);
    setPending((old) => old.filter((r) => r.id !== review.id));
  }
  async function propose(id: string) {
    if (!onPropose) return;
    const draft = await read<{
      document: Document;
      reason: string;
      base_revision: string;
    }>("/cook-records/" + id + "/proposal");
    if (!draft) return;
    if (draft.base_revision !== currentRevision)
      throw new Error("Recipe changed. Reload before proposing a revision.");
    onPropose(draft.document, draft.reason);
  }
  return (
    <section aria-label="Record cooking">
      {!review && !result && (
        <button disabled={disabled || busy} onClick={() => void run(open)}>
          Mark as cooked
        </button>
      )}
      {!review &&
        !result &&
        pending.map((r, i) => (
          <div key={r.id}>
            <button disabled={busy} onClick={() => activate(r)}>
              Resume cook review {i + 1}
            </button>
            <span> · Pinned revision {r.revision_id}</span>
            <button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  if (!(await discard(r.id))) return;
                  changes.current++;
                  setPending((old) => old.filter((item) => item.id !== r.id));
                })
              }
            >
              Discard cook review {i + 1}
            </button>
          </div>
        ))}
      {review && (
        <fieldset disabled={busy}>
          <legend>Review cooking effects</legend>
          <label>
            <input
              type="checkbox"
              checked={deduct}
              onChange={(e) => setDeduct(e.target.checked)}
            />{" "}
            Deduct stock
          </label>
          {review.rows.map((r) => (
            <fieldset key={r.requirement_id}>
              <legend>
                {foodOf(r)}
                {r.status && " · " + statusWord(r.status)}
                {r.default_skip ? " · Skipped by default" : ""}
              </legend>
              {r.requested && r.unit && (
                <label>
                  Actual requested amount ({r.unit})
                  <input
                    value={edits[r.requirement_id].amount}
                    onChange={(e) =>
                      update(r.requirement_id, { amount: e.target.value })
                    }
                  />
                </label>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={edits[r.requirement_id].skip}
                  onChange={(e) =>
                    update(r.requirement_id, { skip: e.target.checked })
                  }
                />{" "}
                Skip deduction
              </label>
              {(r.estimated || r.estimated_stock) && (
                <p>
                  {review.trusted_estimates
                    ? "Household policy permits estimated deductions. Policy is checked when recording."
                    : "Estimated quantity requires approval unless household policy permits it."}
                </p>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={edits[r.requirement_id].accept_estimate}
                  onChange={(e) =>
                    update(r.requirement_id, {
                      accept_estimate: e.target.checked,
                    })
                  }
                />{" "}
                Accept estimates
              </label>
              <label>
                Actual correction or note
                <input
                  value={edits[r.requirement_id].note}
                  onChange={(e) =>
                    update(r.requirement_id, { note: e.target.value })
                  }
                />
              </label>
              {!r.prepared && (
                <label>
                  Suggested ingredient wording (optional)
                  <input
                    value={edits[r.requirement_id].proposed_text}
                    onChange={(e) =>
                      update(r.requirement_id, {
                        proposed_text: e.target.value,
                      })
                    }
                  />
                </label>
              )}
            </fieldset>
          ))}
          {!!review.not_taken?.length && (
            <section aria-label="Portions that take nothing from stock">
              <h4>Portions that take nothing from stock</h4>
              <ul>
                {review.not_taken.map((each, i) => (
                  <li key={i}>
                    <strong>{each.food}</strong>
                    {linked(each) !== each.food && <> · {linked(each)}</>}
                    {each.requested !== null && (
                      <> · {measured(each.requested, each.unit)}</>
                    )}{" "}
                    · Not taken from stock. {each.reason}.
                  </li>
                ))}
              </ul>
            </section>
          )}
          {review.expansion?.problem && (
            <p>
              This plan links to too many recipes to work out, so nothing is
              taken from stock for any linked recipe.
            </p>
          )}
          {review.unresolved.map((r, i) => (
            <p key={i}>Skipped unresolved · {r.text}</p>
          ))}
          <label>
            Discrepancies
            <textarea
              value={discrepancies}
              onChange={(e) => setDiscrepancies(e.target.value)}
            />
          </label>
          <label>
            Retained output decisions
            <textarea
              value={retained}
              onChange={(e) => setRetained(e.target.value)}
            />
          </label>
          <label>
            Rating
            <select value={rating} onChange={(e) => setRating(e.target.value)}>
              <option value="">No rating</option>
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <label>
            Feedback
            <textarea
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
            />
          </label>
          <button onClick={() => void run(complete)}>Save cook record</button>
          <button
            onClick={() =>
              void run(async () => {
                if (!(await discard(review.id))) return;
                changes.current++;
                setReview(null);
                setPending((old) => old.filter((r) => r.id !== review.id));
              })
            }
          >
            Cancel review
          </button>
        </fieldset>
      )}
      {result && (
        <section>
          <h4>Cook record saved</h4>
          <ul>
            {result.effects.map((e) => (
              <li key={e.requirement_id}>
                {foodOf(e)} · Requested{" "}
                {readable(e.requested ?? "unknown", e.unit)} · Actual{" "}
                {readable(e.actual, e.unit)} {e.unit} · {e.reason} {e.note}
                {!!e.changes?.length && (
                  <span>
                    {" "}
                    ·{" "}
                    {e.changes
                      .map(
                        (ch) =>
                          `${readable(ch.before, ch.unit)} → ${readable(ch.after, ch.unit)} ${ch.unit}`,
                      )
                      .join(", ")}
                  </span>
                )}
              </li>
            ))}
          </ul>
          {onPropose && (
            <button
              disabled={busy || disabled}
              onClick={() => void run(() => propose(result.id))}
            >
              Propose a recipe revision
            </button>
          )}
          <button onClick={() => setResult(null)}>Close result</button>
        </section>
      )}
      {!!history.length && (
        <section aria-label="Cook history">
          <h4>Cook history</h4>
          {history.slice(0, 10).map((cook) => (
            <article key={cook.id}>
              <p>
                Revision {cook.revision_id} · Rating {cook.rating ?? "None"}
              </p>
              {cook.feedback && <p>{cook.feedback}</p>}
              {cook.discrepancies && <p>{cook.discrepancies}</p>}
              {cook.retained && <p>Retained outputs · {cook.retained}</p>}
              {onPropose && (
                <button
                  disabled={busy || disabled}
                  onClick={() => void run(() => propose(cook.id))}
                >
                  Propose from this cook record
                </button>
              )}
            </article>
          ))}
        </section>
      )}
      <MealHistory recipeId={recipeId} />
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
