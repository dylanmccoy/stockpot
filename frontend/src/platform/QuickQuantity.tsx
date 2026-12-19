import { useEffect, useRef, useState } from "react";
import { request, RequestError, type Line, type Recipe } from "./api";

type UnitMode = "original" | "metric" | "us";
type Value = {
  id: string; food: string; text: string; estimated: boolean; units: string[];
  resolution?: { status: string; reason?: string; evidence?: Array<{ source: string; certainty?: string; context?: string;
    from_amount?: { value?: string; min?: string; max?: string; unit?: string };
    to_amount?: { value?: string; min?: string; max?: string; unit?: string } }> };
};
type Presentation = { lines: Record<string, Value[]> };

export function QuickQuantity({ line, index, recipe, onRefresh, onUnauthorized }: {
  line: Line; index: number; recipe: Recipe; onRefresh: () => void; onUnauthorized: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<UnitMode>("original");
  const [values, setValues] = useState<Value[]>([]);
  const [units, setUnits] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const running = useRef(false);
  const controls = useRef<HTMLElement>(null);
  const focusOnOpen = useRef(false);
  useEffect(() => {
    if (open && !busy && focusOnOpen.current) {
      controls.current?.querySelector("select")?.focus();
      focusOnOpen.current = false;
    }
  }, [open, busy]);
  const token = sessionStorage.getItem("platform-token");
  const amount = line.interpretation?.requirements[0]?.choices[0]?.amount;
  const label = amount && !amount.sum
    ? [amount.approximate ? "Approximately" : "", amount.value ?? (amount.min && amount.max ? amount.min + "–" + amount.max : ""), amount.source_unit ?? amount.unit ?? ""].filter(Boolean).join(" ")
    : "";
  async function convert(next: UnitMode, nextUnits: Record<string, string>) {
    if (running.current || !line.id) return;
    running.current = true; setBusy(true); setError(""); setStale(false);
    try {
      const result = await request<Presentation>("/recipes/" + recipe.id + "/measurements", "POST", {
        mode: next, personal: "original", fallback: "us_customary", override: null, scale: "1",
        units: nextUnits, basis: "consumption", context: "", accounting: false, revision_id: recipe.revision_id,
      });
      if (token !== sessionStorage.getItem("platform-token")) return;
      setMode(next); setUnits(nextUnits); setValues(result.lines[line.id] ?? []);
    } catch (e) {
      if (token !== sessionStorage.getItem("platform-token")) return;
      if (e instanceof RequestError && e.status === 401) onUnauthorized();
      if (e instanceof RequestError && e.status === 409) { setStale(true); setValues([]); }
      setError(e instanceof Error ? e.message : "Conversion failed");
    } finally { running.current = false; setBusy(false); }
  }
  return <div className="quick-quantity">
    <button type="button" className="quantity-control" aria-expanded={open}
      aria-label={"Convert quantity for " + line.text + " (ingredient " + (index + 1) + ")"}
      onClick={() => { focusOnOpen.current = !open; setOpen(!open); if (!open && !values.length) void convert(mode, units); }}>
      {label || "Quantity"} · Convert
    </button>
    {open && <section ref={controls} aria-label={"Quick conversion for ingredient " + (index + 1)}>
      <p>Original · {line.text}</p>
      <label>Quick display units<select value={mode} disabled={busy} onChange={e => void convert(e.target.value as UnitMode, {})}>
        <option value="original">Original</option><option value="metric">Metric</option><option value="us">US</option>
      </select></label>
      {busy && <p role="status">Converting quantity…</p>}
      {error && <p role="alert">{error}</p>}
      {stale ? <button type="button" onClick={onRefresh}>Refresh recipe</button> :
        error && <button type="button" onClick={() => void convert(mode, units)}>Retry conversion</button>}
      {!busy && !error && values.map((value, i) => <div key={value.id}>
        <p>{value.food} · {value.estimated ? "Approximately " : ""}{value.text}</p>
        {!!value.units.length && <label>Quick unit for {value.food} (choice {i + 1})<select disabled={busy} value={units[value.id] ?? ""}
          onChange={e => { const next = { ...units }; if (e.target.value) next[value.id] = e.target.value; else delete next[value.id]; void convert(mode, next); }}>
          <option value="">Display default</option>{value.units.map(unit => <option key={unit}>{unit}</option>)}
        </select></label>}
        {value.resolution && <details><summary>Conversion evidence · {value.resolution.status}</summary>
          {value.resolution.reason && <p>{value.resolution.reason}</p>}
          <ul>{value.resolution.evidence?.map((e, index) => <li key={index}>
            {e.source} · {e.from_amount && [e.from_amount.value ?? [e.from_amount.min, e.from_amount.max].join("–"), e.from_amount.unit].join(" ")}
            {" = "}{e.to_amount && [e.to_amount.value ?? [e.to_amount.min, e.to_amount.max].join("–"), e.to_amount.unit].join(" ")}
            {" · "}{e.certainty}{e.context && " · " + e.context}
          </li>)}</ul>
        </details>}
      </div>)}
    </section>}
  </div>;
}
