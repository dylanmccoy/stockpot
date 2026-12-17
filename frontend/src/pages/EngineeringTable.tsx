import { useState } from "react";
import type {
  RecipeRead,
  RecipeIngredientRead,
  RecipeActionRead,
} from "../types";
import styles from "./EngineeringTable.module.css";

type Category =
  "Preparation" | "Combining" | "Heating" | "Resting" | "Finishing" | "Action";

// Labels are free text in the current action contract.
function category(label: string): Category {
  const word = label.trim().toLowerCase();
  if (/^(rest|cool|chill|proof|rise|wait|hold|soak)/.test(word))
    return "Resting";
  if (
    /^(heat|cook|bake|boil|fry|sear|roast|simmer|toast|preheat|steam)/.test(
      word,
    )
  )
    return "Heating";
  if (/^(mix|fold|combine|whisk|stir|blend|beat|knead)/.test(word))
    return "Combining";
  if (/^(serve|plate|garnish|finish|drizzle)/.test(word)) return "Finishing";
  if (/^(chop|slice|cut|peel|measure|prepare|dice|grate)/.test(word))
    return "Preparation";
  return "Action";
}

interface StageAction {
  id: number;
  index: number;
  instruction: string;
  action: RecipeActionRead | null;
  rows: Set<number>;
  category: Category;
}

// Follow named results back to their original ingredient occurrences.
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

// Independent actions can share a stage. Actions touching the same ingredient
// or consuming a result must follow the preceding action.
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
    for (const id of rows) level = Math.max(level, (lastUse.get(id) ?? -1) + 1);
    for (const id of [
      ...(action?.input_step_ids ?? []),
      ...(action?.prerequisite_step_ids ?? []),
    ]) {
      level = Math.max(level, (levels.get(id) ?? -1) + 1);
    }
    // Plain instructions retain their position relative to all other steps.
    if (!action) {
      level = Math.max(level, stages.length);
      barrier = level + 1;
    }
    const id = recipe.step_ids[index] ?? index;
    const item = {
      id,
      index,
      instruction: recipe.steps[index],
      action,
      rows,
      category: category(action?.label ?? ""),
    };
    (stages[level] ??= []).push(item);
    levels.set(id, level);
    for (const row of rows) lastUse.set(row, level);
  }
  return stages;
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
  const ingredients = [...recipe.ingredients].sort(
    (a, b) => a.position - b.position,
  );
  const stages = buildStages(recipe, new Set(ingredients.map((i) => i.id)));
  const needsMethod = stages.some((stage) =>
    stage.some((action) => action.rows.has(-1)),
  );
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
              {stages.map((_, index) => (
                <th scope="col" key={index}>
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
                    </>
                  ) : (
                    "Method"
                  )}
                </th>
                {stages.map((stage, stageIndex) => {
                  const action = stage.find((a) => a.rows.has(row.id));
                  if (!action)
                    return (
                      <td key={stageIndex} className={styles.waiting}>
                        <span className="sr-only">Waiting</span>
                      </td>
                    );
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
                  return (
                    <td
                      key={stageIndex}
                      rowSpan={span}
                      className={styles.action}
                      data-category={action.category}
                    >
                      <strong>
                        {action.action?.label || `Step ${action.index + 1}`}
                        {continued ? " (continued)" : ""}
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
