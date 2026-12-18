import { useQueries, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { recipesApi } from "../api/recipes";
import { formatAmount } from "../lib/format";
import type { AvailabilityLine, IngredientSelections, RecipeComponentPlan, RecipeRead } from "../types";
import { type TraceSelection } from "./EngineeringTable";
import { InventoryOverlay } from "./InventoryOverlay";
import { UnifiedTable, type MealReferenceDish } from "./MealEngineeringTable";
import { RecipeLayout, useNarrowLayout, type RecipeLayoutChoice } from "./RecipeLayout";
import { printResolvedRecipe } from "./RecipePrintSheet";
import styles from "./MealEngineeringTable.module.css";

export function componentOrder(plan: RecipeComponentPlan): number[] {
  const children = new Map<number | null, number[]>();
  plan.batches.forEach((batch, index) => {
    const parent = batch.parent_batch_index ?? null;
    children.set(parent, [...(children.get(parent) ?? []), index]);
  });
  const ordered: number[] = [];
  const visit = (parent: number | null) => {
    for (const index of children.get(parent) ?? []) {
      visit(index);
      ordered.push(index);
    }
  };
  visit(null);
  return ordered;
}

export function ComponentEngineeringView({
  recipe, plan, multiplier, selections, referenceMode = false, monochrome = false,
  inventoryLines, layout = "auto", onLayoutChange,
}: {
  recipe: RecipeRead;
  plan: RecipeComponentPlan;
  multiplier: number;
  selections: IngredientSelections;
  referenceMode?: boolean;
  monochrome?: boolean;
  inventoryLines?: AvailabilityLine[];
  layout?: RecipeLayoutChoice;
  onLayoutChange?: (layout: RecipeLayoutChoice) => void;
}) {
  const [grouped, setGrouped] = useState(plan.batches.length > 1);
  const [selection, setSelection] = useState<Record<string, number | null>>({});
  const [traces, setTraces] = useState<Record<string, TraceSelection | null>>({});
  const narrow = useNarrowLayout();
  const vertical = layout === "vertical" || (layout === "auto" && narrow);
  const root = useQuery({
    queryKey: ["recipe-resolved", recipe.id, selections, multiplier],
    queryFn: () => recipesApi.resolve(recipe.id, selections, multiplier),
  });
  const ids = [...new Set(plan.batches.map((batch) => batch.recipe_id))];
  const sources = useQueries({
    queries: ids.map((id) => ({
      queryKey: ["recipe", id],
      queryFn: () => recipesApi.get(id),
    })),
  });
  const scales = [...new Map(plan.batches.map((batch) => {
    const factor = batch.multiplier * multiplier;
    return [batch.recipe_id + ":" + factor, { id: batch.recipe_id, factor }] as const;
  })).values()];
  const resolved = useQueries({
    queries: scales.map(({ id, factor }) => ({
      queryKey: ["recipe-resolved", id, {}, factor],
      queryFn: () => recipesApi.resolve(id, {}, factor),
    })),
  });
  const order = componentOrder(plan);
  const loading = root.isPending || [...sources, ...resolved].some((query) => query.isPending);
  const failed = root.isError || [...sources, ...resolved].some((query) => query.isError);
  const select = (key: string, id: number | null) => {
    setSelection((previous) => ({ ...previous, [key]: id }));
    setTraces((previous) => ({ ...previous, [key]: id === null ? null :
      id < 0 ? { kind: "ingredient", id: -id } : { kind: "action", id } }));
  };
  const trace = (key: string, value: TraceSelection | null) => {
    setTraces((previous) => ({ ...previous, [key]: value }));
    setSelection((previous) => ({ ...previous, [key]: value === null ? null :
      value.kind === "ingredient" ? -value.id : value.id }));
  };
  if (loading) return <p role="status">Loading component diagrams…</p>;
  if (failed) return <p role="alert">Could not load component diagrams.{" "}
    <button type="button" onClick={() => {
      void root.refetch();
      [...sources, ...resolved].forEach((q) => { void q.refetch(); });
    }}>Retry</button>
  </p>;
  if (!root.data) return null;
  const dishes: Array<MealReferenceDish & { number: number }> = order.flatMap((index) => {
    const batch = plan.batches[index];
    const source = sources[ids.indexOf(batch.recipe_id)].data;
    const scaleIndex = scales.findIndex((s) => s.id === batch.recipe_id && s.factor === batch.multiplier * multiplier);
    const result = resolved[scaleIndex]?.data;
    if (!source || !result) return [];
    return [{
      key: "component-" + index,
      number: index + 1,
      labelKind: "component" as const,
      title: batch.path + (batch.path === batch.title ? "" : " · " + batch.title) + " · " +
        formatAmount(batch.required_amount * multiplier, batch.yield_unit) + " required",
      portions: batch.multiplier * multiplier,
      recipe: printResolvedRecipe(source, result),
      resolved: result,
      href: "/recipes/" + batch.recipe_id + "?multiplier=" + batch.multiplier * multiplier,
    }];
  });
  dishes.push({
    key: "assembly", number: 0, labelKind: "assembly", title: recipe.title,
    portions: multiplier, recipe: printResolvedRecipe(recipe, root.data),
    resolved: root.data, href: "/recipes/" + recipe.id, inventoryLines,
  });
  const renderSection = (dish: typeof dishes[number]) => (
    <RecipeLayout recipe={dish.recipe} multiplier={1}
      quantityLabel={(row, factor) => formatAmount(row.quantity === null ? null : row.quantity * factor, row.unit)}
      selection={traces[dish.key] ?? null} onSelectionChange={(value) => trace(dish.key, value)}
      referenceScope={dish.labelKind === "assembly" ? "A" : "C" + dish.number}
      inventoryLines={dish.key === "assembly" ? inventoryLines : undefined}
      layout={layout} hideControls referenceMode={referenceMode} monochrome={monochrome} />
  );
  return (
    <section aria-label="Component engineering view" className={styles.section}>
      {!referenceMode && <>
        <div role="group" aria-label="Component layout" className={styles.controls}>
          <button type="button" aria-pressed={!grouped} onClick={() => setGrouped(false)}>Unified diagram</button>
          <button type="button" aria-pressed={grouped} onClick={() => setGrouped(true)}>Group components</button>
        </div>
        <div role="group" aria-label="Engineering layout" className={styles.controls}>
          {(["auto", "table", "vertical"] as const).map((choice) => (
            <button key={choice} type="button" aria-pressed={layout === choice}
              onClick={() => onLayoutChange?.(choice)}>
              {choice === "auto" ? "Auto" : choice === "table" ? "Table" : "Vertical"}
            </button>
          ))}
        </div>
      </>}
      <ul aria-label="Component handoffs">
        {order.map((index) => {
          const batch = plan.batches[index];
          const parent = batch.parent_batch_index;
          return <li key={index}>
            C{index + 1} · {batch.path} · {formatAmount(batch.required_amount * multiplier, batch.yield_unit)}
            {" → "}{parent === null ? "Final assembly" : "C" + (parent + 1) + " · " + plan.batches[parent].path}
            {" · "}<Link to={"/recipes/" + batch.recipe_id + "?multiplier=" + batch.multiplier * multiplier}>Open linked method</Link>
          </li>;
        })}
      </ul>
      {inventoryLines?.some((line) => line.ingredient_id < 0) && (
        <section aria-label="Linked ingredient availability">
          <h3>Linked ingredient availability</h3>
          <ul>{inventoryLines.filter((line) => line.ingredient_id < 0).map((line) => (
            <li key={line.ingredient_id}>{line.item}<InventoryOverlay ingredientId={line.ingredient_id} lines={inventoryLines} /></li>
          ))}</ul>
        </section>
      )}
      {grouped && !referenceMode ? dishes.map((dish) => dish.labelKind === "assembly" ? (
        <section key={dish.key} aria-label="Final assembly">
          <h3>Final assembly · {dish.title}</h3>
          {renderSection(dish)}
        </section>
      ) : (
        <details key={dish.key}>
          <summary>C{dish.number} · {dish.title}</summary>
          {renderSection(dish)}
        </details>
      )) : vertical ? dishes.map((dish) => (
        <section key={dish.key} aria-label={dish.labelKind === "assembly" ? "Final assembly" : dish.title}>
          <h3>{dish.labelKind === "assembly" ? "Final assembly · " : "C" + dish.number + " · "}{dish.title}</h3>
          {renderSection(dish)}
        </section>
      )) : (
        <UnifiedTable dishes={dishes} title="Unified component engineering diagram" monochrome={monochrome}
          referenceMode={referenceMode} selection={selection} select={select} />
      )}
    </section>
  );
}
