import { useState } from "react";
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
    if (
      /\b(rest\w*|cool\w*|chill\w*|proof\w*|rise|stand\w*|wait\w*|hold|soak\w*)\b/i.test(
        text,
      )
    )
      return "Resting";
    if (
      /\b(heat\w*|cook\w*|bake\w*|boil\w*|fry|frying|sear\w*|roast\w*|simmer\w*|toast\w*|preheat\w*|steam\w*)\b/i.test(
        text,
      )
    )
      return "Heating";
    if (
      /\b(mix\w*|fold\w*|combin\w*|whisk\w*|stir\w*|blend\w*|beat\w*|knead\w*)\b/i.test(
        text,
      )
    )
      return "Combining";
    if (/\b(serv\w*|plat\w*|garnish\w*|finish\w*|drizzl\w*)\b/i.test(text))
      return "Finishing";
    if (
      /\b(chop\w*|slic\w*|cut\w*|peel\w*|measur\w*|prepar\w*|dic\w*|grat\w*)\b/i.test(
        text,
      )
    )
      return "Preparation";
    return null;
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
  seen = new Set<number>(),
): Set<number> {
  if (seen.has(index)) return new Set();
  const next = new Set(seen).add(index);
  const action = recipe.step_actions[index];
  const rows = new Set(action?.ingredient_ids ?? []);
  for (const id of action?.input_step_ids ?? []) {
    const source = recipe.step_ids.indexOf(id);
    if (source >= 0)
      for (const row of sourceRows(recipe, source, next)) rows.add(row);
  }
  return rows;
}

// Group independent actions into stages. Each action has its own column within
// the stage so parallel uses of the same result remain visible.
function buildStages(
  recipe: RecipeRead,
  ingredientIds: Set<number>,
): StageAction[][] {
  const stages: StageAction[][] = [];
  const levels = new Map<number, number>();
  const lastUse = new Map<number, number>();
  let barrier = 0;
  for (let index = 0; index < recipe.steps.length; index++) {
    const action = recipe.step_actions[index] ?? null;
    const rows = new Set(
      [...sourceRows(recipe, index)].filter((id) => ingredientIds.has(id)),
    );
    if (!rows.size) rows.add(-1);
    let level = barrier;
    // Only direct ingredient uses constrain each other. Shared ancestry alone
    // does not create a dependency between two consumers of a result.
    for (const id of action?.ingredient_ids ?? [])
      level = Math.max(level, (lastUse.get(id) ?? -1) + 1);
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
    for (const row of action?.ingredient_ids ?? []) lastUse.set(row, level);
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
    ingredient: RecipeIngredientRead,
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
                        <small>Produces {action.action.output_name}</small>
                      )}
                      {action.action?.input_step_ids.map((id) => {
                        const source = recipe.step_ids.indexOf(id);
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
