import { Button, Field, Input } from "../components";
import styles from "./RecipeForm.module.css";

export interface ActionDraft {
  label: string;
  ingredientUids: string[];
  equipment: string;
  temperature: string;
  activeMinutes: string;
  passiveMinutes: string;
}

export const emptyAction = (): ActionDraft => ({
  label: "",
  ingredientUids: [],
  equipment: "",
  temperature: "",
  activeMinutes: "",
  passiveMinutes: "",
});

interface ActionEditorProps {
  number: number;
  action: ActionDraft;
  ingredients: { uid: string; item: string }[];
  onChange: (action: ActionDraft) => void;
  onRemove: () => void;
}

export function RecipeActionEditor({
  number,
  action,
  ingredients,
  onChange,
  onRemove,
}: ActionEditorProps) {
  const patch = (next: Partial<ActionDraft>) =>
    onChange({ ...action, ...next });
  return (
    <div className={styles.actionEditor}>
      <Field label="Compact action label">
        <Input
          aria-label={`Action label for step ${number}`}
          value={action.label}
          maxLength={120}
          onChange={(e) => patch({ label: e.target.value })}
        />
      </Field>
      <fieldset className={styles.group}>
        <legend>Ingredient inputs</legend>
        {ingredients
          .filter((row) => row.item.trim())
          .map((row) => {
            const index = ingredients.indexOf(row) + 1;
            return (
              <label key={row.uid}>
                <input
                  type="checkbox"
                  aria-label={`Use ${row.item} (ingredient ${index}) for step ${number}`}
                  checked={action.ingredientUids.includes(row.uid)}
                  onChange={(e) =>
                    patch({
                      ingredientUids: e.target.checked
                        ? [...action.ingredientUids, row.uid]
                        : action.ingredientUids.filter(
                            (uid) => uid !== row.uid,
                          ),
                    })
                  }
                />{" "}
                {row.item} (ingredient {index})
              </label>
            );
          })}
        {action.ingredientUids
          .filter(
            (uid) =>
              !ingredients.some((row) => row.uid === uid && row.item.trim()),
          )
          .map((uid) => (
            <Button
              key={uid}
              variant="ghost"
              onClick={() =>
                patch({
                  ingredientUids: action.ingredientUids.filter(
                    (id) => id !== uid,
                  ),
                })
              }
            >
              Remove missing ingredient reference
            </Button>
          ))}
      </fieldset>
      <div className={styles.scalars}>
        <Field label="Equipment" hint="Separate multiple tools with commas.">
          <Input
            aria-label={`Equipment for step ${number}`}
            value={action.equipment}
            onChange={(e) => patch({ equipment: e.target.value })}
          />
        </Field>
        <Field label="Temperature">
          <Input
            aria-label={`Temperature for step ${number}`}
            value={action.temperature}
            onChange={(e) => patch({ temperature: e.target.value })}
          />
        </Field>
        <Field label="Active minutes">
          <Input
            aria-label={`Active minutes for step ${number}`}
            type="number"
            min="0"
            step="1"
            value={action.activeMinutes}
            onChange={(e) => patch({ activeMinutes: e.target.value })}
          />
        </Field>
        <Field label="Passive minutes">
          <Input
            aria-label={`Passive minutes for step ${number}`}
            type="number"
            min="0"
            step="1"
            value={action.passiveMinutes}
            onChange={(e) => patch({ passiveMinutes: e.target.value })}
          />
        </Field>
      </div>
      <Button variant="ghost" onClick={onRemove}>
        Remove action details
      </Button>
    </div>
  );
}
