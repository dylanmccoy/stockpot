import { useEffect, useState } from "react";
import {
  readPrivateDraft,
  removePrivateDraft,
  writePrivateDraft,
} from "./draftStorage";
import { RequestError } from "./api";
import { mergeValue, type DraftConflict } from "./draftMerge";
import { exact, readable } from "./readableAmount";
import { usePanelRequest } from "./usePanelRequest";

export type GroceryLine = {
  id: string;
  food_id: string | null;
  food: string;
  original: string;
  unit: string | null;
  state?: string;
  available_defaults?: Array<{ unit: string; size: string; version: number }>;
  default_version?: number;
  remembered_size?: string | null;
  required_shortfall?: string;
  optional_shortfall?: string;
  shortfall: string | null;
  package_size: string | null;
  packages: number | null;
  package_origin?: string;
  package_reason?: string;
  purchase_amount: string | null;
  selected: boolean;
  optional: boolean;
  estimated: boolean;
  uncertain: boolean;
  tracking?: "quantity" | "presence" | "always" | "untracked" | null;
  received_packages?: number;
  received_amount?: string;
  outstanding?: boolean;
  outstanding_packages?: number | null;
  outstanding_amount?: string | null;
  received_purchases?: Array<{
    received_purchase_id: string;
    packages: number | null;
    amount: string | null;
  }>;
};
export type GroceryDraft = {
  id: string;
  recipe_id: string;
  revision_id: string;
  plan_version: number;
  version: number;
  lines: GroceryLine[];
};
export type GrocerySummary = Pick<
  GroceryDraft,
  "id" | "plan_version" | "version"
> & { created_at: string };

type Edit = {
  selected: boolean;
  mode: "package" | "amount";
  size: string;
  count: string;
  amount: string;
  unit: string;
  remember: boolean;
};
function editsFor(draft: GroceryDraft): Record<string, Edit> {
  return Object.fromEntries(
    draft.lines.map((line) => [
      line.id,
      {
        selected: line.selected,
        mode: line.package_size ? "package" : "amount",
        size: readable(line.package_size ?? "", line.unit),
        count: line.packages ? String(line.packages) : "",
        amount: readable(line.purchase_amount ?? "", line.unit),
        unit: line.unit ?? "",
        remember: false,
      },
    ]),
  );
}

