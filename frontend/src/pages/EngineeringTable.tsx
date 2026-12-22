import { foodSources } from "./foodSources";
import { DiagramRefinement } from "./DiagramRefinement";
import {
  arrangeBranches,
  orderedRows,
  readDiagramLayout,
  saveDiagramLayout,
  type DiagramLayout,
} from "./diagramLayout";
import { InventoryOverlay } from "./InventoryOverlay";
import type { AvailabilityLine } from "../types";
import { useEffect, useId, useRef, useState } from "react";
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

export { foodSources } from "./foodSources";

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
  const rows = new Set(foodSources(action, "ingredient"));
  for (const id of foodSources(action, "result")) {
    const source = recipe.step_ids.indexOf(id);
    if (source >= 0)
      for (const row of sourceRows(recipe, source, cache, next)) rows.add(row);
  }
  cache.set(index, rows);
  return rows;
}

// Merge adjacent ingredient rows and mark later, nonadjacent uses as references.
export function actionRowSpan(
  rows: Array<{ id: number }>,
  index: number,
  actionRows: Set<number>,
) {
  if (index > 0 && actionRows.has(rows[index - 1].id)) return null;
  let span = 1;
  while (index + span < rows.length && actionRows.has(rows[index + span].id))
    span++;
  return {
    span,
    continued: rows.slice(0, index).some((row) => actionRows.has(row.id)),
  };
}

