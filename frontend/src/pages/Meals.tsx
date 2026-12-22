import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { cookingSessionsApi } from "../api/cookingSessions";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useAuth } from "../auth/useAuth";
import type { ComponentSource, PreparedLine } from "../types";
import { mealsApi } from "../api/meals";
import { recipesApi } from "../api/recipes";
import type {
  IngredientSelections,
  MealCreate,
  MealDishRead,
  MealRead,
  RecipeRead,
  SessionStart,
} from "../types";
import { IngredientChoices } from "../components/IngredientChoices";
import {
  MealEngineeringReference,
  type MealReferenceInput,
} from "./MealEngineeringTable";
import {
  Badge,
  Button,
  Card,
  Field,
  Input,
  Select,
  useToast,
} from "../components";
import { formatQuantity } from "../lib/format";
import styles from "./Meals.module.css";

type DraftDish = {
  key: string;
  savedPosition?: number | null;
  recipeId: number | null;
  recipeCreatedAt: string | null;
  referenceTitle: string;
  portions: number;
  baseServings: number | null;
  baseServingsOverride: number | null;
  included: boolean;
  selections?: IngredientSelections;
  choicesRepaired?: boolean;
};

type PersistedDraft = {
  mealId: number | null;
  name: string;
  draft: DraftDish[];
  mealMultiplier: number;
  servingTime?: string;
};

const newDishKey = () =>
  globalThis.crypto?.randomUUID?.() ??
  `${Date.now()}-${Math.random().toString(36).slice(2)}`;

const blankDish = (): DraftDish => ({
  key: newDishKey(),
  savedPosition: null,
  recipeId: null,
  recipeCreatedAt: null,
  referenceTitle: "",
  portions: 1,
  baseServings: null,
  baseServingsOverride: null,
  included: true,
});

function readPersistedDraft(key: string | null): PersistedDraft | null {
  if (!key) return null;
  try {
    const value = window.sessionStorage.getItem(key);
    if (!value) return null;
    const parsed = JSON.parse(value) as PersistedDraft;
    if (!Array.isArray(parsed.draft) || typeof parsed.name !== "string") {
      return null;
    }
    return {
      ...parsed,
      draft: parsed.draft.map((dish) => ({
        ...dish,
        key: dish.key || newDishKey(),
      })),
    };
  } catch {
    return null;
  }
}

function draftFromMeal(meal: MealRead): DraftDish[] {
  return meal.dishes.map((dish) => ({
    key: newDishKey(),
    savedPosition: dish.position,
    recipeId: dish.recipe_id,
    recipeCreatedAt: dish.recipe_created_at,
    referenceTitle: dish.reference_title,
    portions: dish.portions ?? dish.recipe?.servings ?? 1,
    baseServings: dish.base_servings ?? dish.recipe?.servings ?? null,
    baseServingsOverride: dish.base_servings_manual ? dish.base_servings : null,
    included: dish.included,
    selections: dish.selections,
  }));
}

function effectiveMultiplier(
  dish: DraftDish,
  recipe: RecipeRead,
  mealMultiplier: number,
) {
  const basis =
    dish.baseServingsOverride ?? recipe.servings ?? dish.baseServings ?? 1;
  return (dish.portions * mealMultiplier) / basis;
}

function portionsLabel(portions: number) {
  return formatQuantity(portions, null) || String(portions);
}

export default function Meals() {
  const { user } = useAuth();
  return (
    <MealsEditor key={user?.id ?? "anonymous"} userId={user?.id ?? null} />
  );
}

