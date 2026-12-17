import type { IngredientSelections, RecipeIngredientRead } from "../types";
import { Field } from "./Field";
import { Select } from "./Input";
import { Button } from "./Button";

export function parseIngredientSelections(
  value: string | null,
): IngredientSelections {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        ([id, choice]) =>
          /^[1-9]\d*$/.test(id) &&
          (choice === null ||
            choice === -1 ||
            (typeof choice === "string" && /^[0-9a-f]{32}$/.test(choice))),
      ),
    );
  } catch {
    return {};
  }
}

export function IngredientChoices({
  ingredients,
  selections,
  onChange,
}: {
  ingredients: RecipeIngredientRead[];
  selections: IngredientSelections;
  onChange: (selections: IngredientSelections) => void;
}) {
  const rows = ingredients.filter(
    (row) => row.optional || row.alternatives?.length,
  );
  if (!rows.length) return null;
  return (
    <fieldset>
      <legend>Ingredient choices for this cook</legend>
      {rows.map((row) => {
        const selection = Object.prototype.hasOwnProperty.call(
          selections,
          row.id,
        )
          ? selections[row.id]
          : row.default_included === false
            ? null
            : (row.default_alternative ?? -1);
        return (
          <Field key={row.id} label={`Choice for ${row.item}`}>
            <Select
              value={selection === null ? "omit" : String(selection)}
              onChange={(e) =>
                onChange({
                  ...selections,
                  [row.id]:
                    e.target.value === "omit"
                      ? null
                      : e.target.value === "-1"
                        ? -1
                        : e.target.value,
                })
              }
            >
              <option value="-1">{row.item}</option>
              {(row.alternatives ?? []).map((alt) => (
                <option key={alt.id} value={alt.id}>
                  {alt.item}
                  {alt.quantity !== null && alt.quantity !== undefined
                    ? ` · ${alt.quantity} ${alt.unit ?? ""}`
                    : ""}
                </option>
              ))}
              {row.optional && <option value="omit">Omit {row.item}</option>}
            </Select>
          </Field>
        );
      })}
      {Object.keys(selections).length > 0 && (
        <Button variant="secondary" onClick={() => onChange({})}>
          Restore recipe defaults
        </Button>
      )}
    </fieldset>
  );
}
