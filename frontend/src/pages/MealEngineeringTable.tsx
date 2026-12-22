import { useId, useState } from "react";
import { InventoryOverlay } from "./InventoryOverlay";
import { useNarrowLayout } from "./RecipeLayout";
import {
  arrangeBranches,
  orderedRows,
  readDiagramLayout,
} from "./diagramLayout";
import { KitchenReference } from "./KitchenReference";
import { MealDishPresentation } from "./MealPresentationViews";
import {
  RecipePrintSheet,
  printResolvedRecipe,
  type PrintSheet,
} from "./RecipePrintSheet";
import { useMealComponentPrintSheets } from "./ComponentPrintSheets";
import { Link } from "react-router-dom";
import { useQueries } from "@tanstack/react-query";
import { recipesApi } from "../api/recipes";
import { formatQuantity } from "../lib/format";
import type {
  PreparedLine,
  AvailabilityLine,
  IngredientSelections,
  RecipeActionRead,
  RecipeRead,
  ResolvedRecipe,
} from "../types";
import {
  actionRowSpan,
  buildStages,
  mealStepReference,
  traceGraph,
} from "./EngineeringTable";
import { foodSources } from "./foodSources";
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
  labelKind?: "component" | "assembly";
  inventoryLines?: AvailabilityLine[];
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

type MealTraceProps = {
  selection: Record<string, number | null>;
  select: (key: string, id: number | null) => void;
};

type ColumnWidth = "compact" | "normal" | "wide";

type DishLayout = {
  recipe: RecipeRead;
  refinements: ReturnType<typeof readDiagramLayout>;
  actions: Array<
    ReturnType<typeof buildStages>[number][number] & { stage: number }
  >;
  rows: Array<{
    id: number;
    ingredient: RecipeRead["ingredients"][number] | null;
  }>;
};

function buildDishLayout(dish: DisplayDish): DishLayout | null {
  if (!dish.resolved || !dish.recipe.structure_complete) return null;
  const recipe = { ...dish.recipe, ...dish.resolved };
  const refinements = readDiagramLayout(
    "recipe.diagram-layout." + dish.recipe.id,
  );
  const stages = arrangeBranches(
    buildStages(recipe, new Set(recipe.ingredients.map((row) => row.id))),
    refinements,
  );
  const actions = stages.flatMap((stage, stageIndex) =>
    stage.map((action) => ({ ...action, stage: stageIndex + 1 })),
  );
  const rows = orderedRows(
    [...recipe.ingredients].sort((a, b) => a.position - b.position),
    refinements.rows,
  ).map((ingredient) => ({
    id: ingredient.id,
    ingredient: ingredient as RecipeRead["ingredients"][number] | null,
  }));
  if (actions.some((action) => action.rows.has(-1)) || !rows.length) {
    rows.push({ id: -1, ingredient: null });
  }
  return { recipe, refinements, actions, rows };
}

