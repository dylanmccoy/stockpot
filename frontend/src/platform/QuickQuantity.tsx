import { useEffect, useRef, useState } from "react";
import { Button } from "./parts/Button";
import { Select } from "./parts/Field";
import { More } from "./parts/More";
import { Problem } from "./parts/Section";
import { readableText } from "./readableAmount";
import { type Line, type Recipe } from "./api";
import type { Amount } from "./IngredientReview";
import { errorText, usePanelRequest, whyRefused } from "./usePanelRequest";

type UnitMode = "original" | "metric" | "us";
type EvidenceAmount = {
  value?: string;
  min?: string;
  max?: string;
  unit?: string;
};
type Value = {
  id: string;
  food: string;
  text: string;
  estimated: boolean;
  units: string[];
  requirement_id: string;
  optional?: boolean;
  additional?: Array<{ text: string; purpose: string }>;
  resolution?: {
    status: string;
    reason?: string;
    evidence?: Array<{
      source: string;
      certainty?: string;
      context?: string;
      from_amount?: EvidenceAmount;
      to_amount?: EvidenceAmount;
    }>;
  };
};
type Presentation = {
  convention: string;
  basis: string;
  lines: Record<string, Value[]>;
};

function amountLabel(amount?: Amount): string {
  if (!amount) return "Unspecified";
  if (amount.sum?.length) return amount.sum.map(amountLabel).join(" + ");
  return [
    amount.approximate && "About",
    amount.value ??
      (amount.min && amount.max ? amount.min + "–" + amount.max : amount.kind),
    amount.source_unit ?? amount.unit,
  ]
    .filter(Boolean)
    .join(" ");
}
function evidenceLabel(amount?: EvidenceAmount): string {
  return amount
    ? [
        amount.value ?? [amount.min, amount.max].filter(Boolean).join("–"),
        amount.unit,
      ]
        .filter(Boolean)
        .join(" ")
    : "";
}

