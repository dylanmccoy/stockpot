import type { Recipe, Reply } from "../api";
import type {
  MealSelection,
  PlannedLine,
  PreviewBody,
  Totals,
} from "../mealApi";
import type { ScaledInput } from "../EngineeringTable";
import type {
  ComponentChoice,
  PlanBatch,
  PlanSelection,
  PlanUse,
} from "../PlanBatches";
import { wellRead } from "./readLine";

/** A cooking plan as the page reads it: saved, previewed or worked out for other servings. */
export type CookPlanView = {
  /** 0 while nothing was saved. */
  version?: number;
  revision_id: string;
  scale?: string;
  /** The outputs of actions whose amounts nobody can tell in this plan. */
  changed_results?: string[];
  /** Null when nobody can tell what the plan makes of the recipe's yields. */
  yield_scale?: string | null;
  engineering_inputs?: ScaledInput[];
  /** Every choice of the plan, for a view that works its linked recipes out again. */
  selections?: Record<string, PlanSelection>;
  component_choices?: ComponentChoice[];
  /** What the plan needs of every linked recipe, by its path of links. */
  uses?: PlanUse[];
  batches?: PlanBatch[];
  requirements?: Array<{
    id?: string;
    optional?: boolean;
    ingredient_id: string;
    food: string;
    display: string;
    details?: string[];
    estimated?: boolean;
    included: boolean;
    scale_factor: string;
    selection: {
      choice_id: string;
      substitute: string | null;
      substitution_factor: string;
      scale_mode?: "normal" | "fixed" | "custom";
    };
    choices: Array<{ id: string; food?: string }>;
  }>;
};

/** The server's plan. Its batches and uses keep the types of the old panels, which read more of them. */
export const planOf = ({
  batches,
  uses,
  component_choices,
  ...plan
}: Reply<"SavedCookingPlan">): CookPlanView => ({
  ...plan,
  batches: batches as unknown as PlanBatch[],
  uses: uses as unknown as PlanUse[],
  component_choices: component_choices as unknown as ComponentChoice[],
});
/** What a preview works out, or null while a dish needs an answer. */
export const totalsOf = (reply: Reply<"MealPreview"> | null): Totals | null =>
  reply?.plan
    ? {
        ...(reply.plan as unknown as Totals),
        required: reply.plan.required,
        optional: reply.plan.optional,
      }
    : null;

/** The one dish of a preview. */
export const DISH = "temp:recipe";

/**
 * What a plan takes, as a cook, a preview and the shopping list ask for it.
 *
 * - A food that stock picked is no choice, so the line is left open and stock picks again. The
 *   server refuses such a food unless it is the first of the recipe.
 * - Whether an optional line is in or out counts as decided, because the cook saw it so.
 * - `cooking` pins every food, also those of the linked recipes, because that cook has them already.
 */
export function choicesOf(plan: CookPlanView, cooking = false) {
  const selections = Object.fromEntries(
    (plan.requirements ?? []).flatMap(({ id, optional, choices }) => {
      const chosen = id && plan.selections?.[id];
      if (!chosen) return [];
      const open = !cooking && !chosen.explicit && choices[0];
      return [
        [
          id,
          {
            ...chosen,
            ...(open && { choice_id: open.id, stock_food_id: null }),
            ...(cooking && { explicit: true }),
            ...(optional && { inclusion_explicit: true }),
          },
        ],
      ];
    }),
  );
  return {
    selections,
    component_choices: cooking
      ? pinnedChoices(plan)
      : (plan.component_choices ?? []),
  };
}

/** The linked choices of a cook with the food of every line in its batches. */
function pinnedChoices(plan: CookPlanView): ComponentChoice[] {
  const choices = new Map(
    (plan.component_choices ?? []).map((c) => [JSON.stringify(c.path), c]),
  );
  const batches = (plan.batches ?? []) as Array<
    PlanBatch & { selections?: Record<string, PlanSelection> }
  >;
  for (const { paths, revision_id, output_id, inputs, selections } of batches) {
    const pinned = Object.fromEntries(
      inputs
        // Naming a line that waits for its amount would confirm it.
        .filter((input) => !input.pending)
        .map(({ requirement_id, selection }) => [
          requirement_id,
          { ...(selections?.[requirement_id] ?? selection), explicit: true },
        ]),
    );
    for (const path of paths) {
      const at = JSON.stringify(path);
      const old = choices.get(at) ?? {
        ...{ path, revision_id, output_id, separate: false, selections: {} },
        measurement_context: "",
      };
      choices.set(at, { ...old, selections: { ...old.selections, ...pinned } });
    }
  }
  return [...choices.values()];
}

/** Each food of the recipe as the author put it first, so that stock picks nothing instead. */
const writtenFoods = (
  document: Recipe["document"],
): Record<string, MealSelection> =>
  Object.fromEntries(
    document.ingredients.flatMap((line) => {
      if (!wellRead(line)) return [];
      return line.interpretation!.requirements.flatMap(({ id, choices }) =>
        id && choices[0]?.id
          ? [
              [
                id,
                {
                  ...{ choice_id: choices[0].id, explicit: true },
                  ...{ included: true, inclusion_explicit: true },
                },
              ],
            ]
          : [],
      );
    }),
  );

/**
 * What to ask for the amounts at a scale: the recipe as a meal of one dish, with the foods that a
 * cook started from this plan takes, or those of the cook that is on. Without a plan for this
 * revision, every food is as written.
 */
export const previewBody = (
  recipe: Recipe,
  plan: CookPlanView | null,
  scale: string,
  cooking = false,
): PreviewBody => ({
  multiplier: "1",
  dishes: [
    {
      ...{ id: DISH, recipe_id: recipe.id, included: true, factor: scale },
      revision_id: recipe.revision_id,
      ...(plan
        ? choicesOf(plan, cooking)
        : {
            selections: writtenFoods(recipe.document),
            component_choices: [],
          }),
    } as never,
  ],
});

/**
 * The same question with the linked recipes as written too, or null if the answer has them so.
 * Only that answer says what they are, and stock picked among their foods.
 */
export function linksAsWritten(
  body: PreviewBody,
  { dishes: [dish] }: Totals,
): PreviewBody | null {
  const batches = dish?.batches ?? [];
  const picked = batches.some(({ requirements }) =>
    requirements?.some(
      ({ selection, choices }) =>
        !!choices[0] && selection.choice_id !== choices[0].id,
    ),
  );
  if (!picked) return null;
  const component_choices = batches.flatMap(
    ({ paths, revision_id, output_id, document }) =>
      paths.map((path) => ({
        ...{ path, revision_id, output_id, separate: false },
        ...{ selections: writtenFoods(document), measurement_context: "" },
      })),
  );
  return {
    ...body,
    dishes: body.dishes.map((each) => ({ ...each, component_choices })),
  };
}

/** An answer about a recipe as written, with the author's names of the foods. */
export const inOwnWords = (plan: Totals): Totals => ({
  ...plan,
  dishes: plan.dishes.map((dish) => ({
    ...named(dish),
    batches: dish.batches?.map(named),
  })),
});
const named = <T extends { requirements?: PlannedLine[] }>(part: T): T => ({
  ...part,
  requirements: part.requirements?.map((each) => ({
    ...each,
    food: each.choices[0]?.food ?? each.food,
  })),
});
