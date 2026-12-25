/** Diagrams of each shape, written as what each step takes and waits for. */
import type { Document } from "./api";

type StepShape = {
  label?: string;
  /** The numbers of the steps whose result it takes. */
  takes?: number[];
  /** The numbers of the steps that only have to be done before. */
  after?: number[];
  /** Ingredient lines, as in “1 lb chicken”. */
  lines?: string[];
  group?: string;
  makes?: string;
  minutes?: string;
  waiting?: string;
  temperature?: string;
};

/**
 * A finished recipe with one action for each step. Its actions are `a1`, `a2` and so on. The
 * server takes it too, which gives every `temp:` ID its own.
 */
export function shaped(title: string, shapes: StepShape[]): Document {
  const lines = shapes.flatMap(({ lines = [], group }, i) =>
    lines.map((text, n) => ({
      id: `temp:l${i + 1}-${n}`,
      text,
      group: group && "temp:" + group,
    })),
  );
  const groups = [...new Set(shapes.flatMap(({ group }) => group ?? []))];
  return {
    version: 1,
    title,
    ingredient_groups: groups.map((title) => ({
      ...{ id: "temp:" + title, title },
    })),
    ingredients: lines.map(({ group, ...line }) => ({
      ...line,
      ...(group && { group }),
    })),
    steps: shapes.map(({ label }, i) => ({
      id: `temp:s${i + 1}`,
      text: `${label ?? "Step " + (i + 1)} as written.`,
    })),
    engineering: {
      complete: true,
      totals: [],
      actions: shapes.map((shape, i) => ({
        id: `a${i + 1}`,
        step_id: `temp:s${i + 1}`,
        label: shape.label ?? "Step " + (i + 1),
        prerequisites: (shape.after ?? []).map((n) => "a" + n),
        inputs: [
          ...(shape.lines ?? []).map((_, n) => ({
            source: "ingredient" as const,
            source_id: `temp:l${i + 1}-${n}`,
          })),
          ...(shape.takes ?? []).map((n) => ({
            source: "output" as const,
            source_id: "o" + n,
          })),
        ],
        outputs: [{ id: `o${i + 1}`, label: shape.makes ?? `Result ${i + 1}` }],
        ...(shape.minutes && { active_minutes: shape.minutes }),
        ...(shape.waiting && { passive_minutes: shape.waiting }),
        ...(shape.temperature && { temperature: shape.temperature }),
      })),
    },
  };
}

/** The curry of the approved design, with its oil already hot. */
export const curry = () => {
  const recipe = shaped("Weeknight chicken curry", [
    {
      label: "Season",
      lines: ["1 lb chicken", "1 1/2 tsp salt", "1 tsp garam masala"],
      group: "Chicken",
    },
    {},
    {
      label: "Brown",
      lines: ["1 tbsp oil, heated first"],
      group: "Chicken",
      takes: [1],
      makes: "Browned chicken",
      minutes: "5",
    },
    {
      label: "Cook until soft",
      lines: ["1 tbsp oil", "1 onion"],
      group: "Sauce",
      minutes: "8",
    },
    {
      label: "Stir",
      lines: ["3 cloves garlic", "1 tsp cumin", "1 tsp garam masala"],
      group: "Sauce",
      takes: [4],
      minutes: "1",
    },
    {
      label: "Simmer",
      lines: ["1 can tomatoes"],
      group: "Sauce",
      takes: [5],
      minutes: "10",
    },
    {
      label: "Combine and simmer",
      lines: ["1/2 cup cream"],
      takes: [3, 6],
      minutes: "5",
    },
    { label: "Garnish", lines: ["cilantro"], takes: [7] },
  ]);
  // Heating the oil is step 2 of the recipe, and no action of its own.
  recipe.engineering!.actions.splice(1, 1);
  recipe.steps[1].text = "Heat the oil.";
  return recipe;
};
