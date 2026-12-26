import type {
  Document,
  Engineering,
  EngineeringAction,
  EngineeringInput,
} from "./api";
import type { PlanNote, ScaledInput } from "./EngineeringTable";
import { readableFraction } from "./readableAmount";

/** What a plan makes of a result or a yield when nobody can tell. */
export const NOT_WORKED_OUT =
  "Not worked out, because the plan does not simply scale the whole recipe";
// Platform quantities are exact, nonnegative decimals or fractions.
function quantityParts(raw: string): [bigint, bigint] {
  const [value, denominator] = raw.split("/");
  const [whole, decimal = ""] = value.split(".");
  return [
    BigInt(whole + decimal),
    denominator ? BigInt(denominator) : 10n ** BigInt(decimal.length),
  ];
}

function reduceQuantity(
  numerator: bigint,
  denominator: bigint,
): [bigint, bigint] {
  let a = numerator,
    b = denominator;
  while (b) {
    [a, b] = [b, a % b];
  }
  return [numerator / a, denominator / a];
}

export function sumAmounts(amounts: string[]): string {
  let numerator = 0n,
    denominator = 1n;
  for (const amount of amounts) {
    const [n, d] = quantityParts(amount);
    [numerator, denominator] = reduceQuantity(
      numerator * d + n * denominator,
      denominator * d,
    );
  }
  return numerator + "/" + denominator;
}

export function formatAmount(raw: string, unit?: string, factor = "1"): string {
  const [a, b] = quantityParts(raw);
  const [c, d] = quantityParts(factor);
  const [n, den] = reduceQuantity(a * c, b * d);
  let text = n + "/" + den;
  if (den === 1n) text = String(n);
  else if ((n * 100n) % den === 0n) {
    const cents = (n * 100n) / den;
    text =
      String(cents / 100n) +
      "." +
      String(cents % 100n)
        .padStart(2, "0")
        .replace(/0$/, "");
  } else text = readableFraction(text, unit);
  return unit ? text + " " + unit : text;
}

/** What a plan multiplies a result by, or null when nobody can tell. The server decides which. */
export const resultScale = (
  {
    scale,
    changed_results,
  }: { scale?: string | null; changed_results?: string[] },
  output: string,
) => (changed_results?.includes(output) ? null : (scale ?? "1"));

/** The unit a share is measured in: its total's, or its result's. */
export const unitIn = (
  graph: Engineering,
  { source, source_id }: EngineeringInput,
) =>
  source === "ingredient"
    ? graph.totals.find((t) => t.ingredient_id === source_id)?.unit
    : graph.actions.flatMap((a) => a.outputs).find((o) => o.id === source_id)
        ?.unit;

/** Whether an input takes a measured share of a result, not all of it or a part nobody measured. */
export const sharesResult = (
  graph: Engineering,
  {
    source,
    source_id,
    quantity,
    fraction,
    remainder,
  }: Pick<ScaledInput, "source" | "source_id"> & Partial<ScaledInput>,
) =>
  source === "output" &&
  (quantity !== undefined ||
    ((fraction !== undefined || !!remainder) &&
      graph.actions
        .flatMap((a) => a.outputs)
        .some((o) => o.id === source_id && o.quantity !== undefined)));

/** Whether a line asks for several foods, so that a change to one is not a change to the line. */
export const severalFoods = (doc: Document, line: string) =>
  (doc.ingredients.find((l) => l.id === line)?.interpretation?.requirements
    .length ?? 0) > 1;

/**
 * What a plan gives one input of an action: an amount, "omitted", or null when nobody can tell.
 * The diagrams, paper and the list of actions all ask here. In a draft, a fraction or remainder
 * rests on a total nobody checked. No diagram draws a draft, and paper prints no such amount.
 */
export function plannedInput(
  doc: Document,
  scaled: ScaledInput[],
  notes: Map<string, PlanNote[]> | undefined,
  action: EngineeringAction,
  position: number,
): string | null {
  const input = action.inputs[position];
  const same = (i: { source: string; source_id: string }) =>
    i.source === input.source && i.source_id === input.source_id;
  const changes = notes?.get(input.source_id) ?? [];
  const shared = severalFoods(doc, input.source_id);
  const note = shared ? undefined : changes[0];
  // The server keeps authored input order, so repeats match by position.
  const resolved = scaled.filter((i) => i.action_id === action.id && same(i))[
    action.inputs.slice(0, position).filter(same).length
  ];
  if (resolved?.omitted || note?.omitted) return "omitted";
  if (
    !resolved?.resolved_quantity ||
    changes.some((c) => c.uncompared) ||
    (shared &&
      changes.some((c) => !c.omitted && sumAmounts([c.factor]) !== "1/1"))
  )
    return null;
  return formatAmount(
    resolved.resolved_quantity,
    unitIn(doc.engineering!, input),
    note?.factor,
  );
}
