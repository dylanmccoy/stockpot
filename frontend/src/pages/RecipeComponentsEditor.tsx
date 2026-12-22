import { useQuery } from "@tanstack/react-query";
import { recipesApi } from "../api/recipes";
import type { RecipeComponent } from "../types";
import { Button, Field, Input, Select } from "../components";
import styles from "./RecipeComponentsEditor.module.css";

type Props = {
  recipeId?: number;
  errors?: string[];
  yieldQuantity: string;
  yieldUnit: string;
  components: RecipeComponent[];
  onChange: (next: {
    yieldQuantity?: string;
    yieldUnit?: string;
    components?: RecipeComponent[];
  }) => void;
};

export function RecipeComponentsEditor({
  recipeId,
  yieldQuantity,
  yieldUnit,
  components,
  onChange,
  errors,
}: Props) {
  const recipes = useQuery({
    queryKey: ["recipes"],
    queryFn: ({ signal }) => recipesApi.list(signal),
  });
  function update(index: number, next: Partial<RecipeComponent>) {
    onChange({
      components: components.map((row, i) =>
        i === index ? { ...row, ...next } : row,
      ),
    });
  }
  function add() {
    const available = recipes.data?.find((recipe) => recipe.id !== recipeId);
    if (!available) return;
    let n = 1;
    while (components.some((row) => row.batch === `Batch ${n}`)) n++;
    onChange({
      components: [
        ...components,
        {
          recipe_id: available.id,
          recipe_created_at: available.created_at,
          amount: 1,
          unit: available.yield_unit ?? null,
          batch: `Batch ${n}`,
        },
      ],
    });
  }
  return (
    <fieldset className={styles.section}>
      <legend>Yield and linked recipes</legend>
      {!!errors?.length && (
        <div role="alert">
          {errors.map((error) => (
            <p key={error}>{error}</p>
          ))}
        </div>
      )}
      <Field label="Recipe yield">
        <Input
          type="number"
          min="0"
          step="any"
          value={yieldQuantity}
          onChange={(e) =>
            onChange({ yieldQuantity: e.target.value, components })
          }
        />
      </Field>
      <Field label="Yield unit">
        <Input
          value={yieldUnit}
          placeholder="e.g. g"
          onChange={(e) => onChange({ yieldUnit: e.target.value, components })}
        />
      </Field>
      {components.map((row, index) => {
        const target = recipes.data?.find(
          (r) =>
            r.id === row.recipe_id && r.created_at === row.recipe_created_at,
        );
        return (
          <fieldset key={index} className={styles.row}>
            <legend>Linked use {index + 1}</legend>
            <Field label="Saved recipe">
              <Select
                value={target?.id ?? ""}
                onChange={(e) => {
                  const chosen = recipes.data?.find(
                    (r) => r.id === Number(e.target.value),
                  );
                  if (chosen)
                    update(index, {
                      recipe_id: chosen.id,
                      recipe_created_at: chosen.created_at,
                    });
                }}
              >
                {!target && <option value="">Unavailable recipe</option>}
                {recipes.data
                  ?.filter((r) => r.id !== recipeId)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.title}
                    </option>
                  ))}
              </Select>
            </Field>
            <Field label="Required amount">
              <Input
                type="number"
                min="0"
                step="any"
                value={row.amount || ""}
                onChange={(e) =>
                  update(index, { amount: Number(e.target.value) })
                }
              />
            </Field>
            <Field label="Required unit">
              <Input
                value={row.unit ?? ""}
                onChange={(e) =>
                  update(index, { unit: e.target.value || null })
                }
              />
            </Field>
            <Field label="Batch name">
              <Input
                value={row.batch}
                onChange={(e) => update(index, { batch: e.target.value })}
              />
            </Field>
            <p>Use the same batch name for uses of the same preparation.</p>
            {target && (
              <a
                href={`/recipes/${target.id}`}
                target="_blank"
                rel="noreferrer"
              >
                Open linked method
              </a>
            )}
            {target && target.yield_quantity && target.yield_unit && (
              <p>
                Recipe yield: {target.yield_quantity} {target.yield_unit}
              </p>
            )}
            {target && (!target.yield_quantity || !target.yield_unit) && (
              <p role="alert">
                This recipe needs a yield and unit. Open its method to repair
                it.
              </p>
            )}
            <Button
              variant="secondary"
              onClick={() =>
                onChange({
                  components: components.filter((_, i) => i !== index),
                })
              }
            >
              Remove link
            </Button>
          </fieldset>
        );
      })}
      <Button
        variant="secondary"
        onClick={add}
        disabled={!recipes.data?.some((r) => r.id !== recipeId)}
      >
        Add linked recipe
      </Button>
    </fieldset>
  );
}
