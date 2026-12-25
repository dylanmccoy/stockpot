import type { Line, Recipe, StepDetails } from "../api";
import { planChanges } from "../planNotes";
import { keepsWords } from "./lineTotal";
import type { CookPlanView } from "./planView";
import { stepWords, type StepPart } from "./stepWords";

/** A step for the servings on the page, and what the cook's plan changes in its foods. */
export type StepAt = { parts: StepPart[]; notes: string[] };
/** The part of `useAmounts` that the steps need. */
export type StepAmounts = {
  scale: string;
  /** Where each step writes its amounts and times. Null shows the words alone. */
  steps: StepDetails[] | null;
  plan: CookPlanView | null;
};

/** The ingredient lines that a step takes, as the server and the diagram say. */
function takenBy(
  { engineering }: Recipe["document"],
  stepId: string | null,
  details: StepDetails | undefined,
) {
  return [
    ...new Set([
      ...(details?.ingredients ?? []).map((each) => each.ingredient_id),
      ...(details?.written_amounts ?? []).flatMap(
        (each) => each.ingredient_id ?? [],
      ),
      ...(engineering?.actions ?? [])
        .filter((action) => action.step_id === stepId)
        .flatMap((action) => action.inputs)
        .flatMap((input) =>
          input.source === "ingredient" ? [input.source_id] : [],
        ),
    ]),
  ];
}

/** How every step of a recipe reads for these servings: on the page, in its diagram and on paper. */
export function stepsAt(
  document: Recipe["document"],
  { scale, steps, plan }: StepAmounts,
): (step: Line) => StepAt {
  const changes = plan ? planChanges(plan) : undefined;
  const kept = new Set(
    plan
      ? document.ingredients
          .filter((line) => keepsWords(document, plan, line))
          .map(({ id }) => id)
      : [],
  );
  return (step) => {
    const details = steps?.find((each) => each.step_id === step.id);
    return {
      parts: stepWords(
        step,
        details,
        scale,
        (id) => !!changes?.has(id) || kept.has(id),
      ),
      notes: takenBy(document, step.id, details).flatMap((id) =>
        (changes?.get(id) ?? []).map(({ inStep }) => inStep),
      ),
    };
  };
}

/** The same as one text, for where no part of it can be marked. */
export const stepSentence = ({ parts, notes }: StepAt) =>
  [
    parts
      .map(({ text, kind }) =>
        kind === "unscaled" ? text + " (not scaled)" : text,
      )
      .join(""),
    ...notes.map((note) => `Plan: ${note}.`),
  ].join(" ");
