import { Fragment, useEffect, useRef, useState } from "react";
import { request, RequestError, type Document, type Recipe } from "./api";
import { readPrivateDraft, removePrivateDraft, writePrivateDraft } from "./draftStorage";
import { EngineeringEditor, EngineeringSummary, type FieldWarning } from "./EngineeringEditor";

/** Words in the pinned source that the cook says give one ingredient's amount. */
export type Passage = { ingredient_id: string; line_id: string; text: string };

export type Conversion = {
  id: string;
  recipe_id: string;
  state: "review" | "approved" | "rejected" | "cancelled";
  version: number;
  base_revision: string;
  current_revision: string;
  stale: boolean;
  source: Document;
  provenance: {
    method: string; revision_number: number; import_method?: string; origin?: string | null;
    source_image_id?: string; attribution?: string | null; captured_at?: string;
    transcript_version?: number; approved_revision?: string;
  };
  document: Document;
  passages: Passage[];
  warnings: FieldWarning[];
  blockers: string[];
  allocations: Array<{ action_id: string; source: string; source_id: string; remainder: boolean; quantity: string | null }>;
  applied_revision: string | null;
};

const MARKER = /\s*\[([A-Za-z0-9_-]{1,12})\]/g;

/** A reference nothing links to any more is removed, keeping the source's own brackets. */
export function dropUnlinkedReferences(document: Document, source: Document): Document {
  const graph = document.engineering;
  const declared = new Set((graph?.actions ?? []).flatMap(a => [...a.inputs, ...a.outputs].map(item => item.reference)));
  return { ...document, steps: document.steps.map(step => {
    const original = source.steps.find(line => line.id === step.id)?.text ?? "";
    const kept = new Map<string, number>();
    for (const [, token] of original.matchAll(MARKER)) kept.set(token, (kept.get(token) ?? 0) + 1);
    const text = step.text.replace(MARKER, (marker, token: string) => {
      const left = kept.get(token) ?? 0;
      kept.set(token, left - 1);
      return left > 0 || declared.has(token) ? marker : "";
    });
    return text === step.text ? step : { ...step, text };
  }) };
}

/** The whole source line, with every marked passage highlighted where the checks read it. */
function Highlighted({ text, passages }: { text: string; passages: string[] }) {
  const ranges = passages.map(passage => [text.indexOf(passage), passage.length] as const)
    .filter(([start]) => start >= 0).map(([start, length]) => [start, start + length])
    .sort((a, b) => a[0]! - b[0]!);
  const merged: number[][] = [];
  for (const [start, end] of ranges) {
    const last = merged[merged.length - 1];
    if (last && start! <= last[1]!) last[1] = Math.max(last[1]!, end!);
    else merged.push([start!, end!]);
  }
  let shown = 0;
  return <>
    {merged.map(([start, end]) => {
      const before = text.slice(shown, start);
      shown = end!;
      return <Fragment key={start}>{before}<mark>{text.slice(start, end)}</mark></Fragment>;
    })}
    {text.slice(shown)}
  </>;
}

/** A form, not a text selection, so it works by keyboard and by tapping. */
function PassageMarker({ source, onMark }: { source: Document; onMark: (passage: Passage) => void }) {
  const [ingredient, setIngredient] = useState("");
  const [line, setLine] = useState("");
  const [text, setText] = useState("");
  const lines = [
    ...source.steps.map((item, i) => ({ id: item.id, text: item.text, name: `Step ${i + 1}: ${item.text}` })),
    ...source.ingredients.map((item, i) => ({ id: item.id, text: item.text, name: `Ingredient ${i + 1}: ${item.text}` })),
  ];
  const chosen = lines.find(item => item.id === line);
  const copied = !!chosen && !!text && chosen.text.includes(text);
  return <fieldset>
    <legend>Mark the passage that states an amount</legend>
    <p>Use this when the draft says an amount is not stated but the source does state it.</p>
    <p>A marked amount is taken on your word: check the rest of its step, such as “for each tin”.</p>
    <label>Amount of
      <select value={ingredient} onChange={e => setIngredient(e.target.value)}>
        <option value="">Choose an ingredient</option>
        {source.ingredients.map((item, i) => <option key={item.id} value={item.id ?? ""}>{i + 1}. {item.text}</option>)}
      </select>
    </label>
    <label>Source line
      <select value={line} onChange={e => {
        setLine(e.target.value);
        setText(lines.find(item => item.id === e.target.value)?.text ?? "");
      }}>
        <option value="">Choose a line</option>
        {lines.map(item => <option key={item.id} value={item.id ?? ""}>{item.name}</option>)}
      </select>
    </label>
    <label>Passage<input value={text} maxLength={500} onChange={e => setText(e.target.value)} /></label>
    {!!chosen && !!text && !copied && <p>Copy the words exactly as the source has them.</p>}
    <button type="button" disabled={!ingredient || !copied} onClick={() => {
      onMark({ ingredient_id: ingredient, line_id: line, text });
      setLine(""); setText("");
    }}>Mark passage</button>
  </fieldset>;
}

