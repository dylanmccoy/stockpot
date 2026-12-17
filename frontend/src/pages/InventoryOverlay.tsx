import { formatAmount } from "../lib/format";
import type { AvailabilityLine } from "../types";

/** Availability is calculated per compatible ingredient group on the server. */
export function InventoryOverlay({
  ingredientId,
  lines,
}: {
  ingredientId: number;
  lines: AvailabilityLine[];
}) {
  const line = lines.find((entry) => entry.ingredient_id === ingredientId);
  if (!line) return null;
  if (line.status === "to_taste") return <small>Unmeasured (to taste)</small>;

  const shared =
    lines.filter(
      (entry) =>
        entry.group_key === line.group_key && entry.status !== "to_taste",
    ).length > 1;
  const status = {
    ok: "Sufficient",
    short: "Short",
    missing: "Missing",
    have_uncertain: "Uncertain",
    to_taste: "Unmeasured",
  }[line.status];
  return (
    <small>
      {status}
      {line.status === "have_uncertain"
        ? " - some stock uses an incompatible unit"
        : ""}
      {line.status === "short"
        ? " - " + formatAmount(line.group_short, line.group_unit) + " short"
        : ""}
      {" - "}
      {shared ? "Combined need " : "Need "}
      {formatAmount(line.group_need, line.group_unit)}
      {", compatible on hand "}
      {formatAmount(line.group_have, line.group_unit)}
      {shared ? " (shared across rows)" : ""}
    </small>
  );
}
