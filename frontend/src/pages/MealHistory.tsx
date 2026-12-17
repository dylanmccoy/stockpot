import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { mealCompletionApi } from "../api/mealCompletion";
import { formatQuantity, formatDateTime } from "../lib/format";

export function MealHistory() {
  const query = useQuery({ queryKey: ["meal-history"], queryFn: ({ signal }) => mealCompletionApi.history(signal) });
  if (query.isPending) return <p role="status">Loading meal history…</p>;
  if (query.isError) return <p role="alert">Could not load meal history. <button onClick={() => void query.refetch()}>Retry</button></p>;
  if (!query.data.length) return null;
  return <section>
    <h2>Meal and session records</h2>
    <ul>{query.data.map((record) => <li key={record.id}>
      <details>
        <summary>{record.title} · {formatDateTime(record.created_at)} · {record.deducted ? "Stock deducted" : "No deduction"}</summary>
        <p><Link to={`/cooking/${record.session_id}`}>View recorded session</Link></p>
        <h3>Dishes</h3>
        <ul>{record.dishes.map((dish, index) => <li key={index}>{dish.title}
          <ul>{dish.lines.map((line) => <li key={line.ingredient_id}>{line.quantity === null ? "To taste" : formatQuantity(line.quantity, line.unit)} {line.unit} {line.item}</li>)}</ul>
        </li>)}</ul>
        <h3>Inventory changes</h3>
        <ul>{record.deductions.map((line, index) => <li key={index}>
          {line.item} · requested {line.requested ?? "—"} {line.requested_unit} · deducted {line.deducted ?? 0} {line.deducted_unit}
          {line.before !== null && ` · ${line.before} → ${line.after}`} · {line.reason}
        </li>)}</ul>
        {record.prepared.length > 0 && <ul>{record.prepared.map((line, index) => <li key={index}>
          {line.title} · {line.requested} {line.unit} · {line.before} → {line.after}
        </li>)}</ul>}
      </details>
    </li>)}</ul>
  </section>;
}
