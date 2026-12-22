import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { mealCompletionApi } from "../api/mealCompletion";
import { formatQuantity, formatDateTime } from "../lib/format";

function amount(
  value: number | null | undefined,
  unit: string | null | undefined,
) {
  return value === null || value === undefined
    ? "—"
    : [formatQuantity(value, unit ?? null), unit].filter(Boolean).join(" ");
}

export function MealHistory() {
  const query = useQuery({
    queryKey: ["meal-history"],
    queryFn: ({ signal }) => mealCompletionApi.history(signal),
  });
  if (query.isPending) return <p role="status">Loading meal history…</p>;
  if (query.isError)
    return (
      <p role="alert">
        Could not load meal history.{" "}
        <button onClick={() => void query.refetch()}>Retry</button>
      </p>
    );
  if (!query.data.length) return null;
  return (
    <section>
      <h2>Meal and session records</h2>
      <ul>
        {query.data.map((record) => (
          <li key={`${record.partial ? "partial" : "complete"}:${record.id}`}>
            <details>
              <summary>
                {record.title} {record.partial && "· Partial recording"} ·{" "}
                {formatDateTime(record.created_at)} ·{" "}
                {record.deducted ? "Stock deducted" : "No deduction"}
              </summary>
              <p>
                <Link to={`/cooking/${record.session_id}`}>
                  View recorded session
                </Link>
              </p>
              <h3>Dishes</h3>
              <ul>
                {record.dishes.map((dish, index) => (
                  <li key={index}>
                    {dish.title}
                    <ul>
                      {dish.lines.map((line) => (
                        <li key={line.ingredient_id}>
                          {line.item} ·{" "}
                          {line.quantity === null
                            ? "To taste"
                            : amount(line.requested_base, line.base_unit)}
                          {record.deducted &&
                            line.deducted_base !== null &&
                            line.deducted_base !== undefined &&
                            ` · deducted ${amount(line.deducted_base, line.base_unit)}`}
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
              {!!record.yields?.length && (
                <>
                  <h3>Recorded yields</h3>
                  <ul>
                    {record.yields.map((line) => (
                      <li key={line.key}>
                        {line.title} · made {amount(line.actual, line.unit)} ·
                        used {amount(line.used_now, line.unit)} · retained{" "}
                        {amount(line.retained, line.unit)}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <h3>Inventory changes</h3>
              <ul>
                {record.deductions.map((line, index) => (
                  <li key={index}>
                    {line.item} · requested{" "}
                    {amount(line.requested, line.requested_unit)} · deducted{" "}
                    {amount(line.deducted, line.deducted_unit)}
                    {line.before !== null &&
                      ` · ${amount(line.before, line.inventory_unit)} → ${amount(line.after, line.inventory_unit)}`}{" "}
                    · {line.reason}
                  </li>
                ))}
              </ul>
              {record.prepared.length > 0 && (
                <>
                  <h3>Prepared stock</h3>
                  <ul>
                    {record.prepared.map((line, index) => (
                      <li key={index}>
                        {line.title}
                        {line.dish_title && ` for ${line.dish_title}`} ·
                        requested {amount(line.requested, line.unit)} · deducted{" "}
                        {amount(line.deducted, line.unit)}
                        {line.before !== null &&
                          ` · ${amount(line.before, line.unit)} → ${amount(line.after, line.unit)}`}{" "}
                        · {line.reason}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}
