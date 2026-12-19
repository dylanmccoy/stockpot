import { useRef, useState } from "react";
import { request } from "./api";

type Mode = "quantity" | "presence" | "always" | "untracked";
type Balance = { unit: string; state: string; basis: string; value: string; estimated: number; version: number; stale: number };
type Food = { id: string; name: string; form: string; mode: Mode; origin: string; balances: Balance[] };
type Change = { id: string; action: string; unit: string; state: string; basis: string; before_value: string; after_value: string; reason: string; actor: string; created_at: string; estimated: number; reversed_by: string | null };
type Category = { id: string; name: string };
type Scope = "food" | "category";
type Preview = { token: string; affected: Array<{ id: string; name: string; mode: Mode; next_mode: Mode; overridden: boolean; balances: number }> };
const modes: Mode[] = ["quantity", "presence", "always", "untracked"];
const states = ["available", "low", "out", "unknown"];

export function StockPanel({ onClose }: { onClose: () => void }) {
  const pending = useRef(new Map<string, string>());
  const key = (payload: unknown) => {
    const signature = JSON.stringify(payload);
    if (!pending.current.has(signature)) pending.current.set(signature, crypto.randomUUID());
    return pending.current.get(signature)!;
  };
  const [query, setQuery] = useState("");
  const [all, setAll] = useState(false);
  const [foods, setFoods] = useState<Food[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [history, setHistory] = useState<Change[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [action, setAction] = useState<"add" | "remove" | "recalibrate">("recalibrate");
  const [amount, setAmount] = useState("");
  const [packageSize, setPackageSize] = useState("");
  const [unit, setUnit] = useState("g");
  const [state, setState] = useState("");
  const [basis, setBasis] = useState("");
  const [presence, setPresence] = useState("unknown");
  const [estimated, setEstimated] = useState(false);
  const [reason, setReason] = useState("");
  const [categories, setCategories] = useState<Category[]>([]);
  const [scope, setScope] = useState<Scope>("food");
  const [category, setCategory] = useState("");
  const [mode, setMode] = useState<Mode | "default">("default");
  const [preview, setPreview] = useState<Preview | null>(null);
  const food = foods.find(f => f.id === selected);
  async function load() {
    const rows = await request<Food[]>("/stock?q=" + encodeURIComponent(query) + "&include_empty=" + all);
    setFoods(rows);
    return rows;
  }
  async function show(id: string) {
    setSelected(id);
    setPreview(null);
    setHistory(await request<Change[]>("/stock/history/" + encodeURIComponent(id)));
  }
  async function run(fn: () => Promise<void>) {
    setError(""); setNotice("");
    try { await fn(); } catch (e) { setError(String(e)); }
  }
  async function post(path: string, data: object) {
    const operation_id = key([path, data]);
    const result = await request<unknown>(path, "POST", { ...data, operation_id });
    pending.current.delete(JSON.stringify([path, data]));
    return result;
  }
  function balanceVersion(u: string, s: string, b: string) {
    return food?.balances.find(v => v.unit === u && v.state === s && v.basis === b)?.version ?? 0;
  }
  function baseUnit(u: string) {
    if (["g", "kg", "mg", "oz", "lb"].includes(u)) return "g";
    if (["unit", "dozen"].includes(u)) return "unit";
    return "ml";
  }
  async function change(reverse?: Change) {
    if (!food) return;
    const u = reverse?.unit ?? (food.mode === "presence" ? "presence" : baseUnit(unit));
    const s = reverse?.state ?? (food.mode === "presence" ? "" : state);
    const b = reverse?.basis ?? (food.mode === "presence" ? "" : basis);
    await post("/stock/change", {
      food_id: food.id, action: reverse ? "reverse" : action,
      expected_version: balanceVersion(u, s, b), unit: reverse ? u : unit, state: s, basis: b,
      amount: reverse || food.mode === "presence" ? null : amount,
      presence: !reverse && food.mode === "presence" && action === "recalibrate" ? presence : null,
      estimated: reverse ? false : estimated, reason, reverse_id: reverse?.id ?? null,
    });
    await load(); await show(food.id); setReason(""); setNotice("Stock change saved.");
  }
  function selectBalance(b: Balance) {
    setUnit(b.unit); setState(b.state); setBasis(b.basis); setAction("recalibrate");
  }
  const target = scope === "food" ? selected : category;
  return <section aria-label="Food stock" className="stock-panel">
    <h2>Food stock</h2>
    <button type="button" onClick={onClose}>Close stock</button>
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    <form onSubmit={e => { e.preventDefault(); void run(async () => { await load(); setSelected(null); }); }}>
      <label>Find stock<input value={query} onChange={e => setQuery(e.target.value)} /></label>
      <label><input type="checkbox" checked={all} onChange={e => setAll(e.target.checked)} /> Include foods without stock</label>
      <button>Search stock</button>
    </form>
    <button type="button" onClick={() => void run(async () => { setAll(true); setQuery(""); setFoods(await request<Food[]>("/stock?include_empty=true")); setCategories(await request<Category[]>("/catalog/categories")); })}>Browse tracking settings</button>
    <ul>{foods.map(f => <li key={f.id}><button type="button" onClick={() => void run(() => show(f.id))}>
      {f.name} {f.form} · {f.mode}</button>
      {f.balances.map(b => <span key={JSON.stringify([b.unit,b.state,b.basis])}> · {b.value} {b.unit} {b.stale ? "(count required)" : b.estimated ? "(estimated)" : ""}</span>)}
    </li>)}</ul>
    {food && <section aria-label="Selected stock">
      <h3>{food.name} {food.form}</h3><p>Tracking {food.mode} · {food.origin}</p>
      {(food.mode === "quantity" || food.mode === "presence") && <>
        {food.balances.map(b => <button type="button" key={JSON.stringify([b.unit,b.state,b.basis])} onClick={() => selectBalance(b)}>
          Edit {b.value} {b.unit} {b.state} {b.basis} {b.stale ? "(count required)" : ""}</button>)}
        <form onSubmit={e => { e.preventDefault(); void run(() => change()); }}>
          <label>Change type<select value={action} onChange={e => setAction(e.target.value as typeof action)}>
            <option value="recalibrate">Physical check</option><option value="add">Add</option><option value="remove">Remove</option>
          </select></label>
          {food.mode === "quantity" ? <>
            <label>Quantity<input required value={amount} onChange={e => setAmount(e.target.value)} /></label>
            {action === "recalibrate" && <fieldset><legend>Check a known package</legend>
              <label>Full package quantity in selected unit<input value={packageSize} onChange={e => setPackageSize(e.target.value)} /></label>
              {[["Full", 4], ["Three quarters", 3], ["Half", 2], ["Quarter", 1], ["Empty", 0]].map(([label, quarters]) =>
                <button type="button" key={label} disabled={!/^\d+(?:\.\d+)?$/.test(packageSize)}
                  onClick={() => { setAmount(String(Number(packageSize) * Number(quarters) / 4)); setEstimated(true); }}>{label}</button>)}
            </fieldset>}
            <label>Unit<select value={unit} onChange={e => setUnit(e.target.value)}>{["g","kg","mg","oz","lb","ml","l","unit","dozen"].map(u => <option key={u}>{u}</option>)}</select></label>
            <label>Food state<input value={state} onChange={e => setState(e.target.value)} placeholder="e.g. drained" /></label>
            <label>Package basis<input value={basis} onChange={e => setBasis(e.target.value)} placeholder="e.g. 400 g can" /></label>
          </> : action === "recalibrate" && <label>Presence<select value={presence} onChange={e => setPresence(e.target.value)}>
            {states.map(s => <option key={s}>{s}</option>)}</select></label>}
          <label><input type="checkbox" checked={estimated} onChange={e => setEstimated(e.target.checked)} /> Estimated</label>
          <label>Reason<input required value={reason} onChange={e => setReason(e.target.value)} /></label>
          <button>Save stock change</button>
        </form>
      </>}
      <h4>Stock history</h4>
      <ul>{history.map(h => <li key={h.id}>{h.action} · {h.before_value} → {h.after_value} {h.unit} · {h.actor} · {h.created_at} · {h.reason} {h.estimated ? "(estimated)" : ""}
        {!h.reversed_by && ["add","remove","recalibrate"].includes(h.action) && <button type="button" disabled={!reason.trim()} onClick={() => void run(() => change(h))}>Reverse change</button>}
      </li>)}</ul>
    </section>}
    <section aria-label="Tracking settings"><h3>Tracking settings</h3>
      <label>Override scope<select value={scope} onChange={e => { setScope(e.target.value as Scope); setPreview(null); }}>
        <option value="food">Selected food</option><option value="category">Category</option></select></label>
      {scope === "category" && <><button type="button" onClick={() => void run(async () => setCategories(await request<Category[]>("/catalog/categories")))}>Load categories</button>
        <label>Category<select value={category} onChange={e => { setCategory(e.target.value); setPreview(null); }}>
          <option value="">Choose category</option>{categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label></>}
      <label>Tracking mode<select value={mode} onChange={e => { setMode(e.target.value as typeof mode); setPreview(null); }}>
        <option value="default">Use inherited default</option>{modes.map(m => <option key={m}>{m}</option>)}</select></label>
      <button type="button" disabled={!target} onClick={() => void run(async () => {
        setPreview(await request<Preview>("/stock/settings/preview", "POST", { operation_id: crypto.randomUUID(), scope, target, mode: mode === "default" ? null : mode }));
      })}>Preview tracking change</button>
      {preview && <><ul>{preview.affected.map(f => <li key={f.id}>{f.name} · {f.mode} → {f.next_mode} {f.overridden ? "(food override)" : ""} · {f.balances} balances</li>)}</ul>
        <button type="button" onClick={() => void run(async () => {
          await post("/stock/settings", { scope, target, mode: mode === "default" ? null : mode, preview_token: preview.token });
          setPreview(null); await load(); setNotice("Tracking settings saved. Count stale balances before use.");
        })}>Confirm tracking change</button></>}
    </section>
  </section>;
}
