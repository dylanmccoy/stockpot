import { useRef, useState } from "react";
import { request, RequestError, type Recipe } from "./api";

type Mode = "original" | "metric" | "us" | "personal";
type Convention = "us_customary" | "metric" | "uk";
type Personal = Exclude<Mode, "personal">;
type Result = { text: string; units: string[]; estimated: boolean; id: string; food: string; optional: boolean; requirement_id: string };
type Presentation = { version: string; convention: Convention; basis: string; lines: Record<string, Result[]> };
const conventions: Array<[Convention, string]> = [
  ["us_customary", "US customary"], ["metric", "Metric"], ["uk", "UK imperial"],
];

export function MeasurementPanel({ recipe, onUnauthorized }: {
  recipe: Recipe; onUnauthorized: () => void;
}) {
  const [mode, setMode] = useState<Mode>("original");
  const [personal, setPersonal] = useState<Personal>("original");
  const pendingPreference = useRef<{ mode: Personal; id: string } | null>(null);
  const [remembered, setRemembered] = useState(false);
  const [personalLoaded, setPersonalLoaded] = useState(false);
  const [fallback, setFallback] = useState<Convention>("us_customary");
  const [override, setOverride] = useState<Convention | "">("");
  const [scale, setScale] = useState("1");
  const [units, setUnits] = useState<Record<string, string>>({});
  const [result, setResult] = useState<Presentation | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [temperature, setTemperature] = useState("350");
  const [from, setFrom] = useState<"F" | "C">("F");
  const [tempResult, setTempResult] = useState("");
  const token = sessionStorage.getItem("platform-token");
  async function loadPersonal() {
    const saved = await request<{ mode: Personal }>("/preferences/display");
    if (token === sessionStorage.getItem("platform-token")) {
      setPersonal(saved.mode);
      setPersonalLoaded(true);
    }
  }

  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await action(); }
    catch (e) {
      if (e instanceof RequestError && e.status === 401 && token === sessionStorage.getItem("platform-token")) onUnauthorized();
      setError(e instanceof Error ? e.message : "Conversion failed");
    } finally { setBusy(false); }
  }
  async function display(nextUnits = units) {
    const response = await request<Presentation>(`/recipes/${recipe.id}/measurements`, "POST", {
      mode, personal, fallback, override: override || null, scale, units: nextUnits,
    });
    if (token !== sessionStorage.getItem("platform-token")) return;
    setResult(response);
    setUnits(nextUnits);
  }
  return <section aria-label="Measurement display">
    <h3>Measurement display</h3>
    <form onSubmit={e => { e.preventDefault(); void perform(() => display({})); }}>
      <label>Display units<select value={mode} onChange={e => {
        const next = e.target.value as Mode;
        setMode(next);
        setRemembered(false);
        if (next === "personal") { setPersonalLoaded(false); void perform(loadPersonal); }
      }}>
        <option value="original">Original</option><option value="metric">Metric</option>
        <option value="us">US</option><option value="personal">Personal</option>
      </select></label>
      {mode === "personal" && <label>Personal units for this view<select disabled={!personalLoaded} value={personal} onChange={e => { setPersonal(e.target.value as Personal); setRemembered(false); }}>
        <option value="original">Original</option><option value="metric">Metric</option><option value="us">US</option>
      </select></label>}
      {mode === "personal" && <button type="button" disabled={busy} onClick={() => void perform(async () => {
        if (!pendingPreference.current || pendingPreference.current.mode !== personal)
          pendingPreference.current = { mode: personal, id: crypto.randomUUID() };
        await request("/preferences/display", "POST", {
          operation_id: pendingPreference.current.id, mode: personal,
        });
        pendingPreference.current = null;
        if (token === sessionStorage.getItem("platform-token")) setRemembered(true);
      })}>Remember personal units</button>}
      {mode === "personal" && remembered && <span role="status">Personal units saved.</span>}
      <label>Fallback convention<select value={fallback} onChange={e => setFallback(e.target.value as Convention)}>
        {conventions.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
      </select></label>
      <label>Override source convention<select value={override} onChange={e => setOverride(e.target.value as Convention | "")}>
        <option value="">Use source or fallback</option>
        {conventions.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
      </select></label>
      <label>Scale factor<input value={scale} onChange={e => setScale(e.target.value)} required maxLength={20} /></label>
      <button disabled={busy}>Update measurements</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {result && <div aria-live="polite">
      <p>Convention · {result.convention} ({result.basis}) · {result.version}</p>
      {recipe.document.ingredients.map(line => {
        const values = result.lines[line.id ?? ""] ?? [];
        if (!values.length) return null;
        return <div key={line.id}><p>{line.text}</p>
          {values.map((v, index) => <div key={v.id}>
            {index > 0 && v.requirement_id === values[index - 1].requirement_id && <span>Or · </span>}
            <span>{v.food}{v.optional ? " (optional)" : ""} · </span>
            <span>{v.estimated ? "Approximately " : ""}{v.text}</span>
            {!!v.units.length && <label>Unit for {v.text}<select disabled={busy} value={units[v.id] ?? ""}
              onChange={e => {
                const next = { ...units };
                if (e.target.value) next[v.id] = e.target.value;
                else delete next[v.id];
                void perform(() => display(next));
              }}>
              <option value="">Display default</option>
              {v.units.map(u => <option key={u} value={u}>{u}</option>)}
            </select></label>}
          </div>)}
        </div>;
      })}
    </div>}
    <form onSubmit={e => { e.preventDefault(); void perform(async () => {
      const r = await request<{ text: string; estimated: boolean }>("/measurements/temperature", "POST", { value: temperature, from, to: from === "F" ? "C" : "F" });
      setTempResult((r.estimated ? "Approximately " : "") + r.text);
    }); }}>
      <label>Temperature<input required value={temperature} maxLength={20} onChange={e => setTemperature(e.target.value)} /></label>
      <label>Temperature unit<select value={from} onChange={e => setFrom(e.target.value as "F" | "C")}>
        <option value="F">°F</option><option value="C">°C</option>
      </select></label>
      <button disabled={busy}>Convert temperature</button>
      {tempResult && <output>{tempResult}</output>}
    </form>
  </section>;
}
