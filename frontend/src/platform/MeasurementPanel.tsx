import { useEffect, useRef, useState } from "react";
import type { Recipe, Reply } from "./api";
import { MeasurementEvidencePanel } from "./MeasurementEvidencePanel";
import { useMode } from "./mode";
import { Button } from "./parts/Button";
import { Card } from "./parts/Card";
import { Checkbox } from "./parts/Checkbox";
import { Input, Select } from "./parts/Field";
import { More } from "./parts/More";
import { Problem } from "./parts/Section";
import { CONVENTIONS, Evidence } from "./recipe/line/HowWorkedOut";
import { sayAmount } from "./recipe/line/useLineAmounts";
import { usePanelRequest, whyRefused } from "./usePanelRequest";

type Mode = "original" | "metric" | "us" | "weight_first" | "personal";
type Convention = keyof typeof CONVENTIONS;
type Personal = Exclude<Mode, "personal">;
type Presentation = Reply<"ShownMeasurements">;
type Shown = Reply<"ShownAmount">;

const MODES: Array<[Personal, string]> = [
  ["original", "Original"],
  ["metric", "Metric"],
  ["us", "US"],
  ["weight_first", "Weight-first"],
];
const FROM = {
  override: "picked here",
  source: "as the recipe says",
  fallback: "because the recipe names none",
};
const options = (all: ReadonlyArray<readonly [string, string]>) =>
  all.map(([value, name]) => (
    <option key={value} value={value}>
      {name}
    </option>
  ));
const conventions = options(Object.entries(CONVENTIONS));

