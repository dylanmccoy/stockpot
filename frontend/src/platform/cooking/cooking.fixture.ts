/** The curry of `6-cooking` for 4 people, and a cook of it, for tests. */
import type { Document, EngineeringAction, Recipe } from "../api";
import type { Cook, CookPart, CookTimer, ReadCook } from "./cooks";

const LINES: Record<string, string> = {
  chicken: "1 lb chicken thighs",
  onions: "1 yellow onion, diced",
  oil: "2 tbsp olive oil, divided",
  garlic: "3 cloves garlic, minced",
  tomatoes: "1 can crushed tomatoes",
};
export const STEPS = [
  "Season the chicken.",
  "Heat the oil.",
  "Brown the chicken for 5 minutes, then set aside.",
  "Cook the onion until soft, about 8 minutes.",
  "Stir in 3 cloves garlic for 1 minute.",
  "Add 1 can tomatoes and simmer for 25-30 minutes.",
  "Return the chicken.",
  "Serve.",
];
const action = (
  id: string,
  step: number,
  label: string,
  minutes: string,
  takes: string[] = [],
  prerequisites: string[] = [],
): EngineeringAction => ({
  ...{ id, label, prerequisites, active_minutes: minutes },
  step_id: "step" + step,
  inputs: takes.map((from) =>
    from in LINES
      ? { source: "ingredient" as const, source_id: from }
      : { source: "output" as const, source_id: from + "-out" },
  ),
  outputs: [{ id: id + "-out", label: label + ", done" }],
});

export const curryDocument = (): Document => ({
  ...{ version: 1, title: "Curry", servings: 4, total_minutes: 40 },
  ingredients: Object.entries(LINES).map(([id, text]) => ({ id, text })),
  steps: STEPS.map((text, i) => ({ id: "step" + (i + 1), text })),
  engineering: {
    ...{ complete: true, totals: [] },
    actions: [
      action("season", 1, "Season", "3", ["chicken"]),
      action("heat", 2, "Heat oil", "2", ["oil"]),
      action("brown", 3, "Brown", "5", ["season", "heat"]),
      action("onion", 4, "Cook onion", "8", ["onions"], ["brown"]),
      action("mince", 5, "Mince the garlic", "2", ["garlic"]),
      action("measure", 5, "Measure the spices", "1"),
      action("bloom", 5, "Stir in", "1", ["onion", "mince", "measure"]),
      action("simmer", 6, "Simmer sauce", "25", ["bloom", "tomatoes"]),
      action("together", 7, "Together", "6", ["brown", "simmer"]),
      action("garnish", 8, "Garnish", "2", ["together"]),
    ],
  },
});
const plainCurry = (): Document => ({ ...curryDocument(), engineering: null });

/** Each written time of a step, as the server finds it. */
const timesIn = (text: string) =>
  [...text.matchAll(/(\d+)(?:-(\d+))? minutes?/g)].map((match) => ({
    ...{ start: match.index, end: match.index + match[0].length },
    min_seconds: Number(match[1]) * 60,
    max_seconds: Number(match[2] ?? match[1]) * 60,
  }));
export const detailsOf = (document: Document) =>
  document.steps.map(({ id, text }) => ({
    ...{ step_id: id!, times: timesIn(text) },
    ...{ written_amounts: [], ingredients: [] },
  }));

/** The page of the curry. With `plain` it has no diagram. */
export const curryRecipe = ({
  plain = false,
  ...over
}: Partial<Recipe> & { plain?: boolean } = {}): Recipe =>
  ({
    ...{ id: "r1", revision_id: "rev1", number: 1, archived: false },
    document: plain ? plainCurry() : curryDocument(),
    step_details: detailsOf(curryDocument()),
    ...over,
  }) as Recipe;

/** One dish at this step, counted from 1. After the last one every step is done. */
export function partAt(
  { steps }: Pick<Document, "steps">,
  step: number,
  over: Partial<CookPart> = {},
): CookPart {
  const now = steps[step - 1];
  return {
    ...{ scope_id: "curry", dish_id: "curry", batch_id: null },
    ...{ recipe_id: "r1", revision_id: "rev1", title: "Curry", scale: "1" },
    recorded: false,
    done_step_ids: steps.slice(0, step - 1).map(({ id }) => id!),
    current_step: now
      ? {
          ...{ step_id: now.id!, step_number: step, text: now.text },
          ...{ step_count: steps.length, times: timesIn(now.text) },
          ...{ written_amounts: [], ingredients: [] },
        }
      : null,
    ...over,
  };
}
export const timerOf = (over: Partial<CookTimer> = {}): CookTimer => ({
  ...{ id: "t1", label: "Cook onion", duration_seconds: 480 },
  ...{ state: "running", status: "running", remaining_seconds: null },
  deadline_at: "2026-12-25T12:08:00+00:00",
  ...{ step: { scope_id: "curry", step_id: "step4" }, action: null },
  ...over,
});

/** A cook of the curry at step 4, as the list has it. */
export const listedCook = (over: Partial<Cook> = {}): Cook => ({
  ...{ id: "c1", version: 1, started_at: "2026-12-25T11:50:00+00:00" },
  ...{ started_by: "sam", meal_name: null, dish_titles: ["Curry"] },
  ...{ timers: [], forgotten: false, remaining_minutes: 35 },
  parts: [partAt(curryDocument(), 4)],
  ...over,
});

/** The same cook with what was pinned at its start. */
export function readCook(
  cook: Cook,
  documents: Record<string, Document> = {},
): ReadCook {
  const { meal_name, dish_titles: _, ...listed } = cook;
  const plan = (part: CookPart) => ({
    ...{ title: part.title, scale: part.scale, yield_scale: part.scale },
    ...{ recipe_id: part.recipe_id, revision_id: part.revision_id },
    document: documents[part.scope_id] ?? curryDocument(),
    ...{ requirements: [], selections: {}, component_choices: [], steps: [] },
    ...{ engineering_inputs: [], changed_results: [], adjustments: [] },
    ...{ unresolved: [], uses: [], expansion: {} },
  });
  const batches = (dish: CookPart) =>
    cook.parts
      .filter((each) => each.batch_id && each.dish_id === dish.dish_id)
      .map((each) => ({
        ...{ ...plan(each), batch_id: each.batch_id, paths: [["use"]] },
        ...{ use_ids: [], total: null, unit: "g", inputs: [], problem: null },
      }));
  return {
    ...listed,
    ...{ state: "active", checks: [], checks_version: 1, paused_at: null },
    ...{ guidance: "self_paced", task_progress: [], cook_records: [] },
    ...{ schedule_version: null, schedule: null, cook_record_id: null },
    ...{ read_at: "", answers: null, asked: [], undone: null },
    snapshot: {
      ...{ schema_version: 1, preview_digest: "d", multiplier: "1" },
      meal: meal_name ? { id: "m", version: 1, name: meal_name } : null,
      scopes: cook.parts,
      dishes: cook.parts
        .filter((each) => !each.batch_id)
        .map((each) => ({
          ...{ ...plan(each), dish_id: each.dish_id, batches: batches(each) },
        })),
      ...{ rows: [], warnings: [], expansion: { problem: null } },
    },
  } as unknown as ReadCook;
}
