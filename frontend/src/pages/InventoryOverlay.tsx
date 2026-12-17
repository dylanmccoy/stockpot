import { formatQuantity } from "../lib/format";
import type { AvailabilityLine } from "../types";

function amount(value: number | null, unit: string): string {
  return [formatQuantity(value, unit), unit].filter(Boolean).join(" ");
}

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
  if (line.status === "to_taste")
    return <small>Unmeasured (to taste)</small>;

  const shared = lines.filter(
    (entry) => entry.group_key === line.group_key && entry.status !== "to_taste",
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
        ? " - " + amount(line.group_short, line.group_unit) + " short"
        : ""}
      {" - "}
      {shared ? "Combined need " : "Need "}
      {amount(line.group_need, line.group_unit)}
      {", compatible on hand "}
      {amount(line.group_have, line.group_unit)}
      {shared ? " (shared across rows)" : ""}
    </small>
  );
}
