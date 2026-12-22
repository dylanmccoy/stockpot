import { Button, Field, Input } from "../components";
import type { ActionScaling } from "../types";
import { canAddDependency } from "./diagramConnectionRules";
import { ScalingEditor } from "./ScalingEditor";
import styles from "./RecipeForm.module.css";

export interface AllocationDraft {
  source: "ingredient" | "result";
  uid: string;
  mode: "amount" | "proportion" | "remainder" | "to_taste";
  amount: string;
  unit: string;
}

export interface MentionDraft {
  source: "ingredient" | "result";
  uid: string;
  start: number;
  end: number;
}

export interface ActionDraft {
  mentions?: MentionDraft[];
  scaling?: ActionScaling | null;
  allocations?: AllocationDraft[];
  outputQuantity?: string;
  outputUnit?: string;
  label: string;
  repairNeeds?: string[];
  ingredientUids: string[];
  outputName: string;
  inputStepUids: string[];
  prerequisiteUids: string[];
  equipment: string[];
  temperature: string;
  activeMinutes: string;
  passiveMinutes: string;
}

export const emptyAction = (): ActionDraft => ({
  label: "",
  ingredientUids: [],
  outputName: "",
  inputStepUids: [],
  prerequisiteUids: [],
  equipment: [""],
  temperature: "",
  activeMinutes: "",
  passiveMinutes: "",
});

interface ActionEditorProps {
  number: number;
  action: ActionDraft;
  ingredients: Array<{
    uid: string;
    item: string;
    quantity?: string;
    unit?: string;
  }>;
  steps: Array<{ uid: string; text: string; action?: ActionDraft | null }>;
  stepUid: string;
  onChange: (action: ActionDraft) => void;
  onRemove: () => void;
  errors: Record<string, string>;
}

