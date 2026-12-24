import { useEffect, useRef, useState } from "react";
import { exact, readable } from "./readableAmount";
import { LEVELS, recorded } from "./stockLevels";
import { errorText, usePanelRequest, whyRefused } from "./usePanelRequest";

/** Each is half of moving stock between two foods. Its reason names the other food. */
const MOVES: Record<string, string> = {
  transfer: "moved by a food merge",
  transfer_back: "moved back by undoing a food merge",
  split: "moved by splitting a food merge",
};
/** What a line of stock history did. */
export const stockAction = (action: string) => MOVES[action] ?? action;

const VIEWS = {
  available: "On hand",
  low: LEVELS.low,
  out: LEVELS.out,
  unknown: LEVELS.unknown,
  all: "All",
};
type View = keyof typeof VIEWS;
type Mode = "quantity" | "presence" | "always" | "untracked";
type Balance = {
  unit: string;
  state: string;
  basis: string;
  value: string;
  estimated: number;
  version: number;
  stale: number;
};
type PackageSize = {
  unit: string;
  state: string;
  basis: string;
  size: string;
  version: number;
};
type Food = {
  id: string;
  name: string;
  form: string;
  mode: Mode;
  origin: string;
  balances: Balance[];
  package_sizes?: PackageSize[];
};
type Change = {
  id: string;
  action: string;
  unit: string;
  state: string;
  basis: string;
  before_value: string;
  after_value: string;
  reason: string;
  actor: string;
  created_at: string;
  estimated: number;
  reversed_by: string | null;
};
type Category = { id: string; name: string };
type Scope = "food" | "category";
type Preview = {
  preview_digest: string;
  affected: Array<{
    id: string;
    name: string;
    mode: Mode;
    next_mode: Mode;
    overridden: boolean;
    balance_count: number;
  }>;
};
const modes: Mode[] = ["quantity", "presence", "always", "untracked"];

function packagePart(size: string, quarters: number) {
  const [whole, decimal = ""] = size.split(".");
  const numerator = BigInt(whole + decimal) * BigInt(quarters);
  const denominator = 10n ** BigInt(decimal.length) * 4n;
  function gcd(a: bigint, b: bigint): bigint {
    return b === 0n ? a : gcd(b, a % b);
  }
  const divisor = gcd(numerator, denominator);
  const n = numerator / divisor,
    d = denominator / divisor;
  return d === 1n ? String(n) : String(n) + "/" + String(d);
}

