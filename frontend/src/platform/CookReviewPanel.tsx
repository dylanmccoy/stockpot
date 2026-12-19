import { useRef, useState } from "react";
import { request, type Document } from "./api";

type Row = { requirement_id: string; food: string; unit: string | null; requested: string | null;
  estimated: boolean; default_skip: boolean; included: boolean; status: string };
type Review = { id: string; revision_id: string; rows: Row[]; unresolved: Array<{ text: string }> };
type Effect = { requirement_id: string; food: string; unit: string | null; requested: string | null;
  actual: string; reason: string; note: string };
type Result = { id: string; effects: Effect[]; rating: number | null; feedback: string; discrepancies: string; retained: string };
type Edit = { requirement_id: string; amount: string; accept_estimate: boolean; skip: boolean; note: string; proposed_text: string };

export function CookReviewPanel({ recipeId, revision, version, disabled, onPropose, onUnauthorized }: {
  recipeId: string; revision: string; version: number; disabled: boolean;
  onPropose: (document: Document, reason: string) => void; onUnauthorized: () => void;
}) {
  const [review, setReview] = useState<Review | null>(null);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [deduct, setDeduct] = useState(true);
  const [rating, setRating] = useState("");
  const [feedback, setFeedback] = useState("");
  const [discrepancies, setDiscrepancies] = useState("");
  const [retained, setRetained] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const operation = useRef<{ signature: string; id: string } | null>(null);
  const running = useRef(false);
  function key(body: unknown) {
    const signature = JSON.stringify(body);
    if (operation.current?.signature !== signature) operation.current = { signature, id: crypto.randomUUID() };
    return operation.current.id;
  }
  async function run(action: () => Promise<void>) {
    if (running.current) return;
    running.current = true; setBusy(true); setError("");
    try { await action(); } catch (e) {
      if (e && typeof e === "object" && "status" in e && e.status === 401) onUnauthorized();
      setError(e instanceof Error ? e.message : "Cook recording failed");
    } finally { running.current = false; setBusy(false); }
  }
  async function open() {
    const body = { revision_id: revision, version };
    const data = await request<Review>("/recipes/" + recipeId + "/cook-reviews", "POST",
      { ...body, operation_id: key(["review", body]) });
    operation.current = null; setReview(data); setResult(null);
    setEdits(Object.fromEntries(data.rows.map(r => [r.requirement_id, { requirement_id: r.requirement_id,
      amount: r.requested ?? "", accept_estimate: false, skip: r.default_skip, note: "", proposed_text: "" }])));
  }
  function update(id: string, patch: Partial<Edit>) {
    setEdits(current => ({ ...current, [id]: { ...current[id], ...patch } }));
  }
  async function complete() {
    if (!review) return;
    const body = { review_id: review.id, deduct, edits: Object.values(edits).map(e => ({ ...e, amount: e.amount || null })),
      rating: rating ? Number(rating) : null, feedback, discrepancies, retained };
    const data = await request<Result>("/cooks", "POST", { ...body, operation_id: key(["complete", body]) });
    operation.current = null; setResult(data); setReview(null);
  }
  async function propose() {
    if (!result) return;
    const draft = await request<{ document: Document; reason: string }>("/cooks/" + result.id + "/proposal");
    onPropose(draft.document, draft.reason);
  }
  return <section aria-label="Record a cook">
    {!review && !result && <button disabled={disabled || busy} onClick={() => void run(open)}>Mark as cooked</button>}
    {review && <fieldset disabled={busy}><legend>Review cooking effects</legend>
      <label><input type="checkbox" checked={deduct} onChange={e => setDeduct(e.target.checked)} /> Deduct stock</label>
      {review.rows.map(r => <fieldset key={r.requirement_id}><legend>{r.food} · {r.status}</legend>
        {r.requested && r.unit && <label>Actual requested amount ({r.unit})<input value={edits[r.requirement_id].amount}
          onChange={e => update(r.requirement_id, { amount: e.target.value })} /></label>}
        <label><input type="checkbox" checked={edits[r.requirement_id].skip}
          onChange={e => update(r.requirement_id, { skip: e.target.checked })} /> Skip deduction</label>
        {r.estimated && <p>Estimated quantity requires approval.</p>}
        <label><input type="checkbox" checked={edits[r.requirement_id].accept_estimate}
          onChange={e => update(r.requirement_id, { accept_estimate: e.target.checked })} /> Accept estimates</label>
        <label>Actual correction or note<input value={edits[r.requirement_id].note}
          onChange={e => update(r.requirement_id, { note: e.target.value })} /></label>
        <label>Suggested ingredient wording (optional)<input value={edits[r.requirement_id].proposed_text}
          onChange={e => update(r.requirement_id, { proposed_text: e.target.value })} /></label>
      </fieldset>)}
      {review.unresolved.map((r, i) => <p key={i}>Skipped unresolved · {r.text}</p>)}
      <label>Discrepancies<textarea value={discrepancies} onChange={e => setDiscrepancies(e.target.value)} /></label>
      <label>Retained output decisions<textarea value={retained} onChange={e => setRetained(e.target.value)} /></label>
      <label>Rating<select value={rating} onChange={e => setRating(e.target.value)}>
        <option value="">No rating</option>{[1,2,3,4,5].map(n => <option key={n} value={n}>{n}</option>)}</select></label>
      <label>Feedback<textarea value={feedback} onChange={e => setFeedback(e.target.value)} /></label>
      <button onClick={() => void run(complete)}>Confirm cook</button>
      <button onClick={() => { setReview(null); operation.current = null; }}>Cancel review</button>
    </fieldset>}
    {result && <section><h4>Cook recorded</h4><ul>{result.effects.map(e => <li key={e.requirement_id}>
      {e.food} · Requested {e.requested ?? "unknown"} · Actual {e.actual} {e.unit} · {e.reason} {e.note}
    </li>)}</ul>
      <button disabled={busy} onClick={() => void run(propose)}>Propose a recipe revision</button>
      <button onClick={() => setResult(null)}>Close result</button>
    </section>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

