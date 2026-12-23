import { useEffect, useId, useRef, useState } from "react";
import {
  GroceryDraftPanel,
  newest,
  type GroceryDraft,
  type GrocerySummary,
} from "./GroceryDraftPanel";
import { dinnerName } from "./GroceryMeal";
import type { Work } from "./mealDrafts";
import { tabToken } from "./signIn";
import type { ReviewedPlan } from "./StartCooking";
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

/** What was last worked out, and the plan it is for. */
type Totals = ReviewedPlan & { plan: string };

/** Why no list can be made from what is on screen, or nothing. */
function reason(
  work: Work,
  plan: string,
  totals: Totals | null,
  refused: Totals | null,
) {
  if (!work.draft.dishes.length) return "Add a dish to make a grocery list.";
  if (!totals) return "Show totals first. The grocery list is made from them.";
  if (totals.plan !== plan)
    return "Update totals first. The grocery list is made from them.";
  if (!totals.result.plan)
    return "This meal is not ready, so no grocery list can be made.";
  if (totals === refused)
    return "Show totals again first. The grocery list is made from them.";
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
  totals: Totals | null;
  /** Works the totals out again. */
  onRefresh: () => Promise<void>;
}) {
  const { write, run, busy, error } = usePanelRequest();
  const [list, setList] = useState<GroceryDraft | null>(null);
  const [notice, setNotice] = useState<{
    plan: string;
    text: string;
    /** What to do once a list can be made again. */
    next?: string;
  } | null>(null);
  /** Totals the server found out of date. Only newer ones can make a list. */
  const [refused, setRefused] = useState<Totals | null>(null);
  const why = useId();
  const onScreen = useRef(plan);
  onScreen.current = plan;
  const blocked = reason(work, plan, totals, refused);

  async function create() {
    const say = (text: string, next?: string) =>
      setNotice({ plan: onScreen.current, text, next });
    setNotice(null);
    try {
      const made = await write<GroceryDraft>("/meals/groceries", "POST", {
        ...totals!.body,
        // “Keep my draft” moves the same plan onto a newer saved version.
        ...(work.base && {
          meal_id: work.base.id,
          version: work.base.version,
        }),
        name: work.draft.name.trim() || null,
        preview_digest: totals!.result.preview_digest,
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
      if (code === "meal_changed")
        say(
          "No grocery list was made, because this meal was saved elsewhere. Choose a version first.",
        );
      else
        say(
          "No grocery list was made, because these totals are out of date.",
          "Check the new ones, then create the list.",
        );
      await onRefresh();
      setRefused(totals);
    }
  }

  return (
    <section aria-label="Shop for this meal" className="meal-groceries">
      <h3>Shop for this meal</h3>
      {error && <p role="alert">{error}</p>}
      {notice?.plan === plan && (
        <p role="status">
          {notice.text}
          {notice.next && !busy && !blocked && " " + notice.next}
        </p>
      )}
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
      {list && (
        <OpenList
          list={list}
          show={setList}
          onRemoved={() => setNotice(null)}
        />
      )}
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
    if (tabToken()) void run(load);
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
