import { useState } from "react";
import { formatQuantity } from "../lib/format";
import type {
  RecipeRead,
  RecipeIngredientRead,
  RecipeActionRead,
} from "../types";
import styles from "./EngineeringTable.module.css";

type Category =
  "Preparation" | "Combining" | "Heating" | "Resting" | "Finishing" | "Action";

// Labels are free text in the action contract. Use the instruction as a fallback.
function category(label: string, instruction: string): Category {
  const classify = (text: string): Category | null => {
    const patterns: Array<[Category, RegExp]> = [
      [
        "Resting",
        /\b(rest\w*|cool\w*|chill\w*|proof\w*|rise|stand\w*|wait\w*|hold|soak\w*)\b/i,
      ],
      [
        "Heating",
        /\b(heat\w*|cook\w*|bake\w*|boil\w*|fry|frying|sear\w*|roast\w*|simmer\w*|toast\w*|preheat\w*|steam\w*)\b/i,
      ],
      [
        "Combining",
        /\b(mix\w*|fold\w*|combin\w*|whisk\w*|stir\w*|blend\w*|beat\w*|knead\w*|add)\b/i,
      ],
      ["Finishing", /\b(serv\w*|plat\w*|garnish\w*|finish\w*|drizzl\w*)\b/i],
      [
        "Preparation",
        /\b(chop\w*|slic\w*|cut\w*|peel\w*|measur\w*|prepar\w*|dic\w*|grat\w*)\b/i,
      ],
    ];
    let first: Category | null = null;
    let position = Infinity;
    for (const [name, pattern] of patterns) {
      const match = pattern.exec(text);
      if (match && match.index < position) {
        first = name;
        position = match.index;
      }
    }
    return first;
  };
  return classify(label) ?? classify(instruction) ?? "Action";
}

interface StageAction {
  id: number;
  index: number;
  instruction: string;
  action: RecipeActionRead | null;
  rows: Set<number>;
  category: Category;
}

function sourceRows(
  recipe: RecipeRead,
  index: number,
  cache: Map<number, Set<number>>,
  seen = new Set<number>(),
): Set<number> {
  const cached = cache.get(index);
  if (cached) return cached;
  if (seen.has(index)) return new Set();
  const next = new Set(seen).add(index);
  const action = recipe.step_actions[index];
  const rows = new Set(action?.ingredient_ids ?? []);
  for (const id of action?.input_step_ids ?? []) {
    const source = recipe.step_ids.indexOf(id);
    if (source >= 0)
      for (const row of sourceRows(recipe, source, cache, next)) rows.add(row);
  }
  cache.set(index, rows);
  return rows;
}

// Group independent actions into stages. Each action has its own column within
// the stage so parallel uses of the same result remain visible.
function buildStages(
  recipe: RecipeRead,
  ingredientIds: Set<number>,
): StageAction[][] {
  const stages: StageAction[][] = [];
  const sourceCache = new Map<number, Set<number>>();
  const levels = new Map<number, number>();
  const lastUse = new Map<number, number>();
  const lastImplicitUse = new Map<number, number>();
  let barrier = 0;
  for (let index = 0; index < recipe.steps.length; index++) {
    const action = recipe.step_actions[index] ?? null;
    const rows = new Set(
      [...sourceRows(recipe, index, sourceCache)].filter((id) =>
        ingredientIds.has(id),
      ),
    );
    if (!rows.size) rows.add(-1);
    let level = barrier;
    // Explicit portions are independent unless an earlier use consumed the
    // full ingredient. Shared ancestry alone creates no dependency.
    const portions = new Set(
      (action?.allocations ?? [])
        .filter((allocation) => allocation.source === "ingredient")
        .map((allocation) => allocation.source_id),
    );
    for (const id of action?.ingredient_ids ?? []) {
      const prior = portions.has(id) ? lastImplicitUse : lastUse;
      level = Math.max(level, (prior.get(id) ?? -1) + 1);
    }
    for (const id of [
      ...(action?.input_step_ids ?? []),
      ...(action?.prerequisite_step_ids ?? []),
    ]) {
      level = Math.max(level, (levels.get(id) ?? -1) + 1);
    }
    if (!action) {
      level = Math.max(level, stages.length);
      barrier = level + 1;
    }
    const id = recipe.step_ids[index] ?? index;
    const instruction = recipe.steps[index];
    (stages[level] ??= []).push({
      id,
      index,
      instruction,
      action,
      rows,
      category: category(action?.label ?? "", instruction),
    });
    levels.set(id, level);
    for (const row of action?.ingredient_ids ?? []) {
      lastUse.set(row, Math.max(lastUse.get(row) ?? -1, level));
      if (!portions.has(row))
        lastImplicitUse.set(
          row,
          Math.max(lastImplicitUse.get(row) ?? -1, level),
        );
    }
  }
  return stages;
}

