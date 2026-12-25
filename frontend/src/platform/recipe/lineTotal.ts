import type { Line, Recipe } from "../api";
import { sumAmounts } from "../EngineeringTable";
import { toNumber } from "../readableAmount";
import type { LineTotal } from "./lineWords";
import type { CookPlanView } from "./planView";

/** What a plan says of the ingredient lines of its own recipe. */
export type PlannedLines = Pick<
  CookPlanView,
  "scale" | "requirements" | "engineering_inputs"
>;

/** What the diagram and the plan make of a line that the server could not read. */
export function totalOf(
  { engineering }: Recipe["document"],
  plan: PlannedLines,
  line: Line,
): LineTotal | undefined {
  const total = engineering?.totals.find((t) => t.ingredient_id === line.id);
  const parts = (plan.engineering_inputs ?? []).filter(
    (input) => input.source === "ingredient" && input.source_id === line.id,
  );
  if (!total || !toNumber(total.quantity)) return undefined;
  if (!parts.length || parts.some((input) => !input.resolved_quantity))
    return undefined;
  return {
    ...{ quantity: total.quantity, unit: total.unit },
    scaled: sumAmounts(parts.map((input) => input.resolved_quantity!)),
  };
}

/** Nobody read an amount in this line, so the page keeps its words at every size. */
export const keepsWords = (
  document: Recipe["document"],
  plan: PlannedLines,
  line: Line,
) =>
  !plan.requirements?.some((each) => each.ingredient_id === line.id) &&
  !totalOf(document, plan, line);
