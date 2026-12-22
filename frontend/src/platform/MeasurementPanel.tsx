import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type RefObject,
} from "react";
import { readableText } from "./readableAmount";
import { request, RequestError, type Recipe } from "./api";
import { useMeasurementSession } from "./measurementApi";
import { MeasurementEvidencePanel } from "./MeasurementEvidencePanel";

type Mode = "original" | "metric" | "us" | "weight_first" | "personal";
type Convention = "us_customary" | "metric" | "uk";
type Personal = Exclude<Mode, "personal">;
type Result = {
  resolution?: {
    status: string;
    reason?: string;
    evidence?: Array<{
      source: string;
      certainty?: string;
      context?: string;
      from_amount?: {
        value?: string;
        min?: string;
        max?: string;
        unit?: string;
      };
      to_amount?: { value?: string; min?: string; max?: string; unit?: string };
    }>;
  };
  text: string;
  units: string[];
  estimated: boolean;
  id: string;
  food: string;
  optional: boolean;
  requirement_id: string;
  additional?: Array<{ purpose: string; text: string; estimated: boolean }>;
  display_subjects?: { food: string; category?: string };
};
type Presentation = {
  version: string;
  convention: Convention;
  basis: string;
  lines: Record<string, Result[]>;
};
const conventions: Array<[Convention, string]> = [
  ["us_customary", "US customary"],
  ["metric", "Metric"],
  ["uk", "UK imperial"],
];

