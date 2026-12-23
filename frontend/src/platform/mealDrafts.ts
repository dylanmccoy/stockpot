/**
 * The meals this tab is working on. They outlive the screen, so a reply lands on the meal it was
 * sent for whether or not anyone is looking. Tab storage is only a copy, read once after a reload.
 */
import { request, RequestError, SessionChangedError } from "./api";
import { whyRefused } from "./usePanelRequest";
import {
  readPrivateDraft,
  removePrivateDraft,
  writePrivateDraft,
} from "./draftStorage";
import {
  newDishId,
  planOf,
  type MealPlan,
  type SavedMeal,
  type StoredMeal,
} from "./mealApi";

/** A save without an answer yet. Its body never changes, so sending it again is safe. */
type Sent = {
  copy: boolean;
  method: "POST" | "PUT";
  path: string;
  plan: MealPlan;
  body: MealPlan & { operation_id: string; version?: number };
};
export type Work = {
  key: string;
  /** The saved meal the draft starts from, or null for a one-off. */
  base: SavedMeal | null;
  draft: MealPlan;
  sent: Sent | null;
  /** A replayed save not yet known to be current, so the draft is kept although it matches `base`. */
  unconfirmed?: boolean;
  /** A version saved elsewhere that the user has not answered yet. */
  newer: StoredMeal | null;
  saving: boolean;
  /** Why the last save failed. Kept here so it is still shown after leaving. */
  problem: string;
};
type State = {
  owner: string | null;
  works: Work[];
  stored: boolean;
  /** Counts acknowledged saves and deletions, so whichever list is showing can reload. */
  saves: number;
};

const blank: MealPlan = { name: "", multiplier: "1", dishes: [] };
const same = (a: MealPlan, b: MealPlan) =>
  JSON.stringify(planOf(a)) === JSON.stringify(planOf(b));
/** A tab can hold a plan from before dishes kept choices for their linked recipes. */
const withLinkedChoices = <T extends MealPlan>(plan: T): T => ({
  ...plan,
  dishes: plan.dishes.map((d) => ({
    ...d,
    component_choices: d.component_choices ?? [],
  })),
});
const kept = (owner: string | null) =>
  (readPrivateDraft<Work[]>("meals", "all", owner)?.value ?? []).map(
    (work) => ({
      ...work,
      base: work.base && withLinkedChoices(work.base),
      draft: withLinkedChoices(work.draft),
      // The body stays as it was sent, so sending it again asks about the same save.
      sent: work.sent && {
        ...work.sent,
        plan: withLinkedChoices(work.sent.plan),
      },
    }),
  );
const savedOf = (meal: StoredMeal): SavedMeal => ({
  id: meal.id,
  version: meal.version,
  ...planOf(meal),
});
export const isDirty = (work: Work) => !same(work.draft, work.base ?? blank);
/** Whether dropping this would lose anything. */
export const isUnsaved = (work: Work) =>
  !!work.sent || !!work.unconfirmed || isDirty(work);

let state: State | null = null;
const listeners = new Set<() => void>();
const tokenNow = () => sessionStorage.getItem("platform-token");

/** Forgets the copy in memory: on sign-out, and in tests to stand in for a reload. */
export function forgetMealDrafts() {
  state = null;
  listeners.forEach((tell) => tell());
}
export function subscribe(tell: () => void) {
  listeners.add(tell);
  return () => {
    listeners.delete(tell);
  };
}
export function mealDrafts(): State {
  const owner = tokenNow();
  if (state?.owner !== owner)
    state = {
      owner,
      stored: true,
      saves: 0,
      works: kept(owner),
    };
  return state!;
}

