import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { recipesApi } from "../api/recipes";
import { formatAmount } from "../lib/format";
import type {
  AvailabilityLine,
  IngredientSelections,
  RecipeComponentPlan,
  RecipeRead,
} from "../types";
import {
  componentOrder,
  useOrderedComponentBatches,
} from "./ComponentPrintSheets";
import { type TraceSelection } from "./EngineeringTable";
import { InventoryOverlay } from "./InventoryOverlay";
import { UnifiedTable, type MealReferenceDish } from "./MealEngineeringTable";
import {
  RecipeLayout,
  useNarrowLayout,
  type RecipeLayoutChoice,
} from "./RecipeLayout";
import { printResolvedRecipe } from "./RecipePrintSheet";
import styles from "./MealEngineeringTable.module.css";

export { componentOrder };

export function ComponentEngineeringView({
  recipe,
  plan,
  multiplier,
  selections,
  referenceMode = false,
  monochrome = false,
  inventoryLines,
  layout = "auto",
  onLayoutChange,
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
  const [traces, setTraces] = useState<Record<string, TraceSelection | null>>(
    {},
  );
  const narrow = useNarrowLayout();
  const vertical = layout === "vertical" || (layout === "auto" && narrow);
  const root = useQuery({
    queryKey: ["recipe-resolved", recipe.id, selections, multiplier],
    queryFn: () => recipesApi.resolve(recipe.id, selections, multiplier),
  });
  const batches = useOrderedComponentBatches(plan, multiplier);
  const { order } = batches;
  const loading = root.isPending || batches.isPending;
  const failed = root.isError || batches.isError;
  const select = (key: string, id: number | null) => {
    setSelection((previous) => ({ ...previous, [key]: id }));
    setTraces((previous) => ({
      ...previous,
      [key]:
        id === null
          ? null
          : id < 0
            ? { kind: "ingredient", id: -id }
            : { kind: "action", id },
    }));
  };
  const trace = (key: string, value: TraceSelection | null) => {
    setTraces((previous) => ({ ...previous, [key]: value }));
    setSelection((previous) => ({
      ...previous,
      [key]:
        value === null
          ? null
          : value.kind === "ingredient"
            ? -value.id
            : value.id,
    }));
  };
  if (loading) return <p role="status">Loading component diagrams…</p>;
  if (failed)
    return (
      <p role="alert">
        Could not load component diagrams.{" "}
        <button
          type="button"
          onClick={() => {
            void root.refetch();
            batches.retry();
          }}
        >
          Retry
        </button>
      </p>
    );
  if (!root.data) return null;
  const dishes: Array<MealReferenceDish & { number: number }> =
    batches.items.map(({ index, batch, factor, source, result }) => ({
      key: "component-" + index,
      number: index + 1,
      labelKind: "component" as const,
      title:
        batch.path +
        (batch.path === batch.title ? "" : " · " + batch.title) +
        " · " +
        formatAmount(batch.required_amount * multiplier, batch.yield_unit) +
        " required",
      portions: factor,
      recipe: printResolvedRecipe(source, result),
      resolved: result,
      href: "/recipes/" + batch.recipe_id + "?multiplier=" + factor,
    }));
  dishes.push({
    key: "assembly",
    number: 0,
    labelKind: "assembly",
    title: recipe.title,
    portions: multiplier,
    recipe: printResolvedRecipe(recipe, root.data),
    resolved: root.data,
    href: "/recipes/" + recipe.id,
    inventoryLines,
  });
  const renderSection = (dish: (typeof dishes)[number]) => (
    <RecipeLayout
      recipe={dish.recipe}
      multiplier={1}
      quantityLabel={(row, factor) =>
        formatAmount(
          row.quantity === null ? null : row.quantity * factor,
          row.unit,
        )
      }
      selection={traces[dish.key] ?? null}
      onSelectionChange={(value) => trace(dish.key, value)}
      referenceScope={dish.labelKind === "assembly" ? "A" : "C" + dish.number}
      inventoryLines={dish.key === "assembly" ? inventoryLines : undefined}
      layout={layout}
      hideControls
      referenceMode={referenceMode}
      monochrome={monochrome}
    />
  );
  return (
    <section aria-label="Component engineering view" className={styles.section}>
      {!referenceMode && (
        <>
          <div
            role="group"
            aria-label="Component layout"
            className={styles.controls}
          >
            <button
              type="button"
              aria-pressed={!grouped}
              onClick={() => setGrouped(false)}
            >
              Unified diagram
            </button>
            <button
              type="button"
              aria-pressed={grouped}
              onClick={() => setGrouped(true)}
            >
              Group components
            </button>
          </div>
          <div
            role="group"
            aria-label="Engineering layout"
            className={styles.controls}
          >
            {(["auto", "table", "vertical"] as const).map((choice) => (
              <button
                key={choice}
                type="button"
                aria-pressed={layout === choice}
                onClick={() => onLayoutChange?.(choice)}
              >
                {choice === "auto"
                  ? "Auto"
                  : choice === "table"
                    ? "Table"
                    : "Vertical"}
              </button>
            ))}
          </div>
        </>
      )}
      <ul aria-label="Component handoffs">
        {order.map((index) => {
          const batch = plan.batches[index];
          const parent = batch.parent_batch_index;
          return (
            <li key={index}>
              C{index + 1} · {batch.path} ·{" "}
              {formatAmount(
                batch.required_amount * multiplier,
                batch.yield_unit,
              )}
              {" → "}
              {parent === null
                ? "Final assembly"
                : "C" + (parent + 1) + " · " + plan.batches[parent].path}
              {" · "}
              <Link
                to={
                  "/recipes/" +
                  batch.recipe_id +
                  "?multiplier=" +
                  batch.multiplier * multiplier
                }
              >
                Open linked method
              </Link>
            </li>
          );
        })}
      </ul>
      {inventoryLines?.some((line) => line.ingredient_id < 0) && (
        <section aria-label="Linked ingredient availability">
          <h3>Linked ingredient availability</h3>
          <ul>
            {inventoryLines
              .filter((line) => line.ingredient_id < 0)
              .map((line) => (
                <li key={line.ingredient_id}>
                  {line.item}
                  <InventoryOverlay
                    ingredientId={line.ingredient_id}
                    lines={inventoryLines}
                  />
                </li>
              ))}
          </ul>
        </section>
      )}
      {grouped && !referenceMode ? (
        dishes.map((dish) =>
          dish.labelKind === "assembly" ? (
            <section key={dish.key} aria-label="Final assembly">
              <h3>Final assembly · {dish.title}</h3>
              {renderSection(dish)}
            </section>
          ) : (
            <details key={dish.key}>
              <summary>
                C{dish.number} · {dish.title}
              </summary>
              {renderSection(dish)}
            </details>
          ),
        )
      ) : vertical ? (
        dishes.map((dish) => (
          <section
            key={dish.key}
            aria-label={
              dish.labelKind === "assembly" ? "Final assembly" : dish.title
            }
          >
            <h3>
              {dish.labelKind === "assembly"
                ? "Final assembly · "
                : "C" + dish.number + " · "}
              {dish.title}
            </h3>
            {renderSection(dish)}
          </section>
        ))
      ) : (
        <UnifiedTable
          dishes={dishes}
          title="Unified component engineering diagram"
          monochrome={monochrome}
          referenceMode={referenceMode}
          selection={selection}
          select={select}
        />
      )}
    </section>
  );
}
