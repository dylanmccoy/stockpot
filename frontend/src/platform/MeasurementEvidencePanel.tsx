import { useRef, useState } from "react";
import { request, RequestError } from "./api";
import { AmountFields, type Amount } from "./IngredientReview";

type Convention = "us_customary" | "metric" | "uk";
type Basis = "purchase" | "consumption" | "usable";
type Provenance = "measured" | "reviewed_reference" | "derived" | "accepted_estimate";
type Evidence = {
  id: string; food: string; state: string; form: string; convention: Convention; context: string;
  source: string; from_amount: Amount; to_amount: Amount;
  certainty: "exact" | "estimated"; provenance: Provenance; basis: Basis; supersedes?: string | null;
};
const measured = (value: string, unit: string): Amount => ({
  kind: "measured", value, unit, min: null, max: null, approximate: false,
});
const initial = () => ({
  food: "", state: "", form: "", convention: "us_customary" as Convention, context: "",
  source: "", basis: "consumption" as Basis, from_amount: measured("1", "cup"), to_amount: measured("120", "g"),
  certainty: "exact" as "exact" | "estimated", provenance: "measured" as Provenance,
  supersedes: null as string | null,
});

export function MeasurementEvidencePanel({ onUnauthorized }: { onUnauthorized: () => void }) {
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<Evidence[]>([]);
  const [form, setForm] = useState(initial);
  const [food, setFood] = useState("");
  const [state, setState] = useState("");
  const [basis, setBasis] = useState<Basis>("consumption");
  const [unit, setUnit] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<{ signature: string; id: string } | null>(null);
  const token = sessionStorage.getItem("platform-token");
  const alive = () => token === sessionStorage.getItem("platform-token");
  async function perform(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setMessage("");
    try { await action(); }
    catch (e) {
      if (e instanceof RequestError && e.status === 401 && alive()) onUnauthorized();
      if (alive()) setMessage(e instanceof Error ? e.message : "Request failed");
    } finally { setBusy(false); }
  }
  function operation(data: unknown) {
    const signature = JSON.stringify(data);
    if (pending.current?.signature !== signature) pending.current = { signature, id: crypto.randomUUID() };
    return pending.current.id;
  }
  async function reload() {
    const rows = await request<Evidence[]>("/measurements/evidence");
    if (alive()) setEntries(rows);
  }
  return <section aria-label="Food measurement evidence">
    <button type="button" aria-expanded={open} disabled={busy} onClick={() => {
      setOpen(!open);
      if (!open) void perform(reload);
    }}>Food measurement evidence</button>
    {open && <>
      <p>Record a measurement or reviewed reference for this household. Confirming an estimate creates no new physical measurement.</p>
      <form onSubmit={e => { e.preventDefault(); void perform(async () => {
        await request("/measurements/evidence", "POST", { ...form, operation_id: operation(["evidence", form]) });
        pending.current = null;
        if (alive()) { setForm(initial()); setMessage("Evidence saved."); }
        await reload();
      }); }}>
        <fieldset disabled={busy}><legend>{form.supersedes ? "Correct evidence" : "New evidence"}</legend>
          <label>Food<input required value={form.food} onChange={e => setForm({ ...form, food: e.target.value })} /></label>
          <label>State<input value={form.state} onChange={e => setForm({ ...form, state: e.target.value })} /></label>
          <label>Required form<input value={form.form} onChange={e => setForm({ ...form, form: e.target.value })} /></label>
          <label>Convention<select value={form.convention} onChange={e => setForm({ ...form, convention: e.target.value as Convention })}>
            <option value="us_customary">US customary</option><option value="metric">Metric</option><option value="uk">UK imperial</option>
          </select></label>
          <label>Evidence basis<select value={form.basis} onChange={e => setForm({ ...form, basis: e.target.value as Basis })}>
            <option value="purchase">Purchase</option><option value="consumption">Consumption</option><option value="usable">Usable</option>
          </select></label>
          <label>Context<input required value={form.context} onChange={e => setForm({ ...form, context: e.target.value })} /></label>
          <label>Source<input required value={form.source} onChange={e => setForm({ ...form, source: e.target.value })} /></label>
          <AmountFields label="From amount" amount={form.from_amount} allowSum={false} onChange={v => setForm({ ...form, from_amount: v })} />
          <AmountFields label="To amount" amount={form.to_amount} allowSum={false} onChange={v => setForm({ ...form, to_amount: v })} />
          <label>Provenance<select value={form.provenance} onChange={e => {
            const provenance = e.target.value as Provenance;
            setForm({ ...form, provenance, certainty: provenance === "derived" || provenance === "accepted_estimate" ? "estimated" : form.certainty });
          }}>
            <option value="measured">Measured</option><option value="reviewed_reference">Reviewed reference</option>
            <option value="derived">Derived estimate</option><option value="accepted_estimate">Accepted estimate</option>
          </select></label>
          <label>Certainty<select value={form.certainty} onChange={e => setForm({ ...form, certainty: e.target.value as typeof form.certainty })}>
            <option value="exact">Exact</option><option value="estimated">Estimated</option></select></label>
          <button>Save evidence</button>
          {form.supersedes && <button type="button" onClick={() => setForm(initial())}>Cancel correction</button>}
        </fieldset>
      </form>
      <ul>{entries.map(row => <li key={row.id}>
        {row.food} · {row.state} · {row.from_amount.value} {row.from_amount.unit} = {row.to_amount.value} {row.to_amount.unit}
        · {row.certainty} · {row.source} · {row.context}
        <button type="button" disabled={busy} onClick={() => setForm({ food: row.food, state: row.state, form: row.form ?? "", convention: row.convention, context: row.context,
          source: row.source, from_amount: row.from_amount, to_amount: row.to_amount, certainty: row.certainty,
          provenance: row.provenance, basis: row.basis, supersedes: row.id })}>Correct evidence</button>
      </li>)}</ul>
      <form onSubmit={e => { e.preventDefault(); void perform(async () => {
        const data = { food, state, basis, unit };
        await request("/measurements/accounting", "POST", { ...data, operation_id: operation(["accounting", data]) });
        pending.current = null;
        if (alive()) setMessage("Accounting unit saved.");
      }); }}>
        <fieldset disabled={busy}><legend>Food accounting preference</legend>
          <label>Accounting food<input required value={food} onChange={e => setFood(e.target.value)} /></label>
          <label>Accounting state<input value={state} onChange={e => setState(e.target.value)} /></label>
          <label>Accounting basis<select value={basis} onChange={e => setBasis(e.target.value as Basis)}>
            <option value="purchase">Purchase</option><option value="consumption">Consumption</option><option value="usable">Usable</option>
          </select></label>
          <label>Accounting unit<input required value={unit} onChange={e => setUnit(e.target.value)} /></label>
          <button>Save accounting unit</button>
        </fieldset>
      </form>
    </>}
    {message && <p role="status">{message}</p>}
  </section>;
}
