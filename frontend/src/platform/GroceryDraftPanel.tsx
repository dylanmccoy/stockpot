import { useEffect, useRef, useState } from "react";
import { mergeValue, sameValue, type DraftConflict } from "./draftMerge";
import {
  dinnerOf,
  GroceryDishes,
  GroceryUses,
  type GroceryMeal,
} from "./GroceryMeal";
import type { Contribution } from "./mealApi";
import { exact, readable } from "./readableAmount";
import { usePanelRequest, whyRefused } from "./usePanelRequest";
import { useRecoverableDraft } from "./useRecoverableDraft";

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
  /** The line names a package that could not be worked out. */
  unread_package?: boolean;
  /** On a meal's list, every line of the dinner that uses this food. */
  contributions?: Contribution[];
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
/** A recipe's list names its plan. A meal's names the dinner instead. */
export type GroceryDraft = {
  id: string;
  recipe_id: string | null;
  revision_id: string | null;
  plan_version: number | null;
  meal: GroceryMeal | null;
  version: number;
  lines: GroceryLine[];
};
export type GrocerySummary = Pick<
  GroceryDraft,
  "id" | "plan_version" | "version"
> & {
  created_at: string;
  meal:
    | (Pick<GroceryMeal, "id" | "version" | "name"> & { dish_titles: string[] })
    | null;
};

/** Replies can arrive out of order, so an older version never replaces a newer one. */
export const newest = (held: GroceryDraft | null, next: GroceryDraft) =>
  held?.id === next.id && held.version > next.version ? held : next;

/** Tells the lines apart by food. Lines for the same food are numbered. */
function lineNames(lines: GroceryLine[]): Record<string, string> {
  return Object.fromEntries(
    lines.map((line, i) => {
      const same = (other: GroceryLine) => other.food === line.food;
      const number = lines.slice(0, i + 1).filter(same).length;
      return [
        line.id,
        line.food + (lines.filter(same).length > 1 ? ` (${number})` : ""),
      ];
    }),
  );
}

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

/** What a cook changes in a list, with the list it was changed in. */
type Work = {
  list: GroceryDraft;
  edits: Record<string, Edit>;
  /** Amounts typed for receiving. They belong to one saved version. */
  received: Record<string, string>;
  conflicts: DraftConflict[];
};
const untouched = (list: GroceryDraft): Work => ({
  list,
  edits: editsFor(list),
  received: {},
  conflicts: [],
});

/** The edits made since `base`, moved onto another version of the list. */
function rebase(work: Work, latest: GroceryDraft, base: Work): Work {
  const before = base.edits;
  const merged = editsFor(latest);
  const conflicts: DraftConflict[] = [];
  for (const line of latest.lines) {
    const id = line.id;
    if (!before[id] || !work.edits[id]) continue;
    const original = before[id],
      local = work.edits[id],
      remote = merged[id];
    const result = { ...remote };
    for (const field of Object.keys(remote) as Array<keyof Edit>) {
      Object.assign(result, {
        [field]: mergeValue(
          original[field],
          local[field],
          remote[field],
          line.food + " · " + field,
          conflicts,
        ),
      });
    }
    merged[id] = result;
  }
  for (const line of work.list.lines)
    if (!merged[line.id] && !sameValue(work.edits[line.id], before[line.id]))
      conflicts.push({
        label: line.food,
        local: "Edited",
        remote: "Removed",
      });
  // A copy of the same version has the same purchases, so what was typed for them still fits.
  const received = latest.version === work.list.version ? work.received : {};
  return { list: latest, edits: merged, received, conflicts };
}

