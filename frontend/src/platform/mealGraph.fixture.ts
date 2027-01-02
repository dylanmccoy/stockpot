/** Replies of `POST /meals/preview` for tests, shaped as the server writes them. */
import type { Document } from "./api";
import type {
  Contribution,
  MealPreview,
  Need,
  PlannedBatch,
  PlannedDish,
  StockRow,
  Totals,
} from "./mealApi";
import type { PlanUse } from "./PlanBatches";
import type { Supply } from "./PreparedStock";

type Component = {
  id: string;
  label?: string;
  recipe_id?: string;
  /** The step that takes it, by its label. */
  into?: string;
};

/** One line, "10 g butter", with the requirement and food named after its ID. */
const lineOf = (id: string, text: string) => {
  const [value, unit] = text.split(" ");
  const choice = { id: "c-" + id, food: id, amount: { value, unit } };
  return {
    id,
    text,
    interpretation: {
      requirements: [{ id: "r-" + id, choices: [choice] }],
      unresolved: [],
    } as never,
  };
};

/**
 * A recipe whose steps form a chain. The first takes every line, and each passes its result on.
 * Without steps to draw it stays prose.
 */
export function recipeOf(
  title: string,
  lines: Record<string, string>,
  steps: string[],
  components: Component[] = [],
  graph = true,
): Document {
  const amounts = Object.entries(lines).map(([id, text]) => {
    const [, quantity, unit] = /^(\S+) (\S+)/.exec(text)!;
    return { ingredient_id: id, quantity, unit };
  });
  return {
    version: 1,
    title,
    ingredients: Object.entries(lines).map(([id, text]) => lineOf(id, text)),
    steps: steps.map((text, i) => ({
      id: "s" + i,
      text: text + " with care.",
    })),
    components: components.map(({ into, label, ...use }) => ({
      amount: "1",
      unit: "g",
      label: label ?? use.id,
      ...use,
      ...(into && { action_id: "a" + steps.indexOf(into) }),
    })),
    engineering: graph
      ? {
          complete: true,
          totals: amounts,
          actions: steps.map((label, i) => ({
            id: "a" + i,
            step_id: "s" + i,
            label,
            prerequisites: [],
            inputs: i
              ? [{ source: "output" as const, source_id: "o" + (i - 1) }]
              : amounts.map((total) => ({
                  source: "ingredient" as const,
                  source_id: total.ingredient_id,
                  quantity: total.quantity,
                })),
            outputs: [{ id: "o" + i, label: label + " result" }],
          })),
        }
      : null,
  };
}

/** What the server plans for a recipe at one scale. Only whole factors, to keep its sums simple. */
function planned(document: Document, scale: string) {
  const times = (value: string) => String(Number(value) * Number(scale));
  return {
    document,
    scale,
    requirements: document.ingredients.map((line) => {
      const [, value, unit] = /^(\S+) (\S+)/.exec(line.text)!;
      const id = line.id!;
      return {
        id: "r-" + id,
        ingredient_id: id,
        food: id,
        display: times(value) + " " + unit,
        estimated: false,
        included: true,
        scale_factor: scale,
        explicit: false,
        selection: {
          choice_id: "c-" + id,
          substitute: null,
          substitution_factor: "1",
        },
        choices: [{ id: "c-" + id, food: id }],
        choice: { id: "c-" + id },
      };
    }),
    engineering_inputs: (document.engineering?.actions ?? []).flatMap((a) =>
      a.inputs.map((input) => ({
        action_id: a.id,
        source: input.source,
        source_id: input.source_id,
        resolved_quantity:
          input.quantity === undefined ? null : times(input.quantity),
      })),
    ),
  };
}

export function linkOf(
  path: string[],
  batch_id: string | null,
  supply: Partial<Supply>,
  over: Partial<PlanUse> = {},
): PlanUse {
  const label = over.label ?? path[path.length - 1];
  return {
    path,
    label,
    title: label,
    revision_id: "v",
    output_id: "o",
    amount: "1",
    unit: "g",
    demand: supply.needed ?? "1",
    demand_unit: "g",
    separate: false,
    flags: [],
    reviewed: null,
    current: null,
    batch_id,
    supply: {
      unit: "g",
      needed: "1",
      stored: "0",
      bought: "0",
      made: "0",
      unresolved: "0",
      held: "0",
      sourcing: "make",
      stock_amount: null,
      coverage: "short",
      review: [],
      food: null,
      recorded: [],
      ...supply,
    },
    ...over,
  };
}

export function batchOf(
  batch_id: string,
  document: Document,
  paths: string[][],
  total: string,
  scale = "1",
  over: Partial<PlannedBatch> = {},
): PlannedBatch {
  return {
    batch_id,
    recipe_id: document.title,
    revision_id: "v",
    output_id: "o",
    title: document.title,
    output_label: document.title,
    paths,
    total,
    unit: "g",
    yield: { amount: total, unit: "g" },
    problem: null,
    extra: "0",
    retained: [],
    inputs: [],
    unresolved: [],
    ...planned(document, scale),
    ...over,
  };
}

