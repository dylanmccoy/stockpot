import { useEffect, useId, useRef, useState } from "react";
import {
  GroceryDraftPanel,
  newest,
  type GroceryDraft,
  type GrocerySummary,
} from "./GroceryDraftPanel";
import { dinnerName } from "./GroceryMeal";
import type { MealPreview } from "./mealApi";
import type { Work } from "./mealDrafts";
import { usePanelRequest, whyRefused } from "./usePanelRequest";
import "./MealGroceries.css";

/** One open list. `onRemoved` runs once the server confirms that it is gone. */
function OpenList({
  list,
  show,
  onRemoved,
}: {
  list: GroceryDraft;
  show: (next: (held: GroceryDraft | null) => GroceryDraft | null) => void;
  onRemoved?: () => void;
}) {
  return (
    <GroceryDraftPanel
      key={list.id}
      initial={list}
      onChange={(next) => {
        show((held) =>
          held?.id === list.id ? next && newest(held, next) : held,
        );
        if (!next) onRemoved?.();
      }}
      onClose={() => show(() => null)}
    />
  );
}

/** Why no list can be made from what is on screen, or nothing. */
function reason(work: Work, result: MealPreview | null, current: boolean) {
  if (!work.draft.dishes.length) return "Add a dish to make a grocery list.";
  if (!result) return "Show totals first. The grocery list is made from them.";
  if (!current)
    return "Update totals first. The grocery list is made from them.";
  if (!result.plan)
    return "This meal is not ready, so no grocery list can be made.";
  return "";
}

/** Makes one grocery list from the totals on screen. Give it a `key` per meal. */
export function MealGroceries({
  work,
  plan,
  totals,
  onRefresh,
}: {
  work: Work;
  /** Names the dishes and multiplier on screen, so an edit is noticed. */
  plan: string;
  /** What was last worked out, and for which plan. */
  totals: { plan: string; result: MealPreview } | null;
  /** Works the totals out again. */
  onRefresh: () => Promise<void>;
}) {
  const { write, run, busy, error } = usePanelRequest();
  const [list, setList] = useState<GroceryDraft | null>(null);
  const [notice, setNotice] = useState<{ plan: string; text: string } | null>(
    null,
  );
  const why = useId();
  const onScreen = useRef(plan);
  onScreen.current = plan;
  const result = totals?.result ?? null;
  const blocked = reason(work, result, totals?.plan === plan);

  async function create() {
    const say = (text: string) => setNotice({ plan: onScreen.current, text });
    const { draft, base } = work;
    setNotice(null);
    try {
      const made = await write<GroceryDraft>("/meals/groceries", "POST", {
        multiplier: draft.multiplier,
        dishes: draft.dishes,
        ...(base && { meal_id: base.id, version: base.version }),
        name: draft.name.trim() || null,
        preview_digest: result!.preview_digest,
      });
      if (!made) return;
      if (onScreen.current !== plan)
        return say(
          "The plan changed while its grocery list was made. All meals has the list.",
        );
      setList((held) => newest(held, made));
      say("Grocery list ready.");
    } catch (e) {
      const code = whyRefused(e)?.code;
      if (code !== "preview_changed" && code !== "meal_changed") throw e;
      if (onScreen.current !== plan)
        return say("No grocery list was made, because the plan changed.");
      say(
        code === "meal_changed"
          ? "No grocery list was made, because this meal was saved elsewhere. Choose a version first."
          : "No grocery list was made, because stock or a recipe changed. Check the new totals, then create the list.",
      );
      await onRefresh();
    }
  }

  return (
    <section aria-label="Shop for this meal" className="meal-groceries">
      <h3>Shop for this meal</h3>
      {error && <p role="alert">{error}</p>}
      {notice?.plan === plan && <p role="status">{notice.text}</p>}
      {blocked && <p id={why}>{blocked}</p>}
      <button
        type="button"
        disabled={!!blocked}
        aria-describedby={blocked ? why : undefined}
        onClick={() => void run(create)}
      >
        Create grocery list
      </button>
      {busy && <p role="status">Checking the totals…</p>}
      {list && <OpenList list={list} show={setList} />}
    </section>
  );
}

/** Names each list by its dinner. Lists of the same dinner are numbered from the oldest. */
function listNames(lists: GrocerySummary[]) {
  const dinners = lists.map((l) =>
    dinnerName(l.meal?.name ?? null, l.meal?.dish_titles ?? []),
  );
  return dinners.map((dinner, i) => {
    const same = dinners.filter((d) => d === dinner).length;
    const number = dinners.slice(i).filter((d) => d === dinner).length;
    return `grocery list ${same > 1 ? number + " " : ""}for ${dinner}`;
  });
}

/** Every grocery list the household made for a meal, newest first. */
export function MealGroceryLists() {
  const { read, run, error } = usePanelRequest();
  const [lists, setLists] = useState<GrocerySummary[] | null>(null);
  const [list, setList] = useState<GroceryDraft | null>(null);
  const [load] = useState(() => async () => {
    const found = await read<{ grocery_lists: GrocerySummary[] }>(
      "/groceries?kind=meal",
    );
    if (found) setLists(found.grocery_lists);
  });
  useEffect(() => {
    // Signing out closes the open meal, which shows this list for a moment.
    if (sessionStorage.getItem("platform-token")) void run(load);
  }, [run, load]);
  async function open(id: string) {
    const next = await read<GroceryDraft>("/groceries/" + id);
    if (next) setList((held) => newest(held, next));
  }
  const names = listNames(lists ?? []);
  return (
    <section aria-label="Meal grocery lists" className="meal-groceries">
      <h3>Grocery lists</h3>
      {error && (
        <p role="alert">
          {error}{" "}
          <button type="button" onClick={() => void run(load)}>
            Load grocery lists again
          </button>
        </p>
      )}
      {lists && !lists.length && <p>No grocery lists for meals.</p>}
      {!!lists?.length && (
        <ul>
          {lists.map((l, i) => (
            <li key={l.id}>
              <button type="button" onClick={() => void run(() => open(l.id))}>
                Open {names[i]}
              </button>{" "}
              Made {new Date(l.created_at).toLocaleString()}
            </li>
          ))}
        </ul>
      )}
      {list && (
        <OpenList list={list} show={setList} onRemoved={() => void run(load)} />
      )}
    </section>
  );
}