export function GroceryDraftPanel({
  initial,
  onClose,
}: {
  initial: GroceryDraft;
  onClose: () => void;
}) {
  const [token] = useState(() => sessionStorage.getItem("platform-token"));
  const scope = "grocery:" + initial.id;
  const [restored] = useState(() =>
    readPrivateDraft<{
      draft: GroceryDraft;
      edits: Record<string, Edit>;
      conflicts?: DraftConflict[];
      received?: Record<string, string>;
    }>(scope, String(initial.version), token),
  );
  const [draft, setDraft] = useState(restored?.value.draft ?? initial);
  const [edits, setEdits] = useState(
    () => restored?.value.edits ?? editsFor(initial),
  );
  const [latest, setLatest] = useState<GroceryDraft | null>(
    restored && restored.revision !== String(initial.version) ? initial : null,
  );
  const [stale, setStale] = useState(false);
  const {
    read,
    write,
    run: runOnce,
    busy,
    error,
    setError,
  } = usePanelRequest();
  const [notice, setNotice] = useState("");
  const [conflicts, setConflicts] = useState<DraftConflict[]>(
    () => restored?.value.conflicts ?? [],
  );
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [received, setReceived] = useState<Record<string, string>>(
    () => restored?.value.received ?? {},
  );
  useEffect(() => {
    if (!token || token !== sessionStorage.getItem("platform-token")) return;
    const revision = String(draft.version);
    if (
      JSON.stringify(edits) === JSON.stringify(editsFor(draft)) &&
      !latest &&
      !conflicts.length &&
      !Object.keys(received).length
    )
      removePrivateDraft(scope, revision);
    else
      writePrivateDraft(scope, revision, token, {
        draft,
        edits,
        conflicts,
        received,
      });
  }, [draft, edits, latest, scope, token, conflicts, received]);
  function update(id: string, patch: Partial<Edit>) {
    setEdits((old) => ({ ...old, [id]: { ...old[id], ...patch } }));
    setNotice("");
  }
  const run = (action: () => Promise<void>) =>
    runOnce(async () => {
      setNotice("");
      try {
        await action();
      } catch (e) {
        if (e instanceof RequestError && e.status === 409) setStale(true);
        throw e;
      }
    });
  /** Forgets this tab's draft once a save has replaced it. */
  const forget = () => removePrivateDraft(scope, String(draft.version));
  async function save() {
    const lines = draft.lines.map((line) => {
      const e = edits[line.id];
      const currentDefault = line.available_defaults?.find(
        (d) => d.unit === e.unit,
      );
      return {
        id: line.id,
        selected: e.selected,
        unit: e.unit || null,
        package_size:
          e.mode === "package"
            ? exact(e.size, line.package_size, line.unit) || null
            : null,
        packages: e.mode === "package" && e.count ? Number(e.count) : null,
        purchase_amount:
          e.mode === "amount"
            ? exact(e.amount, line.purchase_amount, line.unit) || null
            : null,
        remember_size: e.mode === "package" && e.remember,
        default_version:
          e.mode === "package" && e.remember
            ? (currentDefault?.version ?? line.default_version ?? 0)
            : null,
      };
    });
    const next = await write<GroceryDraft>(
      "/groceries/" + draft.id,
      "PUT",
      { version: draft.version, lines },
      forget,
    );
    if (!next) return;
    setDraft(next);
    setEdits(editsFor(next));
    setReceived({});
    setStale(false);
    setLatest(null);
    setNotice(
      Object.keys(received).length
        ? "Grocery list saved. Review quantities before receiving."
        : "Grocery list saved.",
    );
  }
  // Receiving uses the saved purchase details.
  const unsavedSelection = draft.lines.some(
    (line) => edits[line.id]?.selected !== line.selected,
  );
  const unsavedEdits =
    JSON.stringify(edits) !== JSON.stringify(editsFor(draft));
  function outstandingAmount(line: GroceryLine) {
    return line.outstanding_amount ?? line.purchase_amount ?? "";
  }
  function receiveDefault(line: GroceryLine) {
    if (line.package_size)
      return String(line.outstanding_packages ?? line.packages ?? 0);
    return readable(outstandingAmount(line), line.unit);
  }
  // Presence lines carry no unit or amount. A line whose tracking changed since it was drafted is flagged, not shown as presence.
  function isPresence(line: GroceryLine) {
    return (
      line.tracking === "presence" &&
      !line.unit &&
      !line.package_size &&
      !line.purchase_amount
    );
  }
  function trackingChanged(line: GroceryLine) {
    return line.tracking === "presence" && !isPresence(line);
  }
  function outstandingLabel(line: GroceryLine) {
    if (!line.package_size)
      return (
        readable(line.outstanding_amount ?? "unspecified", line.unit) +
        " " +
        (line.unit ?? "")
      );
    const packages = line.outstanding_packages ?? 0;
    return (
      packages +
      (packages === 1 ? " package · " : " packages · ") +
      readable(line.outstanding_amount ?? "0", line.unit) +
      " " +
      (line.unit ?? "")
    );
  }
  async function receive() {
    const checked = draft.lines.filter((line) => line.selected);
    const lines = checked.map((line) => {
      if (isPresence(line)) return { id: line.id };
      const value = received[line.id] ?? receiveDefault(line);
      return line.package_size
        ? { id: line.id, packages: Number(value) }
        : {
            id: line.id,
            amount: exact(value, outstandingAmount(line), line.unit),
          };
    });
    const next = await write<
      GroceryDraft & { skipped?: Array<{ food: string; reason: string }> }
    >(
      "/groceries/" + draft.id + "/receive",
      "POST",
      { version: draft.version, lines },
      forget,
    );
    if (!next) return;
    const skipped = next.skipped ?? [];
    setDraft(next);
    setEdits(editsFor(next));
    setReceived({});
    setNotice(
      skipped.length
        ? "Purchases received. Left outstanding: " +
            skipped
              .map((item) => item.food + " (" + item.reason + ")")
              .join("; ")
        : "Purchases received. Outstanding items stay on the list.",
    );
  }
  async function remove() {
    const done = await write(
      "/groceries/" + draft.id,
      "DELETE",
      { version: draft.version },
      forget,
    );
    if (!done) return;
    onClose();
  }
  async function reload() {
    const next = await read<GroceryDraft>("/groceries/" + draft.id);
    if (!next) return;
    forget();
    setDraft(next);
    setEdits(editsFor(next));
    setReceived({});
    setConflicts([]);
    setStale(false);
    setLatest(null);
    setNotice("Grocery list reloaded.");
  }
  return (
    <section aria-label="Grocery list" className="grocery-draft">
      <h4>Grocery list</h4>
      <p>
        Needs are preserved separately from purchase sizes. Selection marks
        purchase intent. Stock changes only when checked purchases are received.
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!!conflicts.length && (
        <section aria-label="Merged grocery conflicts">
          <p>
            Independent changes were merged. Your values were kept where both
            versions changed.
          </p>
          <ul>
            {conflicts.map((c) => (
              <li key={c.label}>
                {c.label} · Yours {c.local} · Latest {c.remote}
              </li>
            ))}
          </ul>
          <button onClick={() => setConflicts([])}>
            Acknowledge conflict summary
          </button>
        </section>
      )}
      {latest && (
        <section aria-label="Latest grocery list">
          <h5>Latest saved list · version {latest.version}</h5>
          <ul>
            {latest.lines.map((line) => (
              <li key={line.id}>
                {line.food} ·{" "}
                {readable(
                  line.purchase_amount ?? "No purchase amount",
                  line.unit,
                )}{" "}
                {line.unit}
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => {
              removePrivateDraft(scope, String(draft.version));
              const before = editsFor(draft);
              const merged = editsFor(latest);
              const found: DraftConflict[] = [];
              for (const line of latest.lines) {
                const id = line.id;
                if (!before[id] || !edits[id]) continue;
                const original = before[id],
                  local = edits[id],
                  remote = merged[id];
                const result = { ...remote };
                for (const field of Object.keys(remote) as Array<keyof Edit>) {
                  Object.assign(result, {
                    [field]: mergeValue(
                      original[field],
                      local[field],
                      remote[field],
                      line.food + " · " + field,
                      found,
                    ),
                  });
                }
                merged[id] = result;
              }
              for (const line of draft.lines)
                if (
                  !merged[line.id] &&
                  JSON.stringify(edits[line.id]) !==
                    JSON.stringify(before[line.id])
                )
                  found.push({
                    label: line.food,
                    local: "Edited",
                    remote: "Removed",
                  });
              setEdits(merged);
              setConflicts(found);
              setReceived({});
              setDraft(latest);
              setLatest(null);
              setStale(false);
              setError("");
            }}
          >
            Keep my edits against latest list
          </button>
          <button
            type="button"
            onClick={() => {
              removePrivateDraft(scope, String(draft.version));
              setDraft(latest);
              setEdits(editsFor(latest));
              setReceived({});
              setConflicts([]);
              setLatest(null);
              setStale(false);
              setError("");
            }}
          >
            Use latest list
          </button>
        </section>
      )}
      {stale && !latest && (
        <p role="status">
          Your edits are unsynced.{" "}
          <button
            type="button"
            onClick={() =>
              void run(async () => {
                const next = await read<GroceryDraft>("/groceries/" + draft.id);
                if (next) setLatest(next);
              })
            }
          >
            Compare latest list
          </button>
        </p>
      )}
      <fieldset disabled={busy}>
        <legend>Purchase suggestions</legend>
        {!draft.lines.length && <p>No purchases suggested.</p>}
        {draft.lines.map((line) => {
          const e = edits[line.id];
          if (!e) return null;
          const remembered =
            line.available_defaults?.find((d) => d.unit === e.unit)?.size ??
            line.remembered_size;
          return (
            <fieldset key={line.id}>
              <legend>{line.food}</legend>
              <label>
                <input
                  type="checkbox"
                  checked={e.selected}
                  onChange={(v) =>
                    update(line.id, { selected: v.target.checked })
                  }
                />{" "}
                Mark for purchase
              </label>
              <p>
                {line.shortfall
                  ? "Shortfall " +
                    readable(line.shortfall, line.unit) +
                    " " +
                    (line.unit ?? "")
                  : "Quantity unresolved"}
                {line.optional && " · Optional"}
                {line.estimated && " · Estimated"}
                {line.uncertain && " · Uncertain"}
              </p>
              {line.required_shortfall &&
                line.optional_shortfall &&
                line.required_shortfall !== "0" &&
                line.optional_shortfall !== "0" && (
                  <p>
                    Required {readable(line.required_shortfall, line.unit)}{" "}
                    {line.unit} · Optional{" "}
                    {readable(line.optional_shortfall, line.unit)} {line.unit}
                  </p>
                )}
              {line.package_reason && (
                <p>Package suggestion · {line.package_reason}</p>
              )}
              {remembered && (
                <p>
                  Remembered package · {readable(remembered, e.unit)} {e.unit}
                </p>
              )}
              <p>Source · {line.original}</p>
              {!line.unit && (
                <label>
                  Purchase unit
                  <select
                    value={e.unit}
                    onChange={(v) => update(line.id, { unit: v.target.value })}
                  >
                    <option value="">Choose unit</option>
                    {[
                      "g",
                      "ml",
                      "unit",
                      "clove",
                      "bulb",
                      "can",
                      "jar",
                      "bunch",
                      "bag",
                      "bottle",
                      "box",
                      "package",
                    ].map((u) => (
                      <option key={u}>{u}</option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                Purchase method
                <select
                  value={e.mode}
                  onChange={(v) =>
                    update(line.id, { mode: v.target.value as Edit["mode"] })
                  }
                >
                  <option value="amount">Amount</option>
                  <option value="package">Packages</option>
                </select>
              </label>
              {e.mode === "package" ? (
                <>
                  <label>
                    Package size {e.unit && "(" + e.unit + ")"}
                    <input
                      value={e.size}
                      onChange={(v) =>
                        update(line.id, { size: v.target.value })
                      }
                    />
                  </label>
                  <label>
                    Package count
                    <input
                      type="number"
                      min="1"
                      step="1"
                      value={e.count}
                      placeholder="Round up automatically"
                      onChange={(v) =>
                        update(line.id, { count: v.target.value })
                      }
                    />
                  </label>
                  {line.food_id && (
                    <label>
                      <input
                        type="checkbox"
                        checked={e.remember}
                        onChange={(v) =>
                          update(line.id, { remember: v.target.checked })
                        }
                      />{" "}
                      Remember package size for this food
                    </label>
                  )}
                </>
              ) : (
                <label>
                  Purchase amount {e.unit && "(" + e.unit + ")"}
                  <input
                    value={e.amount}
                    onChange={(v) =>
                      update(line.id, { amount: v.target.value })
                    }
                  />
                </label>
              )}
              {line.purchase_amount && (
                <p>
                  Saved purchase · {readable(line.purchase_amount, line.unit)}{" "}
                  {line.unit}
                  {line.packages && " · " + line.packages + " packages"}
                </p>
              )}
              {line.received_purchases?.length ? (
                <p>
                  {line.outstanding
                    ? "Still outstanding · " + outstandingLabel(line)
                    : "Received in full"}
                </p>
              ) : null}
            </fieldset>
          );
        })}
        {draft.lines.some((line) => line.selected) && (
          <fieldset>
            <legend>Receive checked purchases</legend>
            {unsavedSelection ? (
              <p>Save the selection before receiving.</p>
            ) : (
              unsavedEdits && <p>Save purchase edits before receiving.</p>
            )}
            {draft.lines
              .filter((line) => line.selected)
              .map((line) => {
                const value = received[line.id] ?? receiveDefault(line);
                return (
                  <div key={line.id}>
                    {trackingChanged(line) ? (
                      <p role="alert">
                        {line.food} · tracking changed; reload the list before
                        receiving
                      </p>
                    ) : isPresence(line) ? (
                      <p>{line.food} · marks available</p>
                    ) : (
                      <label>
                        {line.package_size
                          ? "Packages received · " + line.food
                          : "Amount received " +
                            (line.unit ?? "") +
                            " · " +
                            line.food}
                        <input
                          type={line.package_size ? "number" : "text"}
                          min={line.package_size ? "1" : undefined}
                          step={line.package_size ? "1" : undefined}
                          value={value}
                          onChange={(v) =>
                            setReceived((old) => ({
                              ...old,
                              [line.id]: v.target.value,
                            }))
                          }
                        />
                      </label>
                    )}
                    <p>
                      {isPresence(line)
                        ? "Not received yet"
                        : "Outstanding " + outstandingLabel(line)}
                    </p>
                  </div>
                );
              })}
            <button
              type="button"
              disabled={unsavedEdits || stale || !!latest || !!conflicts.length}
              onClick={() => void run(receive)}
            >
              Receive checked purchases
            </button>
          </fieldset>
        )}
        {draft.lines.some((line) => line.received_purchases?.length) && (
          <p>
            Received purchases so far ·{" "}
            {draft.lines.reduce(
              (n, line) => n + (line.received_purchases?.length ?? 0),
              0,
            )}
          </p>
        )}
        <button
          type="button"
          disabled={stale || !!latest || !!conflicts.length}
          onClick={() => void run(save)}
        >
          Save grocery list
        </button>
        <button
          type="button"
          disabled={!!conflicts.length}
          onClick={() => void run(reload)}
        >
          Reload grocery list
        </button>
        {draft.lines.some((line) => line.received_purchases?.length) ? (
          <p>Received purchases keep this list as stock history.</p>
        ) : confirmDelete ? (
          <>
            <p>Remove this grocery list?</p>
            <button type="button" onClick={() => void run(remove)}>
              Confirm remove list
            </button>
            <button type="button" onClick={() => setConfirmDelete(false)}>
              Cancel removal
            </button>
          </>
        ) : (
          <button type="button" onClick={() => setConfirmDelete(true)}>
            Remove grocery list
          </button>
        )}
        <button type="button" onClick={onClose}>
          Close grocery list
        </button>
      </fieldset>
    </section>
  );
}
