import { sameValue } from "../../draftMerge";
import type { ComponentChoice, PlanSelection } from "../../PlanBatches";
import { listOf } from "../../finish/words";
import type { CookPlanView } from "../planView";
import {
  amountsOf,
  deliberate,
  isOld,
  plainLink,
  type Plan,
  type PlannedNeed,
} from "./choices";

type Need = Pick<
  PlannedNeed,
  "id" | "food" | "included" | "choice" | "choices" | "source_choice"
> & { selection: PlanSelection };

const named = (food: string | null | undefined) => food?.trim().toLowerCase();
const chosenIn = ({ choices, selection }: Need) =>
  choices.find(({ id }) => id === selection.choice_id);

/** Whether the cook takes the food that this person picked for a line, also when stock picked it. */
function sameFood(mine: Need, cooked: Need) {
  const [own, its] = [mine.selection, cooked.selection];
  if (own.substitute || its.substitute)
    return named(own.substitute) === named(its.substitute);
  // Two names of one food can come from a merge.
  if (named(mine.food) === named(cooked.food)) return true;
  const picked = own.stock_food_id ?? null;
  const sameChoice = own.choice_id === its.choice_id;
  // The same pick can take another food, such as margarine for butter, if that is all there was.
  if (its.explicit) return sameChoice && picked === (its.stock_food_id ?? null);
  // What stock picked is only in `choice`.
  const food = picked ?? mine.source_choice.food_id;
  return food ? cooked.choice.food_id === food : sameChoice;
}

/** What somebody decided about a linked recipe. Its version is no choice of a person. */
function decidedLink(choice?: ComponentChoice) {
  if (!choice) return NO_LINK;
  const plain = plainLink(choice);
  return {
    ...{ sourcing: plain.sourcing, separate: plain.separate },
    ...{ stock: plain.stock_amount, extra: plain.extra_amount },
    ...{ keep: plain.retained_food_id, measured: plain.measurement_context },
    lines: Object.fromEntries(
      Object.entries(choice.selections)
        .filter(([, line]) => deliberate(line))
        .map(([id]) => [id, plain.selections[id]]),
    ),
  };
}
const NO_LINK = {
  ...{ sourcing: "make", separate: false, stock: undefined, extra: undefined },
  ...{ keep: undefined, measured: "", lines: {} },
};

/** What a cook does with the choices that this person saved. Null when it uses them, or nobody knows. */
export type Beside =
  /** As the recipe is written, with these foods where the choices name others. */
  { written: true; foods: string[] } | { written: false } | null;

/**
 * Compares the saved choices of this person with what a cook of the same recipe took. Only a line
 * that the person decided counts. What stock picked, ticks and servings do not.
 */
export function besideSaved(
  saved: Plan | null,
  cooked: CookPlanView | null,
): Beside {
  if (!saved?.version || isOld(saved) || !cooked?.requirements) return null;
  if (cooked.revision_id !== saved.revision_id) return null;
  const lines = cooked.requirements as unknown as Need[];
  const at = (choices: ComponentChoice[] | undefined, path: string[]) =>
    choices?.find((each) => sameValue(each.path, path));

  const others: Need[] = [];
  let differs = false;
  for (const mine of saved.requirements as Need[]) {
    const own = mine.selection;
    const its = lines.find(({ id }) => id === mine.id);
    if (!deliberate(own) || !its) continue;
    if (
      (own.inclusion_explicit && mine.included !== its.included) ||
      (own.explicit && mine.included && its.included && !sameFood(mine, its))
    )
      others.push(its);
    else if (mine.included && its.included) {
      const [one, other] = [own, its.selection].map((selection) => {
        const { substitution_factor, ...rest } = amountsOf(selection);
        // It belongs to a food that this person did not pick.
        return own.explicit ? { ...rest, substitution_factor } : rest;
      });
      differs ||= !sameValue(one, other);
    }
  }
  const links = saved.component_choices as unknown as ComponentChoice[];
  differs ||= links.some(
    (mine) =>
      !sameValue(
        decidedLink(mine),
        decidedLink(at(cooked.component_choices, mine.path)),
      ),
  );
  if (!differs && !others.length) return null;

  const written =
    lines.every(({ selection }) => !deliberate(selection)) &&
    (cooked.component_choices ?? []).every((each) =>
      sameValue(decidedLink(each), decidedLink()),
    ) &&
    // Stock can have picked a food that the recipe does not name.
    others.every(
      (each) =>
        each.included && named(each.food) === named(chosenIn(each)?.food),
    );
  return written
    ? { written, foods: others.map(({ food }) => food) }
    : { written };
}

/** The same in words, for the page of the recipe. */
export const besideText = (beside: NonNullable<Beside>) =>
  !beside.written
    ? "This cook does not use all of your saved choices."
    : beside.foods.length
      ? `This cook uses ${listOf([...new Set(beside.foods)])}, as the recipe is written, and not your saved choices.`
      : "This cook follows the recipe as it is written, and not your saved choices.";