/** The saved purchase details that `work` asks for. */
function purchases({ list, edits }: Work) {
  return list.lines.map((line) => {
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
}

export function GroceryDraftPanel({
  initial,
  onChange,
  onClose,
}: {
  /**
   * The newest version the parent holds. It takes the place of an older one here, or of
   * one the server called out of date. Unsaved edits stay on screen beside it.
   */
  initial: GroceryDraft;
  /**
   * A list the server confirmed, or null once it is removed. Called even if the panel has
   * closed since. Replies can arrive out of order, so keep the newest and open that.
   */
  onChange: (list: GroceryDraft | null) => void;
  onClose: () => void;
}) {
  const {
    read,
    write,
    run: runOnce,
    busy,
    error,
    setError,
  } = usePanelRequest();
  /** The last copy given to the parent or taken from it, so neither is news again. */
  const seen = useRef<GroceryDraft | null>(null);
  function report(list: GroceryDraft | null) {
    seen.current = list;
    onChange(list);
  }
  const work = useRecoverableDraft<GroceryDraft, Work>({
    scope: (list) => "grocery:" + list.id,
    revision: (list) => String(list.version),
    value: untouched,
    prepare: (value) => value,
    // A save adds nothing to name. Fields left alone since take the server's form.
    adopt: (value, sent, saved) => ({
      ...rebase(value, saved.list, sent),
      received: value.received,
      conflicts: value.conflicts,
    }),
    merge: rebase,
    send: ({ id, value }) =>
      write<GroceryDraft>(
        "/groceries/" + value.list.id,
        "PUT",
        {
          operation_id: id,
          version: value.list.version,
          lines: purchases(value),
        },
        report,
      ),
  });
  const [stale, setStale] = useState(false);
  const [notice, setNotice] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const run = (action: () => Promise<void>) =>
    runOnce(async () => {
      setNotice("");
      try {
        await action();
      } catch (e) {
        if (whyRefused(e)?.stale) setStale(true);
        throw e;
      }
    });
  const { open, start, review, latest, changed, unconfirmed } = work;
  const [first] = useState(initial);
  useEffect(() => {
    const confirming = open(first);
    if (confirming) void runOnce(async () => void (await confirming));
  }, [first, open, runOnce]);
  const known = latest ?? work.record;
  useEffect(() => {
    if (!known || initial === seen.current) return;
    seen.current = initial;
    if (initial.version < known.version) return;
    if (initial.version === known.version && !stale) return;
    if (changed || unconfirmed) review(initial);
    else {
      start(initial);
      setStale(false);
      setError("");
    }
  }, [initial, known, stale, changed, unconfirmed, review, start, setError]);
  if (!work.value)
    return (
      <section aria-label="Grocery list" className="grocery-draft">
        <h4>Grocery list</h4>
        <button type="button" onClick={onClose}>
          Close grocery list
        </button>
      </section>
    );

  const { list: draft, edits, received, conflicts } = work.value;
  const names = lineNames(draft.lines);
  const amend = (patch: Partial<Work>) =>
    work.change({ ...work.value!, ...patch });
  function update(id: string, patch: Partial<Edit>) {
    amend({ edits: { ...edits, [id]: { ...edits[id], ...patch } } });
    setNotice("");
  }
  /** Shows what the server confirmed, and forgets this tab's draft of it. */
  function accept(next: GroceryDraft) {
    start(next);
    report(next);
    setStale(false);
  }
  async function save() {
    const typed = Object.keys(received).length;
    const outcome = await work.save();
    if (!outcome) return;
    setStale(false);
    setNotice(
      outcome.edited
        ? "Your earlier save is confirmed. Compare the latest list to keep your later edits."
        : typed
          ? "Grocery list saved. Review quantities before receiving."
          : "Grocery list saved.",
    );
  }
  // Receiving uses the saved purchase details.
  const unsavedSelection = draft.lines.some(
    (line) => edits[line.id]?.selected !== line.selected,
  );
  const unsavedEdits = !sameValue(edits, editsFor(draft));
  const undecided = stale || !!latest || !!conflicts.length;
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
    const used = work.value!;
    const checked = draft.lines.filter((line) => line.selected);
    const lines = checked.map((line) => {
      // What this copy says about the food, so the server can tell when it is out of date.
      const read = {
        id: line.id,
        default_version: line.default_version,
        tracking: line.tracking,
      };
      if (isPresence(line)) return read;
      const value = received[line.id] ?? receiveDefault(line);
      return line.package_size
        ? { ...read, packages: Number(value) }
        : {
            ...read,
            amount: exact(value, outstandingAmount(line), line.unit),
          };
    });
    const next = await write<
      GroceryDraft & { skipped?: Array<{ food: string; reason: string }> }
    >(
      "/groceries/" + draft.id + "/receive",
      "POST",
      { version: draft.version, lines },
      (saved) => {
        work.spent(used);
        report(saved);
      },
    );
    if (!next) return;
    start(next);
    setStale(false);
    const skipped = next.skipped ?? [];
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
    await write(
      "/groceries/" + draft.id,
      "DELETE",
      { version: draft.version },
      () => {
        work.discard();
        report(null);
      },
    );
  }
  async function reload() {
    const next = await read<GroceryDraft>("/groceries/" + draft.id);
    if (!next) return;
    accept(next);
    setNotice("Grocery list reloaded.");
  }
  return (
    <section aria-label="Grocery list" className="grocery-draft">
      <h4>Grocery list{draft.meal && " for " + dinnerOf(draft.meal)}</h4>
      {draft.meal && <GroceryDishes meal={draft.meal} />}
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
          <button onClick={() => amend({ conflicts: [] })}>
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
              report(work.keep()!);
              setStale(false);
              setError("");
            }}
          >
            Keep my edits against latest list
          </button>
          <button
            type="button"
            onClick={() => {
              accept(latest);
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
                if (next) work.review(next);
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
          const name = names[line.id];
          const inUnit = e.unit && "(" + e.unit + ")";
          const remembered =
            line.available_defaults?.find((d) => d.unit === e.unit)?.size ??
            line.remembered_size;
          return (
            <fieldset key={line.id}>
              <legend>{name}</legend>
              <label>
                <input
                  type="checkbox"
                  aria-label={"Mark for purchase · " + name}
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
              {line.unread_package && (
                <p>
                  Check the package. Its wording could not be worked out
                  {line.package_size
                    ? ", so the size shown is not from the recipe."
                    : ", so no package size is suggested."}
                </p>
              )}
              {draft.meal && !!line.contributions?.length && (
                <GroceryUses
                  meal={draft.meal}
                  food={name}
                  uses={line.contributions}
                />
              )}
              {!line.unit && (
                <label>
                  Purchase unit
                  <select
                    aria-label={"Purchase unit · " + name}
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
                  aria-label={"Purchase method · " + name}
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
                    Package size {inUnit}
                    <input
                      aria-label={`Package size ${inUnit} · ${name}`}
                      value={e.size}
                      onChange={(v) =>
                        update(line.id, { size: v.target.value })
                      }
                    />
                  </label>
                  <label>
                    Package count
                    <input
                      aria-label={"Package count · " + name}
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
                        aria-label={
                          "Remember package size for this food · " + name
                        }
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
                  Purchase amount {inUnit}
                  <input
                    aria-label={`Purchase amount ${inUnit} · ${name}`}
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
              {line.received_amount && line.received_amount !== "0" && (
                <p>
                  Received so far · {readable(line.received_amount, line.unit)}{" "}
                  {line.unit}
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
                          ? "Packages received · " + names[line.id]
                          : "Amount received " +
                            (line.unit ?? "") +
                            " · " +
                            names[line.id]}
                        <input
                          type={line.package_size ? "number" : "text"}
                          min={line.package_size ? "1" : undefined}
                          step={line.package_size ? "1" : undefined}
                          value={value}
                          onChange={(v) =>
                            amend({
                              received: {
                                ...received,
                                [line.id]: v.target.value,
                              },
                            })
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
              disabled={unsavedEdits || undecided}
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
          disabled={undecided}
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
