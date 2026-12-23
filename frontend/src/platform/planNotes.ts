import { readableText, toNumber } from "./readableAmount";
import type { Document } from "./api";
import { formatAmount, sumAmounts, type PlanNote } from "./EngineeringTable";
import type { CookPlanView } from "./RecipeFormat";

/** What the reader's plan changes, by ingredient line. Unchanged lines have no entry. */
export function planNotes(
  recipe: { document: Document },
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
        text:
          (req.estimated ? "Approximately " : "") +
          readableText(req.display) +
          " " +
          req.food +
          (substitute ? " (substitute)" : ""),
        factor: substitute ? substitution_factor : "1",
      });
  }
  const scale = plan.scale ?? "1";
  const totals = recipe.document.engineering?.totals ?? [];
  for (const line of recipe.document.ingredients) {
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
