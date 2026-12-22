import { useEffect, useRef, useState } from "react";
import { request, type Document } from "./api";
import { exact, readable } from "./readableAmount";

type Row = {
  requirement_id: string;
  food: string;
  unit: string | null;
  requested: string | null;
  estimated: boolean;
  default_skip: boolean;
  included: boolean;
  status: string;
};
type Review = {
  trusted_estimates?: boolean;
  id: string;
  revision_id: string;
  rows: Row[];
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
type Effect = {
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

export function CookReviewPanel({
  recipeId,
  revision,
  currentRevision,
  version,
  choices,
  disabled,
  onPropose,
  onUnauthorized,
}: {
  recipeId: string;
  revision: string;
  currentRevision: string;
  version: number;
  choices: Record<string, Array<string | null>>;
  disabled: boolean;
  onPropose?: (document: Document, reason: string) => void;
  onUnauthorized: () => void;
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
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const operation = useRef<{ signature: string; id: string } | null>(null);
  const running = useRef(false);
  const changes = useRef(0);
  const mounted = useRef(true);
  const onUnauthorizedRef = useRef(onUnauthorized);
  useEffect(() => {
    onUnauthorizedRef.current = onUnauthorized;
  }, [onUnauthorized]);
  const token = sessionStorage.getItem("platform-token");
  const isCurrent = () =>
    mounted.current && token === sessionStorage.getItem("platform-token");
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    let active = true;
    const version = changes.current;
    const handleLoadError = (e: unknown) => {
      if (
        !active ||
        version !== changes.current ||
        token !== sessionStorage.getItem("platform-token")
      )
        return;
      if (e && typeof e === "object" && "status" in e && e.status === 401) {
        onUnauthorizedRef.current();
        return;
      }
      setError(e instanceof Error ? e.message : "Could not load cook history");
    };
    void request<Result[]>("/recipes/" + recipeId + "/cooks")
      .then((data) => {
        if (
          active &&
          version === changes.current &&
          token === sessionStorage.getItem("platform-token")
        )
          setHistory(data);
      })
      .catch(handleLoadError);
    void request<Review[]>("/recipes/" + recipeId + "/cook-reviews")
      .then((data) => {
        if (
          active &&
          version === changes.current &&
          token === sessionStorage.getItem("platform-token")
        )
          setPending(data);
      })
      .catch(handleLoadError);
    return () => {
      active = false;
    };
  }, [recipeId, token]);
  function key(body: unknown) {
    const signature = JSON.stringify(body);
    if (operation.current?.signature !== signature)
      operation.current = { signature, id: crypto.randomUUID() };
    return operation.current.id;
  }
  async function run(action: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      if (!isCurrent()) return;
      if (e && typeof e === "object" && "status" in e && e.status === 401) {
        onUnauthorized();
        return;
      }
      setError(e instanceof Error ? e.message : "Cook recording failed");
    } finally {
      running.current = false;
      if (isCurrent()) setBusy(false);
    }
  }
  async function open() {
    const body = { revision_id: revision, version, choices };
    setDeduct(true);
    setRating("");
    setFeedback("");
    setDiscrepancies("");
    setRetained("");
    const data = await request<Review>(
      "/recipes/" + recipeId + "/cook-reviews",
      "POST",
      { ...body, operation_id: key(["review", body]) },
    );
    if (!isCurrent()) return;
    changes.current++;
    operation.current = null;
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
    const data = await request<Result>("/cooks", "POST", {
      ...body,
      operation_id: key(["complete", body]),
    });
    if (!isCurrent()) return;
    changes.current++;
    operation.current = null;
    setResult(data);
    setReview(null);
    setHistory((old) => [data, ...old]);
    setPending((old) => old.filter((r) => r.id !== review.id));
  }
  async function propose(id: string) {
    if (!onPropose) return;
    const draft = await request<{
      document: Document;
      reason: string;
      base_revision: string;
    }>("/cooks/" + id + "/proposal");
    if (!isCurrent()) return;
    if (draft.base_revision !== currentRevision)
      throw new Error("Recipe changed. Reload before proposing a revision.");
    onPropose(draft.document, draft.reason);
  }
  return (
    <section aria-label="Record a cook">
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
                  await request("/cook-reviews/" + r.id, "DELETE");
                  if (!isCurrent()) return;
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
                {r.food} · {r.status}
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
              {r.estimated && (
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
              <label>
                Suggested ingredient wording (optional)
                <input
                  value={edits[r.requirement_id].proposed_text}
                  onChange={(e) =>
                    update(r.requirement_id, { proposed_text: e.target.value })
                  }
                />
              </label>
            </fieldset>
          ))}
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
          <button onClick={() => void run(complete)}>Confirm cook</button>
          <button
            onClick={() =>
              void run(async () => {
                await request("/cook-reviews/" + review.id, "DELETE");
                if (!isCurrent()) return;
                changes.current++;
                setReview(null);
                operation.current = null;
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
          <h4>Cook recorded</h4>
          <ul>
            {result.effects.map((e) => (
              <li key={e.requirement_id}>
                {e.food} · Requested{" "}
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
        <section aria-label="Recent cooks">
          <h4>Recent cooks</h4>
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
                  Propose from this cook
                </button>
              )}
            </article>
          ))}
        </section>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
