import { useState } from "react";
import { request, type Line } from "./api";

type Amount = {
  kind: "measured" | "to_taste" | "as_needed" | "unspecified";
  value: string | null;
  min: string | null;
  max: string | null;
  unit: string | null;
  approximate: boolean;
};
type Choice = {
  id?: string | null;
  food: string;
  amount: Amount;
  package: Amount | null;
  size: string | null;
  preparation: string[];
  form_constraint: string | null;
  purpose: string | null;
  notes: string | null;
};
type Requirement = { id?: string | null; choices: Choice[]; optional: boolean; divided: boolean };
export type Interpretation = { parser_version?: string | null; needs_review?: boolean; source_text?: string | null; requirements: Requirement[]; unresolved: string[] };

const unspecified = (): Amount => ({
  kind: "unspecified", value: null, min: null, max: null, unit: null, approximate: false,
});
const blankChoice = (): Choice => ({
  food: "", amount: unspecified(), package: null, size: null, preparation: [],
  form_constraint: null, purpose: null, notes: null,
});

function AmountFields({ label, amount, onChange }: {
  label: string; amount: Amount; onChange: (amount: Amount) => void;
}) {
  return <fieldset>
    <legend>{label}</legend>
    <label>Kind<select value={amount.kind} onChange={e => {
      const kind = e.target.value as Amount["kind"];
      onChange({ ...unspecified(), kind, value: kind === "measured" ? "1" : null });
    }}>
      <option value="measured">Measured</option>
      <option value="unspecified">Unspecified</option>
      <option value="to_taste">To taste</option>
      <option value="as_needed">As needed</option>
    </select></label>
    {amount.kind === "measured" && <>
      <label><input type="checkbox" checked={amount.min !== null} onChange={e => onChange({
        ...amount, value: e.target.checked ? null : "1", min: e.target.checked ? "1" : null, max: e.target.checked ? "2" : null,
      })} /> Range</label>
      {(amount.min !== null ? ["min", "max"] as const : ["value"] as const).map(k =>
        <label key={k}>{k}<input value={amount[k] ?? ""} onChange={e => onChange({ ...amount, [k]: e.target.value })} /></label>)}
      <label>Unit<input value={amount.unit ?? ""} onChange={e => onChange({ ...amount, unit: e.target.value || null })} /></label>
      <label><input type="checkbox" checked={amount.approximate} onChange={e => onChange({ ...amount, approximate: e.target.checked })} /> Approximate</label>
    </>}
  </fieldset>;
}

