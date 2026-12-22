import { useEffect, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import type { PreparedLine, RecipeRead, ResolvedRecipe } from "../types";
import { formatAmount, formatQuantity } from "../lib/format";
import {
  actionRowSpan,
  allocationLabels,
  buildStages,
  foodSources,
  mealStepReference,
  resultReferences,
} from "./EngineeringTable";
import styles from "./RecipePrintSheet.module.css";

export type PrintSheet = {
  recipe: RecipeRead;
  multiplier: number;
  format: "traditional" | "engineering";
  servings?: number | null;
  dishNumber?: number;
  referenceScope?: string;
  heading?: string;
};

// Resolved quantities and actions are already scaled. Match balance quantities
// to the resolved source, including fixed and adjusted scaling rules.
export function printResolvedRecipe(
  recipe: RecipeRead,
  resolved: ResolvedRecipe,
): RecipeRead {
  const sourceAmount = (
    source: "ingredient" | "result",
    id: number,
    data: RecipeRead | ResolvedRecipe,
  ) => {
    if (source === "ingredient")
      return data.ingredients.find((row) => row.id === id);
    const action = data.step_actions[data.step_ids.indexOf(id)];
    return (
      action && { quantity: action.output_quantity, unit: action.output_unit }
    );
  };
  return {
    ...recipe,
    ...resolved,
    allocation_balances: (recipe.allocation_balances ?? []).flatMap(
      (balance) => {
        if (!resolved.step_ids.includes(balance.step_id)) return [];
        const original = sourceAmount(
          balance.source,
          balance.source_id,
          recipe,
        );
        const scaled = sourceAmount(
          balance.source,
          balance.source_id,
          resolved,
        );
        if (
          !original ||
          !scaled ||
          scaled.quantity === null ||
          original.quantity === null
        )
          return [];
        return [
          {
            ...balance,
            remaining: original.quantity
              ? (balance.remaining * scaled.quantity) / original.quantity
              : 0,
            unit: scaled.unit,
          },
        ];
      },
    ),
  };
}

function PrintRecipe({
  recipe,
  multiplier,
  format,
  servings,
  dishNumber,
  referenceScope,
  heading,
}: PrintSheet) {
  const amount = (
    row: { quantity: number | null; unit: string | null },
    scale: number,
  ) =>
    row.quantity === null
      ? "To taste"
      : formatAmount(row.quantity * scale, row.unit);
  const ingredients = [...recipe.ingredients].sort(
    (a, b) => a.position - b.position,
  );
  const engineering =
    format === "engineering" && recipe.step_actions.some(Boolean);
  const stages = engineering
    ? buildStages(recipe, new Set(ingredients.map((row) => row.id))).flat()
    : [];
  const rows = ingredients.map((ingredient) => ({
    id: ingredient.id,
    ingredient: ingredient as typeof ingredient | null,
  }));
  if (stages.some((action) => action.rows.has(-1)) || !rows.length)
    rows.push({ id: -1, ingredient: null });
  const refs = resultReferences(recipe, referenceScope);
  const reference = (id: number) => {
    const index = recipe.step_ids.indexOf(id);
    if (index < 0) return "";
    return dishNumber !== undefined
      ? mealStepReference(dishNumber, index)
      : (refs.get(id) ??
          "[" +
            (referenceScope ? referenceScope + "-" : "") +
            (index + 1) +
            "]");
  };
  const stepName = (id: number) => {
    const index = recipe.step_ids.indexOf(id);
    return recipe.step_actions[index]?.output_name || "Step " + (index + 1);
  };
  const details = (index: number) => {
    const a = recipe.step_actions[index];
    return (
      a &&
      [
        a.active_minutes === null ? null : a.active_minutes + " min active",
        a.passive_minutes === null ? null : a.passive_minutes + " min waiting",
        a.temperature,
        ...a.equipment,
        (a.batch_count ?? 1) > 1 ? a.batch_count + " batches" : null,
      ]
        .filter(Boolean)
        .join(" · ")
    );
  };
  const annotations = (index: number) => {
    const action = recipe.step_actions[index];
    const id = recipe.step_ids[index];
    if (!action) return null;
    return (
      <>
        {(action.output_name || refs.has(id)) && (
          <small>
            Produces {action.output_name || "result"} {reference(id)}
            {action.output_quantity !== null &&
              " · " +
                formatAmount(
                  action.output_quantity * multiplier,
                  action.output_unit,
                )}
          </small>
        )}
        {foodSources(action, "result").map((source) => (
          <small key={source}>
            Uses {stepName(source)} {reference(source)}
          </small>
        ))}
        {allocationLabels(recipe, action, multiplier, amount).map(
          (allocation) => (
            <small key={allocation.key}>
              {allocation.name}: {allocation.portion}
            </small>
          ),
        )}
        {(recipe.allocation_balances ?? [])
          .filter((balance) => balance.step_id === id)
          .map((balance) => (
            <small key={balance.source + ":" + balance.source_id}>
              {balance.source === "ingredient"
                ? recipe.ingredients.find((row) => row.id === balance.source_id)
                    ?.item
                : stepName(balance.source_id)}
              : {formatAmount(balance.remaining * multiplier, balance.unit)}{" "}
              remaining
            </small>
          ))}
        {details(index) && <small>{details(index)}</small>}
      </>
    );
  };
  const printedServings =
    servings === undefined
      ? recipe.servings === null
        ? null
        : recipe.servings * multiplier
      : servings;
  return (
    <article className={styles.recipe}>
      <h1>{heading ?? recipe.title}</h1>
      {printedServings !== null && (
        <p>Servings {formatQuantity(printedServings, null)}</p>
      )}
      {engineering ? (
        <>
          <h2>Engineering table</h2>
          {Array.from({ length: Math.ceil(stages.length / 3) }, (_, chunk) => {
            const actions = stages.slice(chunk * 3, chunk * 3 + 3);
            return (
              <table key={chunk} className={styles.table}>
                <thead>
                  <tr>
                    <th scope="col">Ingredient / amount</th>
                    {actions.map((a) => (
                      <th key={a.id} scope="col">
                        Step {a.index + 1}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, rowIndex) => (
                    <tr key={row.id}>
                      <th scope="row">
                        {row.ingredient ? (
                          <>
                            {row.ingredient.item}
                            <small>{amount(row.ingredient, multiplier)}</small>
                            {row.ingredient.note && (
                              <small>{row.ingredient.note}</small>
                            )}
                          </>
                        ) : (
                          "Method"
                        )}
                      </th>
                      {actions.map((a) => {
                        if (!a.rows.has(row.id))
                          return (
                            <td key={a.id} className={styles.waiting}>
                              —
                            </td>
                          );
                        const placement = actionRowSpan(rows, rowIndex, a.rows);
                        if (!placement) return null;
                        return (
                          <td key={a.id} rowSpan={placement.span}>
                            {placement.continued ? (
                              "See " + reference(a.id)
                            ) : (
                              <>
                                <strong>
                                  {a.action?.label || "Step " + (a.index + 1)}{" "}
                                  {reference(a.id)}
                                </strong>
                                {details(a.index) && (
                                  <small>{details(a.index)}</small>
                                )}
                                {a.action?.output_name && (
                                  <small>
                                    Produces {a.action.output_name}{" "}
                                    {reference(a.id)}
                                    {a.action.output_quantity !== null &&
                                      " · " +
                                        formatAmount(
                                          a.action.output_quantity * multiplier,
                                          a.action.output_unit,
                                        )}
                                  </small>
                                )}
                                {foodSources(a.action, "result").map((id) => (
                                  <small key={id}>
                                    Uses {stepName(id)} {reference(id)}
                                  </small>
                                ))}
                                {a.action &&
                                  allocationLabels(
                                    recipe,
                                    a.action,
                                    multiplier,
                                    amount,
                                  ).map((allocation) => (
                                    <small key={allocation.key}>
                                      {allocation.name}: {allocation.portion}
                                    </small>
                                  ))}
                              </>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            );
          })}
          <h2>Full instructions</h2>
          <ol>
            {recipe.steps.map((step, index) => (
              <li key={recipe.step_ids[index] ?? index}>
                <strong>{reference(recipe.step_ids[index])} </strong>
                {step}
              </li>
            ))}
          </ol>
        </>
      ) : (
        <>
          <h2>Ingredients</h2>
          <ul>
            {ingredients.map((row) => (
              <li key={row.id}>
                {[amount(row, multiplier), row.item, row.note]
                  .filter(Boolean)
                  .join(" · ")}
              </li>
            ))}
          </ul>
          <h2>Steps</h2>
          <ol>
            {recipe.steps.map((step, index) => (
              <li key={recipe.step_ids[index] ?? index}>
                {(refs.has(recipe.step_ids[index]) ||
                  dishNumber !== undefined) && (
                  <strong>{reference(recipe.step_ids[index])} </strong>
                )}
                {step}
                {annotations(index)}
              </li>
            ))}
          </ol>
        </>
      )}
      {recipe.notes.trim() && (
        <>
          <h2>Notes</h2>
          <p>{recipe.notes}</p>
        </>
      )}
    </article>
  );
}

/** A separate print document includes collapsed content and excludes screen controls. */
export function RecipePrintSheet({
  sheets,
  title,
  componentSources = [],
}: {
  sheets: PrintSheet[];
  title?: string;
  componentSources?: PreparedLine[];
}) {
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    const beforePrint = () => flushSync(() => setPrinting(true));
    const afterPrint = () => setPrinting(false);
    window.addEventListener("beforeprint", beforePrint);
    window.addEventListener("afterprint", afterPrint);
    return () => {
      window.removeEventListener("beforeprint", beforePrint);
      window.removeEventListener("afterprint", afterPrint);
    };
  }, []);
  if (!printing) return null;
  const wide = sheets.some(
    (sheet) =>
      sheet.format === "engineering" && sheet.recipe.step_actions.length > 2,
  );
  return createPortal(
    <div
      hidden
      data-print-sheet=""
      data-orientation={wide ? "landscape" : "portrait"}
      className={styles.root + (wide ? " " + styles.landscape : "")}
    >
      {title && <h1>{title}</h1>}
      {componentSources.length > 0 && (
        <section>
          <h2>Component sourcing</h2>
          <ul>
            {componentSources.map((line) => (
              <li key={line.key}>
                {line.title} · Required {formatAmount(line.required, line.unit)}{" "}
                · Use {formatAmount(line.used, line.unit)}
                {" · Make "}
                {formatAmount(line.make, line.unit)}
                {" · Buy "}
                {formatAmount(line.purchase, line.unit)}
              </li>
            ))}
          </ul>
        </section>
      )}
      {sheets.map((sheet, index) => (
        <PrintRecipe
          key={sheet.recipe.id + ":" + index}
          {...sheet}
          dishNumber={
            sheet.referenceScope
              ? undefined
              : (sheet.dishNumber ?? (title ? index + 1 : undefined))
          }
        />
      ))}
    </div>,
    document.body,
  );
}
