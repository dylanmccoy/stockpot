import { useEffect, useRef, useState } from "react";
import { request, RequestError } from "./api";
import { exact, readable } from "./readableAmount";

type View = "available" | "low" | "out" | "unknown" | "all";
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
  token: string;
  affected: Array<{
    id: string;
    name: string;
    mode: Mode;
    next_mode: Mode;
    overridden: boolean;
    balances: number;
  }>;
};
const modes: Mode[] = ["quantity", "presence", "always", "untracked"];
const states = ["available", "low", "out", "unknown"];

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
  const pending = useRef(new Map<string, string>());
  const key = (payload: unknown) => {
    const signature = JSON.stringify(payload);
    if (!pending.current.has(signature))
      pending.current.set(signature, crypto.randomUUID());
    return pending.current.get(signature)!;
  };
  const [query, setQuery] = useState("");
  const [view, setView] = useState<View>("available");
  const [foods, setFoods] = useState<Food[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [history, setHistory] = useState<Change[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [stale, setStale] = useState(false);
  const [action, setAction] = useState<"add" | "remove" | "recalibrate">(
    "recalibrate",
  );
  const [amount, setAmount] = useState("");
  const [packageSize, setPackageSize] = useState("");
  const [unit, setUnit] = useState("g");
  const [state, setState] = useState("");
  const [basis, setBasis] = useState("");
  const [presence, setPresence] = useState("unknown");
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
    const rows = await request<Food[]>(
      "/stock?q=" + encodeURIComponent(q) + "&view=" + filter,
    );
    if (serial === inventoryRequest.current) setFoods(rows);
  }
  useEffect(() => {
    const inventory = inventoryRequest;
    const histories = historyRequest;
    const serial = ++inventory.current;
    void request<Food[]>("/stock?q=&view=available")
      .then((rows) => {
        if (serial === inventoryRequest.current) setFoods(rows);
      })
      .catch((e) => {
        if (serial === inventoryRequest.current) setError(String(e));
      });
    return () => {
      inventory.current++;
      histories.current++;
    };
  }, []);
  function resetDraft() {
    setAction("recalibrate");
    setAmount("");
    setPackageSize("");
    setUnit("g");
    setState("");
    setBasis("");
    setPresence("unknown");
    setEstimated(false);
    setReason("");
  }
  function clearSelection() {
    selection.current = null;
    historyRequest.current++;
    setSelected(null);
    setHistory([]);
    setPreview(null);
    setStale(false);
    setNotice("");
    resetDraft();
  }
  async function show(id: string) {
    selection.current = id;
    setSelected(id);
    setPreview(null);
    setHistory([]);
    setStale(false);
    setNotice("");
    resetDraft();
    const serial = ++historyRequest.current;
    const rows = await request<Change[]>(
      "/stock/history/" + encodeURIComponent(id),
    );
    if (serial === historyRequest.current && selection.current === id)
      setHistory(rows);
  }
  async function run(fn: () => Promise<void>) {
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (e) {
      setError(String(e));
    }
  }
  async function post(path: string, data: object) {
    const operation_id = key([path, data]);
    const result = await request<unknown>(path, "POST", {
      ...data,
      operation_id,
    });
    pending.current.delete(JSON.stringify([path, data]));
    return result;
  }
  function balanceFor(u: string, s: string, b: string) {
    return food?.balances.find(
      (v) => v.unit === u && v.state === s && v.basis === b,
    );
  }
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
  async function change(reverse?: Change) {
    if (!food || selection.current !== food.id || savingRef.current || stale)
      return;
    savingRef.current = true;
    setSaving(true);
    let confirmed = false;
    try {
      const u =
        reverse?.unit ??
        (food.mode === "presence" ? "presence" : baseUnit(unit));
      const s = reverse?.state ?? (food.mode === "presence" ? "" : state);
      const b = reverse?.basis ?? (food.mode === "presence" ? "" : basis);
      // The balance reads rounded, so removing what it shows removes all of it.
      const entered =
        action === "remove" && unit === u
          ? exact(amount, balanceFor(u, s, b)?.value, u)
          : amount;
      await post("/stock/change", {
        food_id: food.id,
        action: reverse ? "reverse" : action,
        expected_version: balanceVersion(u, s, b),
        unit: reverse ? u : unit,
        state: s,
        basis: b,
        amount: reverse || food.mode === "presence" ? null : entered,
        presence:
          !reverse && food.mode === "presence" && action === "recalibrate"
            ? presence
            : null,
        estimated: reverse ? false : estimated,
        reason,
        reverse_id: reverse?.id ?? null,
      });
      confirmed = true;
      if (selection.current === food.id) {
        setNotice("Stock change saved.");
        resetDraft();
      }
      await load();
      if (selection.current === food.id) {
        const serial = ++historyRequest.current;
        const rows = await request<Change[]>(
          "/stock/history/" + encodeURIComponent(food.id),
        );
        if (serial === historyRequest.current && selection.current === food.id)
          setHistory(rows);
      }
    } catch (e) {
      if (
        e instanceof RequestError &&
        e.status === 409 &&
        selection.current === food.id
      ) {
        setStale(true);
        throw new Error(
          e.message +
            " Refresh the balance and review your entry before retrying.",
        );
      }
      if (!confirmed && !(e instanceof RequestError))
        throw new Error(
          "Stock change unconfirmed. Retry safely after reconnecting. " +
            String(e),
        );
      throw e;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }
  async function recalibratePackage(fraction: string, label: string) {
    if (
      !food ||
      selection.current !== food.id ||
      savingRef.current ||
      stale ||
      !remembered
    )
      return;
    savingRef.current = true;
    setSaving(true);
    let confirmed = false;
    try {
      const u = baseUnit(unit);
      await post("/stock/recalibrate-package", {
        food_id: food.id,
        unit: u,
        state,
        basis,
        fraction,
        expected_version: balanceVersion(u, state, basis),
        expected_default_version: remembered.version,
      });
      confirmed = true;
      if (selection.current === food.id) {
        setNotice(label + " package check saved.");
        resetDraft();
      }
      await load();
      if (selection.current === food.id) {
        const serial = ++historyRequest.current;
        const rows = await request<Change[]>(
          "/stock/history/" + encodeURIComponent(food.id),
        );
        if (serial === historyRequest.current && selection.current === food.id)
          setHistory(rows);
      }
    } catch (e) {
      if (
        !confirmed &&
        e instanceof RequestError &&
        e.status === 409 &&
        selection.current === food.id
      ) {
        setStale(true);
        throw new Error(
          e.message +
            " Refresh the balance and review your entry before retrying.",
        );
      }
      if (!confirmed && !(e instanceof RequestError))
        throw new Error(
          "Stock change unconfirmed. Retry safely after reconnecting. " +
            String(e),
        );
      throw e;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }
  const remembered = food?.package_sizes?.find(
    (p) => p.unit === baseUnit(unit) && p.state === state && p.basis === basis,
  );
  function selectBalance(b: Balance) {
    resetDraft();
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
          void run(() => load());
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
            {(["available", "low", "out", "unknown", "all"] as View[]).map(
              (v) => (
                <option key={v}>{v}</option>
              ),
            )}
          </select>
        </label>
        <button>Search stock</button>
      </form>
      <button
        type="button"
        onClick={() =>
          void run(async () => {
            setView("all");
            setQuery("");
            clearSelection();
            await load("", "all");
            setCategories(await request<Category[]>("/catalog/categories"));
          })
        }
      >
        Browse tracking settings
      </button>
      <ul>
        {foods.map((f) => (
          <li key={f.id}>
            <button type="button" onClick={() => void run(() => show(f.id))}>
              {f.name} {f.form} · {f.mode}
            </button>
            {f.balances.map((b) => (
              <span key={JSON.stringify([b.unit, b.state, b.basis])}>
                {" "}
                · {readable(b.value, b.unit)} {b.unit} {b.state} {b.basis}{" "}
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
                  Edit {readable(b.value, b.unit)} {b.unit} {b.state} {b.basis}{" "}
                  {b.stale ? "(count required)" : ""}
                </button>
              ))}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void run(() => change());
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
                            onClick={() =>
                              void run(() =>
                                recalibratePackage(fraction, label),
                              )
                            }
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
                      Presence
                      <select
                        value={presence}
                        onChange={(e) => setPresence(e.target.value)}
                      >
                        {states.map((s) => (
                          <option key={s}>{s}</option>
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
                    required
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
                        void run(async () => {
                          await load();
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
                {h.action} · {readable(h.before_value, h.unit)} →{" "}
                {readable(h.after_value, h.unit)} {h.unit} {h.state} {h.basis} ·{" "}
                {h.actor} · {h.created_at} · {h.reason}{" "}
                {h.estimated ? "(estimated)" : ""}
                {!h.reversed_by &&
                  ["add", "remove", "recalibrate"].includes(h.action) && (
                    <button
                      type="button"
                      disabled={!reason.trim() || saving || stale}
                      onClick={() => void run(() => change(h))}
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
                void run(async () =>
                  setCategories(
                    await request<Category[]>("/catalog/categories"),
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
            void run(async () => {
              setPreview(
                await request<Preview>("/stock/settings/preview", "POST", {
                  operation_id: crypto.randomUUID(),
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
                  {f.overridden ? "(food override)" : ""} · {f.balances}{" "}
                  balances
                </li>
              ))}
            </ul>
            <button
              type="button"
              onClick={() =>
                void run(async () => {
                  await post("/stock/settings", {
                    scope,
                    target,
                    mode: mode === "default" ? null : mode,
                    preview_token: preview.token,
                  });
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
