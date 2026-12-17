import { useState } from "react";
import { RecipePrintSheet, printResolvedRecipe } from "./RecipePrintSheet";
import { Link } from "react-router-dom";
import { useQueries } from "@tanstack/react-query";
import { recipesApi } from "../api/recipes";
import { formatQuantity } from "../lib/format";
import type {
  PreparedLine,
  IngredientSelections,
  RecipeActionRead,
  RecipeRead,
  ResolvedRecipe,
} from "../types";
import { actionRowSpan, buildStages, mealStepReference } from "./EngineeringTable";
import tableStyles from "./EngineeringTable.module.css";
import styles from "./MealEngineeringTable.module.css";

export interface MealReferenceDish {
  key: string;
  title: string;
  portions: number;
  recipe: RecipeRead;
  resolved: ResolvedRecipe;
  href: string;
  number?: number;
}

export interface MealReferenceInput extends Omit<
  MealReferenceDish,
  "resolved"
> {
  multiplier: number;
  selections: IngredientSelections;
}

type PendingDish = Omit<MealReferenceDish, "resolved"> & {
  resolved: null;
  error?: string;
  retry?: () => void;
};
type DisplayDish = (MealReferenceDish | PendingDish) & { number: number };

function amountLabel(quantity: number | null, unit: string | null) {
  return quantity === null
    ? "To taste"
    : [formatQuantity(quantity, unit), unit].filter(Boolean).join(" ");
}