export const dishOf = (
  dish_id: string,
  document: Document,
  scale = "1",
  linked: Pick<Partial<PlannedDish>, "uses" | "batches"> = {},
): PlannedDish => ({
  dish_id,
  recipe_id: document.title,
  revision_id: "v",
  title: document.title,
  adjustments: [],
  uses: [],
  batches: [],
  ...planned(document, scale),
  ...linked,
});

export const planOf = (
  dishes: PlannedDish[],
  over: Partial<Totals> = {},
): Totals => ({
  required: "ready",
  optional: "ready",
  search_limited: false,
  expansion: { complete: true, problem: null },
  dishes,
  rows: [],
  needs: [],
  suggestions: [],
  prepared_stock: [],
  warnings: [],
  ...over,
});

/** Lasagna at 2×. One batch of cheese goes into the béchamel and onto the top. */
export function lasagna(): PlannedDish {
  const cheese = { id: "cheese", label: "Cheese", recipe_id: "cheese" };
  const sauce = recipeOf(
    "Béchamel",
    { milk: "170 g milk" },
    ["Warm milk", "Whisk sauce"],
    [{ ...cheese, into: "Whisk sauce" }],
  );
  const whole = recipeOf(
    "Lasagna",
    { basil: "5 g basil" },
    ["Pick basil", "Layer", "Bake"],
    [
      { id: "ragu", label: "Ragù", recipe_id: "ragu", into: "Layer" },
      { id: "sauce", label: "Béchamel", recipe_id: "sauce", into: "Layer" },
      { id: "sheets", label: "Sheets", recipe_id: "pasta", into: "Layer" },
      { ...cheese, id: "topping", label: "Topping", into: "Bake" },
    ],
  );
  const made = (needed: string) => ({ needed, made: needed });
  return dishOf("a", whole, "2", {
    uses: [
      linkOf(["ragu"], "b-ragu", made("600"), { label: "Ragù" }),
      linkOf(["sauce"], "b-sauce", made("400"), { label: "Béchamel" }),
      linkOf(["sauce", "cheese"], "b-cheese", made("60"), { label: "Cheese" }),
      linkOf(["sheets"], "b-pasta", made("200"), { label: "Sheets" }),
      linkOf(["topping"], "b-cheese", made("40"), { label: "Topping" }),
    ],
    batches: [
      batchOf(
        "b-ragu",
        recipeOf("Ragù", { mince: "300 g mince" }, ["Brown mince", "Simmer"]),
        [["ragu"]],
        "600",
        "2",
      ),
      batchOf("b-sauce", sauce, [["sauce"]], "400", "2"),
      batchOf(
        "b-cheese",
        recipeOf("Grated cheese", { parmesan: "50 g parmesan" }, ["Grate"]),
        [["sauce", "cheese"], ["topping"]],
        "100",
        "2",
      ),
      batchOf(
        "b-pasta",
        recipeOf("Fresh pasta", { flour: "100 g flour" }, ["Knead", "Roll"]),
        [["sheets"]],
        "200",
        "2",
      ),
    ],
  });
}

export const shareOf = (
  dish_id: string,
  line: string,
  needed: string | null,
  over: Partial<Contribution> = {},
): Contribution => ({
  dish_id,
  revision_id: "v",
  paths: [],
  batch_id: null,
  requirement_id: "r-" + line,
  original: line,
  optional: false,
  unit: "g",
  needed: needed === null ? null : [needed, needed],
  shortfall: "0",
  shortfall_min: "0",
  status: "sufficient",
  ...over,
});

export const needOf = (
  food: string,
  contributions: Contribution[],
  over: Partial<Need> = {},
): Need => ({
  food_id: "food:" + food,
  food,
  unit: "g",
  state: "",
  basis: "",
  needed: ["1", "1"],
  allocated: null,
  shortfall: "0",
  shortfall_min: "0",
  status: "sufficient",
  estimated: false,
  accounting: null,
  contributions,
  ...over,
});

export const rowOf = (
  dish_id: string,
  line: string,
  status: string,
  over: Partial<StockRow> = {},
): StockRow => ({
  dish_id,
  batch_id: null,
  requirement_id: "r-" + line,
  ingredient_id: line,
  food: line,
  food_id: "food:" + line,
  choice_id: "c-" + line,
  options: [{ choice_id: "c-" + line, food_id: "food:" + line }],
  included: true,
  optional: false,
  status,
  approximate: false,
  stock_detail: [],
  ...over,
});

/** The whole reply, for a screen that asks for it. */
export const previewOf = (plan: Totals | null): MealPreview => ({
  multiplier: "1",
  ready: !!plan,
  dishes: [],
  plan,
  preview_digest: plan && "digest",
});
