import {
  type ComponentProps,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { RequestError, type Body, type RecipeSummary, type Reply } from "./api";
import {
  dinnerName,
  newDishId,
  type MealDish,
  type MealPlan,
  type MealPreview,
  type MealSelection,
  type MealSummary,
  type PlannedDish,
  type PreviewBody,
  type Requirement,
  type Review,
  type ReviewedDish,
} from "./mealApi";
import * as drafts from "./mealDrafts";
import { FinishTogether } from "./cooking/FinishTogether";
import { DeleteMeal } from "./DeleteMeal";
import { MealReference } from "./MealReference";
import { MealTotals } from "./MealTotals";
import { PlanBatches, type ComponentChoice } from "./PlanBatches";
import { count } from "./meals/planWords";
import { Band } from "./parts/Band";
import { Button } from "./parts/Button";
import { Card, CardButton } from "./parts/Card";
import { Checkbox } from "./parts/Checkbox";
import { Input, Select } from "./parts/Field";
import { Problem } from "./parts/Section";
import { useLoad } from "./pages/useLoad";
import { Empty, Loading } from "./parts/States";
import { leftOut } from "./recipe/shoppingWords";
import { AddToList, badScale, scaleOf } from "./shopping/AddToList";
import { tabToken } from "./signIn";
import { StartCooking, type ReviewedPlan } from "./StartCooking";
import {
  errorText,
  SignOutContext,
  usePanelRequest,
  whyRefused,
} from "./usePanelRequest";

const COLUMN = "mx-auto grid w-full max-w-list gap-4 px-4 ";

type Change = {
  kind: string;
  field?: string;
  before?: unknown;
  after?: unknown;
};

/** What stock decided for a line the cook left open, or that nothing has yet. */
const automatic = (
  planned: PlannedDish | undefined,
  requirement: Requirement,
) => {
  const line = planned?.requirements.find((r) => r.id === requirement.id);
  return line && !line.explicit
    ? `Planned with ${line.food}, going by stock.`
    : "Stock decides when you show totals.";
};

const planKey = (plan: MealPlan) =>
  JSON.stringify([plan.multiplier, plan.dishes]);

const without = (choices: ComponentChoice[], paths: string[][]) => {
  const gone = new Set(paths.map((path) => JSON.stringify(path)));
  return choices.filter((c) => !gone.has(JSON.stringify(c.path)));
};

const wording = (value: unknown) => {
  if (!value || typeof value !== "object")
    return value === undefined ? "" : String(value);
  const item = value as { text?: string; title?: string; label?: string };
  return item.text ?? item.title ?? item.label ?? "";
};

const CANNOT_NAME =
  "The recipes could not load, so nobody can say what would not be on the list.";

export function MealEditor({
  id,
  onOpen,
  onMissing,
  onOpenRecipe,
  onCook,
  onPastCooks,
  kitchen = false,
  onReading,
  onKitchen,
  kitchenLater = false,
}: {
  /** The meal in the address, "new" for one that has no record yet, or null for the list. */
  id: string | null;
  /** Changes the address. `replace` once the open meal has another name there. */
  onOpen: (id: string | null, replace?: boolean) => void;
  /** There is no such meal, and no unsaved work on it here. */
  onMissing: () => void;
  onOpenRecipe: (id: string) => void;
  /** Opens the cook session that was just started. */
  onCook: (id: string) => void;
  /** Opens the past cooks of this saved meal. */
  onPastCooks?: (id: string) => void;
  /** Kitchen view hides every control but those for reading. They stay mounted with their work. */
  kitchen?: boolean;
  /** Names the meal that is open to read, or null once none is. */
  onReading?: (key: string | null) => void;
  /** Opens kitchen view on the meal that is open to read. */
  onKitchen?: () => void;
  /** Its settings are still on their way. */
  kitchenLater?: boolean;
}) {
  const [meals, setMeals] = useState<MealSummary[]>([]);
  const [listed, setListed] = useState(false);
  const [recipes, setRecipes] = useState<RecipeSummary[]>([]);
  const { works, stored, saves } = useSyncExternalStore(
    drafts.subscribe,
    drafts.mealDrafts,
  );
  const [openKey, setOpenKey] = useState<string>();
  const shown = useRef(openKey);
  const work = works.find((w) => w.key === openKey);
  const draft = work?.draft,
    conflict = work?.newer;
  const [review, setReview] = useState<{ plan: string; result: Review } | null>(
    null,
  );
  // The last known state of each dish, so its controls stay while a newer review is on its way.
  const [known, setKnown] = useState<Record<string, ReviewedDish>>({});
  const [changes, setChanges] = useState<{
    dish: string;
    items: Change[];
  } | null>(null);
  const [replacing, setReplacing] = useState<string | null>(null);
  const [reviewRound, setReviewRound] = useState(0);
  const { read, write, run, busy, error, setError } = usePanelRequest();
  /** The lines of each recipe that nobody can read whole, for what the shopping list lacks. */
  const unread = useLoad((read) =>
    read<Reply<"SummaryList">>("/recipe-summaries"),
  );
  const signOut = useContext(SignOutContext);
  // Kept apart from a refused save, which a later review must not erase.
  const [reviewError, setReviewError] = useState("");
  const [message, setMessage] = useState("");
  const [totals, setTotals] = useState<
    (ReviewedPlan & { plan: string }) | null
  >(null);
  // Asked for again without success. They stay as totals but are not read as a meal.
  const [unrefreshed, setUnrefreshed] = useState<typeof totals>(null);
  // Shopping and Start can refresh them long after the render that they were pressed in.
  const latest = useRef(totals);
  latest.current = totals;
  const [totalsError, setTotalsError] = useState("");
  const [working, setWorking] = useState(false);
  // One reply serves both views. Each shows only once the cook opens it.
  const [totalled, setTotalled] = useState(false);
  const [reading, setReading] = useState(false);
  // Only the last request for totals may answer, for the plan it was sent with.
  const asked = useRef(0);
  const askedFor = useRef("");
  const loads = useRef(0);
  const mounted = useRef(true);
  const heading = useRef<HTMLHeadingElement>(null);
  const token = tabToken();

  const current = () => mounted.current && token === tabToken();
  const perform = (action: () => Promise<void>) =>
    run(async () => {
      setMessage("");
      await action();
    });
  const reviewPlan = (multiplier: string, dishes: MealDish[]) =>
    read<Review>("/meals/review", { multiplier, dishes });
  async function load() {
    const turn = ++loads.current;
    const [saved, library] = await Promise.all([
      read<{ meals: MealSummary[] }>("/meals"),
      read<{ recipes: RecipeSummary[] }>("/recipes"),
    ]);
    // A list asked for before a save would hide the meal it made.
    if (!saved || !library || turn !== loads.current) return;
    setMeals(saved.meals);
    setListed(true);
    setRecipes(library.recipes);
  }
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const seen = useRef(saves);
  // Whichever screen sent it, an acknowledged save or deletion can change the list.
  useEffect(() => {
    const after = saves !== seen.current;
    // Signing out clears the count. There is no list to load without a sign-in.
    const cleared = saves < seen.current;
    seen.current = saves;
    if (cleared) return;
    void load().catch((e) =>
      setError(
        after
          ? "The change was saved, but the list could not reload."
          : errorText(e),
      ),
    );
  }, [saves]); // eslint-disable-line react-hooks/exhaustive-deps

  function forgetTotals() {
    asked.current++;
    setTotals(null);
    setTotalsError("");
    setWorking(false);
    setTotalled(false);
  }
  /** Shows a meal from the start, or the list. */
  function show(key?: string) {
    if (key !== shown.current) setReading(false);
    shown.current = key;
    setOpenKey(key);
    setReview(null);
    setKnown({});
    setChanges(null);
    setReplacing(null);
    forgetTotals();
    setReviewError("");
    setError("");
    // The plan may read the same as the last one reviewed.
    setReviewRound((n) => n + 1);
  }
  const dirty = !!work && (drafts.isDirty(work) || !!work.unconfirmed);
  // A save that went through is not reported as unsaved while it waits to be read again.
  const unsaved =
    !!work && (drafts.isDirty(work) || !!work.newer || !work.base);

  const plan = draft ? planKey(draft) : "";
  useEffect(() => {
    if (!draft) return;
    let active = true;
    reviewPlan(draft.multiplier, draft.dishes)
      .then((result) => {
        if (!active || !result) return;
        setReview({ plan, result });
        setKnown((before) => ({
          ...before,
          ...Object.fromEntries(result.dishes.map((d) => [d.id, d])),
        }));
        setReviewError("");
      })
      .catch((e) => {
        if (active) setReviewError(errorText(e));
      });
    return () => {
      active = false;
    };
  }, [plan, reviewRound]); // eslint-disable-line react-hooks/exhaustive-deps

  const openToRead = reading && draft?.dishes.length ? openKey! : null;
  useEffect(() => {
    onReading?.(openToRead);
    return () => onReading?.(null);
  }, [openToRead]); // eslint-disable-line react-hooks/exhaustive-deps

  const kitchenButton = useRef<HTMLButtonElement>(null);
  const wasKitchen = useRef(kitchen);
  useEffect(() => {
    // The control that opened or closed kitchen view is gone, so the focus goes to the other.
    if (wasKitchen.current !== kitchen)
      (kitchen
        ? document.querySelector<HTMLElement>("[data-kitchen-bar] button")
        : kitchenButton.current
      )?.focus();
    wasKitchen.current = kitchen;
  }, [kitchen]);

  const drawn =
    totals?.plan === plan && totals !== unrefreshed ? totals.result : null;
  // Reading works them out too. Shopping and cooking start only from those on screen.
  const shownTotals = totalled ? totals : null;
  // “Keep my draft” moves the same plan onto a newer saved version.
  const startFrom = shownTotals && {
    ...shownTotals,
    body: {
      ...shownTotals.body,
      ...(work?.base && { meal_id: work.base.id, version: work.base.version }),
    },
  };
  // The meal being read follows every edit.
  useEffect(() => {
    if (!reading) return;
    if (totalsError || !drawn) return void showTotals();
    // An undone edit brings back the plan already drawn. Drop the request for the other one.
    if (askedFor.current === plan) return;
    asked.current++;
    setWorking(false);
  }, [reading, plan, reviewRound, work?.base?.version]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Works out the dinner against stock. Nothing reads stock before the cook asks for this. */
  async function showTotals() {
    const held = () => drafts.mealDrafts().works.find((w) => w.key === openKey);
    const sent = held();
    if (!sent) return;
    const turn = ++asked.current;
    askedFor.current = planKey(sent.draft);
    const { multiplier, dishes } = sent.draft;
    // An answer for a plan edited since is dropped. Leaving the meal ends the turn.
    const wanted = () => {
      const now = held();
      return (
        turn === asked.current &&
        !!now &&
        planKey(now.draft) === planKey(sent.draft)
      );
    };
    setWorking(true);
    setTotalsError("");
    try {
      const body: PreviewBody = {
        multiplier,
        dishes,
        ...(sent.base &&
          ({
            meal_id: sent.base.id,
            version: sent.base.version,
          } satisfies Partial<PreviewBody>)),
      };
      const result = await read<MealPreview>("/meals/preview", body);
      if (!result || turn !== asked.current) return;
      if (!wanted()) {
        setTotalsError("The plan changed while they were worked out.");
        return;
      }
      const key = planKey(sent.draft);
      setTotals({ plan: key, body, result });
      setReview({ plan: key, result });
      setKnown((before) => ({
        ...before,
        ...Object.fromEntries(result.dishes.map((d) => [d.id, d])),
      }));
    } catch (e) {
      if (!current() || !wanted()) return;
      const refusal = whyRefused(e);
      setUnrefreshed(latest.current);
      const at = dishes.findIndex((d) => d.id === refusal?.dish_id);
      setTotalsError(
        (at < 0 ? "" : `${dishName(dishes[at], at)}: `) + errorText(e),
      );
      if (refusal?.code === "meal_changed" && openKey)
        await drafts.showNewer(openKey).catch(() => undefined);
    } finally {
      if (turn === asked.current) setWorking(false);
    }
  }

  function update(fields: Partial<MealPlan>) {
    setMessage("");
    if (openKey) drafts.edit(openKey, (before) => ({ ...before, ...fields }));
  }
  function updateDish(id: string, fields: Partial<MealDish>) {
    setMessage("");
    if (openKey)
      drafts.edit(openKey, (before) => ({
        ...before,
        dishes: before.dishes.map((d) =>
          d.id === id ? { ...d, ...fields } : d,
        ),
      }));
  }
  function move(index: number, step: number) {
    if (!draft) return;
    const dishes = [...draft.dishes];
    [dishes[index], dishes[index + step]] = [
      dishes[index + step],
      dishes[index],
    ];
    update({ dishes });
  }
  function pinned(recipeId: string) {
    const recipe = recipes.find((r) => r.id === recipeId);
    return recipe && { recipe_id: recipe.id, revision_id: recipe.revision_id };
  }
  function add(recipeId: string) {
    const recipe = pinned(recipeId);
    if (!draft || !recipe) return;
    update({
      dishes: [
        ...draft.dishes,
        {
          id: newDishId(),
          ...recipe,
          included: true,
          factor: "1",
          selections: {},
          component_choices: [],
        } satisfies Body<"Dish">,
      ],
    });
  }
  /** Requirement and use IDs belong to one recipe, so another recipe keeps none of the choices. */
  function replace(id: string, recipeId: string) {
    const recipe = pinned(recipeId);
    if (!recipe) return;
    setReplacing(null);
    setChanges(null);
    updateDish(id, { ...recipe, selections: {}, component_choices: [] });
  }
  function choose(
    dish: MealDish,
    requirement: Requirement,
    fields: Partial<MealSelection>,
  ) {
    const before = dish.selections[requirement.id] ?? {
      choice_id: requirement.choices[0].id,
    };
    updateDish(dish.id, {
      selections: {
        ...dish.selections,
        [requirement.id]: { ...before, ...fields },
      },
    });
  }

  async function compare(dish: ReviewedDish) {
    const found = await read<{ changes: Change[] }>(
      `/recipes/${dish.recipe_id}/compare?before=` +
        `${encodeURIComponent(dish.revision_id)}&after=${encodeURIComponent(dish.current!.revision_id)}`,
    );
    if (found) setChanges({ dish: dish.id, items: found.changes });
  }
  async function accept(dish: MealDish, state: ReviewedDish) {
    const moved = { ...dish, revision_id: state.current!.revision_id };
    const result = await reviewPlan("1", [{ ...moved, factor: "1" }]);
    if (!result) return;
    const gone = result.dishes[0].incompatible;
    const lost = result.dishes[0].incompatible_components;
    updateDish(dish.id, {
      revision_id: moved.revision_id,
      selections: Object.fromEntries(
        Object.entries(dish.selections).filter(([id]) => !gone.includes(id)),
      ),
      component_choices: without(dish.component_choices, lost),
    });
    setChanges(null);
    const cleared = gone.map(
      (id) => state.requirements.find((r) => r.id === id)?.original ?? id,
    );
    if (lost.length)
      cleared.push(
        lost.length === 1 ? "1 linked recipe" : `${lost.length} linked recipes`,
      );
    if (cleared.length)
      setMessage("Cleared choices that no longer fit: " + cleared.join(", "));
  }
  async function restore(state: ReviewedDish) {
    const restored = await write(
      `/recipes/${state.recipe_id}/unarchive`,
      "POST",
      { base_revision: state.current!.revision_id },
    );
    if (!restored) return;
    // The plan reads the same, but totals for it may now differ.
    forgetTotals();
    setReviewRound((n) => n + 1);
    await load();
  }

  async function save(asCopy: boolean) {
    if (!openKey) return;
    setError("");
    setMessage("");
    try {
      await drafts.save(openKey, asCopy);
    } catch (e) {
      // The draft holds the reason. Meals save apart, so this takes no lock.
      if (e instanceof RequestError && e.status === 401 && current()) signOut();
      return;
    }
    if (!current()) return;
    // The meal reaches the list even when another screen is showing.
    if (shown.current === openKey) {
      show(openKey);
      setMessage("Meal saved.");
    }
  }
  /** Only the newest address may show its meal. */
  const opened = useRef(0);
  const [opening, setOpening] = useState(!!id && id !== "new");
  async function open(meal: string) {
    const turn = ++opened.current;
    setOpening(true);
    try {
      const key = await drafts.open(meal);
      if (current() && turn === opened.current) show(key);
    } catch (e) {
      if (!current() || turn !== opened.current) return;
      if (e instanceof RequestError && e.status === 401) return signOut();
      if (whyRefused(e)?.code !== "not_found") return setError(errorText(e));
      // Someone deleted it, but this tab has unsaved changes to it.
      const kept = drafts
        .mealDrafts()
        .works.find((w) => w.base?.id === meal && drafts.isUnsaved(w));
      if (kept) show(kept.key);
      else onMissing();
    } finally {
      if (current() && turn === opened.current) setOpening(false);
    }
  }
  // The address says what is open. Back and Forward change it too.
  useEffect(() => {
    const held = drafts.mealDrafts().works.find((w) => w.key === shown.current);
    if (id === "new") {
      if (!held || held.base) show(drafts.startOneOff());
    } else if (id === null) {
      if (shown.current) {
        show();
        void load().catch((e) => setError(errorText(e)));
      }
    } else if (held?.base?.id !== id) {
      show();
      void open(id);
      return;
    }
    opened.current++;
    setOpening(false);
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const recordId = work?.base?.id;
  // A first save, or a copy, gives the open meal a record of its own.
  useEffect(() => {
    if (recordId && id !== null && recordId !== id) onOpen(recordId, true);
  }, [recordId]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Drops the draft and shows what the household has now. */
  function discard() {
    if (!work) return;
    drafts.drop(work.key);
    show();
    if (work.base) void open(work.base.id);
    else onOpen(null);
  }

  function deleted(gone: string, text: string) {
    if (token !== tabToken()) return;
    const open = drafts.mealDrafts().works.find((w) => w.key === shown.current);
    drafts.deleted(gone);
    if (!mounted.current) return;
    setMeals((before) => before.filter((m) => m.id !== gone));
    if (open?.base?.id !== gone) return;
    show();
    onOpen(null, true);
    setMessage(text);
    heading.current?.focus();
  }

  const title = (dish: MealDish) => {
    const state = known[dish.id];
    if (state?.recipe_id === dish.recipe_id)
      return (state.current ?? state.reviewed)?.title ?? "Missing recipe";
    return recipes.find((r) => r.id === dish.recipe_id)?.title ?? "Recipe";
  };
  const dishName = (dish: MealDish, index: number) =>
    `dish ${index + 1}: ${title(dish)}`;
  /** The dish as it was last worked out, unless it is another recipe or revision by now. */
  const worked = (dish: MealDish) =>
    shownTotals?.result.plan?.dishes.find(
      (d) =>
        d.dish_id === dish.id &&
        d.recipe_id === dish.recipe_id &&
        d.revision_id === dish.revision_id,
    );
  const workedNames = Object.fromEntries(
    (totals?.result.dishes ?? []).map((d, i) => [d.id, dishName(d, i)]),
  );
  const fresh = review?.plan === plan ? review.result : null;
  const problems =
    fresh && !fresh.ready
      ? fresh.dishes.flatMap((dish, i) =>
          !dish.included
            ? []
            : [
                ...dish.flags.map(
                  (flag) =>
                    `dish ${i + 1}: ${title(dish)} ` +
                    (flag === "changed"
                      ? "needs its changes reviewed"
                      : flag === "archived"
                        ? "needs unarchiving, replacing or omitting"
                        : "needs replacing or omitting"),
                ),
                ...(dish.incompatible.length
                  ? [`dish ${i + 1}: ${title(dish)} needs a new choice`]
                  : []),
                ...(dish.incompatible_components.length
                  ? [
                      `dish ${i + 1}: ${title(dish)} needs its linked recipe choices cleared`,
                    ]
                  : []),
              ],
        )
      : [];
  if (fresh && !fresh.ready && !fresh.dishes.some((d) => d.included))
    problems.push("include at least one dish");

  const summaryOf = (recipeId: string) =>
    unread.data?.recipes.find(({ id }) => id === recipeId);
  // A recipe that was unarchived, added or changed since that read. What nobody can read of it is
  // not known, so it is read once more.
  const unnamed =
    fresh?.ready && draft && unread.data
      ? draft.dishes
          .filter(
            (d) =>
              d.included &&
              summaryOf(d.recipe_id)?.revision_id !== d.revision_id,
          )
          .map((d) => d.recipe_id + "@" + d.revision_id)
          .join(" ")
      : "";
  const [stillUnnamed, setStillUnnamed] = useState("");
  const nameAgain = unread.again;
  useEffect(() => {
    if (!unnamed) return;
    let active = true;
    void nameAgain().then(() => active && setStillUnnamed(unnamed));
    return () => {
      active = false;
    };
  }, [unnamed, nameAgain]);
  /** Why this meal cannot go on the shopping list, or nothing. */
  const notForList = !draft
    ? ""
    : !draft.dishes.some((d) => d.included)
      ? "Include at least one dish first."
      : badScale(draft.multiplier, "the meal multiplier") ||
        (draft.dishes.some((d) => d.included && badScale(d.factor, "it"))
          ? "Type a number for the factor of each dish, such as 2 or 1/2."
          : !fresh || unread.state === "loading"
            ? reviewError
              ? "This meal could not be checked."
              : "This meal is being checked."
            : !fresh.ready
              ? "This meal is not ready yet. The reasons are listed above."
              : unnamed && unnamed !== stillUnnamed
                ? "This meal is being checked."
                : unnamed || !unread.data
                  ? CANNOT_NAME
                  : "");

  // Someone else can delete a meal that has unsaved work here. Its draft must stay in reach.
  const unlisted = works.filter(
    (w) =>
      listed &&
      w.base &&
      drafts.isUnsaved(w) &&
      !meals.some((m) => m.id === w.base!.id),
  );

  const unsavedText = unsaved
    ? "Not saved to the household" +
      (work && drafts.isDirty(work) ? " · unsaved changes" : "") +
      "."
    : "";
  const mealName =
    dinnerName(
      draft?.name.trim() ?? "",
      (draft?.dishes ?? []).filter((d) => d.included).map(title),
    ) || "New meal";

  const picker = (label: string, onPick: (id: string) => void) => (
    <Select label={label} value="" onChange={(e) => onPick(e.target.value)}>
      <option value="">Choose a recipe</option>
      {recipes.map((r) => (
        <option key={r.id} value={r.id}>
          {r.title}
        </option>
      ))}
    </Select>
  );

  return (
    <section aria-label="Meals">
      <Band
        title={draft ? mealName : id === null ? "Saved meals" : "Meal"}
        titleRef={heading}
      >
        {!draft && id === null && (
          <div className="md:justify-self-end">
            <Button look="main" onClick={() => onOpen("new")}>
              New meal
            </Button>
          </div>
        )}
        {(draft || id !== null) && (
          <div hidden={kitchen} className="md:justify-self-end">
            <Button disabled={busy} onClick={() => onOpen(null)}>
              All meals
            </Button>
          </div>
        )}
      </Band>
      <div className={COLUMN + "pt-4 empty:hidden"}>
        {(error || work?.problem) && (
          <Problem>{error || work?.problem}</Problem>
        )}
        {reviewError && <Problem>{reviewError}</Problem>}
        {message && <p role="status">{message}</p>}
      </div>
      <fieldset disabled={busy || !!work?.saving} className="min-w-0">
        {!draft && id !== null ? (
          <div className={COLUMN + "py-5"}>
            {opening ? (
              <Loading words="Opening the meal…" />
            ) : (
              <Button
                className="justify-self-start"
                onClick={() => {
                  setError("");
                  if (id !== "new") void open(id);
                }}
              >
                Try again
              </Button>
            )}
          </div>
        ) : !draft ? (
          <div className={COLUMN + "py-5"}>
            {!listed ? (
              !error && <Loading words="Loading your saved meals…" />
            ) : meals.length ? (
              <ul aria-label="Saved meals" className="grid gap-3">
                {meals.map((m) => (
                  <li key={m.id}>
                    <Card opens className="flex min-h-16 items-center p-4">
                      <CardButton onClick={() => onOpen(m.id)}>
                        {m.name}{" "}
                        <span className="font-normal text-quiet">
                          ({count(m.dish_count, "dish", "dishes")})
                        </span>
                      </CardButton>
                    </Card>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty title="No saved meals.">
                <p>A meal is several dishes that you cook together.</p>
              </Empty>
            )}
            {!listed && error && (
              <Button
                className="justify-self-start"
                onClick={() => {
                  setError("");
                  void load().catch((e) => setError(errorText(e)));
                }}
              >
                Try again
              </Button>
            )}
            {unlisted.map((w) => (
              <Card key={w.key} tone="notice" className="grid gap-2 p-4">
                <p>
                  “{w.base!.name}” is not in this list, but this tab has unsaved
                  changes to it.
                </p>
                <Button
                  className="justify-self-start"
                  onClick={() => onOpen(w.base!.id)}
                >
                  Open draft of {w.base!.name}
                </Button>
              </Card>
            ))}
          </div>
        ) : (
          <div className="py-5">
            <div className={COLUMN}>
              <p hidden={kitchen} className="text-quiet">
                {work?.base ? "Saved meal" : "One-off meal"}
              </p>
              {unsaved && <p>{unsavedText}</p>}
              {!stored && work && drafts.isUnsaved(work) && (
                <Problem>
                  This tab cannot keep a copy. The plan is unsaved and will be
                  lost if you leave.
                </Problem>
              )}
              {conflict && kitchen && (
                <Card role="status" tone="notice" className="p-3">
                  This meal was saved elsewhere. Your draft is unchanged. Exit
                  kitchen view to choose a version.
                </Card>
              )}
              {conflict && (
                <Card
                  role="region"
                  aria-label="Saved version"
                  tone="notice"
                  className="grid gap-2 p-4"
                  hidden={kitchen}
                >
                  <p>
                    This meal was saved elsewhere. Your draft is unchanged. The
                    saved version is:
                  </p>
                  <p className="font-bold">
                    {conflict.name} · meal × {conflict.multiplier}
                  </p>
                  <ol className="list-decimal pl-6">
                    {conflict.dishes.map((d) => (
                      <li key={d.id}>
                        {(d.current ?? d.reviewed)?.title ?? "Missing recipe"} ×{" "}
                        {d.factor}
                        {d.included ? "" : " (omitted)"}
                      </li>
                    ))}
                  </ol>
                  <div className="flex flex-wrap gap-2">
                    <Button onClick={() => drafts.keepDraft(openKey!)}>
                      Keep my draft
                    </Button>
                    <Button onClick={discard}>Use the saved meal</Button>
                  </div>
                </Card>
              )}
            </div>
            <div hidden={kitchen} className={COLUMN + "pt-4"}>
              <div className="grid items-start gap-4 md:grid-cols-[2fr_1fr]">
                <Input
                  label="Meal name"
                  value={draft.name}
                  maxLength={300}
                  onChange={(e) => update({ name: e.target.value })}
                />
                <Input
                  label="Meal multiplier"
                  value={draft.multiplier}
                  maxLength={20}
                  onChange={(e) => update({ multiplier: e.target.value })}
                />
              </div>
              <ol aria-label="Dishes" className="grid gap-3">
                {draft.dishes.map((dish, index) => {
                  const name = dishName(dish, index);
                  const planned = worked(dish);
                  const outdated = totals?.plan !== plan;
                  const state =
                    known[dish.id]?.recipe_id === dish.recipe_id &&
                    known[dish.id].revision_id === dish.revision_id
                      ? known[dish.id]
                      : undefined;
                  const counted = fresh?.dishes[index];
                  return (
                    <li key={dish.id}>
                      <Card className="grid gap-3 p-4">
                        <h2 className="text-lg leading-snug font-bold">
                          {title(dish)}
                        </h2>
                        {!dish.included && <p>Omitted from this meal.</p>}
                        {state?.flags.includes("missing") && (
                          <Flag>Missing recipe. Replace or omit it.</Flag>
                        )}
                        {state?.flags.includes("changed") && (
                          <Flag>
                            <p>
                              Changed: revision {state.current?.number} is newer
                              than the reviewed revision{" "}
                              {state.reviewed?.number}.
                            </p>
                            <Button
                              onClick={() => void perform(() => compare(state))}
                            >
                              Review changes to {name}
                            </Button>
                          </Flag>
                        )}
                        {changes?.dish === dish.id && state?.current && (
                          <section
                            aria-label={"Changes to " + name}
                            className="grid justify-items-start gap-2"
                          >
                            <ul className="list-disc pl-6">
                              {changes.items.map((change, i) => (
                                <li key={i}>
                                  {change.kind} {change.field}{" "}
                                  {wording(change.before)}
                                  {change.after !== undefined &&
                                    " → " + wording(change.after)}
                                </li>
                              ))}
                            </ul>
                            <Button
                              onClick={() =>
                                void perform(() => accept(dish, state))
                              }
                            >
                              Use current revision for {name}
                            </Button>
                          </section>
                        )}
                        {state?.flags.includes("archived") && (
                          <Flag>
                            <p>Archived recipe.</p>
                            <Button
                              onClick={() => void perform(() => restore(state))}
                            >
                              Unarchive recipe for {name}
                            </Button>
                          </Flag>
                        )}
                        <Checkbox
                          checked={dish.included}
                          onChange={(e) =>
                            updateDish(dish.id, { included: e.target.checked })
                          }
                        >
                          Include {name}
                        </Checkbox>
                        <Input
                          label={"Factor for " + name}
                          value={dish.factor}
                          maxLength={20}
                          onChange={(e) =>
                            updateDish(dish.id, { factor: e.target.value })
                          }
                        />
                        {counted && (
                          <p className="text-sm text-quiet">
                            Effective factor {counted.effective_factor}×
                          </p>
                        )}
                        {state?.requirements.map((requirement) => {
                          const selection = dish.selections[requirement.id];
                          return (
                            <div
                              key={requirement.id}
                              className="grid gap-1 empty:hidden"
                            >
                              {state.incompatible.includes(requirement.id) && (
                                <Flag>
                                  The choice for {requirement.original} no
                                  longer fits. Choose again.
                                </Flag>
                              )}
                              {requirement.choices.length > 1 && (
                                <Select
                                  label={`Choice for ${requirement.original} in ${name}`}
                                  value={
                                    selection?.explicit
                                      ? selection.choice_id
                                      : ""
                                  }
                                  onChange={(e) =>
                                    choose(dish, requirement, {
                                      choice_id:
                                        e.target.value ||
                                        requirement.choices[0].id,
                                      explicit: !!e.target.value,
                                    })
                                  }
                                >
                                  <option value="">Choose automatically</option>
                                  {requirement.choices.map((c) => (
                                    <option key={c.id} value={c.id}>
                                      {c.food}
                                    </option>
                                  ))}
                                </Select>
                              )}
                              {requirement.choices.length > 1 &&
                                !selection?.explicit && (
                                  <p className="text-sm text-quiet">
                                    {automatic(
                                      outdated ? undefined : planned,
                                      requirement,
                                    )}
                                  </p>
                                )}
                              {requirement.optional && (
                                <Checkbox
                                  checked={
                                    selection?.inclusion_explicit
                                      ? (selection.included ?? true)
                                      : requirement.included
                                  }
                                  onChange={(e) =>
                                    choose(dish, requirement, {
                                      included: e.target.checked,
                                      inclusion_explicit: true,
                                    })
                                  }
                                >
                                  Include optional {requirement.original} in{" "}
                                  {name}
                                </Checkbox>
                              )}
                            </div>
                          );
                        })}
                        {!!state?.incompatible_components.length && (
                          <Flag>
                            <p>Choices for its linked recipes no longer fit.</p>
                            <Button
                              onClick={() =>
                                updateDish(dish.id, {
                                  component_choices: without(
                                    dish.component_choices,
                                    state.incompatible_components,
                                  ),
                                })
                              }
                            >
                              Clear the choices that do not fit in {name}
                            </Button>
                          </Flag>
                        )}
                        {dish.included && !!planned?.uses?.length && (
                          <div data-old>
                            <PlanBatches
                              dish={name}
                              outdated={outdated}
                              plan={{
                                ...planned,
                                prepared_stock:
                                  totals?.result.plan?.prepared_stock,
                              }}
                              choices={dish.component_choices}
                              onChange={(component_choices) =>
                                updateDish(dish.id, { component_choices })
                              }
                              onPreview={(component_choices) => {
                                updateDish(dish.id, { component_choices });
                                void showTotals();
                              }}
                              onMessage={setMessage}
                            />
                          </div>
                        )}
                        <div className="flex flex-wrap gap-x-1">
                          <Act
                            words="Move up"
                            name={name}
                            disabled={index === 0}
                            onClick={() => move(index, -1)}
                          />
                          <Act
                            words="Move down"
                            name={name}
                            disabled={index === draft.dishes.length - 1}
                            onClick={() => move(index, 1)}
                          />
                          <Act
                            words="Replace"
                            name={name}
                            aria-expanded={replacing === dish.id}
                            onClick={() =>
                              setReplacing(
                                replacing === dish.id ? null : dish.id,
                              )
                            }
                          />
                          <Act
                            words="Remove"
                            name={name}
                            onClick={() =>
                              update({
                                dishes: draft.dishes.filter(
                                  (d) => d.id !== dish.id,
                                ),
                              })
                            }
                          />
                          {!state?.flags.includes("missing") && (
                            <Act
                              words="Open recipe"
                              name={"for " + name}
                              onClick={() => onOpenRecipe(dish.recipe_id)}
                            />
                          )}
                        </div>
                        {replacing === dish.id &&
                          picker("Replacement for " + name, (id) =>
                            replace(dish.id, id),
                          )}
                      </Card>
                    </li>
                  );
                })}
              </ol>
              {picker("Add a dish", add)}
              {fresh && (
                <p role="status" className="font-semibold">
                  {fresh.ready
                    ? "Ready to use."
                    : "Not ready: " + problems.join("; ") + "."}
                </p>
              )}
              {!!draft.dishes.length && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    onClick={() => {
                      setTotalled(true);
                      void showTotals();
                    }}
                  >
                    {shownTotals && shownTotals.plan !== plan
                      ? "Update totals"
                      : "Show totals"}
                  </Button>
                  <Button
                    aria-expanded={reading}
                    onClick={() => setReading(!reading)}
                  >
                    Read the meal
                  </Button>
                  {openToRead &&
                    onKitchen &&
                    (kitchenLater ? (
                      <p role="status" className="self-center text-quiet">
                        Loading kitchen view…
                      </p>
                    ) : (
                      <Button ref={kitchenButton} onClick={onKitchen}>
                        Kitchen view
                      </Button>
                    ))}
                </div>
              )}
              {totalled && working && (
                <p role="status">Working out the totals…</p>
              )}
              {totalled && totalsError && (
                <Problem>Totals not worked out. {totalsError}</Problem>
              )}
              {shownTotals && (
                <MealTotals
                  result={shownTotals.result}
                  current={shownTotals.plan === plan}
                  names={workedNames}
                />
              )}
            </div>
            {openToRead && (
              <div className="mx-auto max-w-page px-4 py-5 md:px-6">
                <MealReference
                  key={"read:" + openKey}
                  title={mealName}
                  unsaved={unsavedText}
                  result={drawn}
                  names={workedNames}
                  problems={problems}
                  error={totalsError}
                  onRetry={() => void showTotals()}
                />
              </div>
            )}
            <div hidden={kitchen} className={COLUMN + "pt-4"}>
              <AddToList
                key={openKey}
                about={"meal:" + (work.base?.id ?? openKey)}
                blocked={notForList}
                dishes={() =>
                  draft.dishes
                    .filter((dish) => dish.included)
                    .map((dish) => ({
                      title: title(dish),
                      left: leftOut(summaryOf(dish.recipe_id)!),
                      sent: {
                        recipe_id: dish.recipe_id,
                        scale: scaleOf(draft.multiplier, dish.factor),
                        selections: dish.selections,
                        component_choices: dish.component_choices,
                      },
                    }))
                }
              />
              {notForList === CANNOT_NAME && (
                <Button
                  look="link"
                  onClick={() => {
                    void unread.again();
                    // Or the recipe is newer than what was checked.
                    setReviewRound((n) => n + 1);
                  }}
                >
                  Try again
                </Button>
              )}
              {!!draft.dishes.length && work.base && (
                <p>
                  “Finish together” goes on with a cook of this meal that was
                  used in the last 12 hours, if there is one. “Start cooking” is
                  for a cook of its own, with the totals above.
                </p>
              )}
              {!!draft.dishes.length && (
                <div data-old>
                  <StartCooking
                    reviewed={startFrom}
                    blocked={
                      shownTotals?.plan === plan
                        ? null
                        : shownTotals
                          ? "The plan changed. Update the totals before you start."
                          : "Show the totals before you start."
                    }
                    names={Object.fromEntries(
                      draft.dishes.map((d, i) => [d.id, dishName(d, i)]),
                    )}
                    onStale={() => void showTotals()}
                    onStarted={onCook}
                  />
                </div>
              )}
              {!!draft.dishes.length && (
                <FinishTogether
                  key={"together:" + openKey}
                  mealId={work.base?.id ?? null}
                  blocked={
                    conflict
                      ? "Choose between the two versions first."
                      : !work.base
                        ? "Save the meal first."
                        : dirty
                          ? "Save or discard your changes first."
                          : ""
                  }
                  dishTitle={(dishId) => {
                    const at = draft.dishes.findIndex((d) => d.id === dishId);
                    return at < 0 ? undefined : title(draft.dishes[at]);
                  }}
                />
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  look="main"
                  busy={work?.saving && "Saving…"}
                  onClick={() => void save(false)}
                >
                  Save meal
                </Button>
                {work?.base && (
                  <Button onClick={() => void save(true)}>
                    Save as new meal
                  </Button>
                )}
                {work?.base && onPastCooks && (
                  <Button onClick={() => onPastCooks(work.base!.id)}>
                    Past cooks
                  </Button>
                )}
                {dirty && <Button onClick={discard}>Discard changes</Button>}
              </div>
              {work?.base && (
                <DeleteMeal
                  key={`${openKey} ${work.base.version}`}
                  meal={work.base}
                  edited={drafts.isUnsaved(work)}
                  onStale={() => drafts.showNewer(work.key)}
                  onDeleted={(text) => deleted(work.base!.id, text)}
                />
              )}
            </div>
          </div>
        )}
      </fieldset>
    </section>
  );
}

/** Something to look at in a dish before the meal can be used. */
const Flag = ({ children }: { children: ReactNode }) => (
  <Card tone="notice" className="grid justify-items-start gap-2 p-3">
    {children}
  </Card>
);

/** One of the rarer things to do with a dish. A screen reader is told with which. */
const Act = ({
  words,
  name,
  ...props
}: Omit<ComponentProps<typeof Button>, "look" | "children"> & {
  words: string;
  name: string;
}) => (
  <Button look="link" aria-label={words + " " + name} {...props}>
    {words}
  </Button>
);
