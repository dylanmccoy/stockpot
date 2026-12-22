import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "../lib/apiError";
import { sendRecording } from "../api/recordingRetry";
import { mealCompletionApi } from "../api/mealCompletion";
import { Dialog } from "../components";
import { completionKey } from "./MealCompletion";
import type { CompletionReview, RecordableComponent } from "../types";
import { formatQuantity } from "../lib/format";

type Draft = {
  selected: boolean;
  quantities: Record<number, string>;
  actual: string;
  used: string;
  retained: string;
};

function initial(component: RecordableComponent): Draft {
  return {
    selected: false,
    quantities: Object.fromEntries(
      component.lines.map((line) => [
        line.ingredient_id,
        line.quantity === null ? "" : String(line.quantity),
      ]),
    ),
    actual:
      component.expected_yield === null ? "" : String(component.expected_yield),
    used:
      component.expected_yield === null ? "" : String(component.expected_yield),
    retained: "0",
  };
}

function PartialForm({
  id,
  revision,
  components,
  review,
  fresh,
  onClose,
  onRecorded,
  onConflict,
}: {
  id: number;
  revision: number;
  components: RecordableComponent[];
  review: CompletionReview;
  fresh: boolean;
  onClose: () => void;
  onRecorded: () => void;
  onConflict: (message: string) => void;
}) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() =>
    Object.fromEntries(
      components.map((component) => [component.key, initial(component)]),
    ),
  );
  const [requestKey] = useState(completionKey);
  const [initialRevision] = useState(revision);
  const [deduct, setDeduct] = useState(true);
  const cache = useQueryClient();
  function select(key: string, selected: boolean) {
    setDrafts((previous) => {
      const next = { ...previous };
      const visit = (target: string) => {
        next[target] = { ...next[target], selected };
        for (const component of components) {
          if (selected && component.parent_key === target) visit(component.key);
          if (
            !selected &&
            component.key === target &&
            component.parent_key &&
            next[component.parent_key]?.selected
          )
            visit(component.parent_key);
        }
      };
      visit(key);
      return next;
    });
  }
  function update(key: string, changes: Partial<Draft>) {
    setDrafts((previous) => ({
      ...previous,
      [key]: { ...previous[key], ...changes },
    }));
  }
  const selected = components.filter(
    (component) => drafts[component.key].selected,
  );
  const valid =
    selected.length > 0 &&
    selected.every((component) => {
      const draft = drafts[component.key];
      const inputsValid = component.lines.every(
        (line) =>
          line.quantity === null ||
          (draft.quantities[line.ingredient_id] !== "" &&
            Number.isFinite(Number(draft.quantities[line.ingredient_id])) &&
            Number(draft.quantities[line.ingredient_id]) >= 0),
      );
      const values = [draft.actual, draft.used, draft.retained].map(Number);
      return (
        inputsValid &&
        (!component.yield_unit ||
          (draft.actual === "" &&
            draft.used === "" &&
            Number(draft.retained) === 0) ||
          (values.every(Number.isFinite) &&
            values[0] > 0 &&
            values[1] >= 0 &&
            values[2] >= 0 &&
            values[1] + values[2] <= values[0] + 1e-9))
      );
    });
  const stockGroups = new Map<
    string,
    {
      item: string;
      unit: string;
      have: number | null;
      need: number;
      uncertain: boolean;
    }
  >();
  for (const component of selected) {
    for (const line of component.lines) {
      const stock = review.availability.find(
        (entry) => entry.ingredient_id === line.ingredient_id,
      );
      if (!stock || line.quantity === null) continue;
      const group = stockGroups.get(stock.group_key) ?? {
        item: line.item,
        unit: stock.group_unit,
        have: stock.group_have,
        need: 0,
        uncertain: stock.status === "have_uncertain",
      };
      group.need +=
        Number(drafts[component.key].quantities[line.ingredient_id]) *
        (line.base_factor ?? 1);
      stockGroups.set(stock.group_key, group);
    }
  }
  const selectedStockKeys = new Set(
    selected.flatMap((component) => component.stock_keys),
  );
  const stockRemaining = new Map<number, number>();
  for (const line of review.prepared) {
    if (line.stock_id !== null && !stockRemaining.has(line.stock_id))
      stockRemaining.set(line.stock_id, line.have_base);
  }
  const preparedPreview = new Map<string, number>();
  for (const line of review.prepared) {
    if (!selectedStockKeys.has(line.key)) continue;
    const have =
      line.stock_id === null ? 0 : (stockRemaining.get(line.stock_id) ?? 0);
    preparedPreview.set(line.key, have);
    if (line.stock_id !== null && line.compatible)
      stockRemaining.set(line.stock_id, Math.max(0, have - line.need_base));
  }
  const mutation = useMutation({
    mutationFn: () =>
      sendRecording(id, {
        kind: "partial",
        body: {
          request_key: requestKey,
          revision,
          deduct,
          components: selected.map((component) => {
            const draft = drafts[component.key];
            return {
              key: component.key,
              quantities: Object.fromEntries(
                component.lines.map((line) => [
                  line.ingredient_id,
                  line.quantity === null
                    ? null
                    : Number(draft.quantities[line.ingredient_id]),
                ]),
              ),
              ...(component.yield_unit && draft.actual !== ""
                ? {
                    actual: Number(draft.actual),
                    used_now: Number(draft.used),
                    retained: Number(draft.retained),
                  }
                : {}),
            };
          }),
        },
      }),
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
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) {
        void cache.invalidateQueries({ queryKey: ["cooking-session", id] });
        onConflict(error.message);
      }
    },
  });
  return (
    <>
      <p>
        Select finished components. Linked preparations are included when their
        parent is selected. Review actual inputs and any retained output before
        recording.
      </p>
      {!components.length && <p>All components have been recorded.</p>}
      {components.map((component) => {
        const draft = drafts[component.key];
        return (
          <fieldset
            key={component.key}
            disabled={
              mutation.isPending || !fresh || revision !== initialRevision
            }
          >
            <legend>
              <label>
                <input
                  type="checkbox"
                  disabled={
                    mutation.isPending || !fresh || revision !== initialRevision
                  }
                  checked={draft.selected}
                  onChange={(event) =>
                    select(component.key, event.target.checked)
                  }
                />{" "}
                {component.label || component.title}
              </label>
            </legend>
            {draft.selected && (
              <>
                {component.lines.map((line) => (
                  <p key={line.ingredient_id}>
                    {line.quantity === null ? (
                      <span>{line.item} · to taste</span>
                    ) : (
                      <label>
                        {line.item} {line.unit && `(${line.unit})`}{" "}
                        <input
                          type="number"
                          min="0"
                          step="any"
                          aria-invalid={
                            draft.quantities[line.ingredient_id] === "" ||
                            Number(draft.quantities[line.ingredient_id]) < 0
                          }
                          aria-describedby={`input-${line.ingredient_id}`}
                          value={draft.quantities[line.ingredient_id]}
                          onChange={(event) =>
                            update(component.key, {
                              quantities: {
                                ...draft.quantities,
                                [line.ingredient_id]: event.target.value,
                              },
                            })
                          }
                        />
                      </label>
                    )}
                    <span
                      id={`input-${line.ingredient_id}`}
                      className="sr-only"
                    >
                      Enter a nonnegative quantity.
                    </span>
                  </p>
                ))}
                {review.prepared
                  .filter((line) => component.stock_keys.includes(line.key))
                  .map((line) => (
                    <p key={line.key}>
                      {line.title} · requested{" "}
                      {formatQuantity(line.requested, line.unit)} {line.unit} ·
                      {line.compatible
                        ? ` available ${formatQuantity(preparedPreview.get(line.key) ?? 0, line.base_unit)} ${line.base_unit}`
                        : " unavailable"}
                    </p>
                  ))}
                {component.yield_unit && (
                  <div>
                    <p>
                      <label>
                        Actual yield ({component.yield_unit}){" "}
                        <input
                          type="number"
                          min="0"
                          step="any"
                          value={draft.actual}
                          aria-invalid={
                            draft.actual !== "" && Number(draft.actual) <= 0
                          }
                          aria-describedby={`yield-${component.key}`}
                          onChange={(event) =>
                            update(component.key, {
                              actual: event.target.value,
                            })
                          }
                        />
                      </label>
                    </p>
                    <p>
                      <label>
                        Used for this meal ({component.yield_unit}){" "}
                        <input
                          type="number"
                          min="0"
                          step="any"
                          value={draft.used}
                          aria-invalid={
                            Number(draft.used) < 0 ||
                            Number(draft.used) + Number(draft.retained) >
                              Number(draft.actual) + 1e-9
                          }
                          aria-describedby={`yield-${component.key}`}
                          onChange={(event) =>
                            update(component.key, { used: event.target.value })
                          }
                        />
                      </label>
                    </p>
                    <p>
                      <label>
                        Retain for stock ({component.yield_unit}){" "}
                        <input
                          type="number"
                          min="0"
                          step="any"
                          value={draft.retained}
                          aria-invalid={
                            Number(draft.retained) < 0 ||
                            Number(draft.used) + Number(draft.retained) >
                              Number(draft.actual) + 1e-9
                          }
                          aria-describedby={`yield-${component.key}`}
                          onChange={(event) =>
                            update(component.key, {
                              retained: event.target.value,
                            })
                          }
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          update(component.key, {
                            retained: String(
                              Math.max(
                                0,
                                Number(draft.actual) - Number(draft.used),
                              ),
                            ),
                          })
                        }
                      >
                        Use surplus
                      </button>
                    </p>
                    <p id={`yield-${component.key}`}>
                      Used and retained amounts together cannot exceed actual
                      yield.
                    </p>
                  </div>
                )}
              </>
            )}
          </fieldset>
        );
      })}
      {stockGroups.size > 0 && (
        <section aria-label="Current stock for selected inputs">
          <h3>Current stock for selected inputs</h3>
          <ul>
            {Array.from(stockGroups.entries()).map(([key, group]) => (
              <li key={key}>
                {group.item} · need {formatQuantity(group.need, group.unit)}{" "}
                {group.unit} ·
                {group.uncertain
                  ? " check incompatible stock"
                  : ` available ${formatQuantity(group.have ?? 0, group.unit)} ${group.unit}`}
                {!group.uncertain &&
                  group.need > (group.have ?? 0) &&
                  " · Short"}
              </li>
            ))}
          </ul>
        </section>
      )}
      {revision !== initialRevision && (
        <p role="alert">
          This session changed. Close and reopen the review to use the current
          state.
        </p>
      )}
      {selected.length > 0 && !valid && (
        <p role="alert">
          Check input quantities and ensure used plus retained does not exceed
          actual yield.
        </p>
      )}
      <label>
        <input
          type="checkbox"
          checked={deduct}
          onChange={(event) => setDeduct(event.target.checked)}
        />{" "}
        Deduct available stock
      </label>
      {mutation.isError && (
        <p role="alert">
          {mutation.error.message}{" "}
          {mutation.error instanceof ApiError &&
            (mutation.error.status === 0 || mutation.error.status >= 500) &&
            "Close this dialog to recover the recording."}{" "}
          <button onClick={onClose}>Close and reload</button>
        </p>
      )}
      <p>
        <button
          disabled={
            !valid ||
            !fresh ||
            revision !== initialRevision ||
            mutation.isPending ||
            (mutation.isError &&
              mutation.error instanceof ApiError &&
              (mutation.error.status === 0 || mutation.error.status >= 500))
          }
          onClick={() => mutation.mutate()}
        >
          Confirm partial recording
        </button>
        <button disabled={mutation.isPending} onClick={onClose}>
          Cancel
        </button>
      </p>
    </>
  );
}

export function PartialCompletionDialog({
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
  const query = useQuery({
    queryKey: ["completion-review", id],
    queryFn: ({ signal }) => mealCompletionApi.review(id, signal),
    staleTime: 0,
  });
  return (
    <Dialog open onClose={onClose} title="Record finished components">
      {query.isPending && <p role="status">Loading components…</p>}
      {query.isError && (
        <p role="alert">
          {query.error.message}{" "}
          <button onClick={() => void query.refetch()}>Retry</button>
        </p>
      )}
      {query.data && !query.isFetchedAfterMount && (
        <p role="status">Refreshing components…</p>
      )}
      {query.data && query.isFetchedAfterMount && (
        <PartialForm
          key={id}
          id={id}
          revision={query.data.revision}
          onConflict={onConflict}
          components={query.data.components ?? []}
          review={query.data}
          fresh={query.fetchStatus === "idle" && !query.isError}
          onClose={onClose}
          onRecorded={onRecorded}
        />
      )}
    </Dialog>
  );
}