export function QuickQuantity({
  line,
  index,
  recipe,
  onRefresh,
}: {
  line: Line;
  index: number;
  recipe: Recipe;
  onRefresh: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<UnitMode>("original");
  const [values, setValues] = useState<Value[]>([]);
  const [units, setUnits] = useState<Record<string, string>>({});
  const [basis, setBasis] = useState({ convention: "", source: "" });
  const [busy, setBusy] = useState(false);
  const { read, error, setError } = usePanelRequest();
  const [stale, setStale] = useState(false);
  const sequence = useRef(0);
  const controls = useRef<HTMLElement>(null);
  const controlButton = useRef<HTMLButtonElement>(null);
  const focusOnOpen = useRef(false);
  useEffect(() => {
    if (open && !busy && focusOnOpen.current) {
      controls.current?.querySelector("select")?.focus();
      focusOnOpen.current = false;
    }
  }, [open, busy]);
  const amount = line.interpretation?.requirements[0]?.choices[0]?.amount;
  async function convert(next: UnitMode, nextUnits: Record<string, string>) {
    if (!line.id) return;
    const id = ++sequence.current;
    setMode(next);
    setUnits(nextUnits);
    setBusy(true);
    setError("");
    setStale(false);
    try {
      const result = await read<Presentation>(
        "/recipes/" + recipe.id + "/measurements",
        {
          mode: next,
          personal: "original",
          fallback: "us_customary",
          override: null,
          scale: "1",
          units: nextUnits,
          basis: "consumption",
          context: "",
          accounting: false,
          base_revision: recipe.revision_id,
        },
      );
      if (!result || id !== sequence.current) return;
      setBasis({ convention: result.convention, source: result.basis });
      setValues(result.lines[line.id] ?? []);
    } catch (e) {
      if (id !== sequence.current) return;
      if (whyRefused(e)?.stale) {
        setStale(true);
        setValues([]);
      }
      setError(errorText(e));
    } finally {
      if (id === sequence.current) setBusy(false);
    }
  }
  const shown = amount ? readableText(amountLabel(amount)) : "Quantity";
  return (
    <div
      data-ui
      className="grid justify-items-start gap-2"
      onKeyDown={(e) => {
        if (open && e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setOpen(false);
          requestAnimationFrame(() => controlButton.current?.focus());
        }
      }}
    >
      <Button
        ref={controlButton}
        aria-expanded={open}
        aria-label={`${shown} · Convert quantity for ${line.text} (ingredient ${index + 1})`}
        onClick={() => {
          focusOnOpen.current = !open;
          setOpen(!open);
          if (!open && !values.length && !busy) void convert(mode, units);
          if (open) requestAnimationFrame(() => controlButton.current?.focus());
        }}
      >
        {shown} · Convert
      </Button>
      {open && (
        <section
          ref={controls}
          aria-label={"Quick conversion for ingredient " + (index + 1)}
          aria-busy={busy}
          className="grid w-full gap-2 border-l-2 border-accent pl-3"
        >
          <p>Original · {line.text}</p>
          <Select
            label="Quick display units"
            className="max-w-text"
            value={mode}
            onChange={(e) => void convert(e.target.value as UnitMode, {})}
          >
            <option value="original">Original</option>
            <option value="metric">Metric</option>
            <option value="us">US</option>
          </Select>
          {busy && <p role="status">Converting quantity…</p>}
          {error && <Problem>{error}</Problem>}
          {stale ? (
            <Button className="justify-self-start" onClick={onRefresh}>
              Refresh recipe
            </Button>
          ) : (
            error && (
              <Button
                className="justify-self-start"
                onClick={() => void convert(mode, units)}
              >
                Retry conversion
              </Button>
            )
          )}
          {(busy || error) && !!values.length && <p>Previous result</p>}
          {values.map((value, i) => {
            const req = line.interpretation?.requirements.find(
              (r) => r.id === value.requirement_id,
            );
            const choice = req?.choices.find((c) => c.id === value.id);
            return (
              <div key={value.id} className="grid gap-2">
                <p>
                  {i > 0 &&
                    values[i - 1].requirement_id === value.requirement_id &&
                    "Or · "}
                  {value.food} · {value.estimated ? "Approximately " : ""}
                  {readableText(value.text)}
                  {value.optional && " · Optional"}
                </p>
                {!!value.additional?.length && (
                  <ul className="list-disc pl-5">
                    {value.additional.map((a, j) => (
                      <li key={j}>
                        {a.purpose} · {readableText(a.text)}
                      </li>
                    ))}
                  </ul>
                )}
                {!!value.units.length && (
                  <Select
                    label={`Quick unit for ${value.food} (choice ${i + 1})`}
                    className="max-w-text"
                    value={units[value.id] ?? ""}
                    onChange={(e) => {
                      const next = { ...units };
                      if (e.target.value) next[value.id] = e.target.value;
                      else delete next[value.id];
                      void convert(mode, next);
                    }}
                  >
                    <option value="">Display default</option>
                    {value.units.map((unit) => (
                      <option key={unit}>{unit}</option>
                    ))}
                  </Select>
                )}
                <More
                  title={
                    <>
                      Measurement evidence
                      {value.resolution && " · " + value.resolution.status}
                    </>
                  }
                >
                  <p>
                    Source · {readableText(amountLabel(choice?.amount))} ·{" "}
                    {choice?.basis ?? "consumption"}
                  </p>
                  <p>
                    Convention · {basis.convention} · {basis.source} ·
                    Consumption
                  </p>
                  {value.resolution?.reason && <p>{value.resolution.reason}</p>}
                  {!!value.resolution?.evidence?.length && (
                    <ul className="list-disc pl-5">
                      {value.resolution.evidence.map((e, j) => (
                        <li key={j}>
                          {e.source} ·{" "}
                          {readableText(evidenceLabel(e.from_amount))} ={" "}
                          {readableText(evidenceLabel(e.to_amount))}
                          {e.certainty && " · " + e.certainty}
                          {e.context && " · " + e.context}
                        </li>
                      ))}
                    </ul>
                  )}
                </More>
              </div>
            );
          })}
        </section>
      )}
    </div>
  );
}
