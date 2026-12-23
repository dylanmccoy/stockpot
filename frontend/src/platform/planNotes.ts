import { readableText, toNumber } from "./readableAmount";
import type { Document } from "./api";
import { formatAmount, sumAmounts, type PlanNote } from "./EngineeringTable";
import type { PlannedLine, PlannedStep } from "./mealApi";
import type { CookPlanView } from "./RecipeFormat";

/** What a line takes beside its own amount, which the server lists apart from it. */
const besides = (details: string[] = []) =>
  details.flatMap((detail) => {
    const [, check, amount] =
      /^(Original additional use, verify:|Additional) (.*)$/.exec(detail) ?? [];
    return amount
      ? [
          (check === "Additional" ? "plus " : "check the original's ") +
            readableText(amount),
        ]
      : [];
  });

/** What the reader's plan changes, by ingredient line. Unchanged lines have no entry. */
export function planNotes(
  { document }: { document: Document },
  plan: Omit<CookPlanView, "revision_id">,
) {
  const notes = new Map<string, PlanNote[]>();
  const add = (line: string, note: PlanNote) =>
    notes.set(line, [...(notes.get(line) ?? []), note]);
  const requirements = plan.requirements ?? [];
  const count = (line: string) =>
    requirements.filter((r) => r.ingredient_id === line).length;
  for (const req of requirements) {
    const original = req.choices[0];
    const { substitute, choice_id, substitution_factor } = req.selection;
    if (!req.included)
      add(req.ingredient_id, {
        text: count(req.ingredient_id) > 1 ? "Omitted " + req.food : "Omitted",
        omitted: true,
        factor: "1",
      });
    else if (
      substitute ||
      choice_id !== original?.id ||
      (original?.food && req.food !== original.food) ||
      toNumber(req.scale_factor) !== 1
    )
      add(req.ingredient_id, {
        text: [
          (req.estimated ? "Approximately " : "") +
            readableText(req.display) +
            " " +
            req.food +
            (substitute ? " (substitute)" : ""),
          ...besides(req.details),
        ].join(", "),
        factor: substitute ? substitution_factor : "1",
      });
  }
  const scale = plan.scale ?? "1";
  const totals = document.engineering?.totals ?? [];
  for (const line of document.ingredients) {
    if (!line.id || count(line.id)) continue;
    const total = totals.find((t) => t.ingredient_id === line.id);
    const parts = (plan.engineering_inputs ?? []).filter(
      (i) => i.source === "ingredient" && i.source_id === line.id,
    );
    if (
      total &&
      parts.length &&
      parts.every((i) => i.resolved_quantity !== null)
    ) {
      const sum = sumAmounts(parts.map((i) => i.resolved_quantity!));
      const amount = formatAmount(sum, total.unit);
      if (toNumber(scale) !== 1 || sum !== sumAmounts([total.quantity])) {
        add(line.id, { text: amount, factor: "1" });
      }
    } else if (toNumber(scale) !== 1) {
      add(line.id, {
        text:
          total && !parts.length
            ? formatAmount(total.quantity, total.unit, scale)
            : "Not scaled, amount not recognised",
        factor: "1",
      });
    }
  }
  return notes;
}

export const WAITING = "waits for you to confirm its amount";

/**
 * What the plan changes in the foods each step names, since its words stay as written. The
 * server finds the names. Nobody knows how much of a food one written step takes, so an
 * amount is always the total of every line in the recipe with that food. A line that names
 * the food without an amount anyone could read is quoted beside it.
 */
export function stepNotes({
  document,
  requirements = [],
  steps = [],
  waiting,
}: {
  document: Document;
  requirements?: PlannedLine[];
  steps?: PlannedStep[];
  /** Lines whose own scaling the cook has not confirmed. */
  waiting: Set<string>;
}) {
  const text = (id: string) =>
    document.ingredients.find((line) => line.id === id)?.text;
  // Before stock settled on a food that also satisfies the line, the server called it this.
  const planned = ({ selection, choices }: PlannedLine) =>
    selection.substitute ??
    choices.find((choice) => choice.id === selection.choice_id)?.food;
  const total = (food: string) => {
    const lines = requirements.filter((r) => r.included && r.food === food);
    if (lines.some((r) => waiting.has(r.ingredient_id)))
      return `${food} ${WAITING}`;
    const amounts = lines.map(
      (r) => (r.estimated ? "approximately " : "") + readableText(r.display),
    );
    const substitute = lines.some((r) => r.selection.substitute);
    const unread = document.ingredients.filter(
      ({ id, text }) =>
        !requirements.some((r) => r.ingredient_id === id) &&
        text.toLowerCase().includes(food.toLowerCase()),
    );
    return [
      `${amounts.join(" + ")} ${food}${substitute ? " (substitute)" : ""} in total for this recipe`,
      ...new Set(lines.flatMap((r) => besides(r.details))),
      ...unread.map((line) => `plus “${line.text}”`),
    ].join(", ");
  };
  const told = (adjustment: string) => {
    const [, omitted] = /^Omit (.*)$/.exec(adjustment) ?? [];
    if (omitted)
      return requirements
        .filter((r) => !r.included && r.choices[0]?.food === omitted)
        .map((r) => `Omit ${omitted}, “${text(r.ingredient_id)}”`);
    const [, food] = /^Use (.*) · /.exec(adjustment) ?? [];
    return requirements
      .filter((r) => r.included && (r.food === food || planned(r) === food))
      .map((r) => total(r.food));
  };
  return new Map(
    steps.flatMap((step) => {
      const notes = [...new Set((step.adjustments ?? []).flatMap(told))];
      return step.id && notes.length ? [[step.id, notes] as const] : [];
    }),
  );
}
