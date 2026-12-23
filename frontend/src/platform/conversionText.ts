import { typedAmount } from "./readableAmount";
import type { Document, EngineeringAction, EngineeringInput } from "./api";

export type Amounts = Pick<
  EngineeringInput,
  "quantity" | "fraction" | "remainder"
>;
export type Share = Amounts & { action_id: string; label: string };

/** One share. `unit` is its total's, which decides how a fraction reads. */
export function amountText(item: Amounts, unit?: string) {
  if (item.remainder) return "remainder";
  if (item.fraction) return typedAmount(item.fraction) + " of the total";
  return item.quantity ? typedAmount(item.quantity, unit) : "amount not set";
}

/** One action in words, so two versions of it can be read side by side. */
export function actionText(
  action: EngineeringAction,
  document: Document,
  wider: Document = document,
) {
  const line = (id: string) =>
    document.ingredients.find((item) => item.id === id)?.text ??
    wider.ingredients.find((item) => item.id === id)?.text ??
    "missing ingredient";
  const result = (id: string) =>
    [document, wider]
      .flatMap((d) => d.engineering?.actions ?? [])
      .flatMap((a) => a.outputs)
      .find((output) => output.id === id)?.label ?? "missing result";
  const unit = (id: string) =>
    document.engineering?.totals.find((total) => total.ingredient_id === id)
      ?.unit;
  const step =
    document.steps.find((item) => item.id === action.step_id)?.text ??
    wider.steps.find((item) => item.id === action.step_id)?.text ??
    "missing step";
  return [
    action.label,
    "step “" + step + "”",
    action.inputs.length &&
      "uses " +
        action.inputs
          .map((input) =>
            input.source === "ingredient"
              ? line(input.source_id) +
                " (" +
                amountText(input, unit(input.source_id)) +
                ")"
              : result(input.source_id),
          )
          .join(", "),
    action.outputs.length &&
      "makes " + action.outputs.map((output) => output.label).join(", "),
    action.active_minutes &&
      typedAmount(action.active_minutes) + " active minutes",
    action.passive_minutes &&
      typedAmount(action.passive_minutes) + " passive minutes",
    action.temperature,
    action.equipment,
    action.cue,
  ]
    .filter(Boolean)
    .join(" · ");
}
