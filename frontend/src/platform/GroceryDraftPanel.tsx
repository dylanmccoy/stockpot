import { useRef, useState } from "react";
import { request, RequestError } from "./api";

export type GroceryLine = {
  id: string; food_id: string | null; food: string; original: string; unit: string | null;
  state?: string; available_defaults?: Array<{ unit: string; size: string; version: number }>; default_version?: number; remembered_size?: string | null; required_shortfall?: string; optional_shortfall?: string; shortfall: string | null; package_size: string | null; packages: number | null;
  purchase_amount: string | null; selected: boolean; optional: boolean; estimated: boolean; uncertain: boolean;
};
export type GroceryDraft = {
  id: string; recipe_id: string; revision_id: string; plan_version: number; version: number; lines: GroceryLine[];
};
export type GrocerySummary = Pick<GroceryDraft, "id" | "plan_version" | "version"> & { created_at: string };

type Edit = { selected: boolean; mode: "package" | "amount"; size: string; count: string; amount: string; unit: string; remember: boolean };
function editsFor(draft: GroceryDraft): Record<string, Edit> {
  return Object.fromEntries(draft.lines.map(line => [line.id, {
    selected: line.selected, mode: line.package_size ? "package" : "amount",
    size: line.package_size ?? "", count: line.packages ? String(line.packages) : "",
    amount: line.purchase_amount ?? "", unit: line.unit ?? "", remember: false,
  }]));
}

export function GroceryDraftPanel({ initial, onClose, onUnauthorized }: {
  initial: GroceryDraft; onClose: () => void; onUnauthorized: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [edits, setEdits] = useState(() => editsFor(initial));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const pending = useRef<{ signature: string; id: string } | null>(null);
  const token = sessionStorage.getItem("platform-token");
  function update(id: string, patch: Partial<Edit>) {
    setEdits(old => ({ ...old, [id]: { ...old[id], ...patch } })); setNotice("");
  }
  function operation(body: unknown) {
    const signature = JSON.stringify(body);
    if (!pending.current || pending.current.signature !== signature)
      pending.current = { signature, id: crypto.randomUUID() };
    return pending.current.id;
  }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError(""); setNotice("");
    try { await action(); }
    catch (e) {
      if (e instanceof RequestError && e.status === 401 && token === sessionStorage.getItem("platform-token")) onUnauthorized();
      setError(e instanceof Error ? e.message : "Grocery draft failed");
    } finally { setBusy(false); }
  }
  async function save() {
    const lines = draft.lines.map(line => {
      const e = edits[line.id];
      const currentDefault = line.available_defaults?.find(d => d.unit === e.unit);
      return { id: line.id, selected: e.selected, unit: e.unit || null,
        package_size: e.mode === "package" ? e.size || null : null,
        packages: e.mode === "package" && e.count ? Number(e.count) : null,
        purchase_amount: e.mode === "amount" ? e.amount || null : null,
        remember_size: e.mode === "package" && e.remember,
        expected_default_version: e.mode === "package" && e.remember ? currentDefault?.version ?? line.default_version ?? 0 : null };
    });
    const body = { version: draft.version, lines };
    const next = await request<GroceryDraft>("/groceries/" + draft.id, "PUT", { ...body, operation_id: operation(["save", body]) });
    if (token !== sessionStorage.getItem("platform-token")) return;
    pending.current = null; setDraft(next); setEdits(editsFor(next)); setNotice("Grocery draft saved.");
  }
  async function remove() {
    const body = { version: draft.version };
    await request("/groceries/" + draft.id, "DELETE", { ...body, operation_id: operation(["delete", body]) });
    pending.current = null; onClose();
  }
  async function reload() {
    const next = await request<GroceryDraft>("/groceries/" + draft.id);
    if (token !== sessionStorage.getItem("platform-token")) return;
    setDraft(next); setEdits(editsFor(next)); setNotice("Grocery draft reloaded.");
  }
  return <section aria-label="Grocery draft" className="grocery-draft">
    <h4>Grocery draft</h4>
    <p>Needs are preserved separately from purchase sizes. Selection marks purchase intent. Stock remains unchanged until receipt.</p>
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    <fieldset disabled={busy}><legend>Purchase suggestions</legend>
      {!draft.lines.length && <p>No purchases suggested.</p>}
      {draft.lines.map(line => {
        const e = edits[line.id];
        if (!e) return null;
        const remembered = line.available_defaults?.find(d => d.unit === e.unit)?.size ?? line.remembered_size;
        return <fieldset key={line.id}><legend>{line.food}</legend>
          <label><input type="checkbox" checked={e.selected} onChange={v => update(line.id, { selected: v.target.checked })} /> Mark for purchase</label>
          <p>{line.shortfall ? "Shortfall " + line.shortfall + " " + (line.unit ?? "") : "Quantity unresolved"}
            {line.optional && " · Optional"}{line.estimated && " · Estimated"}{line.uncertain && " · Uncertain"}</p>
          {line.required_shortfall && line.optional_shortfall && line.required_shortfall !== "0" && line.optional_shortfall !== "0" &&
            <p>Required {line.required_shortfall} {line.unit} · Optional {line.optional_shortfall} {line.unit}</p>}
          {remembered && <p>Remembered package · {remembered} {e.unit}</p>}
          <p>Source · {line.original}</p>
          {!line.unit && <label>Purchase unit<select value={e.unit} onChange={v => update(line.id, { unit: v.target.value })}>
            <option value="">Choose unit</option>{["g","ml","unit","clove","bulb","can","jar","bunch","bag","bottle","box","package"].map(u => <option key={u}>{u}</option>)}
          </select></label>}
          <label>Purchase method<select value={e.mode} onChange={v => update(line.id, { mode: v.target.value as Edit["mode"] })}>
            <option value="amount">Amount</option><option value="package">Packages</option>
          </select></label>
          {e.mode === "package" ? <>
            <label>Package size {e.unit && "(" + e.unit + ")"}<input value={e.size} onChange={v => update(line.id, { size: v.target.value })} /></label>
            <label>Package count<input type="number" min="1" step="1" value={e.count} placeholder="Round up automatically"
              onChange={v => update(line.id, { count: v.target.value })} /></label>
            {line.food_id && <label><input type="checkbox" checked={e.remember}
              onChange={v => update(line.id, { remember: v.target.checked })} /> Remember package size for this food</label>}
          </> : <label>Purchase amount {e.unit && "(" + e.unit + ")"}<input value={e.amount}
            onChange={v => update(line.id, { amount: v.target.value })} /></label>}
          {line.purchase_amount && <p>Saved purchase · {line.purchase_amount} {line.unit}
            {line.packages && " · " + line.packages + " packages"}</p>}
        </fieldset>;
      })}
      <button type="button" onClick={() => void run(save)}>Save grocery draft</button>
      <button type="button" onClick={() => void run(reload)}>Reload grocery draft</button>
      {confirmDelete ? <>
        <p>Remove this grocery draft?</p>
        <button type="button" onClick={() => void run(remove)}>Confirm remove draft</button>
        <button type="button" onClick={() => setConfirmDelete(false)}>Cancel removal</button>
      </> : <button type="button" onClick={() => setConfirmDelete(true)}>Remove grocery draft</button>}
      <button type="button" onClick={onClose}>Close grocery draft</button>
    </fieldset>
  </section>;
}