function DishRows({ dish, width }: { dish: DisplayDish; width: number }) {
  const [selected, setSelected] = useState<number | null>(null);
  const title = `D${dish.number} · ${dish.title} · ${formatQuantity(dish.portions, null)} portions`;
  const heading = (
    <tr>
      <th scope="rowgroup" className={styles.dishHeading} colSpan={width}>
        {title}
      </th>
    </tr>
  );
  if (!dish.resolved)
    return (
      <tbody>
        {heading}
        <tr>
          <td colSpan={width}>
            {dish.error ? (
              <p role="alert">
                {dish.error}{" "}
                <button type="button" onClick={dish.retry}>
                  Retry
                </button>
              </p>
            ) : (
              <p role="status" className={styles.loading}>
                Loading {dish.title}…
              </p>
            )}
            <Link to={dish.href}>Open traditional recipe</Link>
          </td>
        </tr>
      </tbody>
    );
  const recipe = { ...dish.recipe, ...dish.resolved };
  if (!dish.recipe.structure_complete)
    return (
      <tbody>
        {heading}
        <tr>
          <td colSpan={width}>
            <p>This dish needs structured links for the engineering table.</p>
            <ul>
              {recipe.ingredients.map((ingredient) => (
                <li key={ingredient.id}>
                  {ingredient.item} ·{" "}
                  {amountLabel(ingredient.quantity, ingredient.unit)}
                </li>
              ))}
            </ul>
            <ol>
              {recipe.steps.map((step, index) => (
                <li key={index}>{step}</li>
              ))}
            </ol>
            <Link to={dish.href}>Traditional instructions or repair</Link>
          </td>
        </tr>
      </tbody>
    );

  const actions = buildStages(
    recipe,
    new Set(recipe.ingredients.map((row) => row.id)),
  ).flatMap((stage, stageIndex) =>
    stage.map((action) => ({ ...action, stage: stageIndex + 1 })),
  );
  const rows = [...recipe.ingredients]
    .sort((a, b) => a.position - b.position)
    .map((ingredient) => ({
      id: ingredient.id,
      ingredient: ingredient as typeof ingredient | null,
    }));
  if (actions.some((action) => action.rows.has(-1)) || !rows.length)
    rows.push({ id: -1, ingredient: null });
  const reference = (id: number) => {
    const index = recipe.step_ids.indexOf(id);
    return index < 0 ? "" : mealStepReference(dish.number, index);
  };
  const actionName = (id: number) => {
    const index = recipe.step_ids.indexOf(id);
    return (
      recipe.step_actions[index]?.label ||
      (index >= 0 ? `Step ${index + 1}` : "")
    );
  };
  const resultSources = (action: RecipeActionRead | null) =>
    [
      ...new Set([
        ...(action?.input_step_ids ?? []),
        ...(action?.allocations ?? [])
          .filter((a) => a.source === "result")
          .map((a) => a.source_id),
        ...(action?.mentions ?? [])
          .filter((a) => a.source === "result")
          .map((a) => a.source_id),
      ]),
    ].filter((id) => recipe.step_ids.includes(id));
  const goToAction = (id: number) => {
    setSelected(id);
    const target = document.getElementById(`meal-d${dish.number}-step-${id}`);
    target?.scrollIntoView?.({ block: "nearest", inline: "center" });
    target?.focus({ preventScroll: true });
  };
  const allocations = (action: RecipeActionRead) =>
    action.allocations.map((allocation, index) => {
      const source =
        allocation.source === "ingredient"
          ? recipe.ingredients.find((row) => row.id === allocation.source_id)
              ?.item
          : recipe.step_actions[recipe.step_ids.indexOf(allocation.source_id)]
              ?.output_name || actionName(allocation.source_id);
      if (!source) return null;
      const quantity =
        allocation.mode === "amount"
          ? amountLabel(allocation.amount, allocation.unit)
          : allocation.mode === "proportion"
            ? `${(allocation.amount ?? 0) * 100}%`
            : allocation.mode === "remainder"
              ? "Remainder"
              : "To taste";
      return (
        <small key={index}>
          {source} · {quantity}
        </small>
      );
    });
  return (
    <tbody>
      {heading}
      {rows.map((row, rowIndex) => (
        <tr key={row.id}>
          <th scope="row" className={tableStyles.ingredientHead}>
            {row.ingredient ? (
              <>
                {row.ingredient.item}
                <small>
                  {amountLabel(row.ingredient.quantity, row.ingredient.unit)}
                </small>
              </>
            ) : (
              "Method"
            )}
          </th>
          {actions.map((action) => {
            if (!action.rows.has(row.id))
              return (
                <td key={action.id} className={tableStyles.waiting}>
                  <span className="sr-only">No action</span>
                </td>
              );
            const placement = actionRowSpan(rows, rowIndex, action.rows);
            if (!placement) return null;
            const { span, continued } = placement;
            const sources = resultSources(action.action);
            const traced =
              selected === action.id ||
              (selected !== null && sources.includes(selected));
            const consumers = actions.filter((candidate) =>
              resultSources(candidate.action).includes(action.id),
            );
            return (
              <td
                key={action.id}
                rowSpan={span}
                className={tableStyles.action}
                data-category={action.category}
                data-traced={traced ? "true" : undefined}
              >
                {continued ? (
                  <>See {reference(action.id)}</>
                ) : (
                  <>
                    <small>
                      Stage {action.stage} · {action.category}
                    </small>
                    <strong>
                      {action.action?.label || `Step ${action.index + 1}`}
                    </strong>
                    <button
                      type="button"
                      id={`meal-d${dish.number}-step-${action.id}`}
                      className={tableStyles.traceButton}
                      aria-pressed={selected === action.id}
                      onClick={() =>
                        setSelected(selected === action.id ? null : action.id)
                      }
                    >
                      {reference(action.id)}
                    </button>
                    {sources.map((id) => (
                      <button
                        key={id}
                        type="button"
                        className={tableStyles.traceButton}
                        onClick={() => goToAction(id)}
                      >
                        Uses {reference(id)} · {actionName(id)}
                      </button>
                    ))}
                    {action.action && allocations(action.action)}
                    {action.action?.output_name && (
                      <small>
                        Produces {action.action.output_name}
                        {action.action.output_quantity !== null &&
                          ` · ${amountLabel(action.action.output_quantity, action.action.output_unit)}`}
                      </small>
                    )}
                    {(action.action?.batch_count ?? 1) > 1 && (
                      <small>{action.action?.batch_count} batches</small>
                    )}
                    {action.action?.active_minutes !== null &&
                      action.action?.active_minutes !== undefined && (
                        <small>Active {action.action.active_minutes} min</small>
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
                    {selected === action.id && (
                      <div className={styles.related}>
                        <span>Related uses</span>
                        {consumers.length ? (
                          consumers.map((consumer) => (
                            <button
                              key={consumer.id}
                              type="button"
                              className={tableStyles.traceButton}
                              onClick={() => goToAction(consumer.id)}
                            >
                              {reference(consumer.id)} ·{" "}
                              {actionName(consumer.id)}
                            </button>
                          ))
                        ) : (
                          <span>No later uses</span>
                        )}
                        <button type="button" onClick={() => setSelected(null)}>
                          Clear reference
                        </button>
                      </div>
                    )}
                    <details>
                      <summary>Full instruction</summary>
                      <p>{action.instruction}</p>
                    </details>
                  </>
                )}
              </td>
            );
          })}
          {actions.length + 1 < width && (
            <td
              colSpan={width - actions.length - 1}
              className={tableStyles.waiting}
            />
          )}
        </tr>
      ))}
    </tbody>
  );
}

function UnifiedTable({
  dishes,
  title = "Meal engineering table",
}: {
  dishes: DisplayDish[];
  title?: string;
}) {
  const width = Math.max(
    1,
    ...dishes.map((dish) =>
      dish.recipe.structure_complete
        ? (dish.resolved?.steps.length ?? 0) + 1
        : 1,
    ),
  );
  return (
    <div
      className={tableStyles.scroll}
      tabIndex={0}
      role="region"
      aria-label={`Scrollable ${title}`}
    >
      <table>
        <caption className="sr-only">{title}</caption>
        <thead>
          <tr>
            <th scope="col" className={tableStyles.ingredientHead}>
              Ingredient / amount
            </th>
            {Array.from({ length: width - 1 }, (_, index) => (
              <th key={index} scope="col">
                Action {index + 1}
              </th>
            ))}
          </tr>
        </thead>
        {dishes.map((dish) => (
          <DishRows key={dish.key} dish={dish} width={width} />
        ))}
      </table>
    </div>
  );
}

export function MealEngineeringTable({
  name,
  dishes,
  servingTime = "",
  printAvailable = true,
}: {
  name: string;
  dishes: Array<MealReferenceDish | PendingDish>;
  servingTime?: string;
  printAvailable?: boolean;
}) {
  const [grouped, setGrouped] = useState(false);
  const [printFormat, setPrintFormat] = useState<"traditional" | "engineering">("engineering");
  const canPrint = printAvailable && dishes.length > 0 && dishes.every((dish) => dish.resolved !== null);
  const numbered = dishes.map((dish, index) => ({
    ...dish,
    number: dish.number ?? index + 1,
  }));
  return (
    <section className={styles.section} aria-label="Meal reference">
      <h3>Meal engineering reference</h3>
      <p>
        Common serving point: {name || "Meal"} ·{" "}
        {servingTime || "Serve together"}
      </p>
      {canPrint && (
        <RecipePrintSheet title={name || "Meal"} sheets={numbered.flatMap((dish) =>
          dish.resolved ? [{
            recipe: printResolvedRecipe(dish.recipe, dish.resolved),
            multiplier: 1,
            servings: dish.portions,
            dishNumber: dish.number,
            format: printFormat,
          }] : []
        )} />
      )}
      <div className={styles.controls}>
        <label>Print format{" "}
          <select value={printFormat} onChange={(event) =>
            setPrintFormat(event.target.value as "traditional" | "engineering")}>
            <option value="engineering">Engineering</option>
            <option value="traditional">Traditional</option>
          </select>
        </label>
        <button type="button" disabled={!canPrint}
          onClick={() => window.print()}>Print or save meal PDF</button>
        <button
          type="button"
          aria-pressed={!grouped}
          onClick={() => setGrouped(false)}
        >
          Full table
        </button>
        <button
          type="button"
          aria-pressed={grouped}
          onClick={() => setGrouped(true)}
        >
          Group dishes
        </button>
      </div>
      {grouped ? (
        numbered.map((dish) => (
          <details key={dish.key} className={styles.group}>
            <summary>
              {dish.title} · {formatQuantity(dish.portions, null)} portions
            </summary>
            <UnifiedTable
              dishes={[dish]}
              title={`${dish.title} engineering table`}
            />
          </details>
        ))
      ) : (
        <UnifiedTable dishes={numbered} />
      )}
    </section>
  );
}

export function MealEngineeringReference({
  name,
  dishes,
  servingTime,
  printAvailable = true,
  components = [],
}: {
  name: string;
  dishes: MealReferenceInput[];
  servingTime: string;
  printAvailable?: boolean;
  components?: PreparedLine[];
}) {
  const queries = useQueries({
    queries: dishes.map((dish) => ({
      queryKey: [
        "meal-reference",
        dish.key,
        dish.recipe.id,
        dish.recipe.updated_at,
        dish.multiplier,
        dish.selections,
      ],
      queryFn: () =>
        recipesApi.resolve(dish.recipe.id, dish.selections, dish.multiplier),
    })),
  });
  const resolved = dishes.map(
    (dish, index): MealReferenceDish | PendingDish => {
      const query = queries[index];
      return query.data
        ? { ...dish, resolved: query.data }
        : {
            ...dish,
            resolved: null,
            error: query.error?.message,
            retry: () => void query.refetch(),
          };
    },
  );
  return (
    <>
    {!!components.length && <section aria-label="Component sourcing for this run">
      <h4>Component sourcing</h4>
      <ul>{components.map((line) => <li key={line.key}>
        {line.title} · Use {line.used} {line.unit} · Make {line.make} · Buy {line.purchase}
        {!!line.make && !!line.steps?.length && <ol>{line.steps.map((step, index) =>
          <li key={index}>{step}</li>)}</ol>}
      </li>)}</ul>
    </section>}
    <MealEngineeringTable
      name={name}
      dishes={resolved}
      servingTime={servingTime}
      printAvailable={printAvailable}
    />
    </>
  );
}
