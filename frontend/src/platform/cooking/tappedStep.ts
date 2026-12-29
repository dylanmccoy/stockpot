import type { Document, Line, Recipe, StepDetails } from "../api";
import { sameScale } from "../recipe/servings";
import type { StepAmounts } from "../recipe/stepsAt";
import type { Cook, CookPart } from "./cooks";
import { question, type Press } from "./presses";
import { NOT_SAVED, type Tap } from "./stepTaps";

/** Words beside the step that they are about. Empty while there may be some soon. */
export type StepNote = { step: string; words: string };

/** The amounts and times of a step for the servings of the cook, as far as the page knows them. */
function detailsOf(
  { id, text }: Line,
  scale: string | null,
  recipe: Recipe,
  shown: Pick<StepAmounts, "scale" | "steps">,
  same: boolean,
): Pick<StepDetails, "times" | "written_amounts" | "ingredients"> {
  const find = (steps: StepDetails[] | null | undefined) =>
    steps?.find(({ step_id }) => step_id === id);
  const ready = same && scale !== null && sameScale(shown.scale, scale);
  const written = recipe.document.steps.find((step) => step.id === id);
  // Where a time stands goes by the words, which an earlier recipe can have otherwise.
  const own = written?.text === text ? find(recipe.step_details) : undefined;
  const found =
    (ready ? find(shown.steps) : undefined) ??
    (own &&
      (same && scale !== null && sameScale(scale, "1")
        ? own
        : {
            ...own,
            written_amounts: own.written_amounts.map((each) => ({
              ...each,
              ...{ as_written: true, ingredient_id: null, amount: null },
            })),
            ingredients: own.ingredients.map((each) => ({
              ...each,
              amount: null,
            })),
          }));
  return found ?? { times: [], written_amounts: [], ingredients: [] };
}

/** The steps before this one in the recipe that is cooked, or null while nobody knows. */
export const stepsBefore = (document: Document | null, stepId: string) => {
  const at = document?.steps.findIndex(({ id }) => id === stepId) ?? -1;
  return at < 0 ? null : document!.steps.slice(0, at).map(({ id }) => id!);
};

/**
 * A cook with the place that was tapped, before the server has it. The list, the card and its bars
 * all go by this one. Until an earlier recipe is known the step has no words.
 */
export function withTap(
  cook: Cook,
  tap: Tap | undefined,
  {
    recipe,
    document,
    shown,
    same,
  }: {
    recipe: Recipe;
    /** The recipe that is cooked. Null until it is known. */
    document: Document | null;
    shown: Pick<StepAmounts, "scale" | "steps">;
    /** Whether that is the recipe on the page. */
    same: boolean;
  },
): Cook {
  if (!tap?.ahead) return cook;
  const { scope_id, step_id } = tap.step;
  const place = (part: CookPart): CookPart => {
    const { done_step_ids: done, current_step } = part;
    if (part.scope_id !== scope_id) return part;
    const line = document?.steps.find(({ id }) => id === step_id);
    const before =
      stepsBefore(document, step_id) ??
      (done.includes(step_id) ? done.slice(0, done.indexOf(step_id)) : done);
    // A timer leaves the checks of later steps as they are.
    const after =
      tap.kind === "timer"
        ? done.filter((id) => id !== step_id && !before.includes(id))
        : [];
    return {
      ...part,
      done_step_ids: [...before, ...after],
      current_step:
        current_step?.step_id === step_id
          ? current_step
          : {
              ...{ step_id, step_number: before.length + 1 },
              step_count: document?.steps.length ?? 0,
              text: line?.text ?? "",
              ...(line
                ? detailsOf(line, part.scale, recipe, shown, same)
                : { times: [], written_amounts: [], ingredients: [] }),
            },
    };
  };
  return {
    ...cook,
    parts: cook.parts.map(place),
    // Nobody knows how long is left of what was done already.
    remaining_minutes: cook.parts.some((part) => part.current_step)
      ? cook.remaining_minutes
      : null,
  };
}

/** What to say beside a step, or null when nobody tapped one. */
export function noteOf({
  tap,
  current,
  said,
  saidAt,
  presses,
}: {
  tap: Tap | undefined;
  /** The step that the server has. */
  current: string | undefined;
  /** What the last press came to, and the step that this is about. */
  said: string | undefined;
  saidAt: string | undefined;
  presses: Press[];
}): StepNote | null {
  if (said && saidAt) return { step: saidAt, words: said };
  if (!tap) return null;
  const step = tap.step.step_id;
  const asks =
    tap.phase === "asks" && presses.find(({ name }) => name === tap.name);
  const words = asks
    ? question(asks)
    : tap.late && step !== current
      ? NOT_SAVED
      : "";
  return { step, words };
}
