import { useEffect, useState } from "react";
import { ApiError } from "../lib/apiError";
import { sendRecording } from "../api/recordingRetry";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { mealCompletionApi } from "../api/mealCompletion";
import { Dialog } from "../components";
import { formatQuantity } from "../lib/format";

const availabilityLabel: Record<string, string> = {
  ok: "Have it",
  short: "Short",
  missing: "Missing",
  to_taste: "To taste",
  have_uncertain: "Check what you have",
};

export function completionKey() {
  if (typeof globalThis.crypto?.randomUUID === "function")
    return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function")
    crypto.getRandomValues(bytes);
  else
    for (let i = 0; i < bytes.length; i++)
      bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function MealCompletionDialog({
  id,
  onClose,
  onRecorded,
  onConflict,
}: {
  id: number;
  onClose: () => void;
  onRecorded: () => void;
  onConflict: (message: string) => void;
}) {
  const [deduct, setDeduct] = useState(true);
  const [key] = useState(completionKey);
  const cache = useQueryClient();
  const query = useQuery({
    queryKey: ["completion-review", id],
    queryFn: ({ signal }) => mealCompletionApi.review(id, signal),
    staleTime: 0,
  });
  useEffect(() => {
    if (query.error instanceof ApiError && query.error.status === 409) {
      void cache.invalidateQueries({ queryKey: ["cooking-session", id] });
      onConflict(query.error.message);
    }
  }, [query.error, cache, id, onConflict]);
  const record = useMutation({
    mutationFn: () =>
      sendRecording(id, {
        kind: "full",
        body: {
          request_key: key,
          revision: query.data!.revision,
          deduct,
        },
      }),
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) {
        void cache.invalidateQueries({ queryKey: ["cooking-session", id] });
        onConflict(error.message);
      }
    },
    onSuccess: () => {
      for (const key of [
        ["cooking-session", id],
        ["cooking-sessions"],
        ["completion-review", id],
        ["meal-history"],
        ["inventory"],
        ["prepared-stock"],
      ]) {
        void cache.invalidateQueries({ queryKey: key });
      }
      onRecorded();
    },
  });
  const groups = [
    ...new Map(
      (query.data?.availability ?? []).map((line) => [line.group_key, line]),
    ).values(),
  ];
  return (
    <Dialog open onClose={onClose} title="Review cooking and stock">
      {query.isPending && <p role="status">Loading current stock…</p>}
      {query.isError && (
        <p role="alert">
          {query.error.message}{" "}
          <button onClick={() => void query.refetch()}>Retry</button>
        </p>
      )}
      {query.data && (
        <>
          <p>
            Record {query.data.title}. Stock is checked again when you confirm.
          </p>
          <h3>Dish requirements</h3>
          <ul>
            {query.data.dishes.map((dish, index) => (
              <li key={index}>
                {dish.title}
                <ul>
                  {dish.lines.map((line) => (
                    <li key={line.ingredient_id}>
                      {line.quantity === null
                        ? "To taste"
                        : formatQuantity(line.quantity, line.unit)}{" "}
                      {line.unit} {line.item}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
          <h3>Current inventory</h3>
          <ul>
            {groups.map((line) => (
              <li key={line.group_key}>
                {line.item} · {availabilityLabel[line.status]}{" "}
                {line.group_need !== null &&
                  ` · need ${formatQuantity(line.group_need, line.group_unit)} ${line.group_unit}`}
                {line.group_have !== null &&
                  (line.status !== "have_uncertain" || line.group_have > 0) &&
                  ` · available ${formatQuantity(line.group_have, line.group_unit)} ${line.group_unit}`}
              </li>
            ))}
          </ul>
          {query.data.prepared.length > 0 && (
            <>
              <h3>Prepared stock</h3>
              <ul>
                {query.data.prepared.map((line) => (
                  <li key={line.key}>
                    {line.title} · use{" "}
                    {formatQuantity(line.requested, line.unit)} {line.unit} ·{" "}
                    {line.compatible
                      ? ` ${formatQuantity(line.have_base, line.base_unit)} ${line.base_unit} available${line.have_base < line.need_base ? " · Short" : ""}`
                      : "unavailable"}
                    {line.dish_title && ` · for ${line.dish_title}`}
                  </li>
                ))}
              </ul>
            </>
          )}
          <label>
            <input
              type="checkbox"
              checked={deduct}
              onChange={(e) => setDeduct(e.target.checked)}
            />
            Deduct available stock
          </label>
          {record.isError && (
            <p role="alert">
              {record.error.message}{" "}
              {record.error instanceof ApiError &&
                (record.error.status === 0 || record.error.status >= 500) &&
                "Close this dialog to recover the recording."}
              <button
                onClick={() => {
                  record.reset();
                  void query.refetch();
                }}
              >
                Refresh review
              </button>
            </p>
          )}
          <p>
            <button
              disabled={
                record.isPending ||
                (record.isError &&
                  record.error instanceof ApiError &&
                  (record.error.status === 0 || record.error.status >= 500)) ||
                query.fetchStatus !== "idle" ||
                query.isError
              }
              onClick={() => record.mutate()}
            >
              Confirm recording
            </button>
            <button disabled={record.isPending} onClick={onClose}>
              Cancel
            </button>
          </p>
        </>
      )}
    </Dialog>
  );
}