export function StockPanel({ onClose }: { onClose: () => void }) {
  const historyRequest = useRef(0);
  const inventoryRequest = useRef(0);
  const selection = useRef<string | null>(null);
  const {
    read,
    write,
    run: save,
    busy: saving,
    error,
    setError,
  } = usePanelRequest();
  const [query, setQuery] = useState("");
  const [view, setView] = useState<View>("available");
  const [foods, setFoods] = useState<Food[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [history, setHistory] = useState<Change[]>([]);
  const [notice, setNotice] = useState("");
  const [stale, setStale] = useState(false);
  const [action, setAction] = useState<"add" | "remove" | "recalibrate">(
    "recalibrate",
  );
  const [amount, setAmount] = useState("");
  const [packageSize, setPackageSize] = useState("");
  const [unit, setUnit] = useState("g");
  const [state, setState] = useState("");
  const [basis, setBasis] = useState("");
  /** The level picked or being saved, or null while the form shows the saved one. */
  const [picked, setPicked] = useState<string | null>(null);
  const [estimated, setEstimated] = useState(false);
  const [reason, setReason] = useState("");
  const [categories, setCategories] = useState<Category[]>([]);
  const [scope, setScope] = useState<Scope>("food");
  const [category, setCategory] = useState("");
  const [mode, setMode] = useState<Mode | "default">("default");
  const [preview, setPreview] = useState<Preview | null>(null);
  const food = foods.find((f) => f.id === selected);
  async function load(q = query, filter = view) {
    const serial = ++inventoryRequest.current;
    const stock = await read<{ foods: Food[] }>(
      "/stock?q=" + encodeURIComponent(q) + "&view=" + filter,
    );
    if (stock && serial === inventoryRequest.current) setFoods(stock.foods);
    return stock?.foods;
  }
  useEffect(() => {
    const serial = ++inventoryRequest.current;
    read<{ foods: Food[] }>("/stock?q=&view=available")
      .then((stock) => {
        if (stock && serial === inventoryRequest.current) setFoods(stock.foods);
      })
      .catch((e) => {
        if (serial === inventoryRequest.current) setError(errorText(e));
      });
  }, [read, setError]);
  /** Loads the list. A new balance can take the open food out of its view, so then all foods show. */
  async function loadKeeping(id: string) {
    const listed = await load();
    if (!listed || listed.some((f) => f.id === id)) return;
    if (selection.current !== id) return;
    setQuery("");
    setView("all");
    await load("", "all");
  }
  function resetDraft() {
    setAction("recalibrate");
    setAmount("");
    setPackageSize("");
    setUnit("g");
    setState("");
    setBasis("");
    setEstimated(false);
    setReason("");
  }
  function showSaved() {
    resetDraft();
    setPicked(null);
  }
  function clearSelection() {
    selection.current = null;
    historyRequest.current++;
    setSelected(null);
    setHistory([]);
    setPreview(null);
    setStale(false);
    setNotice("");
    showSaved();
  }
  async function show(id: string) {
    selection.current = id;
    setSelected(id);
    setPreview(null);
    setHistory([]);
    setStale(false);
    setNotice("");
    showSaved();
    await loadHistory(id);
  }
  async function loadHistory(id: string) {
    const serial = ++historyRequest.current;
    const found = await read<{ changes: Change[] }>(
      "/stock/history/" + encodeURIComponent(id),
    );
    if (found && serial === historyRequest.current && selection.current === id)
      setHistory(found.changes);
  }
  /** Looking around never waits for a save. The latest choice wins. */
  async function browse(fn: () => Promise<unknown>) {
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    }
  }
  function balanceFor(u: string, s: string, b: string) {
    return food?.balances.find(
      (v) => v.unit === u && v.state === s && v.basis === b,
    );
  }
  const presence = picked ?? balanceFor("presence", "", "")?.value ?? "unknown";
  function balanceVersion(u: string, s: string, b: string) {
    return balanceFor(u, s, b)?.version ?? 0;
  }
  function baseUnit(u: string) {
    if (["g", "kg", "mg", "oz", "lb"].includes(u)) return "g";
    if (["unit", "dozen"].includes(u)) return "unit";
    if (
      [
        "clove",
        "bulb",
        "can",
        "jar",
        "bunch",
        "bag",
        "bottle",
        "box",
        "package",
      ].includes(u)
    )
      return u;
    return "ml";
  }
  /** Saves one change to the food on screen, then shows its new balance and history. */
  const saveStock = (path: string, body: object, saved: string) =>
    save(async () => {
      if (!food || selection.current !== food.id || stale) return;
      const shown = () => selection.current === food.id;
      setNotice("");
      let confirmed = false;
      try {
        const result = await write(path, "POST", { food_id: food.id, ...body });
        if (!result) return;
        confirmed = true;
        if (shown()) {
          setNotice(saved);
          resetDraft();
        }
        await loadKeeping(food.id);
        if (shown()) {
          setPicked(null);
          await loadHistory(food.id);
        }
      } catch (e) {
        if (confirmed) throw e;
        const why = whyRefused(e);
        if (why?.stale && shown()) {
          setStale(true);
          throw new Error(
            why.message +
              " Refresh the balance and review your entry before retrying.",
          );
        }
        if (!why)
          throw new Error(
            "Stock change unconfirmed. Retry safely after reconnecting. " +
              errorText(e),
          );
        // The food's tracking may have changed elsewhere, so show it as it is now.
        if (why.code === "blocked") await load().catch(() => undefined);
        throw e;
      }
    });
  function change(reverse?: Change) {
    if (!food) return;
    const sendsLevel =
      !reverse && food.mode === "presence" && action === "recalibrate";
    // A reload must not swap the level that is being saved for another device's.
    if (sendsLevel) setPicked(presence);
    const u =
      reverse?.unit ?? (food.mode === "presence" ? "presence" : baseUnit(unit));
    const s = reverse?.state ?? (food.mode === "presence" ? "" : state);
    const b = reverse?.basis ?? (food.mode === "presence" ? "" : basis);
    // The balance reads rounded, so removing what it shows removes all of it.
    const entered =
      action === "remove" && unit === u
        ? exact(amount, balanceFor(u, s, b)?.value, u)
        : amount;
    void saveStock(
      "/stock/change",
      {
        action: reverse ? "reverse" : action,
        version: balanceVersion(u, s, b),
        unit: reverse ? u : unit,
        state: s,
        basis: b,
        amount: reverse || food.mode === "presence" ? null : entered,
        presence: sendsLevel ? presence : null,
        estimated: reverse ? false : estimated,
        reason: reason.trim() ? reason : null,
        reverse_id: reverse?.id ?? null,
      },
      "Stock change saved.",
    );
  }
  function recalibratePackage(fraction: string, label: string) {
    if (!remembered) return;
    const u = baseUnit(unit);
    void saveStock(
      "/stock/recalibrate-package",
      {
        unit: u,
        state,
        basis,
        fraction,
        version: balanceVersion(u, state, basis),
        default_version: remembered.version,
      },
      label + " package check saved.",
    );
  }
  const remembered = food?.package_sizes?.find(
    (p) => p.unit === baseUnit(unit) && p.state === state && p.basis === basis,
  );
  function selectBalance(b: Balance) {
    showSaved();
    setUnit(b.unit === "presence" ? "g" : b.unit);
    setState(b.state);
    setBasis(b.basis);
  }
  const target = scope === "food" ? selected : category;
  return (
    <section aria-label="Food stock" className="stock-panel">
      <h2>Food stock</h2>
      <button type="button" onClick={onClose}>
        Close stock
      </button>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          clearSelection();
          void browse(() => load());
        }}
      >
        <label>
          Find stock
          <input value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <label>
          Stock filter
          <select
            value={view}
            onChange={(e) => setView(e.target.value as View)}
          >
            {Object.entries(VIEWS).map(([value, words]) => (
              <option key={value} value={value}>
                {words}
              </option>
            ))}
          </select>
        </label>
        <button>Search stock</button>
      </form>
      <button
        type="button"
        onClick={() =>
          void browse(async () => {
            setView("all");
            setQuery("");
            clearSelection();
            await load("", "all");
            setCategories(
              (await read<{ categories: Category[] }>("/catalog/categories"))
                ?.categories ?? [],
            );
          })
        }
      >
        Browse tracking settings
      </button>
      <ul>
        {foods.map((f) => (
          <li key={f.id}>
            <button type="button" onClick={() => void browse(() => show(f.id))}>
              {f.name} {f.form} · {f.mode}
            </button>
            {f.balances.map((b) => (
              <span key={JSON.stringify([b.unit, b.state, b.basis])}>
                {" "}
                · {recorded(b.value, b.unit)} {b.state} {b.basis}{" "}
                {b.stale
                  ? "(count required)"
                  : b.estimated
                    ? "(estimated)"
                    : ""}
              </span>
            ))}
          </li>
        ))}
      </ul>
      {food && (
        <section aria-label="Selected stock">
          <h3>
            {food.name} {food.form}
          </h3>
          <p>
            Tracking {food.mode} · {food.origin}
          </p>
          {(food.mode === "quantity" || food.mode === "presence") && (
            <>
              {food.balances.map((b) => (
                <button
                  type="button"
                  key={JSON.stringify([b.unit, b.state, b.basis])}
                  onClick={() => selectBalance(b)}
                >
                  Edit {recorded(b.value, b.unit)} {b.state} {b.basis}{" "}
                  {b.stale ? "(count required)" : ""}
                </button>
              ))}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  change();
                }}
              >
                <label>
                  Change type
                  <select
                    value={action}
                    onChange={(e) => setAction(e.target.value as typeof action)}
                  >
                    <option value="recalibrate">Physical check</option>
                    <option value="add">Add</option>
                    <option value="remove">Remove</option>
                  </select>
                </label>
                {food.mode === "quantity" ? (
                  <>
                    <label>
                      Quantity
                      <input
                        required
                        value={amount}
                        onChange={(e) => setAmount(e.target.value)}
                      />
                    </label>
                    {action === "recalibrate" && remembered && (
                      <fieldset>
                        <legend>
                          Remembered package ·{" "}
                          {readable(remembered.size, remembered.unit)}{" "}
                          {remembered.unit}
                        </legend>
                        {[
                          ["Full", "1"],
                          ["Three quarters", "3/4"],
                          ["Half", "1/2"],
                          ["Quarter", "1/4"],
                          ["Empty", "0"],
                        ].map(([label, fraction]) => (
                          <button
                            type="button"
                            key={fraction}
                            disabled={saving || stale}
                            onClick={() => recalibratePackage(fraction, label)}
                          >
                            {label} package
                          </button>
                        ))}
                      </fieldset>
                    )}
                    {action === "recalibrate" && (
                      <fieldset>
                        <legend>Check a known package</legend>
                        <label>
                          Full package quantity in selected unit
                          <input
                            value={packageSize}
                            onChange={(e) => setPackageSize(e.target.value)}
                          />
                        </label>
                        {[
                          ["Full", 4],
                          ["Three quarters", 3],
                          ["Half", 2],
                          ["Quarter", 1],
                          ["Empty", 0],
                        ].map(([label, quarters]) => (
                          <button
                            type="button"
                            key={label}
                            disabled={
                              packageSize.length > 24 ||
                              !/^\d+(?:\.\d+)?$/.test(packageSize)
                            }
                            onClick={() => {
                              setAmount(
                                packagePart(packageSize, Number(quarters)),
                              );
                              setEstimated(true);
                            }}
                          >
                            {label}
                          </button>
                        ))}
                      </fieldset>
                    )}
                    <label>
                      Unit
                      <select
                        value={unit}
                        onChange={(e) => setUnit(e.target.value)}
                      >
                        {[
                          "g",
                          "kg",
                          "mg",
                          "oz",
                          "lb",
                          "ml",
                          "l",
                          "unit",
                          "dozen",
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
                    <label>
                      Food state
                      <input
                        value={state}
                        onChange={(e) => setState(e.target.value)}
                        placeholder="e.g. drained"
                      />
                    </label>
                    <label>
                      Package basis
                      <input
                        value={basis}
                        onChange={(e) => setBasis(e.target.value)}
                        placeholder="e.g. 400 g can"
                      />
                    </label>
                  </>
                ) : (
                  action === "recalibrate" && (
                    <label>
                      Level
                      <select
                        value={presence}
                        onChange={(e) => setPicked(e.target.value)}
                      >
                        {Object.entries(LEVELS).map(([value, words]) => (
                          <option key={value} value={value}>
                            {words}
                          </option>
                        ))}
                      </select>
                    </label>
                  )
                )}
                <label>
                  <input
                    type="checkbox"
                    checked={estimated}
                    onChange={(e) => setEstimated(e.target.checked)}
                  />{" "}
                  Estimated
                </label>
                <label>
                  Reason
                  <input
                    placeholder="Optional"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </label>
                {stale && (
                  <div>
                    <p role="status">
                      Your entry is unsynced. Review the current balance before
                      retrying.
                    </p>
                    <button
                      type="button"
                      onClick={() =>
                        void browse(async () => {
                          await loadKeeping(food.id);
                          setStale(false);
                        })
                      }
                    >
                      Refresh stock balance
                    </button>
                  </div>
                )}
                <button disabled={saving || stale}>Save stock change</button>
              </form>
            </>
          )}
          <h4>Stock history</h4>
          <ul>
            {history.map((h) => (
              <li key={h.id}>
                {stockAction(h.action)} ·{" "}
                {h.unit === "presence"
                  ? recorded(h.before_value, h.unit)
                  : readable(h.before_value, h.unit)}{" "}
                → {recorded(h.after_value, h.unit)} {h.state} {h.basis} ·{" "}
                {h.actor} · {h.created_at} · {h.reason}{" "}
                {h.estimated ? "(estimated)" : ""}
                {!h.reversed_by &&
                  ["add", "remove", "recalibrate"].includes(h.action) && (
                    <button
                      type="button"
                      disabled={saving || stale}
                      onClick={() => change(h)}
                    >
                      Reverse change
                    </button>
                  )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section aria-label="Tracking settings">
        <h3>Tracking settings</h3>
        <label>
          Override scope
          <select
            value={scope}
            onChange={(e) => {
              setScope(e.target.value as Scope);
              setPreview(null);
            }}
          >
            <option value="food">Selected food</option>
            <option value="category">Category</option>
          </select>
        </label>
        {scope === "category" && (
          <>
            <button
              type="button"
              onClick={() =>
                void browse(async () =>
                  setCategories(
                    (
                      await read<{ categories: Category[] }>(
                        "/catalog/categories",
                      )
                    )?.categories ?? [],
                  ),
                )
              }
            >
              Load categories
            </button>
            <label>
              Category
              <select
                value={category}
                onChange={(e) => {
                  setCategory(e.target.value);
                  setPreview(null);
                }}
              >
                <option value="">Choose category</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        <label>
          Tracking mode
          <select
            value={mode}
            onChange={(e) => {
              setMode(e.target.value as typeof mode);
              setPreview(null);
            }}
          >
            <option value="default">Use inherited default</option>
            {modes.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
        <button
          type="button"
          disabled={!target}
          onClick={() =>
            void browse(async () => {
              setPreview(
                await read<Preview>("/stock/settings/preview", {
                  scope,
                  target,
                  mode: mode === "default" ? null : mode,
                }),
              );
            })
          }
        >
          Preview tracking change
        </button>
        {preview && (
          <>
            <ul>
              {preview.affected.map((f) => (
                <li key={f.id}>
                  {f.name} · {f.mode} → {f.next_mode}{" "}
                  {f.overridden ? "(food override)" : ""} · {f.balance_count}{" "}
                  balances
                </li>
              ))}
            </ul>
            <button
              type="button"
              disabled={saving}
              onClick={() =>
                void save(async () => {
                  setNotice("");
                  const saved = await write("/stock/settings", "POST", {
                    scope,
                    target,
                    mode: mode === "default" ? null : mode,
                    preview_digest: preview.preview_digest,
                  });
                  if (!saved) return;
                  setPreview(null);
                  await load();
                  setNotice(
                    "Tracking settings saved. Count stale balances before use.",
                  );
                })
              }
            >
              Confirm tracking change
            </button>
          </>
        )}
      </section>
    </section>
  );
}