/** The only writer. Tab storage ends up holding exactly this, or nothing. */
function set(works: Work[]) {
  const { owner, saves } = mealDrafts();
  const unsaved = works
    .filter(isUnsaved)
    .map((w) => ({ ...w, saving: false, newer: null, problem: "" }));
  const stored =
    !unsaved.length || writePrivateDraft("meals", "all", owner, unsaved);
  if (!unsaved.length || !stored) removePrivateDraft("meals", "all");
  state = { owner, works, stored, saves };
  listeners.forEach((tell) => tell());
}
const find = (key: string) => mealDrafts().works.find((w) => w.key === key);
/** Changes one meal. After a discard or a sign-out it is gone, and nothing happens. */
function patch(key: string, fields: Partial<Work>) {
  if (find(key))
    set(
      mealDrafts().works.map((w) => (w.key === key ? { ...w, ...fields } : w)),
    );
}
function add(base: SavedMeal | null) {
  const work: Work = {
    key: crypto.randomUUID(),
    base,
    draft: base ?? blank,
    sent: null,
    newer: null,
    saving: false,
    problem: "",
  };
  set([...mealDrafts().works, work]);
  return work.key;
}
export const drop = (key: string) =>
  set(mealDrafts().works.filter((w) => w.key !== key));

/** Forgets a meal the server no longer has, and any draft of it. */
export function deleted(id: string) {
  const { works, saves } = mealDrafts();
  state = { ...mealDrafts(), saves: saves + 1 };
  set(works.filter((w) => w.base?.id !== id));
}

export const oneOff = () => mealDrafts().works.find((w) => !w.base);
export const startOneOff = () => oneOff()?.key ?? add(null);
export function edit(key: string, change: (plan: MealPlan) => MealPlan) {
  const work = find(key);
  if (work && !work.saving) patch(key, { draft: change(work.draft) });
}

/** The draft on another saved version. Every dish ID is one of `base`, or new. */
function onto(
  draft: MealPlan,
  base: SavedMeal,
  names = new Map<string, string>(),
): MealPlan {
  const known = new Set(base.dishes.map((d) => d.id));
  return {
    ...draft,
    dishes: draft.dishes.map((d) => {
      const id = names.get(d.id) ?? d.id;
      return {
        ...d,
        id: known.has(id) || id.startsWith("temp:") ? id : newDishId(),
      };
    }),
  };
}
export function keepDraft(key: string) {
  const work = find(key);
  if (!work?.newer) return;
  const base = savedOf(work.newer);
  patch(key, {
    base,
    draft: onto(work.draft, base),
    newer: null,
    unconfirmed: false,
    problem: "",
  });
}

/** Reads the saved meal beside the draft, after the server says it is newer. */
export async function showNewer(key: string) {
  const base = find(key)?.base;
  if (!base) return;
  const stored = await request<StoredMeal>("/meals/" + base.id);
  // The draft may have moved to that version while this was read.
  if ((find(key)?.base?.version ?? stored.version) < stored.version)
    patch(key, { newer: stored });
}

/** Sends the unanswered save and applies the answer. `aside` acknowledges a copy without moving to it. */
async function deliver(key: string, aside = false) {
  const sent = find(key)!.sent!;
  let result: SavedMeal;
  try {
    result = await request<SavedMeal>(sent.path, sent.method, sent.body);
  } catch (e) {
    // Receipts are checked first, so a refusal means this save never happened.
    if (
      e instanceof RequestError &&
      e.status >= 400 &&
      e.status < 500 &&
      ![401, 408, 429].includes(e.status)
    )
      patch(key, { sent: null });
    throw e;
  }
  const work = find(key);
  if (!work) return;
  state = { ...mealDrafts(), saves: mealDrafts().saves + 1 };
  if (aside) return patch(key, { sent: null });
  const other = mealDrafts().works.find(
    (w) => w.key !== key && w.base?.id === result.id,
  );
  if (other && isUnsaved(other)) {
    patch(key, { sent: null });
    throw new Error(
      "This was already saved as “" +
        result.name +
        "”, which has unsaved changes of its own. " +
        "Save again to keep this as another meal.",
    );
  }
  if (other) drop(other.key);
  const names = new Map(
    sent.plan.dishes.map((d, i) => [d.id, result.dishes[i].id]),
  );
  patch(key, {
    sent: null,
    newer: null,
    problem: "",
    unconfirmed: false,
    base: result,
    draft: same(work.draft, sent.plan)
      ? result
      : onto(work.draft, result, names),
  });
}

