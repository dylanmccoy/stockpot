import { useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { recipesApi } from "../api/recipes";
import { formatQuantity } from "../lib/format";
import type { IngredientSelections, RecipeRead, ResolvedRecipe } from "../types";
import { buildStages } from "./EngineeringTable";
import tableStyles from "./EngineeringTable.module.css";
import styles from "./MealEngineeringTable.module.css";

export interface MealReferenceDish {
  key: string;
  title: string;
  portions: number;
  recipe: RecipeRead;
  resolved: ResolvedRecipe;
  href: string;
}

export interface MealReferenceInput extends Omit<MealReferenceDish, "resolved"> {
  multiplier: number;
  selections: IngredientSelections;
}

type DisplayDish = MealReferenceDish & { number: number };

function DishRows({ dish, width }: { dish: DisplayDish; width: number }) {
  const recipe = { ...dish.recipe, ...dish.resolved };
  const title = `D${dish.number} · ${dish.title} · ${formatQuantity(dish.portions, null)} portions`;
  const actions = buildStages(recipe, new Set(recipe.ingredients.map((row) => row.id)))
    .flatMap((stage, stageIndex) => stage.map((action) => ({ ...action, stage: stageIndex + 1 })));
  const rows = [...recipe.ingredients].sort((a, b) => a.position - b.position)
    .map((ingredient) => ({ id: ingredient.id, ingredient: ingredient as typeof ingredient | null }));
  if (actions.some((action) => action.rows.has(-1)) || !rows.length)
    rows.push({ id: -1, ingredient: null });
  const reference = (id: number) => {
    const index = recipe.step_ids.indexOf(id);
    return index < 0 ? "" : `[D${dish.number}-${index + 1}]`;
  };
  return (
    <tbody>
      <tr><th className={styles.dishHeading} colSpan={width}>{title}</th></tr>
      {!dish.recipe.structure_complete ? (
        <tr><td colSpan={width}>
          <p>This dish needs structured links for the engineering table.</p>
          <ol>{recipe.steps.map((step, index) => <li key={index}>{step}</li>)}</ol>
          <a href={dish.href}>Traditional instructions or repair</a>
        </td></tr>
      ) : rows.map((row, rowIndex) => (
        <tr key={row.id}>
          <th scope="row" className={tableStyles.ingredientHead}>
            {row.ingredient ? <>
              {row.ingredient.item}
              <small>{row.ingredient.quantity === null ? "To taste" :
                [formatQuantity(row.ingredient.quantity, row.ingredient.unit), row.ingredient.unit].filter(Boolean).join(" ")}</small>
            </> : "Method"}
          </th>
          {actions.map((action) => {
            if (!action.rows.has(row.id)) return <td key={action.id} className={tableStyles.waiting}><span className="sr-only">No action</span></td>;
            if (rowIndex > 0 && action.rows.has(rows[rowIndex - 1].id)) return null;
            let span = 1;
            while (rowIndex + span < rows.length && action.rows.has(rows[rowIndex + span].id)) span++;
            const continued = rows.slice(0, rowIndex).some((previous) => action.rows.has(previous.id));
            return <td key={action.id} rowSpan={span} className={tableStyles.action} data-category={action.category}>
              {continued ? <>See {reference(action.id)}</> : <>
                <small>Stage {action.stage} {reference(action.id)}</small>
                <strong>{action.action?.label || `Step ${action.index + 1}`}</strong>
                {action.action?.input_step_ids.map((id) => <small key={id}>Uses {reference(id)}</small>)}
                {action.action?.output_name && <small>Produces {action.action.output_name}</small>}
                {action.action?.active_minutes !== null && action.action?.active_minutes !== undefined && <small>Active {action.action.active_minutes} min</small>}
                {action.action?.passive_minutes !== null && action.action?.passive_minutes !== undefined && <small>Passive {action.action.passive_minutes} min</small>}
                {action.action?.temperature && <small>Temperature {action.action.temperature}</small>}
                {!!action.action?.equipment.length && <small>Equipment {action.action.equipment.join(", ")}</small>}
                <details><summary>Full instruction</summary><p>{action.instruction}</p></details>
              </>}
            </td>;
          })}
          {actions.length + 1 < width && <td colSpan={width - actions.length - 1} className={tableStyles.waiting} />}
        </tr>
      ))}
    </tbody>
  );
}

function UnifiedTable({ dishes }: { dishes: DisplayDish[] }) {
  const width = Math.max(1, ...dishes.map((dish) => dish.recipe.structure_complete ? dish.resolved.steps.length + 1 : 1));
  return <div className={tableStyles.scroll} tabIndex={0} role="region" aria-label="Scrollable meal engineering table">
    <table>
      <caption className="sr-only">Meal engineering table</caption>
      <thead><tr>
        <th scope="col" className={tableStyles.ingredientHead}>Ingredient / amount</th>
        {Array.from({ length: width - 1 }, (_, index) => <th key={index} scope="col">Action {index + 1}</th>)}
      </tr></thead>
      {dishes.map((dish) => <DishRows key={dish.key} dish={dish} width={width} />)}
    </table>
  </div>;
}

export function MealEngineeringTable({ name, dishes, servingTime = "" }: { name: string; dishes: MealReferenceDish[]; servingTime?: string }) {
  const [grouped, setGrouped] = useState(false);
  const numbered = dishes.map((dish, index) => ({ ...dish, number: index + 1 }));
  return <section className={styles.section} aria-label="Meal reference">
    <h3>Meal engineering reference</h3>
    <p>Common serving point: {name || "Meal"} · {servingTime || "Serve together"}</p>
    <div className={styles.controls}>
      <button type="button" aria-pressed={!grouped} onClick={() => setGrouped(false)}>Full table</button>
      <button type="button" aria-pressed={grouped} onClick={() => setGrouped(true)}>Group dishes</button>
    </div>
    {grouped ? numbered.map((dish) => <details key={dish.key} className={styles.group}>
      <summary>{dish.title} · {formatQuantity(dish.portions, null)} portions</summary>
      <UnifiedTable dishes={[dish]} />
    </details>) : <UnifiedTable dishes={numbered} />}
  </section>;
}

export function MealEngineeringReference({ name, dishes, servingTime }: { name: string; dishes: MealReferenceInput[]; servingTime: string }) {
  const queries = useQueries({ queries: dishes.map((dish) => ({
    queryKey: ["meal-reference", dish.recipe.id, dish.recipe.updated_at, dish.multiplier, dish.selections],
    queryFn: () => recipesApi.resolve(dish.recipe.id, dish.selections, dish.multiplier),
  })) });
  if (queries.some((query) => query.isPending)) return <p role="status">Loading meal reference…</p>;
  const resolved = dishes.flatMap((dish, index) => queries[index].data ? [{ ...dish, resolved: queries[index].data! }] : []);
  return <>
    {queries.map((query, index) => query.isError && <p role="alert" key={dishes[index].key}>
      Could not load {dishes[index].title}. <button type="button" onClick={() => void query.refetch()}>Retry</button>
      {" "}<a href={dishes[index].href}>Open traditional recipe</a>
    </p>)}
    {!!resolved.length && <MealEngineeringTable name={name} dishes={resolved} servingTime={servingTime} />}
  </>;
}
