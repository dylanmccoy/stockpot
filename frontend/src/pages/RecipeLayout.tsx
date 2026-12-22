import { InventoryOverlay } from "./InventoryOverlay";
import type { AvailabilityLine } from "../types";
import { useEffect, useId, useRef, useState } from "react";
import type { RecipeIngredientRead, RecipeRead } from "../types";
import {
  EngineeringTable,
  allocationLabels,
  foodSources,
  resultReferences,
  traceGraph,
  type TraceSelection,
} from "./EngineeringTable";
import styles from "./RecipeLayout.module.css";

export type RecipeLayoutChoice = "auto" | "table" | "vertical";
type QuantityLabel = (
  ingredient: Pick<RecipeIngredientRead, "quantity" | "unit">,
  multiplier: number,
) => string;

const narrowQuery = "(max-width: 47.99rem)";

export function useNarrowLayout() {
  const [narrow, setNarrow] = useState(
    () =>
      typeof window.matchMedia === "function" &&
      window.matchMedia(narrowQuery).matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(narrowQuery);
    const update = () => setNarrow(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return narrow;
}

function VerticalStages({
  recipe,
  multiplier,
  quantityLabel,
  selection,
  onSelectionChange,
  referenceScope,
  inventoryLines,
  referenceMode = false,
}: {
  recipe: RecipeRead;
  inventoryLines?: AvailabilityLine[];
  multiplier: number;
  quantityLabel: QuantityLabel;
  selection: TraceSelection | null;
  onSelectionChange: (selection: TraceSelection | null) => void;
  referenceScope?: string;
  referenceMode?: boolean;
}) {
  const stepPrefix = useId();
  const stepAnchor = (id: number) =>
    referenceMode || referenceScope
      ? `${stepPrefix}-step-${id}`
      : `vertical-step-${id}`;
  const root = useRef<HTMLElement>(null);
  const panelHeading = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const reveal = useRef(false);
  useEffect(() => {
    if (reveal.current && selection) {
      panelHeading.current?.scrollIntoView?.({ block: "nearest" });
      panelHeading.current?.focus({ preventScroll: true });
      reveal.current = false;
    }
  }, [selection]);
  const references = resultReferences(recipe, referenceScope);
  const traced = traceGraph(recipe).downstream(selection);
  const ingredient = (id: number) =>
    recipe.ingredients.find((row) => row.id === id);
  const result = (id: number) =>
    recipe.step_actions[recipe.step_ids.indexOf(id)];
  const resultName = (id: number) =>
    [
      result(id)?.output_name || `Step ${recipe.step_ids.indexOf(id) + 1}`,
      references.get(id),
    ]
      .filter(Boolean)
      .join(" ");
  const select = (next: TraceSelection, control: HTMLElement) => {
    if (selection?.kind === next.kind && selection.id === next.id) {
      onSelectionChange(null);
      return;
    }
    trigger.current = control;
    reveal.current = true;
    onSelectionChange(next);
  };
  return (
    <section
      ref={root}
      className={styles.vertical}
      aria-label="Vertical stages"
    >
      <h2>Vertical stages</h2>
      <p>{recipe.title}</p>
      <h3>Ingredients</h3>
      <ul className={styles.ingredients}>
        {[...recipe.ingredients]
          .sort((a, b) => a.position - b.position)
          .map((row) => (
            <li key={row.id}>
              <button
                type="button"
                className={styles.link}
                data-trace-kind="ingredient"
                data-trace-id={row.id}
                aria-label={`Trace ${row.item}`}
                aria-pressed={
                  selection?.kind === "ingredient" && selection.id === row.id
                }
                onClick={(event) =>
                  select(
                    { kind: "ingredient", id: row.id },
                    event.currentTarget,
                  )
                }
              >
                {row.item}
              </button>{" "}
              {quantityLabel(row, multiplier) || "To taste"}
              {inventoryLines && (
                <div>
                  <InventoryOverlay
                    ingredientId={row.id}
                    lines={inventoryLines}
                  />
                </div>
              )}
              {row.note && <small>{row.note}</small>}
            </li>
          ))}
      </ul>
      {selection && (
        <div
          className={styles.selection}
          role="region"
          aria-label="Action details"
        >
          <h3 ref={panelHeading} tabIndex={-1}>
            {selection.kind === "ingredient"
              ? ingredient(selection.id)?.item
              : selection.kind === "action"
                ? result(selection.id)?.label ||
                  `Step ${recipe.step_ids.indexOf(selection.id) + 1}`
                : resultName(selection.id)}
          </h3>
          <p>Related actions</p>
          {selection.kind === "action" && (
            <p>{recipe.steps[recipe.step_ids.indexOf(selection.id)]}</p>
          )}
          <ul>
            {recipe.step_ids
              .filter((id) => traced.has(id))
              .map((id) => (
                <li key={id}>
                  <a href={`#${stepAnchor(id)}`}>
                    {result(id)?.label ||
                      `Step ${recipe.step_ids.indexOf(id) + 1}`}
                  </a>
                </li>
              ))}
          </ul>
          <button
            type="button"
            onClick={() => {
              const control = root.current?.querySelector<HTMLButtonElement>(
                `button[data-trace-kind="${selection.kind}"][data-trace-id="${selection.id}"]`,
              );
              onSelectionChange(null);
              (trigger.current?.isConnected
                ? trigger.current
                : control
              )?.focus();
            }}
          >
            Clear selection
          </button>
        </div>
      )}
      <ol className={styles.stages}>
        {recipe.steps.map((instruction, index) => {
          const id = recipe.step_ids[index] ?? index;
          const action = recipe.step_actions[index];
          const ingredients = foodSources(action, "ingredient");
          const results = foodSources(action, "result");
          const portions = action
            ? allocationLabels(recipe, action, multiplier, quantityLabel)
            : [];
          const portion = (source: "ingredient" | "result", sourceId: number) =>
            portions.find((item) => item.key === `${source}:${sourceId}`)
              ?.portion;
          return (
            <li
              key={id}
              id={stepAnchor(id)}
              tabIndex={-1}
              className={styles.stage}
              data-traced={traced.has(id) ? "true" : undefined}
            >
              <h3>
                <button
                  type="button"
                  className={styles.link}
                  data-trace-kind="action"
                  data-trace-id={id}
                  aria-pressed={
                    selection?.kind === "action" && selection.id === id
                  }
                  aria-label={`Details for ${action?.label || `Step ${index + 1}`}`}
                  onClick={(event) =>
                    select({ kind: "action", id }, event.currentTarget)
                  }
                >
                  {action?.label || `Step ${index + 1}`}
                </button>
              </h3>
              {traced.has(id) && <p>In selected trace</p>}
              {!!ingredients.length && (
                <div>
                  <strong>Ingredients</strong>
                  <ul>
                    {ingredients.map((sourceId) => {
                      const row = ingredient(sourceId);
                      return (
                        <li key={sourceId}>
                          {row?.item || "Ingredient"}{" "}
                          {portion("ingredient", sourceId) ??
                            (row &&
                              (quantityLabel(row, multiplier) || "To taste"))}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
              {!!results.length && (
                <div>
                  <strong>Previous results</strong>
                  <ul>
                    {results.map((sourceId) => (
                      <li key={sourceId}>
                        <button
                          type="button"
                          className={styles.link}
                          data-trace-kind="result"
                          data-trace-id={sourceId}
                          aria-pressed={
                            selection?.kind === "result" &&
                            selection.id === sourceId
                          }
                          onClick={(event) =>
                            select(
                              { kind: "result", id: sourceId },
                              event.currentTarget,
                            )
                          }
                        >
                          {resultName(sourceId)}
                        </button>
                        {portion("result", sourceId) &&
                          ` · ${portion("result", sourceId)}`}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {(action?.output_name || references.get(id)) && (
                <p>
                  Produces{" "}
                  <button
                    type="button"
                    className={styles.link}
                    data-trace-kind="result"
                    data-trace-id={id}
                    aria-pressed={
                      selection?.kind === "result" && selection.id === id
                    }
                    onClick={(event) =>
                      select({ kind: "result", id }, event.currentTarget)
                    }
                  >
                    {resultName(id)}
                  </button>
                  {typeof action?.output_quantity === "number" &&
                    ` · ${quantityLabel(
                      {
                        quantity: action.output_quantity,
                        unit: action.output_unit,
                      },
                      multiplier,
                    )}`}
                </p>
              )}
              {typeof action?.active_minutes === "number" && (
                <p>Active {action.active_minutes} min</p>
              )}
              {typeof action?.passive_minutes === "number" && (
                <p>Passive {action.passive_minutes} min</p>
              )}
              {action?.temperature && <p>Temperature {action.temperature}</p>}
              {!!action?.equipment.length && (
                <p>Equipment {action.equipment.join(", ")}</p>
              )}
              {(action?.batch_count ?? 1) > 1 && (
                <p>{action?.batch_count} batches</p>
              )}
              <details open={referenceMode || undefined}>
                <summary>Full instruction</summary>
                <p>{instruction}</p>
              </details>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export function RecipeLayout({
  recipe,
  multiplier,
  quantityLabel,
  selection: controlledSelection,
  onSelectionChange,
  layout: controlledLayout,
  onLayoutChange,
  referenceScope,
  inventoryLines,
  referenceMode = false,
  monochrome = false,
  hideControls = false,
}: {
  recipe: RecipeRead;
  inventoryLines?: AvailabilityLine[];
  multiplier: number;
  quantityLabel: QuantityLabel;
  selection?: TraceSelection | null;
  onSelectionChange?: (selection: TraceSelection | null) => void;
  layout?: RecipeLayoutChoice;
  onLayoutChange?: (layout: RecipeLayoutChoice) => void;
  referenceScope?: string;
  referenceMode?: boolean;
  monochrome?: boolean;
  hideControls?: boolean;
}) {
  const narrow = useNarrowLayout();
  const [localLayout, setLocalLayout] = useState<RecipeLayoutChoice>("auto");
  const layout = controlledLayout ?? localLayout;
  const setLayout = onLayoutChange ?? setLocalLayout;
  const [localSelection, setLocalSelection] = useState<TraceSelection | null>(
    null,
  );
  const selection =
    controlledSelection === undefined ? localSelection : controlledSelection;
  const setSelection = onSelectionChange ?? setLocalSelection;
  const vertical = layout === "vertical" || (layout === "auto" && narrow);
  return (
    <div className={styles.layout}>
      {!referenceMode && !hideControls && (
        <div
          className={styles.controls}
          role="group"
          aria-label="Engineering layout"
        >
          {(["auto", "table", "vertical"] as const).map((choice) => (
            <button
              key={choice}
              type="button"
              aria-pressed={layout === choice}
              onClick={() => setLayout(choice)}
            >
              {choice === "auto"
                ? "Auto"
                : choice === "table"
                  ? "Table"
                  : "Vertical"}
            </button>
          ))}
        </div>
      )}
      {vertical ? (
        <VerticalStages
          recipe={recipe}
          multiplier={multiplier}
          quantityLabel={quantityLabel}
          selection={selection}
          onSelectionChange={setSelection}
          referenceScope={referenceScope}
          inventoryLines={inventoryLines}
          referenceMode={referenceMode}
        />
      ) : (
        <EngineeringTable
          recipe={recipe}
          multiplier={multiplier}
          quantityLabel={quantityLabel}
          selection={selection}
          onSelectionChange={setSelection}
          referenceScope={referenceScope}
          inventoryLines={inventoryLines}
          referenceMode={referenceMode}
          monochrome={referenceMode ? monochrome : undefined}
        />
      )}
    </div>
  );
}