function DishRows({
  dish,
  layout,
  width,
  columnWidths,
  referenceMode = false,
  selection,
  select,
}: MealTraceProps & {
  dish: DisplayDish;
  layout: DishLayout | null;
  width: number;
  columnWidths: ColumnWidth[];
  referenceMode?: boolean;
}) {
  const scope = useId();
  const selected = selection[dish.key] ?? null;
  const setSelected = (id: number | null) => select(dish.key, id);
  const title =
    dish.labelKind === "assembly"
      ? "Final assembly · " + dish.title
      : dish.labelKind === "component"
        ? "C" + dish.number + " · " + dish.title
        : `D${dish.number} · ${dish.title} · ${formatQuantity(dish.portions, null)} portions`;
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
  if (!layout) {
    const recipe = { ...dish.recipe, ...dish.resolved };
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
  }

  const { recipe, actions, rows } = layout;
  const tracedActions =
    dish.labelKind && selected !== null
      ? traceGraph(recipe).downstream({
          kind: selected < 0 ? "ingredient" : "action",
          id: Math.abs(selected),
        })
      : new Set<number>();
  const reference = (id: number) => {
    const index = recipe.step_ids.indexOf(id);
    return index < 0
      ? ""
      : dish.labelKind
        ? "[" +
          (dish.labelKind === "assembly" ? "A" : "C" + dish.number) +
          "-" +
          (index + 1) +
          "]"
        : mealStepReference(dish.number, index);
  };
  const actionName = (id: number) => {
    const index = recipe.step_ids.indexOf(id);
    return (
      recipe.step_actions[index]?.label ||
      (index >= 0 ? `Step ${index + 1}` : "")
    );
  };
  const resultSources = (action: RecipeActionRead | null) =>
    foodSources(action, "result").filter((id) => recipe.step_ids.includes(id));
  const selectedSources =
    selected === null
      ? []
      : resultSources(
          recipe.step_actions[recipe.step_ids.indexOf(selected)] ?? null,
        );
  const goToAction = (id: number) => {
    setSelected(id);
    const target = document.getElementById(`${scope}-step-${id}`);
    target?.scrollIntoView?.({ block: "nearest", inline: "center" });
    target?.focus({ preventScroll: true });
  };
  const formatAllocation = (
    allocation: RecipeActionRead["allocations"][number],
  ) => {
    switch (allocation.mode) {
      case "amount":
        return amountLabel(allocation.amount, allocation.unit);
      case "proportion":
        return `${(allocation.amount ?? 0) * 100}%`;
      case "remainder":
        return "Remainder";
      default:
        return "To taste";
    }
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
      return (
        <small key={index}>
          {source} · {formatAllocation(allocation)}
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
                {dish.labelKind ? (
                  <button
                    type="button"
                    className={tableStyles.traceButton}
                    aria-label={"Trace " + row.ingredient.item}
                    aria-pressed={selected === -row.id}
                    onClick={() =>
                      setSelected(selected === -row.id ? null : -row.id)
                    }
                  >
                    {row.ingredient.item}
                  </button>
                ) : (
                  row.ingredient.item
                )}
                {dish.inventoryLines && (
                  <InventoryOverlay
                    ingredientId={row.id}
                    lines={dish.inventoryLines}
                  />
                )}
                <small>
                  {amountLabel(row.ingredient.quantity, row.ingredient.unit)}
                </small>
              </>
            ) : (
              "Method"
            )}
          </th>
          {actions.map((action, actionIndex) => {
            if (!action.rows.has(row.id))
              return (
                <td
                  key={action.id}
                  className={tableStyles.waiting}
                  data-width={columnWidths[actionIndex]}
                >
                  <span className="sr-only">No action</span>
                </td>
              );
            const placement = actionRowSpan(rows, rowIndex, action.rows);
            if (!placement) return null;
            const { span, continued } = placement;
            const sources = resultSources(action.action);
            const traced =
              tracedActions.has(action.id) ||
              selected === action.id ||
              (selected !== null &&
                (sources.includes(selected) ||
                  selectedSources.includes(action.id)));
            const consumers = actions.filter((candidate) =>
              resultSources(candidate.action).includes(action.id),
            );
            return (
              <td
                key={action.id}
                rowSpan={span}
                className={tableStyles.action}
                data-width={columnWidths[actionIndex]}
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
                      id={`${scope}-step-${action.id}`}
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
                    <details open={referenceMode || undefined}>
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

export function UnifiedTable({
  dishes,
  title = "Meal engineering table",
  monochrome = false,
  referenceMode = false,
  selection,
  select,
}: MealTraceProps & {
  dishes: DisplayDish[];
  title?: string;
  monochrome?: boolean;
  referenceMode?: boolean;
}) {
  const rank = { compact: 0, normal: 1, wide: 2 };
  const columnWidths: ColumnWidth[] = [];
  const entries = dishes.map((dish) => {
    const layout = buildDishLayout(dish);
    layout?.actions.forEach((action, index) => {
      const width = layout.refinements.widths[action.id] ?? "normal";
      if (!columnWidths[index] || rank[width] > rank[columnWidths[index]])
        columnWidths[index] = width;
    });
    return { dish, layout };
  });
  const width = columnWidths.length + 1;
  return (
    <div
      className={tableStyles.scroll}
      tabIndex={0}
      role="region"
      aria-label={`Scrollable ${title}`}
    >
      <table className={monochrome ? tableStyles.monochrome : undefined}>
        <caption className="sr-only">{title}</caption>
        <thead>
          <tr>
            <th scope="col" className={tableStyles.ingredientHead}>
              Ingredient / amount
            </th>
            {Array.from({ length: width - 1 }, (_, index) => (
              <th key={index} scope="col" data-width={columnWidths[index]}>
                Action {index + 1}
              </th>
            ))}
          </tr>
        </thead>
        {entries.map(({ dish, layout }) => (
          <DishRows
            key={dish.key}
            dish={dish}
            layout={layout}
            width={width}
            columnWidths={columnWidths}
            referenceMode={referenceMode}
            selection={selection}
            select={select}
          />
        ))}
      </table>
    </div>
  );
}

type MealLayout = "auto" | "table" | "vertical";
type MealFormat = "traditional" | "engineering";

export function MealEngineeringTable({
  name,
  dishes,
  servingTime = "",
  printAvailable = true,
  componentSheets = [],
  componentSources = [],
}: {
  name: string;
  dishes: Array<MealReferenceDish | PendingDish>;
  servingTime?: string;
  printAvailable?: boolean;
  componentSheets?: PrintSheet[];
  componentSources?: PreparedLine[];
}) {
  const [grouped, setGrouped] = useState(false);
  const [selection, setSelection] = useState<Record<string, number | null>>({});
  const select = (key: string, id: number | null) =>
    setSelection((current) => ({ ...current, [key]: id }));
  const [screenMono, setScreenMono] = useState(false);
  const [format, setFormat] = useState<MealFormat>("engineering");
  const [layout, setLayout] = useState<MealLayout>("auto");
  const [printFormat, setPrintFormat] = useState<MealFormat | null>(null);
  const narrow = useNarrowLayout();
  const vertical = layout === "vertical" || (layout === "auto" && narrow);
  const canPrint =
    printAvailable &&
    dishes.length > 0 &&
    dishes.every((dish) => dish.resolved !== null);
  const numbered = dishes.map((dish, index) => ({
    ...dish,
    number: dish.number ?? index + 1,
  }));

  function presentation(kitchen = false, monochrome = screenMono) {
    const controls = (
      <div className={styles.controls}>
        {!kitchen && (
          <label>
            <input
              type="checkbox"
              checked={screenMono}
              onChange={(event) => setScreenMono(event.target.checked)}
            />{" "}
            Monochrome
          </label>
        )}
        <div role="group" aria-label="Meal format" className={styles.controls}>
          {(["engineering", "traditional"] as const).map((choice) => (
            <button
              key={choice}
              type="button"
              aria-pressed={format === choice}
              onClick={() => setFormat(choice)}
            >
              {choice === "engineering" ? "Engineering" : "Traditional"}
            </button>
          ))}
        </div>
        {format === "engineering" && (
          <div
            role="group"
            aria-label="Meal layout"
            className={styles.controls}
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
    );
    const dishView = (dish: DisplayDish) => {
      if (!dish.resolved)
        return (
          <UnifiedTable
            dishes={[dish]}
            title={dish.title}
            selection={selection}
            select={select}
          />
        );
      return (
        <MealDishPresentation
          recipe={printResolvedRecipe(dish.recipe, dish.resolved)}
          number={dish.number}
          portions={dish.portions}
          format={format === "traditional" ? "traditional" : "vertical"}
          kitchen={kitchen}
          selected={selection[dish.key] ?? null}
          onSelect={(id) => select(dish.key, id)}
        />
      );
    };
    const table = format === "engineering" && !vertical;
    return (
      <>
        {controls}
        {grouped ? (
          numbered.map((dish) => (
            <details
              key={dish.key}
              className={styles.group}
              open={kitchen || undefined}
            >
              <summary>
                {dish.title} · {formatQuantity(dish.portions, null)} portions
              </summary>
              {table ? (
                <UnifiedTable
                  dishes={[dish]}
                  title={dish.title + " engineering table"}
                  monochrome={monochrome}
                  referenceMode={kitchen}
                  selection={selection}
                  select={select}
                />
              ) : (
                dishView(dish)
              )}
            </details>
          ))
        ) : table ? (
          <UnifiedTable
            dishes={numbered}
            monochrome={monochrome}
            referenceMode={kitchen}
            selection={selection}
            select={select}
          />
        ) : (
          numbered.map((dish) => <div key={dish.key}>{dishView(dish)}</div>)
        )}
      </>
    );
  }

  return (
    <section className={styles.section} aria-label="Meal reference">
      <h3>Meal engineering reference</h3>
      <p>
        Common serving point: {name || "Meal"} ·{" "}
        {servingTime || "Serve together"}
      </p>
      {canPrint && (
        <RecipePrintSheet
          title={name || "Meal"}
          componentSources={componentSources}
          sheets={[
            ...componentSheets.map((sheet) => ({
              ...sheet,
              format: printFormat ?? format,
            })),
            ...numbered.flatMap((dish) =>
              dish.resolved
                ? [
                    {
                      recipe: printResolvedRecipe(dish.recipe, dish.resolved),
                      multiplier: 1,
                      servings: dish.portions,
                      dishNumber: dish.number,
                      format: printFormat ?? format,
                    },
                  ]
                : [],
            ),
          ]}
        />
      )}
      <div className={styles.controls}>
        <label>
          Print format{" "}
          <select
            value={printFormat ?? format}
            onChange={(event) =>
              setPrintFormat(event.target.value as MealFormat)
            }
          >
            <option value="engineering">Engineering</option>
            <option value="traditional">Traditional</option>
          </select>
        </label>
        <button
          type="button"
          disabled={!canPrint}
          onClick={() => window.print()}
        >
          Print or save meal PDF
        </button>
        {dishes.length > 0 && (
          <KitchenReference title={name || "Meal"}>
            {(monochrome) => (
              <div className={styles.section}>
                <button
                  type="button"
                  disabled={!canPrint}
                  onClick={() => window.print()}
                >
                  Print or save meal PDF
                </button>
                {presentation(true, monochrome)}
              </div>
            )}
          </KitchenReference>
        )}
      </div>
      {presentation()}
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
  const componentPrint = useMealComponentPrintSheets(components);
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
      {!!components.length && (
        <section aria-label="Component sourcing for this run">
          <h4>Component sourcing</h4>
          <ul>
            {components.map((line) => (
              <li key={line.key}>
                {line.title} · Use {line.used} {line.unit} · Make {line.make} ·
                Buy {line.purchase}
                {!!line.make && !!line.steps?.length && (
                  <ol>
                    {line.steps.map((step, index) => (
                      <li key={index}>{step}</li>
                    ))}
                  </ol>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {!componentPrint.ready && !componentPrint.failed && (
        <p role="status">Preparing linked methods for printing…</p>
      )}
      {componentPrint.failed && (
        <p role="alert">
          Could not load linked methods for printing.{" "}
          <button type="button" onClick={componentPrint.retry}>
            Retry
          </button>
        </p>
      )}
      <MealEngineeringTable
        name={name}
        dishes={resolved}
        servingTime={servingTime}
        printAvailable={printAvailable && componentPrint.ready}
        componentSheets={componentPrint.sheets}
        componentSources={components}
      />
    </>
  );
}
