import { useState } from "react";
import type { Line, Reply } from "./api";
import { faultsOf } from "./editor/faults";
import { ReadingFields } from "./editor/ReadingFields";
import { reviewed, withoutBlanks } from "./lineFood";
import { Button } from "./parts/Button";
import { Problem } from "./parts/Section";
import { usePanelRequest } from "./usePanelRequest";

export type Amount = {
  kind: "measured" | "to_taste" | "as_needed" | "unspecified";
  value: string | null;
  min: string | null;
  max: string | null;
  unit: string | null;
  source_unit?: string | null;
  approximate: boolean;
  sum?: Amount[] | null;
};
type PackageAmount = Amount & { package?: PackageAmount | null };
type MeasurementEvidence = {
  amount: Amount;
  basis?: "purchase" | "consumption" | "usable";
  state?: string;
  convention?: "us_customary" | "metric" | "uk" | null;
  context?: string;
  source?: string;
  source_family?: string | null;
  certainty?: "exact" | "estimated";
};
export type Choice = {
  id?: string | null;
  food: string;
  food_id?: string | null;
  substitution?: {
    relation_id: string | null;
    requested_food: string;
    requested_form?: string | null;
    requested_amount: Amount;
    quantity_factor: string;
  } | null;
  satisfaction?: {
    relation_id: string | null;
    requested_food: string;
    requested_form?: string | null;
  } | null;
  selection_evidence?: {
    suggestion: string | null;
    alternatives: string[] | null;
  } | null;
  amount: Amount;
  package: PackageAmount | null;
  per_item?: Amount | null;
  unit_kind?: "item" | "package" | null;
  additional?: Array<Amount & { purpose: string }>;
  equivalents?: MeasurementEvidence[];
  yield?: MeasurementEvidence | null;
  state?: string;
  basis?: "purchase" | "consumption" | "usable";
  size: string | null;
  preparation: string[];
  form_constraint: string | null;
  purpose: string | null;
  notes: string | null;
};
type Requirement = {
  id?: string | null;
  choices: Choice[];
  optional: boolean;
  divided: boolean;
};
export type Interpretation = {
  parser_version?: string | null;
  needs_review?: boolean;
  source_text?: string | null;
  requirements: Requirement[];
  unresolved: string[];
  /** The server chose its foods from the wording, and nobody has confirmed them. */
  automatic?: boolean | null;
};

/** Reviews what the app read in one line. Nothing changes until it is applied. */
export function IngredientReview({
  line,
  onApply,
}: {
  line: Line;
  onApply: (value: Interpretation) => void;
}) {
  const { read, run, busy: loading, error } = usePanelRequest();
  const [draft, setDraft] = useState<Interpretation | null>(null);
  const [tried, setTried] = useState(false);
  const preview = () =>
    run(async () => {
      const found =
        line.interpretation ??
        (await read<Reply<"ReadLine">>("/ingredients/interpret", {
          text: line.text,
        }));
      setTried(false);
      setDraft(found as Interpretation | null);
    });
  const faults = draft ? faultsOf(withoutBlanks(draft)) : undefined;
  return (
    <section
      data-ui
      aria-label={"Interpretation of " + line.text}
      data-ingredient-review-open={draft || loading ? "true" : undefined}
      className="grid justify-items-start gap-3"
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target instanceof HTMLInputElement)
          e.preventDefault();
      }}
    >
      {!draft &&
        line.interpretation &&
        (line.interpretation.needs_review ||
          (line.interpretation.source_text &&
            line.interpretation.source_text !== line.text)) && (
          <p role="status">
            Interpretation needs review after wording changed.
          </p>
        )}
      {!draft && !!line.interpretation?.unresolved.length && (
        <p role="status">
          Not read: {line.interpretation.unresolved.join(", ")}
        </p>
      )}
      {!draft && (
        <Button
          busy={loading && "Reading this line…"}
          onClick={() => void preview()}
        >
          Review interpretation
        </Button>
      )}
      {error && <Problem>{error}</Problem>}
      {draft && (
        <div className="grid w-full gap-4 rounded-lg border border-line bg-soft p-3">
          <p>Original wording: {line.text}</p>
          {draft.source_text && draft.source_text !== line.text && (
            <p role="status">
              Original wording changed. Check this interpretation before
              applying.
            </p>
          )}
          <ReadingFields
            reading={draft}
            faults={tried ? faults : undefined}
            onChange={setDraft}
          />
          {tried && !!faults?.size && (
            <Problem>Correct the marked fields first.</Problem>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              look="main"
              onClick={() => {
                if (faults?.size) return setTried(true);
                onApply(reviewed(draft, line.text));
                setDraft(null);
              }}
            >
              Apply interpretation
            </Button>
            <Button onClick={() => setDraft(null)}>Cancel review</Button>
          </div>
        </div>
      )}
    </section>
  );
}
