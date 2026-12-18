import { useId } from "react";
import { formatAmount, formatQuantity } from "../lib/format";
import type { RecipeRead } from "../types";
import {
  allocationLabels,
  foodSources,
  mealStepReference,
} from "./EngineeringTable";
import styles from "./MealPresentationViews.module.css";

export function MealDishPresentation({
  recipe,
  number,
  portions,
  format,
  kitchen = false,
  selected = null,
  onSelect,
}: {
  recipe: RecipeRead;
  number: number;
  portions: number;
  format: "traditional" | "vertical";
  kitchen?: boolean;
  selected?: number | null;
  onSelect?: (id: number | null) => void;
}) {
  const scope = useId();
  const anchor = (id: number) => scope + "-step-" + id;
  const reference = (id: number) => {
    const index = recipe.step_ids.indexOf(id);
    return index < 0 ? "" : mealStepReference(number, index);
  };
  const sourceName = (id: number) => {
    const index = recipe.step_ids.indexOf(id);
    return (
      recipe.step_actions[index]?.output_name ||
      recipe.step_actions[index]?.label ||
      "Step " + (index + 1)
    );
  };
  return (
    <article
      className={styles.dish}
      aria-label={"D" + number + " " + recipe.title}
    >
      <h3>
        D{number} · {recipe.title} · {formatQuantity(portions, null)} portions
      </h3>
      <h4>Ingredients</h4>
      <ul className={styles.ingredients}>
        {[...recipe.ingredients]
          .sort((a, b) => a.position - b.position)
          .map((row) => (
            <li key={row.id}>
              {[
                row.quantity === null
                  ? "To taste"
                  : formatAmount(row.quantity, row.unit),
                row.item,
                row.note,
              ]
                .filter(Boolean)
                .join(" · ")}
            </li>
          ))}
      </ul>
      <h4>{format === "vertical" ? "Vertical stages" : "Instructions"}</h4>
      <ol className={styles.steps}>
        {recipe.steps.map((instruction, index) => {
          const id = recipe.step_ids[index];
          const action = recipe.step_actions[index];
          const sources = foodSources(action, "result").filter((id) =>
            recipe.step_ids.includes(id),
          );
          const allocations = action
            ? allocationLabels(recipe, action, 1, (row, scale) =>
                formatAmount(
                  row.quantity === null ? null : row.quantity * scale,
                  row.unit,
                ),
              ).filter((a) =>
                a.key.startsWith("ingredient:")
                  ? recipe.ingredients.some(
                      (row) => a.key === "ingredient:" + row.id,
                    )
                  : sources.some((id) => a.key === "result:" + id),
              )
            : [];
          const consumers = recipe.step_ids.filter((_, i) =>
            foodSources(recipe.step_actions[i], "result").includes(id),
          );
          const selectedSources =
            selected === null
              ? []
              : foodSources(
                  recipe.step_actions[recipe.step_ids.indexOf(selected)],
                  "result",
                );
          const traced =
            selected !== null &&
            (selected === id ||
              sources.includes(selected) ||
              selectedSources.includes(id));
          return (
            <li
              key={id ?? index}
              id={anchor(id)}
              tabIndex={-1}
              className={styles.step}
              data-traced={traced ? "true" : undefined}
            >
              <h5>
                {reference(id)} · {action?.label || "Step " + (index + 1)}
              </h5>
              {traced && <p>In selected trace</p>}
              {onSelect && (
                <button
                  type="button"
                  aria-pressed={selected === id}
                  onClick={() => onSelect(selected === id ? null : id)}
                >
                  Trace {reference(id)}
                </button>
              )}
              {action && !!foodSources(action, "ingredient").length && (
                <ul aria-label="Inputs">
                  {foodSources(action, "ingredient")
                    .filter(
                      (id) =>
                        recipe.ingredients.some((row) => row.id === id) &&
                        !action.allocations.some(
                          (a) =>
                            a.source === "ingredient" && a.source_id === id,
                        ),
                    )
                    .map((id) => {
                      const row = recipe.ingredients.find(
                        (item) => item.id === id,
                      );
                      return (
                        <li key={id}>
                          {row?.item || "Ingredient"} ·{" "}
                          {row?.quantity === null
                            ? "To taste"
                            : formatAmount(
                                row?.quantity ?? null,
                                row?.unit ?? null,
                              )}
                        </li>
                      );
                    })}
                  {allocations
                    .filter(
                      (a) =>
                        a.key.startsWith("ingredient:") &&
                        recipe.ingredients.some(
                          (row) => a.key === "ingredient:" + row.id,
                        ),
                    )
                    .map((a) => (
                      <li key={a.key}>
                        {a.name} · {a.portion}
                      </li>
                    ))}
                </ul>
              )}
              {sources.map((source) => (
                <p key={source}>
                  Uses{" "}
                  <a
                    href={"#" + anchor(source)}
                    onClick={() => onSelect?.(source)}
                  >
                    {reference(source)} · {sourceName(source)}
                  </a>
                </p>
              ))}
              {selected === id && consumers.length > 0 && (
                <p>
                  Used by{" "}
                  {consumers.map((consumer) => (
                    <a
                      key={consumer}
                      href={"#" + anchor(consumer)}
                      onClick={() => onSelect?.(consumer)}
                    >
                      {reference(consumer)}{" "}
                    </a>
                  ))}
                </p>
              )}
              {action?.output_name && (
                <p>
                  Produces {action.output_name} {reference(id)}
                  {action.output_quantity !== null &&
                    " · " +
                      formatAmount(action.output_quantity, action.output_unit)}
                </p>
              )}
              {action &&
                [
                  action.active_minutes === null
                    ? null
                    : "Active " + action.active_minutes + " min",
                  action.passive_minutes === null
                    ? null
                    : "Passive " + action.passive_minutes + " min",
                  action.temperature
                    ? "Temperature " + action.temperature
                    : null,
                  action.equipment.length
                    ? "Equipment " + action.equipment.join(", ")
                    : null,
                  (action.batch_count ?? 1) > 1
                    ? action.batch_count + " batches"
                    : null,
                ]
                  .filter(Boolean)
                  .map((detail) => <p key={detail}>{detail}</p>)}
              {format === "vertical" && !kitchen ? (
                <details>
                  <summary>Full instruction</summary>
                  <p>{instruction}</p>
                </details>
              ) : (
                <p>{instruction}</p>
              )}
              {allocations
                .filter((a) => a.key.startsWith("result:"))
                .map((a) => (
                  <p key={a.key}>
                    {a.name} · {a.portion}
                  </p>
                ))}
            </li>
          );
        })}
      </ol>
      {recipe.notes.trim() && (
        <>
          <h4>Notes</h4>
          <p>{recipe.notes}</p>
        </>
      )}
    </article>
  );
}
