import { useCallback, useMemo, useRef, useState, type RefObject } from "react";
import { useLocation } from "react-router-dom";
import type { Reply } from "../api";
import { useOnline, useVisible } from "../pages/useOnline";
import { keepEqual } from "../recipes/useImports";
import { useSteadyLoad } from "../recipes/useSteadyLoad";
import { placeOf, type Balance, type StockedFood } from "./words";

export type Kind = Reply<"SavedCategory">;
type Loaded = {
  foods: StockedFood[];
  kinds: Kind[];
  /** What was confirmed before this was read, so it knows of it. */
  known: Patch[];
};
/** What the server just confirmed of one balance. It has no level, which only a read knows. */
type Confirmed = Pick<
  Reply<"StockChanged">,
  "value" | "unit" | "state" | "basis" | "estimated" | "version" | "needs_count"
>;
type Patch = { food: string; recorded: boolean; balance: Confirmed };

/** The food with what was confirmed since it was read. A read can still be older than that. */
function patched(food: StockedFood, patches: Patch[]): StockedFood {
  let { balances, recorded } = food;
  for (const patch of patches) {
    if (patch.food !== food.id) continue;
    // It is tracked another way by now.
    if ((patch.balance.unit === "presence") !== (food.mode === "presence"))
      continue;
    const place = placeOf(patch.balance);
    const old = balances.find((balance) => placeOf(balance) === place);
    if (old && old.version >= patch.balance.version) continue;
    recorded ||= patch.recorded;
    const { value, unit, state, basis, version } = patch.balance;
    const now: Balance = {
      household_id: "",
      value,
      unit,
      state,
      basis,
      version,
      food_id: food.id,
      estimated: Number(patch.balance.estimated),
      stale: Number(!!patch.balance.needs_count),
      level: null,
    };
    balances = [...balances.filter((balance) => balance !== old), now];
  }
  return balances === food.balances ? food : { ...food, balances, recorded };
}

/** What was confirmed here. `onto` puts it on a read that began before, and `newest` is what a read knows of. */
export function useConfirmed() {
  const [patches, setPatches] = useState<Patch[]>([]);
  const newest = useRef(patches);
  newest.current = patches;
  const confirm = useCallback(
    (patch: Patch) => setPatches((now) => [...now, patch]),
    [],
  );
  const onto = useCallback(
    ({ foods, known }: { foods: StockedFood[]; known: Patch[] }) => {
      // A read that was overtaken is never shown, so what it knew still counts here.
      const since = patches.filter((patch) => !known.includes(patch));
      return since.length ? foods.map((food) => patched(food, since)) : foods;
    },
    [patches],
  );
  return { newest, confirm, onto };
}

/**
 * Every food the household can have, with its stock. It reads when the page opens, on return to
 * the tab and when the connection is back. What is on screen stays until the new is in.
 */
export function useStock(room: RefObject<HTMLElement | null>) {
  const { key } = useLocation();
  const online = useOnline();
  const visible = useVisible();
  const here = online && visible;
  const { newest, confirm, onto } = useConfirmed();
  const { data, problem, again, retry } = useSteadyLoad<Loaded>(
    async (read, shown) => {
      if (!here) return null;
      const known = newest.current;
      const [stock, found] = await Promise.all([
        read<Reply<"Stock">>("/stock?view=all"),
        read<Reply<"Categories">>("/catalog/categories"),
      ]);
      if (!stock || !found) return null;
      const id = (item: { id: string }) => item.id;
      const foods = keepEqual(shown?.foods ?? null, stock.foods, id);
      const kinds = keepEqual(shown?.kinds ?? null, found.categories, id);
      return shown?.foods === foods &&
        shown.kinds === kinds &&
        shown.known === known
        ? shown
        : { foods, kinds, known };
    },
    { key: key + " " + here, room },
  );
  const foods = useMemo(() => data && onto(data), [data, onto]);
  return {
    foods,
    kinds: data?.kinds ?? null,
    problem,
    offline: !online,
    again,
    retry,
    confirm,
  };
}
export type Stock = ReturnType<typeof useStock>;