/** The amounts of the whole recipe in other units. It changes nothing in the recipe. */
export function MeasurementPanel({
  recipe,
  scale: shown = "1",
  onRefresh,
}: {
  recipe: Recipe;
  /** The scale on the page, which this one follows until the cook types another. */
  scale?: string;
  onRefresh: () => void;
}) {
  const { dev } = useMode();
  const [mode, setMode] = useState<Mode>("original");
  const touched = useRef(false);
  const [personal, setPersonal] = useState<Personal>("original");
  const [remembered, setRemembered] = useState(false);
  const [personalLoaded, setPersonalLoaded] = useState(false);
  const [fallback, setFallback] = useState<Convention>("us_customary");
  const [override, setOverride] = useState<Convention | "">("");
  const [typed, setScale] = useState<string | null>(null);
  const scale = typed ?? shown;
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
  const { read, write, run, busy, error } = usePanelRequest();
  const [stale, setStale] = useState(false);
  const [temperature, setTemperature] = useState("350");
  const [from, setFrom] = useState<"F" | "C">("F");
  const [tempResult, setTempResult] = useState("");
  useEffect(() => {
    let active = true;
    void read<{ mode: Personal; scoped?: boolean }>("/preferences/display")
      .then((saved) => {
        if (
          active &&
          !touched.current &&
          saved?.mode &&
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
  }, [read]);
  async function loadPersonal() {
    const saved = await read<{ mode: Personal }>("/preferences/display");
    if (!saved) return;
    setPersonal(saved.mode);
    setPersonalLoaded(true);
  }

  const perform = (action: () => Promise<void>) =>
    run(async () => {
      setStale(false);
      try {
        await action();
      } catch (e) {
        if (whyRefused(e)?.stale) {
          setStale(true);
          setResult(null);
        }
        throw e;
      }
    });
  async function display(nextUnits = units) {
    if (mode === "personal" && !personalLoaded)
      throw new Error("Load personal units before converting.");
    const response = await read<Presentation>(
      `/recipes/${recipe.id}/measurements`,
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
        base_revision: recipe.revision_id,
      },
    );
    if (!response) return;
    setResult(response);
    setUnits(nextUnits);
  }
  const waits = mode === "personal" && !personalLoaded;
  const remember = (scope: "food" | "category", value: Shown) =>
    perform(async () => {
      const saved = await write("/learning/override", "POST", {
        capability: "display.personal_units",
        subject: value.display_subjects[scope],
        value: units[value.id],
      });
      if (saved) setScopeSaved("Personal " + scope + " unit saved.");
    });
  return (
    <section aria-label="Measurement display" className="grid min-w-0 gap-5">
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void perform(() => display({}));
        }}
      >
        <fieldset disabled={busy} className="grid gap-4">
          <legend className="sr-only">Display settings</legend>
          <Select
            label="Display units"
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
            {options([...MODES, ["personal", "Personal"]])}
          </Select>
          {mode === "personal" && (
            <>
              <Select
                label="Personal units for this view"
                disabled={!personalLoaded}
                value={personal}
                onChange={(e) => {
                  setPersonal(e.target.value as Personal);
                  setRemembered(false);
                }}
              >
                {options(MODES)}
              </Select>
              {waits && !busy && (
                <Button
                  className="justify-self-start"
                  onClick={() => void perform(loadPersonal)}
                >
                  Retry loading personal units
                </Button>
              )}
              <Button
                className="justify-self-start"
                disabled={busy || !personalLoaded}
                focusableWhenDisabled={busy}
                onClick={() =>
                  void perform(async () => {
                    const saved = await write("/preferences/display", "POST", {
                      mode: personal,
                    });
                    if (saved) setRemembered(true);
                  })
                }
              >
                Remember personal units
              </Button>
              {remembered && <p role="status">Personal units saved.</p>}
            </>
          )}
          <Input
            label="Scale factor"
            hint="2 is twice the recipe as written."
            value={scale}
            onChange={(e) => setScale(e.target.value)}
            required
            maxLength={20}
          />
          <More title="More settings">
            <Select
              label="Fallback convention"
              value={fallback}
              onChange={(e) => setFallback(e.target.value as Convention)}
            >
              {conventions}
            </Select>
            <Select
              label="Override source convention"
              value={override}
              onChange={(e) => setOverride(e.target.value as Convention | "")}
            >
              <option value="">Use source or fallback</option>
              {conventions}
            </Select>
            <Select
              label="Display activity"
              value={activity}
              onChange={(e) => setActivity(e.target.value as typeof activity)}
            >
              <option value="cooking">Cooking</option>
              <option value="shopping">Shopping</option>
              <option value="inventory">Inventory</option>
            </Select>
            <Select
              label="Measurement basis"
              value={basis}
              onChange={(e) => setBasis(e.target.value as typeof basis)}
            >
              <option value="consumption">Consumption</option>
              <option value="purchase">Purchase</option>
              <option value="usable">Usable yield</option>
            </Select>
            <Input
              label="Evidence context"
              value={context}
              maxLength={300}
              onChange={(e) => setContext(e.target.value)}
            />
            <Checkbox
              checked={accounting}
              onChange={(e) => setAccounting(e.target.checked)}
            >
              Use food accounting units
            </Checkbox>
          </More>
        </fieldset>
        <Button
          type="submit"
          look="main"
          className="justify-self-start"
          busy={busy && "Working…"}
          disabled={waits}
        >
          Update measurements
        </Button>
      </form>
      {error && <Problem>{error}</Problem>}
      {stale && (
        <Button className="justify-self-start" onClick={onRefresh}>
          Refresh recipe
        </Button>
      )}
      {result && (
        <div aria-live="polite" className="grid gap-4">
          {recipe.document.ingredients.map((line, lineIndex) => {
            const values = result.lines[line.id ?? ""] ?? [];
            if (!values.length) return null;
            return (
              <Card key={line.id} className="grid gap-3 p-4">
                <p className="text-quiet">{line.text}</p>
                {values.map((v, index) => (
                  <div key={v.id} className="grid gap-2">
                    <p>
                      {index > 0 &&
                        v.requirement_id === values[index - 1].requirement_id &&
                        "Or "}
                      {v.food}
                      {v.optional && " (optional)"}:{" "}
                      <b className="font-bold">
                        {sayAmount(v.text, v.estimated)}
                      </b>
                    </p>
                    {v.additional.map((a, i) => (
                      <p key={i}>
                        {a.purpose}: {sayAmount(a.text, a.estimated)}
                      </p>
                    ))}
                    {!!v.units.length && (
                      <Select
                        label={`Unit for ${v.food} (ingredient ${lineIndex + 1}, choice ${index + 1})`}
                        disabled={busy || waits}
                        value={units[v.id] ?? ""}
                        onChange={(e) => {
                          const next = { ...units };
                          if (e.target.value) next[v.id] = e.target.value;
                          else delete next[v.id];
                          void perform(() => display(next));
                        }}
                      >
                        <option value="">Display default</option>
                        {v.units.map((unit) => (
                          <option key={unit}>{unit}</option>
                        ))}
                      </Select>
                    )}
                    {units[v.id] && (
                      <div className="flex flex-wrap gap-2">
                        {(["food", "category"] as const).map(
                          (scope) =>
                            v.display_subjects[scope] && (
                              <Button
                                key={scope}
                                disabled={busy}
                                focusableWhenDisabled
                                onClick={() => void remember(scope, v)}
                              >
                                Remember unit for {scope}
                              </Button>
                            ),
                        )}
                      </div>
                    )}
                    {v.resolution && (
                      <More title="How it was worked out">
                        <Evidence way={v.resolution} />
                      </More>
                    )}
                  </div>
                ))}
              </Card>
            );
          })}
          <More title="About these units">
            <p>
              Cups and spoons: {CONVENTIONS[result.convention]},{" "}
              {FROM[result.basis]}.{dev && ` Rules ${result.version}.`}
            </p>
          </More>
        </div>
      )}
      {scopeSaved && <p role="status">{scopeSaved}</p>}
      <MeasurementEvidencePanel />
      <form
        className="grid gap-4 border-t border-line pt-4"
        onSubmit={(e) => {
          e.preventDefault();
          void perform(async () => {
            const r = await read<{ text: string; estimated: boolean }>(
              "/measurements/temperature",
              { value: temperature, from, to: from === "F" ? "C" : "F" },
            );
            if (!r) return;
            setTempResult(sayAmount(r.text, r.estimated));
          });
        }}
      >
        <Input
          label="Temperature"
          required
          value={temperature}
          maxLength={20}
          onChange={(e) => setTemperature(e.target.value)}
        />
        <Select
          label="Temperature unit"
          value={from}
          onChange={(e) => setFrom(e.target.value as "F" | "C")}
        >
          <option value="F">°F</option>
          <option value="C">°C</option>
        </Select>
        <Button
          type="submit"
          className="justify-self-start"
          disabled={busy}
          focusableWhenDisabled
        >
          Convert temperature
        </Button>
        {tempResult && (
          <output className="text-xl font-bold">{tempResult}</output>
        )}
      </form>
    </section>
  );
}