// Group independent actions into stages. Each action has its own column within
// the stage so parallel uses of the same result remain visible.
export function buildStages(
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

export function mealStepReference(
  dishNumber: number,
  stepIndex: number,
): string {
  return "[D" + dishNumber + "-" + (stepIndex + 1) + "]";
}

function reference(index: number): string {
  return `[${index + 1}]`;
}

export type TraceSelection = {
  kind: "ingredient" | "result" | "action";
  id: number;
};

// Follow food inputs only. Ordering prerequisites do not carry ingredients.
export function traceGraph(recipe: RecipeRead) {
  const consumers = new Map<number, Set<number>>();
  const ingredientUses = new Map<number, Set<number>>();
  const add = (
    map: Map<number, Set<number>>,
    source: number,
    target: number,
  ) => {
    const uses = map.get(source) ?? new Set<number>();
    uses.add(target);
    map.set(source, uses);
  };
  recipe.step_actions.forEach((action, index) => {
    if (!action) return;
    const step = recipe.step_ids[index];
    if (step === undefined) return;
    for (const id of foodSources(action, "ingredient"))
      add(ingredientUses, id, step);
    for (const id of foodSources(action, "result")) add(consumers, id, step);
  });
  const downstream = (selection: TraceSelection | null) => {
    const found = new Set<number>();
    if (!selection) return found;
    const pending =
      selection.kind === "ingredient"
        ? [...(ingredientUses.get(selection.id) ?? [])]
        : [selection.id];
    while (pending.length) {
      const id = pending.pop()!;
      if (found.has(id)) continue;
      found.add(id);
      pending.push(...(consumers.get(id) ?? []));
    }
    return found;
  };
  return { consumers, downstream };
}

// Spreadsheet-style labels stay unique beyond the first 26 steps.
function reserveReference(index: number): string {
  let letters = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  return `[${letters}]`;
}

export function resultReferences(recipe: RecipeRead, referenceScope?: string) {
  const graph = traceGraph(recipe);
  const stepIndex = (id: number) => recipe.step_ids.indexOf(id);
  const references = new Map<number, string>();
  for (const [id, uses] of graph.consumers) {
    const action = recipe.step_actions[stepIndex(id)];
    const allocated = recipe.step_actions.some((consumer) =>
      consumer?.allocations?.some(
        (a) => a.source === "result" && a.source_id === id,
      ),
    );
    if (
      stepIndex(id) >= 0 &&
      (uses.size > 1 ||
        allocated ||
        /\breserv|\bset aside/i.test(action?.label ?? "") ||
        /\breserv/i.test(action?.output_name ?? ""))
    )
      references.set(id, "");
  }
  [...references.keys()]
    .sort((a, b) => stepIndex(a) - stepIndex(b))
    .forEach((id, index) =>
      references.set(
        id,
        referenceScope
          ? `[${referenceScope}-${reserveReference(index).slice(1, -1)}]`
          : reserveReference(index),
      ),
    );
  return references;
}

export function allocationLabels(
  recipe: RecipeRead,
  action: RecipeActionRead,
  multiplier: number,
  quantityLabel: (
    ingredient: Pick<RecipeIngredientRead, "quantity" | "unit">,
    multiplier: number,
  ) => string,
) {
  return (action.allocations ?? []).map((allocation) => {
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
}

export function EngineeringTable({
  recipe,
  multiplier,
  quantityLabel,
  selection: controlledSelection,
  onSelectionChange,
  referenceScope,
  inventoryLines,
  referenceMode = false,
  monochrome: forcedMonochrome,
}: {
  recipe: RecipeRead;
  inventoryLines?: AvailabilityLine[];
  selection?: TraceSelection | null;
  onSelectionChange?: (selection: TraceSelection | null) => void;
  referenceScope?: string;
  referenceMode?: boolean;
  monochrome?: boolean;
  multiplier: number;
  quantityLabel: (
    ingredient: Pick<RecipeIngredientRead, "quantity" | "unit">,
    multiplier: number,
  ) => string;
}) {
  const headingId = useId();
  const layoutKey = `recipe.diagram-layout.${recipe.id}`;
  const [refinements, setRefinements] = useState(() =>
    readDiagramLayout(layoutKey),
  );
  useEffect(() => setRefinements(readDiagramLayout(layoutKey)), [layoutKey]);
  const updateRefinements = (next: DiagramLayout) => {
    setRefinements(next);
    saveDiagramLayout(layoutKey, next);
  };
  const [localMonochrome, setMonochrome] = useState(false);
  const monochrome = forcedMonochrome ?? localMonochrome;
  const [localSelection, setLocalSelection] = useState<TraceSelection | null>(
    null,
  );
  const selection =
    controlledSelection === undefined ? localSelection : controlledSelection;
  const setSelection = onSelectionChange ?? setLocalSelection;
  const root = useRef<HTMLElement>(null);
  const panel = useRef<HTMLElement>(null);
  const revealPanel = useRef(false);
  const trigger = useRef<HTMLElement | null>(null);
  const panelHeading = useRef<HTMLHeadingElement>(null);
  const [detailId, setDetailId] = useState<number | null>(null);
  useEffect(() => {
    if (revealPanel.current && selection) {
      panel.current?.scrollIntoView?.({ block: "nearest" });
      panelHeading.current?.focus({ preventScroll: true });
      revealPanel.current = false;
    }
  }, [selection]);
  const actionButtons = useRef(new Map<number, HTMLButtonElement>());
  const graph = traceGraph(recipe);
  const traced = graph.downstream(selection);
  const stepIndex = (id: number) => recipe.step_ids.indexOf(id);
  const stepName = (id: number) => {
    const index = stepIndex(id);
    return recipe.step_actions[index]?.label || `Step ${index + 1}`;
  };
  const select = (next: TraceSelection, control: HTMLElement) => {
    const same = selection?.kind === next.kind && selection.id === next.id;
    if (same) {
      setSelection(null);
      setDetailId(null);
      return;
    }
    trigger.current = control;
    revealPanel.current = true;
    setDetailId(null);
    setSelection(next);
  };
  const showAction = (id: number) => {
    setDetailId(id);
    const button = actionButtons.current.get(id);
    const details = button?.closest("td")?.querySelector("details");
    if (details) details.open = true;
    button?.scrollIntoView?.({ block: "nearest", inline: "center" });
    button?.focus({ preventScroll: true });
  };
  const references = resultReferences(recipe, referenceScope);
  const referenceFor = (id: number) => references.get(id) ?? null;
  const selectedName =
    selection?.kind === "ingredient"
      ? recipe.ingredients.find((ingredient) => ingredient.id === selection.id)
          ?.item
      : selection
        ? stepName(selection.id)
        : "";
  const selectedIndex =
    detailId !== null
      ? stepIndex(detailId)
      : selection && selection.kind !== "ingredient"
        ? stepIndex(selection.id)
        : -1;
  const original = [...recipe.ingredients].sort(
    (a, b) => a.position - b.position,
  );
  const stages = arrangeBranches(
    buildStages(recipe, new Set(original.map((i) => i.id))),
    refinements,
  );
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
  const needsMethod = actions.some((action) => action.rows.has(-1));
  const arrangedIngredients = orderedRows(ingredients, refinements.rows);
  const rows = [
    ...arrangedIngredients.map((ingredient) => ({
      id: ingredient.id,
      ingredient,
    })),
    ...(needsMethod ? [{ id: -1, ingredient: null }] : []),
  ];
  return (
    <section ref={root} aria-labelledby={headingId} className={styles.section}>
      <div className={styles.controls}>
        <h2 id={headingId}>Engineering table</h2>
        {!referenceMode && (
          <label>
            <input
              type="checkbox"
              checked={monochrome}
              onChange={(e) => setMonochrome(e.target.checked)}
            />{" "}
            Monochrome
          </label>
        )}
      </div>
      {!referenceMode && (
        <DiagramRefinement
          rows={arrangedIngredients}
          stages={stages}
          layout={refinements}
          onChange={updateRefinements}
        />
      )}
      {selection && (
        <section
          ref={panel}
          className={styles.tracePanel}
          aria-label="Action details"
        >
          <h3 ref={panelHeading} tabIndex={-1}>
            {detailId !== null ? stepName(detailId) : selectedName}
          </h3>
          {selectedIndex >= 0 && <p>{recipe.steps[selectedIndex]}</p>}
          <p>Related actions</p>
          <ul>
            {recipe.step_ids
              .filter((id) => traced.has(id))
              .map((id) => (
                <li key={id}>
                  <button type="button" onClick={() => showAction(id)}>
                    {stepName(id)}
                  </button>
                </li>
              ))}
          </ul>
          <button
            type="button"
            onClick={() => {
              setSelection(null);
              setDetailId(null);
              const previous = trigger.current;
              const restored = selection
                ? root.current?.querySelector<HTMLButtonElement>(
                    `button[data-trace-kind="${selection.kind}"][data-trace-id="${selection.id}"]`,
                  )
                : null;
              (previous?.isConnected ? previous : restored)?.focus();
            }}
          >
            Clear selection
          </button>
        </section>
      )}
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
                <th
                  scope="colgroup"
                  colSpan={stage.length}
                  key={index}
                  data-width={
                    stage.length === 1
                      ? refinements.widths[stage[0].id]
                      : undefined
                  }
                >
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
                      <button
                        type="button"
                        className={styles.traceButton}
                        aria-label={`Trace ${row.ingredient.item}`}
                        data-trace-kind="ingredient"
                        data-trace-id={row.id}
                        aria-pressed={
                          selection?.kind === "ingredient" &&
                          selection.id === row.id
                        }
                        onClick={(event) =>
                          select(
                            { kind: "ingredient", id: row.id },
                            event.currentTarget,
                          )
                        }
                      >
                        {row.ingredient.item}
                      </button>
                      <small>
                        {quantityLabel(row.ingredient, multiplier) ||
                          "To taste"}
                      </small>
                      {inventoryLines && (
                        <InventoryOverlay
                          ingredientId={row.id}
                          lines={inventoryLines}
                        />
                      )}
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
                      <td
                        key={action.id}
                        className={styles.waiting}
                        data-width={refinements.widths[action.id]}
                      >
                        {future ? (
                          <span className="sr-only">Waiting</span>
                        ) : (
                          <span className="sr-only">No action</span>
                        )}
                      </td>
                    );
                  }
                  const placement = actionRowSpan(rows, rowIndex, action.rows);
                  if (!placement) return null;
                  const { span, continued } = placement;
                  if (continued)
                    return (
                      <td
                        key={action.id}
                        rowSpan={span}
                        className={styles.action}
                        data-width={refinements.widths[action.id]}
                        data-traced={traced.has(action.id) ? "true" : undefined}
                      >
                        See {reference(action.index)}
                      </td>
                    );
                  return (
                    <td
                      key={action.id}
                      rowSpan={span}
                      className={styles.action}
                      data-width={refinements.widths[action.id]}
                      data-category={action.category}
                      data-traced={traced.has(action.id) ? "true" : undefined}
                    >
                      <strong>
                        {action.action?.label || `Step ${action.index + 1}`}{" "}
                        {rows.filter((r) => action.rows.has(r.id)).length > span
                          ? reference(action.index)
                          : ""}
                      </strong>
                      <small>{action.category}</small>
                      {(action.action?.batch_count ?? 1) > 1 && (
                        <small>{action.action?.batch_count} batches</small>
                      )}
                      {traced.has(action.id) && (
                        <small>In selected trace</small>
                      )}
                      <button
                        type="button"
                        className={styles.traceButton}
                        aria-label={`Details for ${action.action?.label || `Step ${action.index + 1}`}`}
                        data-trace-kind="action"
                        data-trace-id={action.id}
                        ref={(button) => {
                          if (button)
                            actionButtons.current.set(action.id, button);
                          else actionButtons.current.delete(action.id);
                        }}
                        onClick={(event) =>
                          select(
                            { kind: "action", id: action.id },
                            event.currentTarget,
                          )
                        }
                      >
                        Trace / details
                      </button>
                      {(action.action?.output_name ||
                        referenceFor(action.id)) && (
                        <small>
                          Produces{" "}
                          {referenceFor(action.id) ? (
                            <button
                              type="button"
                              className={styles.traceButton}
                              data-trace-kind="result"
                              data-trace-id={action.id}
                              aria-pressed={
                                selection?.kind === "result" &&
                                selection.id === action.id
                              }
                              onClick={(event) =>
                                select(
                                  { kind: "result", id: action.id },
                                  event.currentTarget,
                                )
                              }
                            >
                              {action.action?.output_name ||
                                `step ${action.index + 1}`}{" "}
                              {referenceFor(action.id)}
                            </button>
                          ) : (
                            action.action?.output_name
                          )}
                          {action.action?.output_quantity !== null &&
                            action.action?.output_quantity !== undefined &&
                            " - " +
                              quantityLabel(
                                {
                                  quantity:
                                    action.action?.output_quantity ?? null,
                                  unit: action.action?.output_unit ?? null,
                                },
                                multiplier,
                              )}
                        </small>
                      )}
                      {action.action &&
                        allocationLabels(
                          recipe,
                          action.action,
                          multiplier,
                          quantityLabel,
                        ).map((allocation) => (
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
                      {foodSources(action.action, "result").map((id) => {
                        const source = recipe.step_ids.indexOf(id);
                        if (source < 0) return null;
                        return (
                          <small key={id}>
                            Uses{" "}
                            {referenceFor(id) ? (
                              <button
                                type="button"
                                className={styles.traceButton}
                                aria-label={`Trace use of ${recipe.step_actions[source]?.output_name || `step ${source + 1}`} ${referenceFor(id)}`}
                                aria-pressed={
                                  selection?.kind === "result" &&
                                  selection.id === id
                                }
                                onClick={(event) =>
                                  select(
                                    { kind: "result", id },
                                    event.currentTarget,
                                  )
                                }
                              >
                                {recipe.step_actions[source]?.output_name ||
                                  `step ${source + 1}`}{" "}
                                {referenceFor(id)}
                              </button>
                            ) : (
                              recipe.step_actions[source]?.output_name ||
                              `step ${source + 1}`
                            )}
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
                      <details open={referenceMode || undefined}>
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
