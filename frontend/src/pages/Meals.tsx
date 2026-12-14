import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { mealsApi } from "../api/meals";
import { recipesApi } from "../api/recipes";
import type { MealCreate, MealRead, RecipeRead } from "../types";
import { Button, Card, Field, Input, Select, useToast } from "../components";
import { formatQuantity } from "../lib/format";
import styles from "./Meals.module.css";

type DraftDish = {
  key: number;
  recipeId: number | null;
  portions: number;
  included: boolean;
};
let nextKey = 1;
const blankDish = (): DraftDish => ({
  key: nextKey++,
  recipeId: null,
  portions: 1,
  included: true,
});

function draftFromMeal(meal: MealRead): DraftDish[] {
  return meal.dishes.map((dish) => ({
    key: nextKey++,
    recipeId: dish.recipe_id,
    portions: dish.portions ?? dish.recipe?.servings ?? 1,
    included: dish.included,
  }));
}

function effectiveMultiplier(
  dish: DraftDish,
  recipe: RecipeRead,
  mealMultiplier: number,
) {
  return (dish.portions * mealMultiplier) / (recipe.servings ?? 1);
}

function portionsLabel(portions: number) {
  return formatQuantity(portions, null) || String(portions);
}

export default function Meals() {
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

  const recipesById = useMemo(
    () => new Map((recipes.data ?? []).map((recipe) => [recipe.id, recipe])),
    [recipes.data],
  );
  const selectedMeal = meals.data?.find((meal) => meal.id === mealId) ?? null;
  const includedCount = draft.filter(
    (dish) => dish.included && dish.recipeId !== null,
  ).length;

  const finishSave = () => {
    void queryClient.invalidateQueries({ queryKey: ["meals"] });
    toast.show("Meal saved.", { variant: "success" });
  };
  const create = useMutation({
    mutationFn: (body: MealCreate) => mealsApi.create(body),
    onSuccess: (meal) => {
      setMealId(meal.id);
      finishSave();
    },
    onError: () =>
      toast.show("Could not save this meal.", { variant: "error" }),
  });
  const update = useMutation({
    mutationFn: (body: MealCreate) => mealsApi.update(mealId!, body),
    onSuccess: finishSave,
    onError: () =>
      toast.show("Could not save this meal.", { variant: "error" }),
  });

  const openOneOff = () => {
    setMealId(null);
    setName("Tonight's dinner");
    setDraft([blankDish()]);
    setMealMultiplier(1);
  };
  const openMeal = (meal: MealRead) => {
    setMealId(meal.id);
    setName(meal.name);
    setDraft(draftFromMeal(meal));
    setMealMultiplier(1);
  };
  const body = (): MealCreate => ({
    name: name.trim(),
    dishes: draft.flatMap((dish) =>
      dish.recipeId === null
        ? []
        : [
            {
              recipe_id: dish.recipeId,
              portions: dish.portions * mealMultiplier,
              included: dish.included,
            },
          ],
    ),
  });
  const canSave =
    name.trim().length > 0 &&
    mealMultiplier > 0 &&
    includedCount > 0 &&
    draft.every((dish) => dish.portions > 0) &&
    draft.every((dish, index) => {
      if (dish.recipeId === null || !recipesById.has(dish.recipeId))
        return false;
      const original = selectedMeal?.dishes.find(
        (entry) => entry.position === index,
      );
      return (
        !original ||
        original.recipe_id !== dish.recipeId ||
        original.status === "ready"
      );
    });
  const setDish = (key: number, patch: Partial<DraftDish>) =>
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
            Plan tonight’s dishes from household recipes. One-off edits stay
            here until you choose to save them.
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
              const recipe =
                dish.recipeId === null
                  ? null
                  : (recipesById.get(dish.recipeId) ?? null);
              const multiplier = recipe
                ? effectiveMultiplier(dish, recipe, mealMultiplier)
                : 1;
              const original = selectedMeal?.dishes.find(
                (entry) => entry.position === index,
              );
              const status =
                original?.recipe_id === dish.recipeId
                  ? original.status
                  : undefined;
              return (
                <li key={dish.key} className={styles.dish}>
                  <div className={styles.dishControls}>
                    <Field label={`Dish ${index + 1}`}>
                      <Select
                        value={dish.recipeId ?? ""}
                        onChange={(event) => {
                          const recipeId = Number(event.target.value) || null;
                          const chosen =
                            recipeId === null
                              ? null
                              : recipesById.get(recipeId);
                          setDish(dish.key, {
                            recipeId,
                            portions: chosen?.servings ?? 1,
                          });
                        }}
                      >
                        <option value="">Choose a recipe</option>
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
                      {status && status !== "ready" && (
                        <p role="alert">
                          {status === "missing"
                            ? "Recipe is missing. Replace this dish before reuse."
                            : "Recipe yield changed. Reassign portions before reuse."}
                        </p>
                      )}
                      <Link
                        to={`/recipes/${recipe.id}?multiplier=${multiplier}`}
                      >
                        Open traditional recipe at this scale
                      </Link>
                    </div>
                  )}
                  {dish.recipeId !== null && !recipe && (
                    <p role="alert">
                      Recipe is missing. Choose a replacement before reusing
                      this meal.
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