export function RecipeActionEditor({
  number,
  action,
  ingredients,
  steps,
  stepUid,
  onChange,
  onRemove,
  errors,
}: ActionEditorProps) {
  const scalingError = (prefix: string) =>
    Object.entries(errors).find(([key]) =>
      key.startsWith(`scaling.${prefix}`),
    )?.[1];
  const patchChange = (
    index: number,
    next: Partial<NonNullable<ActionScaling["changes"]>[number]>,
  ) =>
    patch({
      scaling: {
        ...action.scaling,
        changes: action.scaling?.changes?.map((change, i) =>
          i === index ? { ...change, ...next } : change,
        ),
      },
    });
  const patch = (next: Partial<ActionDraft>) =>
    onChange({ ...action, ...next });
  return (
    <div className={styles.actionEditor}>
      {action.repairNeeds?.map((need, index) => (
        <p key={index} role="alert">
          Repair needed — {need}{" "}
          <Button
            variant="ghost"
            onClick={() =>
              patch({
                repairNeeds: action.repairNeeds?.filter((_, i) => i !== index),
              })
            }
          >
            Mark repair resolved
          </Button>
        </p>
      ))}
      {action.inputStepUids
        .filter(
          (id) =>
            !steps.some(
              (step) =>
                step.uid === id &&
                step.text.trim() &&
                step.action?.outputName.trim(),
            ),
        )
        .map((id) => (
          <p key={id} role="alert">
            This result is no longer available.{" "}
            <Button
              variant="ghost"
              onClick={() =>
                patch({
                  inputStepUids: action.inputStepUids.filter(
                    (uid) => uid !== id,
                  ),
                })
              }
            >
              Remove unavailable result
            </Button>
          </p>
        ))}
      {action.prerequisiteUids
        .filter(
          (id) => !steps.some((step) => step.uid === id && step.text.trim()),
        )
        .map((id) => (
          <p key={id} role="alert">
            This prerequisite is no longer available.{" "}
            <Button
              variant="ghost"
              onClick={() =>
                patch({
                  prerequisiteUids: action.prerequisiteUids.filter(
                    (uid) => uid !== id,
                  ),
                })
              }
            >
              Remove unavailable prerequisite
            </Button>
          </p>
        ))}
      <details>
        <summary>Scaling rules for step {number}</summary>
        <Field
          label="Batch capacity in original recipes"
          error={scalingError("batch_capacity")}
        >
          <Input
            aria-label={`Batch capacity for step ${number}`}
            type="number"
            min="0.01"
            step="any"
            value={action.scaling?.batch_capacity ?? ""}
            onChange={(e) =>
              patch({
                scaling: {
                  ...action.scaling,
                  batch_capacity: e.target.value
                    ? Number(e.target.value)
                    : null,
                },
              })
            }
          />
        </Field>
        <ScalingEditor
          label={`Result quantity scaling for step ${number}`}
          error={scalingError("output")}
          value={action.scaling?.output ?? { mode: "linear" }}
          onChange={(output) =>
            patch({ scaling: { ...action.scaling, output } })
          }
        />
        <ScalingEditor
          label={`Active time scaling for step ${number}`}
          error={scalingError("active")}
          value={action.scaling?.active ?? { mode: "fixed" }}
          onChange={(active) =>
            patch({
              scaling: {
                ...action.scaling,
                active: active ?? { mode: "linear" },
              },
            })
          }
        />
        <ScalingEditor
          label={`Passive time scaling for step ${number}`}
          error={scalingError("passive")}
          value={action.scaling?.passive ?? { mode: "fixed" }}
          onChange={(passive) =>
            patch({
              scaling: {
                ...action.scaling,
                passive: passive ?? { mode: "linear" },
              },
            })
          }
        />
        {(action.scaling?.changes ?? []).map((change, index) => (
          <fieldset key={index}>
            <legend>Change {index + 1}</legend>
            <Field label="From multiplier">
              <Input
                type="number"
                min="0.01"
                step="any"
                value={change.from_multiplier}
                onChange={(e) =>
                  patchChange(index, {
                    from_multiplier: Number(e.target.value),
                  })
                }
              />
            </Field>
            <Field label="Temperature override">
              <Input
                value={change.temperature ?? ""}
                onChange={(e) =>
                  patchChange(index, { temperature: e.target.value || null })
                }
              />
            </Field>
            <Field label="Equipment override (comma separated)">
              <Input
                defaultValue={change.equipment?.join(", ") ?? ""}
                onBlur={(e) =>
                  patchChange(index, {
                    equipment: e.target.value.trim()
                      ? e.target.value
                          .split(",")
                          .map((s) => s.trim())
                          .filter(Boolean)
                      : null,
                  })
                }
              />
            </Field>
            <Button
              variant="ghost"
              onClick={() =>
                patch({
                  scaling: {
                    ...action.scaling,
                    changes: action.scaling?.changes?.filter(
                      (_, i) => i !== index,
                    ),
                  },
                })
              }
            >
              Remove change
            </Button>
          </fieldset>
        ))}
        <Button
          variant="secondary"
          onClick={() =>
            patch({
              scaling: {
                ...action.scaling,
                changes: [
                  ...(action.scaling?.changes ?? []),
                  { from_multiplier: 2 },
                ],
              },
            })
          }
        >
          Add temperature or equipment change
        </Button>
      </details>
      <Field label="Named result (optional)">
        <Input
          aria-label={`Result name for step ${number}`}
          maxLength={120}
          value={action.outputName}
          onChange={(e) => patch({ outputName: e.target.value })}
        />
      </Field>
      <fieldset>
        <legend>Results used by step {number}</legend>
        {steps.map((step, index) =>
          step.uid !== stepUid &&
          step.text.trim() &&
          step.action?.outputName.trim() ? (
            <label key={step.uid}>
              <input
                type="checkbox"
                aria-label={`Use result ${step.action.outputName} from step ${index + 1} in step ${number}`}
                checked={action.inputStepUids.includes(step.uid)}
                disabled={
                  !action.inputStepUids.includes(step.uid) &&
                  !canAddDependency(steps, step.uid, stepUid)
                }
                onChange={(e) =>
                  patch({
                    inputStepUids: e.target.checked
                      ? [...action.inputStepUids, step.uid]
                      : action.inputStepUids.filter((id) => id !== step.uid),
                  })
                }
              />
              Step {index + 1} — {step.action.outputName}
            </label>
          ) : null,
        )}
      </fieldset>
      <fieldset>
        <legend>Steps that must finish before step {number}</legend>
        {steps.map((step, index) =>
          step.uid !== stepUid && step.text.trim() ? (
            <label key={step.uid}>
              <input
                type="checkbox"
                aria-label={`Step ${index + 1} must precede step ${number}`}
                checked={action.prerequisiteUids.includes(step.uid)}
                disabled={
                  !action.prerequisiteUids.includes(step.uid) &&
                  !canAddDependency(steps, step.uid, stepUid)
                }
                onChange={(e) =>
                  patch({
                    prerequisiteUids: e.target.checked
                      ? [...action.prerequisiteUids, step.uid]
                      : action.prerequisiteUids.filter((id) => id !== step.uid),
                  })
                }
              />
              Step {index + 1} — {step.text}
            </label>
          ) : null,
        )}
      </fieldset>
      <fieldset className={styles.group}>
        <legend>Result quantity (optional)</legend>
        {errors.output_quantity && <p role="alert">{errors.output_quantity}</p>}
        <Field label="Amount produced">
          <Input
            aria-label={`Result amount for step ${number}`}
            inputMode="decimal"
            value={action.outputQuantity ?? ""}
            onChange={(e) => patch({ outputQuantity: e.target.value })}
          />
        </Field>
        <Field label="Unit">
          <Input
            aria-label={`Result unit for step ${number}`}
            value={action.outputUnit ?? ""}
            onChange={(e) => patch({ outputUnit: e.target.value })}
          />
        </Field>
      </fieldset>
      <fieldset className={styles.group}>
        <legend>Portions used in step {number}</legend>
        {errors.allocations && <p role="alert">{errors.allocations}</p>}
        {[
          ...ingredients
            .filter((row) => action.ingredientUids.includes(row.uid))
            .map((row) => ({
              source: "ingredient" as const,
              uid: row.uid,
              name: row.item,
            })),
          ...steps
            .filter((step) => action.inputStepUids.includes(step.uid))
            .map((step) => ({
              source: "result" as const,
              uid: step.uid,
              name: step.action?.outputName || "Result",
            })),
        ].map((source) => {
          const allocation = action.allocations?.find(
            (a) => a.source === source.source && a.uid === source.uid,
          );
          const change = (next: AllocationDraft | null) => {
            const rest = (action.allocations ?? []).filter(
              (a) => a.source !== source.source || a.uid !== source.uid,
            );
            patch({ allocations: next ? [...rest, next] : rest });
          };
          return (
            <div key={source.source + source.uid}>
              <label>
                Portion of {source.name}
                <select
                  aria-label={`Portion of ${source.name} for step ${number}`}
                  value={allocation?.mode ?? "full"}
                  onChange={(e) =>
                    change(
                      e.target.value === "full"
                        ? null
                        : {
                            ...source,
                            mode: e.target.value as AllocationDraft["mode"],
                            amount: "",
                            unit: "",
                          },
                    )
                  }
                >
                  <option value="full">Full amount</option>
                  <option value="amount">Measured amount</option>
                  <option value="proportion">Proportion of total</option>
                  <option value="remainder">Remainder</option>
                  <option value="to_taste">To taste</option>
                </select>
              </label>
              {allocation &&
                (allocation.mode === "amount" ||
                  allocation.mode === "proportion") && (
                  <>
                    <Input
                      aria-label={`Portion amount of ${source.name} for step ${number}`}
                      inputMode="decimal"
                      value={allocation.amount}
                      onChange={(e) =>
                        change({ ...allocation, amount: e.target.value })
                      }
                    />
                    {allocation.mode === "amount" && (
                      <Input
                        aria-label={`Portion unit of ${source.name} for step ${number}`}
                        placeholder="Source unit"
                        value={allocation.unit}
                        onChange={(e) =>
                          change({ ...allocation, unit: e.target.value })
                        }
                      />
                    )}
                  </>
                )}
            </div>
          );
        })}
      </fieldset>
      <Field label="Compact action label" error={errors["label"]}>
        <Input
          aria-label={`Action label for step ${number}`}
          value={action.label}
          maxLength={120}
          onChange={(e) => patch({ label: e.target.value })}
        />
      </Field>
      <fieldset
        className={styles.group}
        aria-describedby={
          errors.ingredient_ids || errors.ingredient_positions
            ? `inputs-error-${number}`
            : undefined
        }
      >
        <legend>Ingredient inputs</legend>
        {(errors.ingredient_ids || errors.ingredient_positions) && (
          <p
            id={`inputs-error-${number}`}
            role="alert"
            className={styles.cellError}
          >
            {errors.ingredient_ids ?? errors.ingredient_positions}
          </p>
        )}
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
        <fieldset className={styles.group}>
          <legend>Equipment</legend>
          {action.equipment.map((tool, index) => (
            <Field
              key={index}
              label={`Tool ${index + 1}`}
              error={errors[`equipment.${index}`] ?? errors["equipment"]}
            >
              <Input
                aria-label={
                  index === 0
                    ? `Equipment for step ${number}`
                    : `Equipment ${index + 1} for step ${number}`
                }
                value={tool}
                maxLength={120}
                onChange={(e) =>
                  patch({
                    equipment: action.equipment.map((v, i) =>
                      i === index ? e.target.value : v,
                    ),
                  })
                }
              />
              {action.equipment.length > 1 && (
                <Button
                  variant="ghost"
                  onClick={() =>
                    patch({
                      equipment: action.equipment.filter((_, i) => i !== index),
                    })
                  }
                >
                  Remove tool {index + 1}
                </Button>
              )}
            </Field>
          ))}
          <Button
            variant="ghost"
            onClick={() => patch({ equipment: [...action.equipment, ""] })}
          >
            Add equipment
          </Button>
        </fieldset>
        <Field label="Temperature" error={errors["temperature"]}>
          <Input
            aria-label={`Temperature for step ${number}`}
            value={action.temperature}
            onChange={(e) => patch({ temperature: e.target.value })}
          />
        </Field>
        <Field label="Active minutes" error={errors["active_minutes"]}>
          <Input
            aria-label={`Active minutes for step ${number}`}
            inputMode="numeric"
            value={action.activeMinutes}
            onChange={(e) => patch({ activeMinutes: e.target.value })}
          />
        </Field>
        <Field label="Passive minutes" error={errors["passive_minutes"]}>
          <Input
            aria-label={`Passive minutes for step ${number}`}
            inputMode="numeric"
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