/** A replayed save answers with what it made then. The meal may have been saved again since. */
async function expectCurrent(key: string) {
  const base = find(key)?.base;
  if (!base) return;
  patch(key, { unconfirmed: true });
  let stored: StoredMeal;
  try {
    stored = await request<StoredMeal>("/meals/" + base.id);
  } catch (e) {
    if (
      e instanceof SessionChangedError ||
      (e instanceof RequestError && e.status === 401)
    )
      throw e;
    throw new Error(
      "Your save went through, but the meal could not be read again.",
    );
  }
  if (stored.version <= base.version) return patch(key, { unconfirmed: false });
  patch(key, { newer: stored });
  throw new Error(
    "Your earlier save went through, but this meal has been saved again since.",
  );
}

/** Saves everything in the draft, first finishing a save that was never answered. */
export async function save(key: string, asCopy: boolean) {
  let work = find(key);
  if (!work || work.saving) return;
  patch(key, { saving: true, problem: "" });
  try {
    if (!work.draft.name.trim())
      throw new Error("Name the meal before saving.");
    let copy = asCopy && !!work.base;
    if (work.sent) {
      const aside = work.sent.copy && !copy;
      if (work.sent.method === "POST" && !aside) copy = false;
      await deliver(key, aside);
      work = find(key);
      if (!work) return;
      if (!copy && !isDirty(work)) return await expectCurrent(key);
    }
    const plan = planOf(work.draft),
      create = copy || !work.base;
    patch(key, {
      sent: {
        copy,
        plan,
        method: create ? "POST" : "PUT",
        path: create ? "/meals" : "/meals/" + work.base!.id,
        body: {
          operation_id: crypto.randomUUID(),
          ...plan,
          ...(create ? {} : { version: work.base!.version }),
          dishes: copy
            ? plan.dishes.map((d) => ({ ...d, id: newDishId() }))
            : plan.dishes,
        },
      },
    });
    await deliver(key);
  } catch (e) {
    patch(key, { problem: e instanceof Error ? e.message : "Request failed" });
    if (whyRefused(e)?.code === "meal_changed") await showNewer(key);
    throw e;
  } finally {
    patch(key, { saving: false });
  }
}

/** Opens a saved meal with this tab's draft of it, and says when someone else has saved since. */
export async function open(id: string) {
  const held = () => mealDrafts().works.find((w) => w.base?.id === id);
  if (held()?.saving) return held()!.key;
  const stored = await request<StoredMeal>("/meals/" + id);
  const key = held()?.key ?? add(savedOf(stored));
  if (find(key)!.saving) return key;
  // Its version has passed, so sending this again only asks whether it was ours. It cannot write.
  const { sent, base } = find(key)!;
  if (sent && !sent.copy && base!.version !== stored.version) {
    patch(key, { saving: true });
    try {
      await deliver(key);
      // The receipt may be older than the meal, so the draft stays until the versions are compared.
      patch(key, { unconfirmed: true });
    } catch (e) {
      if (
        e instanceof SessionChangedError ||
        (e instanceof RequestError && e.status === 401)
      )
        throw e;
      if (find(key)?.sent) {
        patch(key, {
          problem:
            "Your last save could not be confirmed. Save again to finish it.",
        });
        return key;
      }
    } finally {
      patch(key, { saving: false });
    }
  }
  const work = find(key);
  if (!work) return key;
  if (work.base!.version >= stored.version) {
    if (work.unconfirmed) patch(key, { unconfirmed: false, problem: "" });
    return key;
  }
  patch(
    key,
    isDirty(work) || work.unconfirmed
      ? { newer: stored }
      : {
          base: savedOf(stored),
          draft: savedOf(stored),
          newer: null,
          problem: "",
        },
  );
  return key;
}