export function IngredientReview({ line, onApply }: {
  line: Line;
  onApply: (value: Interpretation) => void;
}) {
  const [draft, setDraft] = useState<Interpretation | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  async function preview() {
    setLoading(true);
    setError("");
    try {
      setDraft(line.interpretation ?? await request<Interpretation>("/ingredients/interpret", "POST", { text: line.text }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not interpret ingredient");
    } finally {
      setLoading(false);
    }
  }
  function changeRequirement(index: number, updated: Requirement) {
    if (draft) setDraft({ ...draft, requirements: draft.requirements.map((r, i) => i === index ? updated : r) });
  }
  return (
    <section aria-label={"Interpretation of " + line.text}
      data-ingredient-review-open={draft || loading ? "true" : undefined}
      onKeyDown={e => { if (e.key === "Enter" && e.target instanceof HTMLInputElement) e.preventDefault(); }}>
      {!draft && line.interpretation && (line.interpretation.needs_review || line.interpretation.source_text && line.interpretation.source_text !== line.text) &&
        <p role="status">Interpretation needs review after wording changed.</p>}
      {!draft && !!line.interpretation?.unresolved.length && <p role="status">Partial interpretation · unresolved evidence remains.</p>}
      {!draft && <button type="button" disabled={loading} onClick={() => void preview()}>Review interpretation</button>}
      {error && <p role="alert">{error}</p>}
      {draft && <>
        <p>Original wording: {line.text}</p>
        {draft.source_text && draft.source_text !== line.text && <p role="status">Original wording changed. Check this interpretation before applying.</p>}
        <label>Unresolved evidence (one item per line)<textarea value={draft.unresolved.join("\n")} onChange={e => setDraft({ ...draft, unresolved: e.target.value.split("\n").filter(Boolean) })} /></label>
        {draft.requirements.map((r, ri) => (
          <fieldset key={ri}>
            <legend>Requirement {ri + 1}</legend>
            <label><input type="checkbox" checked={r.optional} onChange={e => changeRequirement(ri, { ...r, optional: e.target.checked })} /> Optional</label>
            <label><input type="checkbox" checked={r.divided} onChange={e => changeRequirement(ri, { ...r, divided: e.target.checked })} /> Divided total</label>
            {r.choices.map((choice, ci) => {
              const change = (updated: Choice) => changeRequirement(ri, { ...r, choices: r.choices.map((c, i) => i === ci ? updated : c) });
              const amount = choice.amount;
              return <fieldset key={ci}>
                <legend>Choice {ci + 1}</legend>
                <label>Food<input required value={choice.food} onChange={e => change({ ...choice, food: e.target.value })} /></label>
                <label>Amount kind<select value={amount.kind} onChange={e => {
                  const kind = e.target.value as Amount["kind"];
                  change({ ...choice, amount: { ...unspecified(), kind, value: kind === "measured" ? "1" : null } });
                }}>
                  <option value="unspecified">Unspecified</option>
                  <option value="to_taste">To taste</option>
                  <option value="as_needed">As needed</option>
                  <option value="measured">Measured</option>
                </select></label>
                {amount.kind === "measured" && <>
                  <label><input type="checkbox" checked={amount.min !== null} onChange={e => change({ ...choice, amount: { ...amount, value: e.target.checked ? null : "1", min: e.target.checked ? "1" : null, max: e.target.checked ? "2" : null } })} /> Range</label>
                  {(amount.min !== null ? ["min", "max"] as const : ["value"] as const).map(k =>
                    <label key={k}>{k}<input value={amount[k] ?? ""} onChange={e => change({ ...choice, amount: { ...amount, [k]: e.target.value } })} /></label>)}
                  <label>Unit<input value={amount.unit ?? ""} onChange={e => change({ ...choice, amount: { ...amount, unit: e.target.value || null } })} /></label>
                  <label><input type="checkbox" checked={amount.approximate} onChange={e => change({ ...choice, amount: { ...amount, approximate: e.target.checked } })} /> Approximate</label>
                </>}
                <label>Size<input value={choice.size ?? ""} onChange={e => change({ ...choice, size: e.target.value || null })} /></label>
                <label>Preparation, comma separated<input value={choice.preparation.join(",")} onChange={e => change({ ...choice, preparation: e.target.value.split(",").map(s => s.trim()) })} /></label>
                <label>Form constraint<input value={choice.form_constraint ?? ""} onChange={e => change({ ...choice, form_constraint: e.target.value || null })} /></label>
                <label>Purpose<input value={choice.purpose ?? ""} onChange={e => change({ ...choice, purpose: e.target.value || null })} /></label>
                <label>Notes<input value={choice.notes ?? ""} onChange={e => change({ ...choice, notes: e.target.value || null })} /></label>
                <label><input type="checkbox" checked={choice.package !== null} onChange={e =>
                  change({ ...choice, package: e.target.checked ? { ...unspecified(), kind: "measured", value: "1" } : null })
                } /> Has package</label>
                {choice.package && <AmountFields label="Package" amount={choice.package} onChange={packageAmount =>
                  change({ ...choice, package: packageAmount })
                } />}
                <button type="button" disabled={r.choices.length === 1} onClick={() => changeRequirement(ri, { ...r, choices: r.choices.filter((_, i) => i !== ci) })}>Remove choice</button>
              </fieldset>;
            })}
            <button type="button" onClick={() => changeRequirement(ri, { ...r, choices: [...r.choices, blankChoice()] })}>Add alternative</button>
            <button type="button" onClick={() => setDraft({ ...draft, requirements: draft.requirements.filter((_, i) => i !== ri) })}>Remove requirement</button>
          </fieldset>
        ))}
        <button type="button" onClick={() => setDraft({ ...draft, requirements: [...draft.requirements, { choices: [blankChoice()], optional: false, divided: false }], unresolved: draft.unresolved })}>Add requirement</button>
        <button type="button" onClick={() => { onApply({ ...draft, source_text: line.text, needs_review: false }); setDraft(null); }}>Apply interpretation</button>
        <button type="button" onClick={() => setDraft(null)}>Cancel review</button>
      </>}
    </section>
  );
}