function MealsEditor({ userId }: { userId: number | null }) {
  const storageKey = userId === null ? null : `recipe.meals.run.${userId}`;
  const queryClient = useQueryClient();
  const toast = useToast();
  const meals = useQuery({
    queryKey: ["meals"],
    queryFn: () => mealsApi.list(),
  });
  const recipes = useQuery({
    queryKey: ["recipes"],
    queryFn: () => recipesApi.list(),
  });
  const [mealId, setMealId] = useState<number | null>(null);
  const [name, setName] = useState("Tonight's dinner");
  const [draft, setDraft] = useState<DraftDish[]>([]);
  const [mealMultiplier, setMealMultiplier] = useState(1);
  const [draftHydrated, setDraftHydrated] = useState(false);
  const [showRequirements, setShowRequirements] = useState(false);
  const [showReference, setShowReference] = useState(false);
  const [servingTime, setServingTime] = useState("");
  const [showGuidedStart, setShowGuidedStart] = useState(false);
  const [scheduleMode, setScheduleMode] = useState<"start_now" | "ready_by">(
    "start_now",
  );
  const [readyBy, setReadyBy] = useState("");
  const [readyByError, setReadyByError] = useState("");
  const startInFlight = useRef(false);

  useEffect(() => {
    const saved = readPersistedDraft(storageKey);
    if (saved) {
      setMealId(saved.mealId);
      setName(saved.name);
      setDraft(saved.draft);
      setMealMultiplier(saved.mealMultiplier);
      setServingTime(saved.servingTime ?? "");
    }
    setDraftHydrated(true);
  }, [storageKey]);

  useEffect(() => {
    if (!draftHydrated || !storageKey) return;
    if (!draft.length && mealId === null) {
      window.sessionStorage.removeItem(storageKey);
      return;
    }
    window.sessionStorage.setItem(
      storageKey,
      JSON.stringify({ mealId, name, draft, mealMultiplier, servingTime }),
    );
  }, [
    draftHydrated,
    storageKey,
    mealId,
    name,
    draft,
    mealMultiplier,
    servingTime,
  ]);

  const recipesById = useMemo(
    () => new Map((recipes.data ?? []).map((recipe) => [recipe.id, recipe])),
    [recipes.data],
  );
  const selectedMeal = meals.data?.find((meal) => meal.id === mealId) ?? null;
  const includedCount = draft.filter(
    (dish) => dish.included && dish.recipeId !== null,
  ).length;
  const validScale = Number.isFinite(mealMultiplier) && mealMultiplier > 0;

  const savedDishFor = (dish: DraftDish): MealDishRead | undefined => {
    const saved =
      dish.savedPosition === null || dish.savedPosition === undefined
        ? undefined
        : selectedMeal?.dishes[dish.savedPosition];
    return saved &&
      saved.recipe_id === dish.recipeId &&
      saved.recipe_created_at === dish.recipeCreatedAt
      ? saved
      : undefined;
  };

  const finishSave = (savedMealId?: number) => {
    if (savedMealId !== undefined) setMealId(savedMealId);
    setDraft((current) =>
      current.map((dish, position) => ({ ...dish, savedPosition: position })),
    );
    void queryClient.invalidateQueries({ queryKey: ["meals"] });
    toast.show("Meal saved.", { variant: "success" });
  };
  const onSaveError = () =>
    toast.show("Could not save this meal.", { variant: "error" });
  const create = useMutation({
    mutationFn: (body: MealCreate) => mealsApi.create(body),
    onSuccess: (meal) => finishSave(meal.id),
    onError: onSaveError,
  });
  const update = useMutation({
    mutationFn: (body: MealCreate) => mealsApi.update(mealId!, body),
    onSuccess: () => finishSave(),
    onError: onSaveError,
  });

  const resetMealRun = (
    nextMealId: number | null,
    nextName: string,
    nextDraft: DraftDish[],
  ) => {
    setShowRequirements(false);
    setShowReference(false);
    setServingTime("");
    grocery.reset();
    setMealId(nextMealId);
    setName(nextName);
    setDraft(nextDraft);
    setMealMultiplier(1);
  };
  const openOneOff = () =>
    resetMealRun(null, "Tonight's dinner", [blankDish()]);
  const openMeal = (meal: MealRead) =>
    resetMealRun(meal.id, meal.name, draftFromMeal(meal));
  const body = (): MealCreate => ({
    name: name.trim(),
    dishes: draft.flatMap((dish) =>
      dish.recipeId === null
        ? []
        : [
            {
              recipe_id: dish.recipeId,
              recipe_created_at: dish.recipeCreatedAt!,
              portions: dish.portions * mealMultiplier,
              base_servings:
                dish.baseServingsOverride ?? dish.baseServings ?? undefined,
              base_servings_manual: dish.baseServingsOverride !== null,
              included: dish.included,
              ...(dish.selections && Object.keys(dish.selections).length
                ? { selections: dish.selections }
                : {}),
            },
          ],
    ),
  });
  const needsServingRepair = (saved: MealDishRead | undefined) =>
    saved?.status === "incompatible" &&
    (!saved.choices_incompatible ||
      (saved.recipe?.servings === null &&
        saved.base_servings !== null &&
        !saved.base_servings_manual));
  const validDish = (dish: DraftDish) => {
    if (
      !Number.isFinite(dish.portions) ||
      dish.portions <= 0 ||
      dish.recipeId === null ||
      !recipesById.has(dish.recipeId) ||
      dish.recipeCreatedAt !== recipesById.get(dish.recipeId)?.created_at
    )
      return false;
    const saved = savedDishFor(dish);
    return (
      !saved ||
      saved.status === "ready" ||
      (saved.status === "incompatible" &&
        (!saved.choices_incompatible || dish.choicesRepaired === true) &&
        (!needsServingRepair(saved) ||
          (dish.baseServingsOverride !== null &&
            dish.baseServingsOverride > 0)))
    );
  };
  const canPrepare =
    validScale &&
    includedCount > 0 &&
    draft.filter((dish) => dish.included).every(validDish);
  const canSave =
    canPrepare && draft.every(validDish) && name.trim().length > 0;
  const basePlan = {
    dishes: body().dishes.map((dish) =>
      dish.included
        ? dish
        : {
            ...dish,
            portions: null,
            base_servings: null,
            base_servings_manual: false,
          },
    ),
  };
  const signature = JSON.stringify(basePlan);
  const [sourceDraft, setSourceDraft] = useState<{
    signature: string;
    choices: Record<string, ComponentSource>;
  }>({ signature: "", choices: {} });
  const choices =
    sourceDraft.signature === signature ? sourceDraft.choices : {};
  const plan = Object.keys(choices).length
    ? { ...basePlan, component_sources: choices }
    : basePlan;
  function changeSource(key: string, choice: ComponentSource) {
    setSourceDraft((previous) => {
      const next = {
        ...(previous.signature === signature ? previous.choices : {}),
      };
      const parent = JSON.parse(key) as Array<string | number>;
      for (const existing of Object.keys(next)) {
        const path = JSON.parse(existing) as Array<string | number>;
        if (
          path.length > parent.length &&
          parent.every((part, index) => path[index] === part)
        ) {
          delete next[existing];
        }
      }
      next[key] = choice;
      return { signature, choices: next };
    });
  }
  const referenceDishes: MealReferenceInput[] = validScale
    ? draft.flatMap((dish, index) => {
        const recipe =
          dish.recipeId === null ? undefined : recipesById.get(dish.recipeId);
        if (!dish.included || !recipe || !validDish(dish)) return [];
        const multiplier = effectiveMultiplier(dish, recipe, mealMultiplier);
        const selections = dish.selections ?? {};
        const query = new URLSearchParams({ multiplier: String(multiplier) });
        if (Object.keys(selections).length)
          query.set("selections", JSON.stringify(selections));
        return [
          {
            key: dish.key,
            number: index + 1,
            title: recipe.title,
            portions: dish.portions * mealMultiplier,
            recipe,
            multiplier,
            selections,
            href: `/recipes/${recipe.id}?${query}`,
          },
        ];
      })
    : [];
  const navigate = useNavigate();
  const startCooking = useMutation({
    mutationFn: (initial_schedule?: SessionStart["initial_schedule"]) =>
      cookingSessionsApi.start({
        ...plan,
        title: name.trim() || "Cooking session",
        initial_schedule,
      }),
    onSuccess: (session) => navigate(`/cooking/${session.id}`),
    onError: (error) => {
      if (error.message.includes("ready-by date"))
        setReadyByError(error.message);
    },
    onSettled: () => {
      startInFlight.current = false;
    },
  });
  const beginCooking = (guided: boolean) => {
    if (!canPrepare || startInFlight.current) return;
    let initial: SessionStart["initial_schedule"];
    if (guided) {
      if (scheduleMode === "ready_by") {
        const date = new Date(readyBy);
        if (
          !readyBy ||
          !Number.isFinite(date.getTime()) ||
          Math.abs(date.getTime() - Date.now()) > 366 * 86400000
        ) {
          setReadyByError("Choose a valid serving date within a year.");
          return;
        }
        initial = { mode: "ready_by", ready_by: date.toISOString() };
      } else initial = { mode: "start_now" };
    }
    startInFlight.current = true;
    startCooking.mutate(initial);
  };
  const requirements = useQuery({
    queryKey: ["meal-requirements", plan],
    queryFn: () => mealsApi.requirements(plan),
    enabled: (showRequirements || showReference) && canPrepare,
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
  const grocery = useMutation({
    mutationFn: (request: { plan: typeof plan; name: string }) =>
      mealsApi.createGrocery({
        ...request.plan,
        name: request.name || undefined,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["grocery"] });
      toast.show("Grocery list created.", { variant: "success" });
    },
    onError: () =>
      toast.show("Could not create the grocery list.", { variant: "error" }),
  });

  const setDish = (key: string, patch: Partial<DraftDish>) =>
    setDraft((current) =>
      current.map((dish) => (dish.key === key ? { ...dish, ...patch } : dish)),
    );
  const moveDish = (index: number, direction: number) =>
    setDraft((current) => {
      const next = [...current];
      const target = index + direction;
      if (target < 0 || target >= next.length) return current;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });

  if (meals.isError || recipes.isError)
    return (
      <section className={styles.page} role="alert">
        <h1>Meals unavailable</h1>
        <p>Could not load household meals and recipes.</p>
        <Button
          onClick={() => {
            void meals.refetch();
            void recipes.refetch();
          }}
        >
          Retry
        </Button>
      </section>
    );

  return (
    <section className={styles.page}>
      <header className={styles.header}>
        <div>
          <h1>Meals</h1>
          <p>
            Plan tonight’s dishes from household recipes. A one-off meal is for
            one dinner and stays in this session until you explicitly save it.
          </p>
        </div>
        <Button onClick={openOneOff}>Start one-off meal</Button>
      </header>
      <section aria-labelledby="saved-meals-heading">
        <h2 id="saved-meals-heading">Saved meals</h2>
        {meals.isPending ? (
          <p role="status">Loading meals…</p>
        ) : meals.data?.length ? (
          <ul className={styles.savedList}>
            {meals.data.map((meal) => (
              <li key={meal.id}>
                <Button variant="secondary" onClick={() => openMeal(meal)}>
                  {meal.name}
                </Button>
                <span>
                  {meal.dishes.filter((dish) => dish.included).length} dishes
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p>No named meals saved yet.</p>
        )}
      </section>
      {(draft.length > 0 || selectedMeal) && (
        <Card className={styles.editor}>
          <h2>{mealId ? "Edit this run" : "One-off meal"}</h2>
          <p className={styles.help}>
            {mealId
              ? "Changes are temporary until you choose Save changes."
              : "This one-event plan is temporary and creates no saved meal until you choose to save it."}
          </p>
          <div className={styles.topFields}>
            <Field label="Meal name">
              <Input
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field label="Whole-meal multiplier">
              <Input
                type="number"
                min="0.1"
                step="0.1"
                value={mealMultiplier}
                onChange={(event) =>
                  setMealMultiplier(Number(event.target.value))
                }
              />
            </Field>
          </div>
          <ol className={styles.dishList}>
            {draft.map((dish, index) => {
              const savedDish = savedDishFor(dish);
              const status = savedDish?.status;
              const currentRecipe =
                dish.recipeId === null
                  ? null
                  : (recipesById.get(dish.recipeId) ?? null);
              const identityMismatch =
                currentRecipe !== null &&
                dish.recipeCreatedAt !== currentRecipe.created_at;
              const recipe =
                currentRecipe === null ||
                status === "missing" ||
                identityMismatch
                  ? null
                  : currentRecipe;
              const multiplier = recipe
                ? effectiveMultiplier(dish, recipe, mealMultiplier)
                : 1;
              const referenceUsable =
                dish.included &&
                includedCount > 0 &&
                validScale &&
                Number.isFinite(multiplier) &&
                multiplier > 0 &&
                recipe !== null &&
                validDish(dish);
              return (
                <li key={dish.key} className={styles.dish}>
                  <div className={styles.dishControls}>
                    <Field label={`Dish ${index + 1}`}>
                      <Select
                        value={identityMismatch ? "" : (dish.recipeId ?? "")}
                        onChange={(event) => {
                          const recipeId = Number(event.target.value) || null;
                          const chosen =
                            recipeId === null
                              ? null
                              : recipesById.get(recipeId);
                          setDish(dish.key, {
                            savedPosition: null,
                            recipeId,
                            recipeCreatedAt: chosen?.created_at ?? null,
                            referenceTitle: chosen?.title ?? "",
                            portions: chosen?.servings ?? 1,
                            baseServings: chosen?.servings ?? null,
                            baseServingsOverride: null,
                            selections: {},
                          });
                        }}
                      >
                        <option value="">
                          {identityMismatch
                            ? "Saved recipe was replaced; choose the current recipe"
                            : "Choose a recipe"}
                        </option>
                        {(recipes.data ?? []).map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.title}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="Portions">
                      <Input
                        type="number"
                        min="0.1"
                        step="0.1"
                        value={dish.portions}
                        onChange={(event) =>
                          setDish(dish.key, {
                            portions: Number(event.target.value),
                          })
                        }
                      />
                    </Field>
                    <label className={styles.include}>
                      <input
                        type="checkbox"
                        checked={dish.included}
                        onChange={(event) =>
                          setDish(dish.key, { included: event.target.checked })
                        }
                      />{" "}
                      Include this run
                    </label>
                  </div>
                  <div className={styles.dishActions}>
                    <Button
                      variant="secondary"
                      disabled={index === 0}
                      onClick={() => moveDish(index, -1)}
                    >
                      Move up
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={index === draft.length - 1}
                      onClick={() => moveDish(index, 1)}
                    >
                      Move down
                    </Button>
                    <Button
                      variant="secondary"
                      onClick={() =>
                        setDraft((current) =>
                          current.filter((item) => item.key !== dish.key),
                        )
                      }
                    >
                      Remove
                    </Button>
                  </div>
                  {savedDish?.choices_incompatible &&
                    !dish.choicesRepaired &&
                    recipe && (
                      <div className={styles.repair}>
                        <p role="alert">
                          A saved ingredient choice changed. Restore the current
                          recipe defaults or choose again.
                        </p>
                        <Button
                          variant="secondary"
                          onClick={() =>
                            setDish(dish.key, {
                              selections: {},
                              choicesRepaired: true,
                            })
                          }
                        >
                          Restore current ingredient defaults
                        </Button>
                      </div>
                    )}
                  {needsServingRepair(savedDish) && recipe && (
                    <div className={styles.repair}>
                      <p role={dish.baseServingsOverride ? "status" : "alert"}>
                        {dish.baseServingsOverride
                          ? "Manual recipe yield basis set."
                          : "Recipe yield changed. Enter its serving basis before reuse."}
                      </p>
                      <Field label="Recipe serving basis">
                        <Input
                          type="number"
                          min="0.1"
                          step="0.1"
                          value={
                            dish.baseServingsOverride ?? dish.baseServings ?? ""
                          }
                          onChange={(event) =>
                            setDish(dish.key, {
                              baseServingsOverride: Number(event.target.value),
                            })
                          }
                        />
                      </Field>
                    </div>
                  )}
                  {recipe && (
                    <div className={styles.recipeReference}>
                      <strong>
                        {dish.included ? "Included" : "Omitted"}: {recipe.title}
                      </strong>
                      <span>
                        {dish.included
                          ? `Effective portions: ${portionsLabel(dish.portions * mealMultiplier)}`
                          : "Skipped for this run"}
                      </span>
                      {dish.included && (
                        <IngredientChoices
                          ingredients={recipe.ingredients}
                          selections={dish.selections ?? {}}
                          onChange={(selections) =>
                            setDish(dish.key, {
                              selections,
                              choicesRepaired: true,
                            })
                          }
                        />
                      )}
                      {referenceUsable && (
                        <Link
                          to={`/recipes/${recipe.id}?multiplier=${multiplier}${
                            dish.selections &&
                            Object.keys(dish.selections).length
                              ? "&selections=" +
                                encodeURIComponent(
                                  JSON.stringify(dish.selections),
                                )
                              : ""
                          }${
                            recipe.ingredients.some(
                              (row) => row.optional || row.alternatives?.length,
                            )
                              ? "&mealDish=" + encodeURIComponent(dish.key)
                              : ""
                          }`}
                        >
                          Open traditional recipe at this scale
                        </Link>
                      )}
                    </div>
                  )}
                  {dish.recipeId !== null && !recipe && (
                    <p role="alert">
                      {status === "missing" || identityMismatch
                        ? `Saved recipe “${dish.referenceTitle}” is missing or has been replaced. Choose a recipe to repair this dish.`
                        : "Recipe is missing. Choose a replacement before reusing this meal."}
                    </p>
                  )}
                </li>
              );
            })}
          </ol>
          <div className={styles.actions}>
            <Button
              variant="secondary"
              onClick={() => setDraft((current) => [...current, blankDish()])}
            >
              Add dish
            </Button>
            <span>
              {includedCount
                ? `${includedCount} dish${includedCount === 1 ? "" : "es"} included`
                : "Include at least one recipe to cook this meal."}
            </span>
          </div>
          <section
            aria-labelledby="meal-requirements-heading"
            className={styles.requirements}
          >
            <h3 id="meal-requirements-heading">Meal requirements</h3>
            <Button
              variant="secondary"
              disabled={!validScale || !includedCount}
              onClick={() => setShowReference((shown) => !shown)}
            >
              {showReference
                ? "Hide meal reference"
                : "View meal engineering table"}
            </Button>
            {showReference && validScale && includedCount > 0 && (
              <>
                {referenceDishes.length < includedCount && (
                  <p role="alert">
                    Some dishes need repair before they can appear in the
                    reference. Other dishes remain available.
                  </p>
                )}
                <Field label="Serving time for this run">
                  <Input
                    type="time"
                    value={servingTime}
                    onChange={(event) => setServingTime(event.target.value)}
                  />
                </Field>
                <MealEngineeringReference
                  name={name}
                  dishes={referenceDishes}
                  servingTime={servingTime}
                  components={
                    requirements.isPlaceholderData
                      ? []
                      : (requirements.data?.components ?? [])
                  }
                  printAvailable={
                    referenceDishes.length === includedCount &&
                    requirements.isSuccess &&
                    !requirements.isPlaceholderData &&
                    !requirements.isFetching
                  }
                />
                {canPrepare &&
                  (requirements.isFetching ||
                    requirements.isPlaceholderData) && (
                    <p role="status">
                      Preparing meal requirements for printing…
                    </p>
                  )}
                {requirements.isError && (
                  <p role="alert">
                    Could not prepare meal requirements for printing.{" "}
                    <button
                      type="button"
                      onClick={() => void requirements.refetch()}
                    >
                      Retry
                    </button>
                  </p>
                )}
              </>
            )}
            <Button
              disabled={!canPrepare || startCooking.isPending}
              onClick={() => beginCooking(false)}
            >
              Start self-paced cooking
            </Button>
            {startCooking.isError &&
              !startCooking.error.message.includes("ready-by date") && (
                <p role="alert">{startCooking.error.message}</p>
              )}
            <Button
              variant="secondary"
              disabled={!canPrepare || startCooking.isPending}
              aria-expanded={showGuidedStart}
              onClick={() => setShowGuidedStart((shown) => !shown)}
            >
              {showGuidedStart ? "Hide guided meal setup" : "Plan guided meal"}
            </Button>
            {showGuidedStart && (
              <form
                className={styles.guidedStart}
                onSubmit={(event) => {
                  event.preventDefault();
                  beginCooking(true);
                }}
              >
                <h4>Coordinate this meal</h4>
                <Field label="Schedule meal from">
                  <Select
                    value={scheduleMode}
                    onChange={(event) =>
                      setScheduleMode(event.target.value as typeof scheduleMode)
                    }
                  >
                    <option value="start_now">Start now</option>
                    <option value="ready_by">Ready by</option>
                  </Select>
                </Field>
                {scheduleMode === "ready_by" && (
                  <Field
                    label="Meal ready by date and time"
                    error={readyByError || undefined}
                  >
                    <Input
                      type="datetime-local"
                      required
                      value={readyBy}
                      onChange={(event) => {
                        setReadyBy(event.target.value);
                        setReadyByError("");
                        startCooking.reset();
                      }}
                    />
                  </Field>
                )}
                <Button
                  type="submit"
                  disabled={
                    !canPrepare ||
                    startCooking.isPending ||
                    (scheduleMode === "ready_by" && !readyBy)
                  }
                >
                  Start guided meal
                </Button>
              </form>
            )}
            <Button
              variant="secondary"
              disabled={!canPrepare}
              onClick={() => setShowRequirements((shown) => !shown)}
            >
              {showRequirements ? "Hide availability" : "Check availability"}
            </Button>
            <MealAvailabilitySection
              show={showRequirements}
              canPrepare={canPrepare}
              requirements={requirements}
              choices={choices}
              onResetChoices={() => setSourceDraft({ signature, choices: {} })}
              onChangeChoice={changeSource}
              groceryPending={grocery.isPending}
              createdGrocery={
                grocery.data &&
                JSON.stringify(grocery.variables) ===
                  JSON.stringify({ plan, name: name.trim() })
                  ? grocery.data.id
                  : null
              }
              onCreateGrocery={() =>
                grocery.mutate({ plan, name: name.trim() })
              }
            />
          </section>
          <div className={styles.saveActions}>
            {mealId && (
              <Button
                disabled={!canSave || update.isPending}
                onClick={() => update.mutate(body())}
              >
                Save changes
              </Button>
            )}
            <Button
              variant={mealId ? "secondary" : "primary"}
              disabled={!canSave || create.isPending}
              onClick={() => create.mutate(body())}
            >
              Save as new named meal
            </Button>
            <Button variant="secondary" onClick={openOneOff}>
              Discard changes
            </Button>
          </div>
        </Card>
      )}
    </section>
  );
}

function MealAvailabilitySection({
  show,
  canPrepare,
  requirements,
  choices,
  onResetChoices,
  onChangeChoice,
  groceryPending,
  createdGrocery,
  onCreateGrocery,
}: {
  show: boolean;
  canPrepare: boolean;
  requirements: {
    isPending: boolean;
    isError: boolean;
    isFetching: boolean;
    error: unknown;
    data?: {
      components?: PreparedLine[];
      requirements: Array<{
        item: string;
        status: string;
        display_need: number | null;
        display_have: number | null;
        display_short: number | null;
        display_unit: string;
        sources: Array<{
          dish_title: string;
          quantity: number | null;
          unit: string | null;
        }>;
      }>;
    };
  };
  choices: Record<string, ComponentSource>;
  onResetChoices: () => void;
  onChangeChoice: (key: string, choice: ComponentSource) => void;
  groceryPending: boolean;
  createdGrocery: number | null;
  onCreateGrocery: () => void;
}) {
  if (!show) return null;
  if (!canPrepare) return <p>Complete the included dishes to check stock.</p>;
  if (requirements.isPending) return <p role="status">Checking stock…</p>;
  if (requirements.isError)
    return (
      <div role="alert">
        <p>
          {requirements.error instanceof Error
            ? requirements.error.message
            : "Could not check meal availability."}
        </p>
        {Object.keys(choices).length > 0 && (
          <button type="button" onClick={onResetChoices}>
            Reset component choices
          </button>
        )}
      </div>
    );
  if (!requirements.data) return null;
  return (
    <>
      {!!requirements.data.components?.length && (
        <section aria-label="Prepared components">
          <h4>Prepared components</h4>
          {requirements.data.components.map((component) => (
            <PreparedSourceControl
              key={component.key + ":" + component.used + ":" + component.mode}
              component={component}
              choice={choices[component.key]}
              onChange={(choice) => onChangeChoice(component.key, choice)}
            />
          ))}
        </section>
      )}
      {requirements.data.requirements.length ? (
        <ul>
          {requirements.data.requirements.map((line, index) => (
            <li key={index}>
              <strong>{line.item}</strong>{" "}
              {line.status === "to_taste" ? (
                "To taste"
              ) : (
                <span>
                  Need {formatQuantity(line.display_need, line.display_unit)}{" "}
                  {line.display_unit}
                  {line.status !== "have_uncertain" &&
                    line.display_have !== null &&
                    ` · Have ${formatQuantity(line.display_have, line.display_unit)} ${line.display_unit}`}
                  {line.status === "have_uncertain" ? (
                    <>
                      {" "}
                      <Badge tone="warn">Check what you have</Badge> You have
                      some, but in a unit we can’t compare.
                    </>
                  ) : line.display_short !== null && line.display_short > 0 ? (
                    ` · Short ${formatQuantity(line.display_short, line.display_unit)} ${line.display_unit}`
                  ) : line.status === "ok" ? (
                    " · Available"
                  ) : (
                    ""
                  )}
                </span>
              )}
              <ul aria-label={`Sources for ${line.item}`}>
                {line.sources.map((source, sourceIndex) => (
                  <li key={sourceIndex}>
                    {source.dish_title} ·{" "}
                    {source.quantity === null
                      ? "to taste"
                      : `${formatQuantity(source.quantity, source.unit)} ${source.unit ?? "unit"}`}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      ) : (
        <p>No ingredients in the included dishes.</p>
      )}
      <Button
        disabled={groceryPending || requirements.isFetching}
        onClick={onCreateGrocery}
      >
        Create grocery list
      </Button>
      {createdGrocery !== null && (
        <Link to={`/groceries/${createdGrocery}`}>
          Open created grocery list
        </Link>
      )}
    </>
  );
}

function PreparedSourceControl({
  component,
  choice,
  onChange,
}: {
  component: PreparedLine;
  choice?: ComponentSource;
  onChange: (choice: ComponentSource) => void;
}) {
  const [amount, setAmount] = useState(
    String(choice?.use_amount ?? component.used),
  );
  const [error, setError] = useState("");
  function apply() {
    const value = Number(amount);
    if (
      !amount.trim() ||
      !Number.isFinite(value) ||
      value < 0 ||
      value > Math.min(component.available, component.required)
    ) {
      setError("Enter an amount between zero and the available requirement.");
      return;
    }
    setError("");
    onChange({ mode: component.mode, use_amount: value });
  }
  return (
    <div>
      <strong>{component.title}</strong>
      <p>
        Need {component.required} {component.unit} · Use {component.used} · Make{" "}
        {component.make} · Buy {component.purchase}
      </p>
      {component.incompatible_stock && (
        <p role="status">Stored yield uses an incompatible unit.</p>
      )}
      <Field label={`Source for ${component.title}`}>
        <Select
          value={component.mode}
          onChange={(event) =>
            onChange({ mode: event.target.value as ComponentSource["mode"] })
          }
        >
          <option value="stock_first">Use prepared stock, then make</option>
          <option value="make_all">Make all</option>
          <option value="buy_balance">Use prepared stock, then buy</option>
        </Select>
      </Field>
      {component.mode !== "make_all" && component.available > 0 && (
        <div>
          <Field
            label={`Use from stock for ${component.title} (${component.unit})`}
            error={error}
          >
            <Input
              type="number"
              min="0"
              max={Math.min(component.available, component.required)}
              step="any"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
          </Field>
          <button type="button" onClick={apply}>
            Apply allocation
          </button>
        </div>
      )}
    </div>
  );
}
