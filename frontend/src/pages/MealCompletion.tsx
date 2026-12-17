import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { mealCompletionApi } from "../api/mealCompletion";
import { Dialog } from "../components";
import { formatQuantity } from "../lib/format";

export function MealCompletionDialog({ id, onClose, onRecorded }: {
  id: number; onClose: () => void; onRecorded: () => void;
}) {
  const [deduct, setDeduct] = useState(true);
  const key = useRef(crypto.randomUUID());
  const cache = useQueryClient();
  const query = useQuery({ queryKey: ["completion-review", id],
    queryFn: ({ signal }) => mealCompletionApi.review(id, signal), staleTime: 0 });
  const record = useMutation({
    mutationFn: () => mealCompletionApi.record(id, {
      request_key: key.current, revision: query.data!.revision, deduct,
    }),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ["cooking-session", id] });
      void cache.invalidateQueries({ queryKey: ["cooking-sessions"] });
      void cache.invalidateQueries({ queryKey: ["meal-history"] });
      void cache.invalidateQueries({ queryKey: ["inventory"] });
      onRecorded();
    },
  });
  const groups = [...new Map((query.data?.availability ?? []).map((line) => [line.group_key, line])).values()];
  return <Dialog open onClose={onClose} title="Review cooking and stock">
    {query.isPending && <p role="status">Loading current stock…</p>}
    {query.isError && <p role="alert">{query.error.message} <button onClick={() => void query.refetch()}>Retry</button></p>}
    {query.data && <>
      <p>Record {query.data.title}. Stock is checked again when you confirm.</p>
      <h3>Dish requirements</h3>
      <ul>{query.data.dishes.map((dish, index) => <li key={index}>{dish.title}
        <ul>{dish.lines.map((line) => <li key={line.ingredient_id}>
          {line.quantity === null ? "To taste" : formatQuantity(line.quantity, line.unit)} {line.unit} {line.item}
        </li>)}</ul>
      </li>)}</ul>
      <h3>Current inventory</h3>
      <ul>{groups.map((line) => <li key={line.group_key}>
        {line.item} · {line.status} {line.group_need !== null &&
          ` · need ${formatQuantity(line.group_need, line.group_unit)} ${line.group_unit}, available ${formatQuantity(line.group_have ?? 0, line.group_unit)}`}
      </li>)}</ul>
      {query.data.prepared.length > 0 && <><h3>Prepared stock</h3>
        <ul>{query.data.prepared.map((line) => <li key={line.key}>
          {line.title} · use {formatQuantity(line.requested, line.unit)} {line.unit} · {line.compatible ?
            `${formatQuantity(line.have_base, line.base_unit)} ${line.base_unit} available` : "unavailable"}
        </li>)}</ul></>}
      <label><input type="checkbox" checked={deduct} onChange={(e) => setDeduct(e.target.checked)} />
        Deduct available stock</label>
      {record.isError && <p role="alert">{record.error.message}
        <button onClick={() => { record.reset(); void query.refetch(); }}>Refresh review</button></p>}
      <p><button disabled={record.isPending} onClick={() => record.mutate()}>Confirm recording</button>
        <button disabled={record.isPending} onClick={onClose}>Cancel</button></p>
    </>}
  </Dialog>;
}
