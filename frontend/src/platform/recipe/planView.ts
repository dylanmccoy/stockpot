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
import { planAsDish } from "../StartCooking";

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
}: Reply<"CookingPlan">): CookPlanView => ({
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
 * The plan's linked choices, with every line of its batches pinned. A meal lets stock pick
 * among a batch's alternatives, and a cooking plan does not. A line that waits for its amount
 * stays out, because naming it would confirm it.
 */
function linkedChoices(plan: Planned): ComponentChoice[] {
  const choices = new Map(
    (plan.component_choices ?? []).map((c) => [JSON.stringify(c.path), c]),
  );
  for (const { paths, revision_id, output_id, inputs } of plan.batches ?? []) {
    const pinned = Object.fromEntries(
      inputs
        .filter((input) => !input.pending)
        .map((input) => [
          input.requirement_id,
          { ...input.selection, explicit: true },
        ]),
    );
    for (const path of paths) {
      const at = JSON.stringify(path);
      const old = choices.get(at) ?? {
        path,
        revision_id,
        output_id,
        separate: false,
        selections: {},
        measurement_context: "",
      };
      choices.set(at, { ...old, selections: { ...old.selections, ...pinned } });
    }
  }
  return [...choices.values()];
}

type Planned = Omit<Parameters<typeof planAsDish>[2], "requirements"> & {
  requirements: Array<{ id: string; optional: boolean; choices: unknown[] }>;
  batches?: PlanBatch[];
};
const fromPlan = (plan: CookPlanView): Planned => ({
  ...plan,
  scale: plan.scale ?? "1",
  selections: plan.selections ?? {},
  requirements: (plan.requirements ?? []).flatMap(
    ({ id, optional, choices }) =>
      id ? [{ id, optional: !!optional, choices }] : [],
  ),
});

/** Each food of the recipe as the author put it first, so that stock picks nothing instead. */
const asWritten = (
  document: Recipe["document"],
): Record<string, MealSelection> =>
  Object.fromEntries(
    document.ingredients.flatMap((line) => {
      const { interpretation: read, text, unresolved } = line;
      if (
        !read ||
        unresolved ||
        read.needs_review ||
        (read.source_text && read.source_text !== text)
      )
        return [];
      return read.requirements.flatMap(({ id, choices }) =>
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
 * What to ask for the amounts at another scale: the recipe as a meal of one dish. A plan's choices
 * are sent as the cook's own, since a meal refuses an alternative that only stock picked and would
 * pick again where one is left open. Without a plan for this revision, every food is as written.
 */
export function previewBody(
  recipe: Recipe,
  plan: CookPlanView | null,
  scale: string,
): PreviewBody {
  if (!plan)
    return {
      multiplier: "1",
      dishes: [
        {
          ...{ id: DISH, recipe_id: recipe.id, included: true, factor: scale },
          revision_id: recipe.revision_id,
          selections: asWritten(recipe.document),
          component_choices: [],
        } as never,
      ],
    };
  const planned = { ...fromPlan(plan), scale };
  const dish = planAsDish(DISH, recipe.id, {
    ...planned,
    component_choices: linkedChoices(planned),
  });
  for (const { id, choices } of planned.requirements)
    if (dish.selections[id] && choices.length > 1)
      dish.selections[id] = { ...dish.selections[id], explicit: true };
  return { multiplier: "1", dishes: [dish] };
}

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
        ...{ selections: asWritten(document), measurement_context: "" },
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