export type MeasurementHandle = { openLine: (id: string) => void };
export function MeasurementPanel({
  recipe,
  onUnauthorized,
  onRefresh,
  panelRef,
}: {
  recipe: Recipe;
  onUnauthorized: () => void;
  onRefresh: () => void;
  panelRef?: RefObject<MeasurementHandle>;
}) {
  const [mode, setMode] = useState<Mode>("original");
  const touched = useRef(false);
  const [personal, setPersonal] = useState<Personal>("original");
  const pendingScope = useRef<{ signature: string; id: string } | null>(null);
  const pendingPreference = useRef<{ mode: Personal; id: string } | null>(null);
  const [remembered, setRemembered] = useState(false);
  const [personalLoaded, setPersonalLoaded] = useState(false);
  const [fallback, setFallback] = useState<Convention>("us_customary");
  const [override, setOverride] = useState<Convention | "">("");
  const [scale, setScale] = useState("1");
  const [activity, setActivity] = useState<
    "cooking" | "shopping" | "inventory"
  >("cooking");
  const [scopeSaved, setScopeSaved] = useState("");
  const [basis, setBasis] = useState<"purchase" | "consumption" | "usable">(
    "consumption",
  );
  const [context, setContext] = useState("");
  const [accounting, setAccounting] = useState(false);
  const [units, setUnits] = useState<Record<string, string>>({});
  const [result, setResult] = useState<Presentation | null>(null);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [focusLine, setFocusLine] = useState<string | null>(null);
  const [temperature, setTemperature] = useState("350");
  const [from, setFrom] = useState<"F" | "C">("F");
  const [tempResult, setTempResult] = useState("");
  const alive = useMeasurementSession();
  useEffect(() => {
    let active = true;
    void request<{ mode: Personal; scoped?: boolean }>("/preferences/display")
      .then((saved) => {
        if (
          active &&
          !touched.current &&
          alive() &&
          saved.mode &&
          (saved.mode !== "original" || saved.scoped)
        ) {
          setPersonal(saved.mode);
          setPersonalLoaded(true);
          setMode("personal");
        }
      })
      .catch(() => {
        /* Loading personal units remains available from the selector. */
      });
    return () => {
      active = false;
    };
  }, [alive]);
  async function loadPersonal() {
    const saved = await request<{ mode: Personal }>("/preferences/display");
    if (alive()) {
      setPersonal(saved.mode);
      setPersonalLoaded(true);
    }
  }

  async function perform(action: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    setStale(false);
    try {
      await action();
    } catch (e) {
      if (e instanceof RequestError && e.status === 409) {
        setStale(true);
        setResult(null);
      }
      if (e instanceof RequestError && e.status === 401 && alive())
        onUnauthorized();
      setError(e instanceof Error ? e.message : "Conversion failed");
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  async function display(nextUnits = units) {
    if (mode === "personal" && !personalLoaded)
      throw new Error("Load personal units before converting.");
    const response = await request<Presentation>(
      `/recipes/${recipe.id}/measurements`,
      "POST",
      {
        mode,
        personal,
        activity,
        fallback,
        override: override || null,
        scale,
        units: nextUnits,
        basis,
        context,
        accounting,
        revision_id: recipe.revision_id,
      },
    );
    if (!alive()) return;
    setResult(response);
    setUnits(nextUnits);
  }
  useImperativeHandle(panelRef, () => ({
    openLine: (id) => {
      if (running.current) return;
      setFocusLine(id);
      void perform(async () => {
        try {
          await display();
        } catch (e) {
          setFocusLine(null);
          throw e;
        }
      });
    },
  }));
  useEffect(() => {
    if (busy || !focusLine || !result?.lines[focusLine]?.length) return;
    const element = document.getElementById("measurement-" + focusLine);
    element?.scrollIntoView?.({ block: "center" });
    (element?.querySelector("select") ?? element)?.focus();
    setFocusLine(null);
  }, [busy, focusLine, result]);
  return (
    <section aria-label="Measurement display">
      <h3>Measurement display</h3>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void perform(() => display({}));
        }}
      >
        <fieldset disabled={busy}>
          <legend>Display settings</legend>
          <label>
            Display units
            <select
              value={mode}
              onChange={(e) => {
                touched.current = true;
                const next = e.target.value as Mode;
                setMode(next);
                setRemembered(false);
                if (next === "personal") {
                  setPersonalLoaded(false);
                  void perform(loadPersonal);
                }
              }}
            >
              <option value="original">Original</option>
              <option value="metric">Metric</option>
              <option value="us">US</option>
              <option value="weight_first">Weight-first</option>
              <option value="personal">Personal</option>
            </select>
          </label>
          {mode === "personal" && (
            <label>
              Personal units for this view
              <select
                disabled={!personalLoaded}
                value={personal}
                onChange={(e) => {
                  setPersonal(e.target.value as Personal);
                  setRemembered(false);
                }}
              >
                <option value="original">Original</option>
                <option value="metric">Metric</option>
                <option value="us">US</option>
                <option value="weight_first">Weight-first</option>
              </select>
            </label>
          )}
          {mode === "personal" && !personalLoaded && !busy && (
            <button type="button" onClick={() => void perform(loadPersonal)}>
              Retry loading personal units
            </button>
          )}
          {mode === "personal" && (
            <button
              type="button"
              disabled={busy || !personalLoaded}
              onClick={() =>
                void perform(async () => {
                  if (
                    !pendingPreference.current ||
                    pendingPreference.current.mode !== personal
                  )
                    pendingPreference.current = {
                      mode: personal,
                      id: crypto.randomUUID(),
                    };
                  await request("/preferences/display", "POST", {
                    operation_id: pendingPreference.current.id,
                    mode: personal,
                  });
                  pendingPreference.current = null;
                  if (alive()) setRemembered(true);
                })
              }
            >
              Remember personal units
            </button>
          )}
          {mode === "personal" && remembered && (
            <span role="status">Personal units saved.</span>
          )}
          <label>
            Fallback convention
            <select
              value={fallback}
              onChange={(e) => setFallback(e.target.value as Convention)}
            >
              {conventions.map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Override source convention
            <select
              value={override}
              onChange={(e) => setOverride(e.target.value as Convention | "")}
            >
              <option value="">Use source or fallback</option>
              {conventions.map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Display activity
            <select
              value={activity}
              onChange={(e) => setActivity(e.target.value as typeof activity)}
            >
              <option value="cooking">Cooking</option>
              <option value="shopping">Shopping</option>
              <option value="inventory">Inventory</option>
            </select>
          </label>
          <label>
            Scale factor
            <input
              value={scale}
              onChange={(e) => setScale(e.target.value)}
              required
              maxLength={20}
            />
          </label>
          <label>
            Measurement basis
            <select
              value={basis}
              onChange={(e) => setBasis(e.target.value as typeof basis)}
            >
              <option value="consumption">Consumption</option>
              <option value="purchase">Purchase</option>
              <option value="usable">Usable yield</option>
            </select>
          </label>
          <label>
            Evidence context
            <input
              value={context}
              maxLength={300}
              onChange={(e) => setContext(e.target.value)}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={accounting}
              onChange={(e) => setAccounting(e.target.checked)}
            />{" "}
            Use food accounting units
          </label>
          <button disabled={busy || (mode === "personal" && !personalLoaded)}>
            Update measurements
          </button>
        </fieldset>
      </form>
      {error && <p role="alert">{error}</p>}
      {stale && (
        <button type="button" onClick={onRefresh}>
          Refresh recipe
        </button>
      )}
      {result && (
        <div aria-live="polite">
          <p>
            Convention · {result.convention} ({result.basis}) · {result.version}
          </p>
          {recipe.document.ingredients.map((line, lineIndex) => {
            const values = result.lines[line.id ?? ""] ?? [];
            if (!values.length) return null;
            return (
              <div key={line.id} id={"measurement-" + line.id} tabIndex={-1}>
                <p>{line.text}</p>
                {values.map((v, index) => (
                  <div key={v.id}>
                    {index > 0 &&
                      v.requirement_id === values[index - 1].requirement_id && (
                        <span>Or · </span>
                      )}
                    <span>
                      {v.food}
                      {v.optional ? " (optional)" : ""} ·{" "}
                    </span>
                    <span>
                      {v.estimated ? "Approximately " : ""}
                      {readableText(v.text)}
                    </span>
                    {v.additional?.map((a, i) => (
                      <span key={i}>
                        {" "}
                        · Additional {a.estimated ? "approximately " : ""}
                        {readableText(a.text)} for {a.purpose}
                      </span>
                    ))}
                    {v.resolution && (
                      <details>
                        <summary>
                          Conversion evidence · {v.resolution.status}
                        </summary>
                        {v.resolution.reason && <p>{v.resolution.reason}</p>}
                        <ul>
                          {(v.resolution.evidence ?? []).map((e, i) => (
                            <li key={i}>
                              {e.source} ·{" "}
                              {e.from_amount &&
                                readableText(
                                  [
                                    e.from_amount.value ??
                                      [
                                        e.from_amount.min,
                                        e.from_amount.max,
                                      ].join("–"),
                                    e.from_amount.unit,
                                  ].join(" "),
                                )}
                              {" = "}
                              {e.to_amount &&
                                readableText(
                                  [
                                    e.to_amount.value ??
                                      [e.to_amount.min, e.to_amount.max].join(
                                        "–",
                                      ),
                                    e.to_amount.unit,
                                  ].join(" "),
                                )}
                              {" · "}
                              {e.certainty}
                              {e.context ? " · " + e.context : ""}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                    {!!v.units.length && (
                      <label>
                        Unit for {v.food} {readableText(v.text)} (ingredient{" "}
                        {lineIndex + 1}, choice {index + 1})
                        <select
                          disabled={
                            busy || (mode === "personal" && !personalLoaded)
                          }
                          value={units[v.id] ?? ""}
                          onChange={(e) => {
                            const next = { ...units };
                            if (e.target.value) next[v.id] = e.target.value;
                            else delete next[v.id];
                            void perform(() => display(next));
                          }}
                        >
                          <option value="">Display default</option>
                          {v.units.map((u) => (
                            <option key={u} value={u}>
                              {u}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    {v.display_subjects &&
                      units[v.id] &&
                      (["food", "category"] as const).map(
                        (scope) =>
                          v.display_subjects?.[scope] && (
                            <button
                              key={scope}
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void perform(async () => {
                                  const subject = v.display_subjects?.[scope],
                                    value = units[v.id];
                                  const signature = JSON.stringify([
                                    subject,
                                    value,
                                  ]);
                                  if (
                                    pendingScope.current?.signature !==
                                    signature
                                  )
                                    pendingScope.current = {
                                      signature,
                                      id: crypto.randomUUID(),
                                    };
                                  await request("/learning/override", "POST", {
                                    operation_id: pendingScope.current.id,
                                    capability: "display.personal_units",
                                    subject,
                                    value,
                                  });
                                  pendingScope.current = null;
                                  setScopeSaved(
                                    "Personal " + scope + " unit saved.",
                                  );
                                })
                              }
                            >
                              Remember unit for {scope}
                            </button>
                          ),
                      )}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      )}
      {scopeSaved && <p role="status">{scopeSaved}</p>}
      <MeasurementEvidencePanel onUnauthorized={onUnauthorized} />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void perform(async () => {
            const r = await request<{ text: string; estimated: boolean }>(
              "/measurements/temperature",
              "POST",
              { value: temperature, from, to: from === "F" ? "C" : "F" },
            );
            setTempResult((r.estimated ? "Approximately " : "") + r.text);
          });
        }}
      >
        <label>
          Temperature
          <input
            required
            value={temperature}
            maxLength={20}
            onChange={(e) => setTemperature(e.target.value)}
          />
        </label>
        <label>
          Temperature unit
          <select
            value={from}
            onChange={(e) => setFrom(e.target.value as "F" | "C")}
          >
            <option value="F">°F</option>
            <option value="C">°C</option>
          </select>
        </label>
        <button disabled={busy}>Convert temperature</button>
        {tempResult && <output>{tempResult}</output>}
      </form>
    </section>
  );
}
