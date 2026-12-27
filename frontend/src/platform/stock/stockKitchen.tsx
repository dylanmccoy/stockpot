import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../App";
import { refuse, serve } from "../fakeServer";
import { placeOf, type Balance, type StockedFood } from "./words";

type Body = Record<string, unknown>;
export const balance = (
  value: string,
  more: Partial<Balance> = {},
): Balance => ({
  household_id: "h",
  food_id: "f",
  unit: "g",
  state: "",
  basis: "",
  value,
  estimated: 0,
  version: 1,
  stale: 0,
  level: 0.4,
  ...more,
});
export const presence = (value: string, more: Partial<Balance> = {}) =>
  balance(value, { unit: "presence", level: null, ...more });

/** A food tracked by amount if it has an amount, and else by level. */
export const food = (
  name: string,
  balances: Balance[] = [],
  more: Partial<StockedFood> = {},
): StockedFood => ({
  id: name.toLowerCase().replace(/ /g, "-"),
  name,
  form: "",
  category_id: "pantry",
  mode: balances[0]?.unit === "presence" ? "presence" : "quantity",
  origin: "curated",
  balances,
  states: [],
  package_sizes: [],
  recorded: balances.length > 0,
  ...more,
});
export const KINDS = [
  { id: "pantry", household_id: null, name: "Pantry", normalized: "pantry" },
  { id: "dairy", household_id: null, name: "Dairy", normalized: "dairy" },
];
const NOTHING = {
  buy_soon: [],
  usual: [],
  buy_too: [],
  buy_too_truncated: false,
  week: [],
};

/** Keeps stock as the server does: versions, a key that was used before, and Undo. */
export function kitchen(...start: StockedFood[]) {
  const foods = new Map(start.map((each) => [each.id, each]));
  const done = new Map<string, object>();
  const history: Array<Body & { id: string; was: Balance | undefined }> = [];
  const now = (id: string) => foods.get(id)!;
  function put(id: string, next: Balance) {
    const { balances } = now(id);
    foods.set(id, {
      ...now(id),
      recorded: true,
      balances: [
        ...balances.filter((each) => placeOf(each) !== placeOf(next)),
        next,
      ],
    });
    return next;
  }
  function change(body: Body) {
    const key = String(body.operation_id);
    if (done.has(key)) return done.get(key);
    const id = String(body.food_id);
    const { mode, balances } = now(id);
    if ("presence" in body !== (mode === "presence") && !body.reverse_id)
      return refuse(409, "This food does not track a balance");
    const place =
      mode === "presence"
        ? { unit: "presence", state: "", basis: "" }
        : {
            unit: String(body.unit),
            state: String(body.state ?? ""),
            basis: String(body.basis ?? ""),
          };
    const held = balances.find((each) => placeOf(each) === placeOf(place));
    // The balance keeps its own spelling.
    if (held) Object.assign(place, { state: held.state, basis: held.basis });
    if ((held?.version ?? 0) !== body.version)
      return refuse(409, {
        code: "stock_changed",
        message: "Stock changed. Reload the current balance.",
      });
    const undone = history.find((each) => each.id === body.reverse_id);
    const value = undone
      ? (undone.was?.value ?? (mode === "presence" ? "unknown" : "0"))
      : mode === "presence"
        ? String(body.presence)
        : body.action === "add"
          ? String(Number(held?.value ?? 0) + Number(body.amount))
          : String(body.amount);
    // Whether nothing that was said of the food still counts once this is undone.
    const nothing =
      !!undone &&
      !start.find((each) => each.id === id)?.recorded &&
      !history.some(
        (each) =>
          each.food_id === id &&
          each !== undone &&
          !each.reverse_id &&
          !history.some(({ reverse_id }) => reverse_id === each.id),
      );
    const unsure = undone?.was?.stale || (nothing && value === "0");
    const next = put(id, {
      ...balance(value, { level: mode === "presence" ? null : 1 }),
      ...place,
      food_id: id,
      estimated: Number(!!body.estimated),
      version: (held?.version ?? 0) + 1,
      ...(unsure && { stale: 1, level: null }),
    });
    if (nothing) foods.set(id, { ...now(id), recorded: false });
    const reply = {
      id: "change-" + (history.length + 1),
      value,
      ...place,
      estimated: !!body.estimated,
      version: next.version,
      ...(next.stale && { needs_count: true }),
    };
    history.push({ ...body, id: reply.id, was: held });
    done.set(key, reply);
    return reply;
  }
  return {
    now,
    history,
    change,
    /** Changes a food as somebody else would. */
    set: (id: string, next: Partial<StockedFood>) =>
      foods.set(id, { ...now(id), ...next }),
    add: (each: StockedFood) => foods.set(each.id, each),
    routes: {
      "GET /stock?view=all": () => ({ foods: [...foods.values()] }),
      "GET /catalog/categories": { categories: KINDS },
      "GET /shopping-list": {
        items: [],
        bought_items: [],
        bought_items_truncated: false,
      },
      "GET /recipe-summaries": { recipes: [] },
      "POST /stock/change": change,
    } as Record<string, unknown>,
  };
}
export type Kitchen = ReturnType<typeof kitchen>;

/** Opens Stock in chef mode. */
export function openStock(
  stocked: Kitchen,
  routes: Record<string, unknown> = {},
) {
  window.history.replaceState(null, "", "/stock");
  const all = { ...stocked.routes, ...routes };
  const calls = serve(
    new Proxy(
      {
        "GET /preferences/interface": { version: 1, mode: "chef" },
        ...all,
      } as Record<string, unknown>,
      {
        // The offers are asked for by day and time zone.
        has: (target, key) => key in target || isOffers(key),
        get: (target, key: string) =>
          target[key] ??
          (isOffers(key)
            ? (all["GET /shopping-offers"] ?? NOTHING)
            : undefined),
      },
    ),
  );
  return { calls, user: userEvent.setup(), ...render(<App />) };
}
const isOffers = (key: string | symbol) =>
  String(key).startsWith("GET /shopping-offers?");