export function ConversionReview({ recipe, onClose, onApproved, onUnauthorized }: {
  recipe: Recipe; onClose: () => void; onApproved: (recipe: Recipe) => void; onUnauthorized: () => void;
}) {
  const [review, setReview] = useState<Conversion | null>(null);
  const [document, setDocument] = useState<Document | null>(null);
  const [passages, setPassages] = useState<Passage[]>([]);
  const [ended, setEnded] = useState("");
  const [elsewhere, setElsewhere] = useState<Conversion | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const mounted = useRef(false);
  const pending = useRef<{ signature: string; id: string } | null>(null);
  const token = sessionStorage.getItem("platform-token");
  const dirty = !!review && !!document
    && JSON.stringify([document, passages]) !== JSON.stringify([review.document, review.passages]);

  /** Ignore responses that arrive after sign-out or after this panel closed. */
  async function send<T>(path: string, method = "GET", body?: unknown): Promise<T | null> {
    const owner = sessionStorage.getItem("platform-token");
    const current = () => mounted.current && owner === sessionStorage.getItem("platform-token");
    try {
      const result = await request<T>(path, method, body);
      return current() ? result : null;
    } catch (e) {
      if (!current()) return null;
      if (e instanceof RequestError && e.status === 401) onUnauthorized();
      throw e;
    }
  }

  async function write<T>(path: string, method: string, body: object) {
    const signature = JSON.stringify([path, method, body]);
    if (pending.current?.signature !== signature) pending.current = { signature, id: crypto.randomUUID() };
    const result = await send<T>(path, method, { operation_id: pending.current.id, ...body });
    pending.current = null;
    return result;
  }

  async function run(action: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true); setError(""); setStatus("");
    try { await action(); }
    catch (e) {
      const detail = e instanceof RequestError ? e.detail as { message?: string; version?: number } | undefined : undefined;
      if (detail?.message === "Recipe changed") {
        setError("The recipe changed since this draft was pinned. Your edits are preserved here. A new draft starts from the saved recipe, so copy what you need before cancelling this one.");
      } else {
        setError(e instanceof Error ? e.message : "Request failed");
        if (detail?.version && review) {
          const latest = await send<Conversion>("/conversions/" + review.id).catch(() => null);
          if (latest) setElsewhere(latest);
        }
      }
    } finally {
      running.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function open(next: Conversion | null) {
    const cached = next && readPrivateDraft<{ document: Document; passages?: Passage[]; version: number }>(
      "conversion:" + next.id, "draft", token);
    const behind = !!cached && cached.value.version !== next!.version;
    // Edits keep the version they started from until the cook chooses, so a reload asks again.
    setReview(next && behind ? { ...next, version: cached.value.version } : next);
    setDocument(cached?.value.document ?? next?.document ?? null);
    setPassages(cached?.value.passages ?? next?.passages ?? []);
    setElsewhere(behind ? next : null);
  }

  useEffect(() => {
    mounted.current = true;
    void run(async () => {
      const items = await send<Conversion[]>("/recipes/" + recipe.id + "/conversions");
      if (!items) return;
      const unfinished = items.find(item => item.state === "review") ?? null;
      setEnded(unfinished ? "" : items[0]?.state ?? "");
      open(unfinished);
      setLoaded(true);
    });
    return () => { mounted.current = false; running.current = false; };
    // Load once per recipe. The helpers only close over refs and state setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipe.id]);

  useEffect(() => {
    if (!review || !document) return;
    if (dirty) writePrivateDraft("conversion:" + review.id, "draft", token, { document, passages, version: review.version });
    else removePrivateDraft("conversion:" + review.id, "draft");
  }, [review, document, passages, dirty, token]);

  async function start() {
    const next = await write<Conversion>("/recipes/" + recipe.id + "/conversions", "POST", {
      base_revision: recipe.revision_id,
      document: { ...recipe.document, engineering: recipe.document.engineering ?? { complete: false, totals: [], actions: [] } },
    });
    if (next) open(next);
  }

  async function save() {
    const next = await write<Conversion>("/conversions/" + review!.id, "PATCH", { version: review!.version, document, passages });
    if (!next) return;
    removePrivateDraft("conversion:" + next.id, "draft");
    setReview(next);
    setDocument(next.document);
    setPassages(next.passages);
    setStatus("Draft saved.");
  }

  async function decide(decision: "approve" | "reject" | "cancel") {
    if (dirty && !window.confirm("Unsaved edits will be discarded. Continue?")) return;
    const next = await write<Conversion>("/conversions/" + review!.id + "/decision", "POST",
      { version: review!.version, decision });
    if (!next) return;
    removePrivateDraft("conversion:" + next.id, "draft");
    open(null);
    setEnded(next.state);
    if (decision !== "approve") {
      setStatus(decision === "reject" ? "Proposal rejected. The recipe is unchanged." : "Draft cancelled. The recipe is unchanged.");
      return;
    }
    setStatus("Approved and saved.");
    setLoaded(false);
    try {
      const saved = await send<Recipe>("/recipes/" + recipe.id);
      if (saved) onApproved(saved);
    } catch {
      setError("The recipe was saved but could not be reloaded. Close the review to reload it.");
    }
  }

  const source = review?.source;
  const flagged = (field: string) => review?.warnings.filter(w => w.field === field) ?? [];
  const marks = (lineId: string) => passages.filter(mark => mark.line_id === lineId).map(mark => {
    const number = (source?.ingredients.findIndex(item => item.id === mark.ingredient_id) ?? -1) + 1;
    return <p key={mark.ingredient_id + mark.text}>
      Marked for ingredient {number}, {source?.ingredients[number - 1]?.text}: “{mark.text}”{" "}
      <button type="button" aria-label={`Remove marked passage “${mark.text}”`}
        onClick={() => setPassages(passages.filter(item => item !== mark))}>Remove</button>
    </p>;
  });
  const highlighted = (line: Document["steps"][number] | Document["ingredients"][number]) => <Highlighted text={line.text}
    passages={passages.filter(mark => mark.line_id === line.id).map(mark => mark.text)} />;
  const total = (id: string) => document?.engineering?.totals.find(t => t.ingredient_id === id)?.unit ?? "";
  return <section aria-label="Engineering conversion" className="conversion-review">
    <h2>Convert {recipe.document.title}</h2>
    <button type="button" onClick={onClose}>Close review</button>
    {error && <p role="alert">{error}</p>}
    {status && <p role="status">{status}</p>}
    {loaded && !review && <>
      {ended && <p>The last review was {ended}.</p>}
      <p>Draft engineering actions against revision {recipe.number}. The recipe changes only when you approve.</p>
      <button type="button" disabled={busy} onClick={() => void run(start)}>Start conversion draft</button>
    </>}
    {review && source && document && <fieldset disabled={busy} className="session">
      {elsewhere && <div role="group" aria-label="Draft changed elsewhere">
        <p>This draft was saved elsewhere. Your edits are still here.</p>
        <button type="button" onClick={() => { setReview(elsewhere); setElsewhere(null); setError(""); }}>Keep my edits</button>
        <button type="button" onClick={() => {
          removePrivateDraft("conversion:" + elsewhere.id, "draft");
          setReview(elsewhere); setDocument(elsewhere.document); setPassages(elsewhere.passages);
          setElsewhere(null); setError("");
        }}>Use the saved draft</button>
      </div>}
      <p>Draft in review · saved version {review.version}</p>
      {review.stale && <p role="status">The recipe changed after this draft was pinned, so it cannot be approved. Your edits stay here.</p>}
      <section aria-label="Source">
        <h3>Source · revision {review.provenance.revision_number}</h3>
        {review.provenance.import_method && <p>Imported by {review.provenance.import_method}
          {review.provenance.origin && <> from <span className="source-digest">{review.provenance.origin}</span></>}</p>}
        {review.provenance.source_image_id && <dl aria-label="Image provenance" className="source-digest">
          <dt>Attribution</dt><dd>{review.provenance.attribution ?? "None recorded"}</dd>
          <dt>Captured</dt><dd>{new Date(review.provenance.captured_at!).toLocaleString()}</dd>
          <dt>Image</dt><dd>{review.provenance.source_image_id}</dd>
          <dt>Transcript version</dt><dd>{review.provenance.transcript_version}</dd>
          <dt>Approved revision</dt><dd>{review.provenance.approved_revision}</dd>
        </dl>}
        <h4>Ingredients</h4>
        <ul>{source.ingredients.map(line => <li key={line.id}>{highlighted(line)}
          {flagged("ingredients." + line.id).map(w => <p className="conversion-flag" key={w.message}>Check: {w.message}</p>)}
          {marks(line.id!)}
        </li>)}</ul>
        <h4>Steps</h4>
        <ol>{source.steps.map(line => <li key={line.id}>{highlighted(line)}
          {flagged("steps." + line.id).map(w => <p className="conversion-flag" key={w.message}>Check: {w.message}</p>)}
          {marks(line.id!)}
        </li>)}</ol>
      </section>
      <PassageMarker key={review.id} source={source} onMark={mark => setPassages([
        ...passages.filter(item => JSON.stringify(item) !== JSON.stringify(mark)), mark])} />
      <section aria-label="Proposal">
        <h3>Proposal</h3>
        <EngineeringEditor document={document} flags={dirty ? [] : review.warnings}
          onChange={next => setDocument(dropUnlinkedReferences(next, source))} />
        <EngineeringSummary document={document} />
      </section>
      {dirty && <p>Save the draft to refresh the checks below.</p>}
      {!!review.allocations.length && <section aria-label="Resolved amounts">
        <h3>Resolved amounts</h3>
        <ul>{review.allocations.filter(a => a.quantity !== null && a.source === "ingredient").map((a, i) => <li key={i}>
          {review.document.engineering?.actions.find(v => v.id === a.action_id)?.label}
          {" · "}{review.document.ingredients.find(line => line.id === a.source_id)?.text}
          {": "}{a.remainder ? "remainder " : ""}{a.quantity} {total(a.source_id)}
        </li>)}</ul>
      </section>}
      {!!review.warnings.length && <section aria-label="Uncertain fields">
        <h3>Uncertain fields</h3>
        <ul>{review.warnings.map((w, i) => <li key={i}>{w.kind} · {w.subject}: {w.message}</li>)}</ul>
      </section>}
      {!!review.blockers.length && <section aria-label="Before approval">
        <h3>Before approval</h3>
        <ul>{review.blockers.map(reason => <li key={reason}>{reason}</li>)}</ul>
      </section>}
      <button type="button" disabled={!dirty || !!elsewhere} onClick={() => void run(save)}>Save draft</button>
      <button type="button" disabled={dirty || !!elsewhere || review.stale || !!review.blockers.length}
        onClick={() => void run(() => decide("approve"))}>Approve and save recipe</button>
      <button type="button" onClick={() => void run(() => decide("reject"))}>Reject proposal</button>
      <button type="button" onClick={() => void run(() => decide("cancel"))}>Cancel draft</button>
    </fieldset>}
  </section>;
}