function reference(index: number): string {
  return `[${index + 1}]`;
}

export function EngineeringTable({
  recipe,
  multiplier,
  quantityLabel,
}: {
  recipe: RecipeRead;
  multiplier: number;
  quantityLabel: (
    ingredient: Pick<RecipeIngredientRead, "quantity" | "unit">,
    multiplier: number,
  ) => string;
}) {
  const [monochrome, setMonochrome] = useState(false);
  const original = [...recipe.ingredients].sort(
    (a, b) => a.position - b.position,
  );
  const stages = buildStages(recipe, new Set(original.map((i) => i.id)));
  const actions = stages.flat();
  // Place ingredients used together near each other, retaining their saved
  // order for ties. Remaining noncontiguous inputs use a matching reference.
  const firstUse = (id: number) => {
    const i = actions.findIndex((a) => a.rows.has(id));
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  const ingredients = [...original].sort(
    (a, b) => firstUse(a.id) - firstUse(b.id) || a.position - b.position,
  );
  // Reduce breaks in merged cells by moving adjacent ingredient rows when
  // doing so improves their grouping. Saved order remains the tie breaker.
  const boundary = (a: boolean, b: boolean) => Number(a !== b);
  for (let pass = 0; pass < ingredients.length; pass++) {
    let moved = false;
    for (let i = 0; i + 1 < ingredients.length; i++) {
      const a = ingredients[i].id;
      const b = ingredients[i + 1].id;
      const before = ingredients[i - 1]?.id;
      const after = ingredients[i + 2]?.id;
      let difference = 0;
      for (const action of actions) {
        const left = before !== undefined && action.rows.has(before);
        const right = after !== undefined && action.rows.has(after);
        const hasA = action.rows.has(a);
        const hasB = action.rows.has(b);
        difference +=
          boundary(left, hasB) +
          boundary(hasA, right) -
          boundary(left, hasA) -
          boundary(hasB, right);
      }
      if (difference < 0) {
        [ingredients[i], ingredients[i + 1]] = [
          ingredients[i + 1],
          ingredients[i],
        ];
        moved = true;
      }
    }
    if (!moved) break;
  }
  const sourceName = (source: "ingredient" | "result", id: number) =>
    source === "ingredient"
      ? (recipe.ingredients.find((row) => row.id === id)?.item ?? "Ingredient")
      : (recipe.step_actions[recipe.step_ids.indexOf(id)]?.output_name ??
        "Result");
  const allocationLabels = (action: RecipeActionRead) =>
    (action.allocations ?? []).map((allocation) => {
      const ingredient = recipe.ingredients.find(
        (row) => row.id === allocation.source_id,
      );
      const sourceIndex = recipe.step_ids.indexOf(allocation.source_id);
      const result = recipe.step_actions[sourceIndex];
      const source =
        allocation.source === "ingredient"
          ? ingredient
          : {
              quantity: result?.output_quantity ?? null,
              unit: result?.output_unit ?? null,
            };
      const name =
        allocation.source === "ingredient"
          ? (ingredient?.item ?? "Ingredient")
          : (result?.output_name ?? "Result");
      let portion = "To taste";
      if (allocation.mode === "remainder") portion = "Remainder";
      if (allocation.mode === "amount") {
        portion =
          quantityLabel(
            {
              quantity: allocation.amount,
              unit: allocation.unit || source?.unit || null,
            },
            multiplier,
          ) || "Amount unspecified";
      }
      if (allocation.mode === "proportion") {
        const total = source?.quantity;
        portion =
          typeof total === "number" && typeof allocation.amount === "number"
            ? quantityLabel(
                {
                  quantity: total * allocation.amount,
                  unit: source?.unit ?? null,
                },
                multiplier,
              )
            : `${formatQuantity((allocation.amount ?? 0) * 100, null)}%`;
      }
      return {
        key: `${allocation.source}:${allocation.source_id}`,
        name,
        portion,
      };
    });
  const needsMethod = actions.some((action) => action.rows.has(-1));
  const rows = [
    ...ingredients.map((ingredient) => ({ id: ingredient.id, ingredient })),
    ...(needsMethod ? [{ id: -1, ingredient: null }] : []),
  ];
  return (
    <section aria-labelledby="engineering-heading" className={styles.section}>
      <div className={styles.controls}>
        <h2 id="engineering-heading">Engineering table</h2>
        <label>
          <input
            type="checkbox"
            checked={monochrome}
            onChange={(e) => setMonochrome(e.target.checked)}
          />{" "}
          Monochrome
        </label>
      </div>
      <div
        className={styles.scroll}
        tabIndex={0}
        role="region"
        aria-label="Scrollable engineering table"
      >
        <table className={monochrome ? styles.monochrome : undefined}>
          <caption className="sr-only">
            Engineering table - ingredients and ordered cooking stages
          </caption>
          <colgroup>
            <col />
          </colgroup>
          {stages.map((stage, index) => (
            <colgroup key={index} span={stage.length} />
          ))}
          <thead>
            <tr>
              <th scope="col" className={styles.ingredientHead}>
                Ingredient / amount
              </th>
              {stages.map((stage, index) => (
                <th scope="colgroup" colSpan={stage.length} key={index}>
                  Stage {index + 1}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIndex) => (
              <tr key={row.id}>
                <th scope="row" className={styles.ingredientHead}>
                  {row.ingredient ? (
                    <>
                      <span>{row.ingredient.item}</span>
                      <small>
                        {quantityLabel(row.ingredient, multiplier) ||
                          "To taste"}
                      </small>
                      {row.ingredient.note && (
                        <small>{row.ingredient.note}</small>
                      )}
                    </>
                  ) : (
                    "Method"
                  )}
                </th>
                {actions.map((action, actionIndex) => {
                  if (!action.rows.has(row.id)) {
                    const future = actions
                      .slice(actionIndex + 1)
                      .some((a) => a.rows.has(row.id));
                    return (
                      <td key={action.id} className={styles.waiting}>
                        {future ? (
                          <span className="sr-only">Waiting</span>
                        ) : (
                          <span className="sr-only">No action</span>
                        )}
                      </td>
                    );
                  }
                  if (rowIndex > 0 && action.rows.has(rows[rowIndex - 1].id))
                    return null;
                  let span = 1;
                  while (
                    rowIndex + span < rows.length &&
                    action.rows.has(rows[rowIndex + span].id)
                  )
                    span++;
                  const continued = rows
                    .slice(0, rowIndex)
                    .some((r) => action.rows.has(r.id));
                  if (continued)
                    return (
                      <td
                        key={action.id}
                        rowSpan={span}
                        className={styles.action}
                      >
                        See {reference(action.index)}
                      </td>
                    );
                  return (
                    <td
                      key={action.id}
                      rowSpan={span}
                      className={styles.action}
                      data-category={action.category}
                    >
                      <strong>
                        {action.action?.label || `Step ${action.index + 1}`}{" "}
                        {rows.filter((r) => action.rows.has(r.id)).length > span
                          ? reference(action.index)
                          : ""}
                      </strong>
                      <small>{action.category}</small>
                      {action.action?.output_name && (
                        <small>
                          Produces {action.action.output_name}
                          {action.action.output_quantity !== null &&
                            action.action.output_quantity !== undefined &&
                            " - " +
                              quantityLabel(
                                {
                                  quantity: action.action.output_quantity,
                                  unit: action.action.output_unit ?? null,
                                },
                                multiplier,
                              )}
                        </small>
                      )}
                      {action.action &&
                        allocationLabels(action.action).map((allocation) => (
                          <small key={allocation.key}>
                            {allocation.name}: {allocation.portion}
                          </small>
                        ))}
                      {(recipe.allocation_balances ?? [])
                        .filter((balance) => balance.step_id === action.id)
                        .map((balance) => (
                          <small key={`${balance.source}:${balance.source_id}`}>
                            {sourceName(balance.source, balance.source_id)}:{" "}
                            {quantityLabel(
                              {
                                quantity: balance.remaining,
                                unit: balance.unit,
                              },
                              multiplier,
                            ) || "0 units"}{" "}
                            remaining
                          </small>
                        ))}
                      {action.action?.input_step_ids.map((id) => {
                        const source = recipe.step_ids.indexOf(id);
                        if (source < 0) return null;
                        return (
                          <small key={id}>
                            Uses{" "}
                            {recipe.step_actions[source]?.output_name ||
                              `step ${source + 1}`}
                          </small>
                        );
                      })}
                      {action.action?.active_minutes !== null &&
                        action.action?.active_minutes !== undefined && (
                          <small>
                            Active {action.action.active_minutes} min
                          </small>
                        )}
                      {action.action?.passive_minutes !== null &&
                        action.action?.passive_minutes !== undefined && (
                          <small>
                            Passive {action.action.passive_minutes} min
                          </small>
                        )}
                      {action.action?.temperature && (
                        <small>Temperature {action.action.temperature}</small>
                      )}
                      {!!action.action?.equipment.length && (
                        <small>
                          Equipment {action.action.equipment.join(", ")}
                        </small>
                      )}
                      <details>
                        <summary>Full instruction</summary>
                        <p>{action.instruction}</p>
                      </details>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
