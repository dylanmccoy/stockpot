import { useState } from "react";
import { stateField, typedState } from "../foodState";
import { ChoicePicker } from "../ChoicePicker";
import type { Amount, Choice, Interpretation } from "../IngredientReview";
import { clearFoodEvidence, requestedOf, withFood } from "../lineFood";
import { amountLabel } from "../lineReading";
import { Button } from "../parts/Button";
import { Checkbox } from "../parts/Checkbox";
import { Input, Select, TextArea } from "../parts/Field";
import { More } from "../parts/More";
import type { Faults } from "./faults";

type PackageAmount = NonNullable<Choice["package"]>;
type Evidence = NonNullable<Choice["equivalents"]>[number];
type Requirement = Interpretation["requirements"][number];
/** What is wrong with a field, by its place inside the amount or evidence. */
type Fault = (at: string) => string | undefined;
const within =
  (fault: Fault | undefined, at: string): Fault =>
  (rest) =>
    fault?.(at + "." + rest);

const unspecified = (): Amount => ({
  kind: "unspecified",
  value: null,
  min: null,
  max: null,
  unit: null,
  approximate: false,
});
const measured = (value: string, unit: string | null = null): Amount => ({
  ...unspecified(),
  kind: "measured",
  value,
  unit,
});
/** The amount alone, as the first of a sum. */
const termOf = ({ value, min, max, unit, source_unit }: Amount): Amount => ({
  ...{ ...unspecified(), kind: "measured", value, min, max, unit },
  ...(source_unit ? { source_unit } : {}),
});
const blankChoice = (): Choice => ({
  food: "",
  amount: unspecified(),
  package: null,
  size: null,
  preparation: [],
  form_constraint: null,
  purpose: null,
  notes: null,
});

const BOX = "grid min-w-0 gap-3 rounded-lg border border-line p-3";
const TITLE = "px-1 font-bold";
const PAIR = "grid items-start gap-3 md:grid-cols-2";

const BASES = (
  <>
    <option value="purchase">What is bought</option>
    <option value="consumption">What goes into the dish</option>
    <option value="usable">What is left after trimming</option>
  </>
);

export function AmountFields({
  label,
  amount,
  onChange,
  allowSum = true,
  fault,
}: {
  label: string;
  amount: Amount;
  onChange: (amount: Amount) => void;
  /** Without it the amount can only be measured, such as the content of a package. */
  allowSum?: boolean;
  fault?: Fault;
}) {
  const { sum } = amount;
  return (
    <fieldset className={BOX}>
      <legend className={TITLE}>{label}</legend>
      {(allowSum || amount.kind !== "measured") && (
        <Select
          label="Kind"
          value={amount.kind}
          error={fault?.("kind")}
          onChange={(e) => {
            const kind = e.target.value as Amount["kind"];
            onChange({
              ...unspecified(),
              kind,
              value: kind === "measured" ? "1" : null,
            });
          }}
        >
          <option value="measured">Measured</option>
          <option value="unspecified">Not given</option>
          <option value="to_taste">To taste</option>
          <option value="as_needed">As needed</option>
        </Select>
      )}
      {amount.kind === "measured" && !sum && (
        <div className="grid grid-cols-2 items-start gap-3">
          {(amount.min !== null || amount.max !== null
            ? (["min", "max"] as const)
            : (["value"] as const)
          ).map((end) => (
            <Input
              key={end}
              label={
                { value: "How much", min: "At least", max: "At most" }[end]
              }
              value={amount[end] ?? ""}
              error={fault?.(end)}
              onChange={(e) =>
                onChange({ ...amount, [end]: e.target.value.trim() })
              }
            />
          ))}
          <Input
            label="Unit"
            value={amount.unit ?? ""}
            maxLength={80}
            error={fault?.("unit")}
            onChange={(e) =>
              onChange({
                ...amount,
                unit: e.target.value || null,
                source_unit: null,
              })
            }
          />
        </div>
      )}
      {sum?.map((term, index) => (
        <div key={index} className="grid justify-items-start gap-2">
          <AmountFields
            label={"Term " + (index + 1)}
            amount={term}
            allowSum={false}
            fault={within(fault, "sum." + index)}
            onChange={(next) =>
              onChange({
                ...amount,
                sum: sum.map((t, i) => (i === index ? next : t)),
              })
            }
          />
          {sum.length > 2 && (
            <Button
              onClick={() =>
                onChange({ ...amount, sum: sum.filter((_, i) => i !== index) })
              }
            >
              Remove term
            </Button>
          )}
        </div>
      ))}
      {sum && sum.length < 20 && (
        <Button
          className="justify-self-start"
          onClick={() =>
            onChange({
              ...amount,
              sum: [...sum, measured("1", sum[sum.length - 1].unit)],
            })
          }
        >
          Add term
        </Button>
      )}
      {amount.kind === "measured" && (
        <div className="flex flex-wrap gap-x-5">
          {!sum && (
            <Checkbox
              checked={amount.min !== null || amount.max !== null}
              onChange={(e) =>
                onChange({
                  ...amount,
                  value: e.target.checked ? null : "1",
                  min: e.target.checked ? "1" : null,
                  max: e.target.checked ? "2" : null,
                })
              }
            >
              Range
            </Checkbox>
          )}
          <Checkbox
            checked={amount.approximate}
            onChange={(e) =>
              onChange({ ...amount, approximate: e.target.checked })
            }
          >
            {sum ? "Approximate total" : "Approximate"}
          </Checkbox>
          {allowSum && (
            <Checkbox
              checked={!!sum}
              onChange={(e) =>
                onChange(
                  e.target.checked
                    ? {
                        ...unspecified(),
                        kind: "measured",
                        // What is there already stays the first term.
                        sum: [termOf(amount), measured("1", amount.unit)],
                      }
                    : { ...measured("1"), ...sum?.[0] },
                )
              }
            >
              Sum of amounts
            </Checkbox>
          )}
        </div>
      )}
    </fieldset>
  );
}

function PackageFields({
  amount,
  onChange,
  fault,
  depth = 0,
}: {
  amount: PackageAmount;
  onChange: (amount: PackageAmount) => void;
  fault: Fault;
  depth?: number;
}) {
  return (
    <div className="grid gap-3">
      <AmountFields
        label={depth ? "Package inside it holds" : "One package holds"}
        amount={amount}
        allowSum={false}
        fault={fault}
        onChange={(next) => onChange({ ...next, package: amount.package })}
      />
      {depth < 6 && (
        <Checkbox
          checked={!!amount.package}
          onChange={(e) =>
            onChange({
              ...amount,
              package: e.target.checked ? measured("1", "g") : null,
            })
          }
        >
          It holds smaller packages
        </Checkbox>
      )}
      {amount.package && (
        <PackageFields
          amount={amount.package}
          depth={depth + 1}
          fault={within(fault, "package")}
          onChange={(next) => onChange({ ...amount, package: next })}
        />
      )}
    </div>
  );
}

function EvidenceFields({
  label,
  evidence,
  onChange,
  fault,
  isYield = false,
}: {
  label: string;
  evidence: Evidence;
  onChange: (value: Evidence) => void;
  fault: Fault;
  isYield?: boolean;
}) {
  return (
    <fieldset className={BOX}>
      <legend className={TITLE}>{label}</legend>
      <AmountFields
        label="It is"
        amount={evidence.amount}
        allowSum={false}
        fault={within(fault, "amount")}
        onChange={(amount) => onChange({ ...evidence, amount })}
      />
      <div className={PAIR}>
        <Input
          maxLength={100}
          label={isYield ? "State, such as drained" : "State of the food"}
          value={stateField(evidence.state ?? "")}
          error={fault("state")}
          onChange={(e) =>
            onChange({ ...evidence, state: typedState(e.target.value) })
          }
        />
        {!isYield && (
          <Select
            label="Measured of"
            value={evidence.basis ?? "consumption"}
            onChange={(e) =>
              onChange({
                ...evidence,
                basis: e.target.value as Evidence["basis"],
              })
            }
          >
            {BASES}
          </Select>
        )}
        <Input
          label="Who says so"
          maxLength={300}
          value={evidence.source ?? "author"}
          error={fault("source")}
          onChange={(e) => onChange({ ...evidence, source: e.target.value })}
        />
        <Select
          label="How sure"
          value={evidence.certainty ?? "exact"}
          onChange={(e) =>
            onChange({
              ...evidence,
              certainty: e.target.value as Evidence["certainty"],
            })
          }
        >
          <option value="exact">Exact</option>
          <option value="estimated">Estimated</option>
        </Select>
        <Input
          label="Kind of source"
          maxLength={300}
          value={evidence.source_family ?? ""}
          onChange={(e) =>
            onChange({ ...evidence, source_family: e.target.value || null })
          }
        />
        <Input
          label="When it holds"
          maxLength={300}
          value={evidence.context ?? ""}
          onChange={(e) => onChange({ ...evidence, context: e.target.value })}
        />
        <Select
          label="Cups and spoons"
          value={evidence.convention ?? ""}
          onChange={(e) =>
            onChange({
              ...evidence,
              convention: (e.target.value || null) as Evidence["convention"],
            })
          }
        >
          <option value="">As in the recipe</option>
          <option value="us_customary">US customary</option>
          <option value="metric">Metric</option>
          <option value="uk">UK imperial</option>
        </Select>
      </div>
    </fieldset>
  );
}

/** Few lines have any of these, so they open with one more press. */
function OtherMeasures({
  choice,
  change,
  fault,
}: {
  choice: Choice;
  change: (choice: Choice) => void;
  fault: Fault;
}) {
  const { additional = [], equivalents = [] } = choice;
  return (
    <More title="Packages and other measures">
      <Checkbox
        checked={choice.package !== null}
        onChange={(e) =>
          change({
            ...choice,
            package: e.target.checked ? measured("1") : null,
            // One line has one of both.
            per_item: e.target.checked ? null : choice.per_item,
          })
        }
      >
        Has package
      </Checkbox>
      {choice.package && (
        <PackageFields
          amount={choice.package}
          fault={within(fault, "package")}
          onChange={(next) => change({ ...choice, package: next })}
        />
      )}
      <Checkbox
        checked={!!choice.per_item}
        onChange={(e) =>
          change({
            ...choice,
            per_item: e.target.checked ? measured("1", "g") : null,
            package: e.target.checked ? null : choice.package,
          })
        }
      >
        Amount of each item
      </Checkbox>
      {choice.per_item && (
        <AmountFields
          label="Each item is"
          amount={choice.per_item}
          allowSum={false}
          fault={within(fault, "per_item")}
          onChange={(next) => change({ ...choice, per_item: next })}
        />
      )}
      <div className={PAIR}>
        <Select
          label="What the unit counts"
          value={choice.unit_kind ?? ""}
          onChange={(e) =>
            change({
              ...choice,
              unit_kind: (e.target.value || null) as Choice["unit_kind"],
            })
          }
        >
          <option value="">Not said</option>
          <option value="item">Single items</option>
          <option value="package">Packages</option>
        </Select>
        <Select
          label="Measured of"
          value={choice.basis ?? "consumption"}
          onChange={(e) =>
            change({ ...choice, basis: e.target.value as Choice["basis"] })
          }
        >
          {BASES}
        </Select>
      </div>
      {additional.map((extra, index) => {
        const set = (next: typeof additional) =>
          change({ ...choice, additional: next });
        const replace = (next: (typeof additional)[number]) =>
          set(additional.map((v, i) => (i === index ? next : v)));
        const at = within(fault, "additional." + index);
        return (
          <div key={index} className="grid justify-items-start gap-2">
            <AmountFields
              label={"Extra amount " + (index + 1)}
              amount={extra}
              fault={at}
              onChange={(next) => replace({ ...next, purpose: extra.purpose })}
            />
            <Input
              label="What the extra amount is for"
              maxLength={300}
              value={extra.purpose}
              error={at("purpose")}
              onChange={(e) => replace({ ...extra, purpose: e.target.value })}
            />
            <Button
              onClick={() => set(additional.filter((_, i) => i !== index))}
            >
              Remove extra amount {index + 1}
            </Button>
          </div>
        );
      })}
      {equivalents.map((each, index) => {
        const set = (next: typeof equivalents) =>
          change({ ...choice, equivalents: next });
        return (
          <div key={index} className="grid justify-items-start gap-2">
            <EvidenceFields
              label={"Same amount in another unit " + (index + 1)}
              evidence={each}
              fault={within(fault, "equivalents." + index)}
              onChange={(next) =>
                set(equivalents.map((v, i) => (i === index ? next : v)))
              }
            />
            <Button
              onClick={() => set(equivalents.filter((_, i) => i !== index))}
            >
              Remove other unit {index + 1}
            </Button>
          </div>
        );
      })}
      <Checkbox
        checked={!!choice.yield}
        onChange={(e) =>
          change({
            ...choice,
            yield: e.target.checked
              ? {
                  amount: measured("1", "g"),
                  state: "drained",
                  basis: "usable",
                  source: "author",
                  certainty: "exact",
                }
              : null,
          })
        }
      >
        Usable amount, such as drained
      </Checkbox>
      {choice.yield && (
        <EvidenceFields
          label="Usable amount"
          evidence={choice.yield}
          isYield
          fault={within(fault, "yield")}
          onChange={(next) => change({ ...choice, yield: next })}
        />
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          onClick={() =>
            change({
              ...choice,
              equivalents: [
                ...equivalents,
                {
                  amount: measured("1", "g"),
                  source: "author",
                  certainty: "exact",
                },
              ],
            })
          }
        >
          Add another unit
        </Button>
        <Button
          onClick={() =>
            change({
              ...choice,
              additional: [
                ...additional,
                { ...unspecified(), kind: "as_needed", purpose: "greasing" },
              ],
            })
          }
        >
          Add extra amount
        </Button>
      </div>
    </More>
  );
}

/** One food of a line, or an alternative to it. */
function ChoiceFields({
  choice,
  change,
  cleared,
  fault,
}: {
  choice: Choice;
  change: (choice: Choice) => void;
  /** Something that was true of the old food or amount only was cleared. */
  cleared: () => void;
  fault: Fault;
}) {
  const { amount, substitution, satisfaction } = choice;
  const asked = requestedOf(choice);
  const form = (substitution ?? satisfaction)?.requested_form;
  const askedLabel = asked.food + (form ? " (" + form + ")" : "");
  function clear(next: Partial<Choice>) {
    cleared();
    change({
      ...clearFoodEvidence(choice),
      food_id: null,
      substitution: null,
      satisfaction: null,
      selection_evidence: null,
      ...next,
    });
  }
  const restore = () =>
    clear({
      food: asked.food,
      amount: asked.amount,
      form_constraint: form ?? choice.form_constraint,
    });
  return (
    <>
      <Input
        label="Food"
        maxLength={300}
        disabled={!!substitution}
        value={choice.food}
        error={fault("food")}
        hint={
          choice.food_id
            ? "One of your foods."
            : "None of your foods is chosen, so stock and shopping leave it out."
        }
        onChange={(e) => clear({ food: e.target.value })}
      />
      {(substitution || satisfaction) && (
        <div className="grid justify-items-start gap-2">
          <p>
            {substitution
              ? `Instead of ${amountLabel(asked.amount)} ${askedLabel}. Takes ${substitution.quantity_factor} times as much.`
              : `Taken for ${askedLabel}.`}
          </p>
          <Button onClick={restore}>
            {substitution
              ? "Restore requested food and amount"
              : "Restore requested food"}
          </Button>
        </div>
      )}
      <More title="Choose from your foods">
        <ChoicePicker
          key={asked.food}
          initial={asked.food}
          amount={asked.amount}
          onSelect={(picked) => {
            const next = withFood(choice, picked);
            if (next.changed) cleared();
            change(next.choice);
          }}
        />
      </More>
      {substitution ? (
        <p>Amount: {amountLabel(amount)}. It follows the substitution.</p>
      ) : (
        <AmountFields
          label="Amount"
          amount={amount}
          fault={within(fault, "amount")}
          onChange={(next) => {
            const unitChanged =
              next.unit !== amount.unit || !!next.sum !== !!amount.sum;
            if (
              choice.equivalents?.length ||
              choice.yield ||
              (unitChanged && (choice.package || choice.per_item))
            )
              cleared();
            change({
              ...choice,
              amount: next,
              equivalents: [],
              yield: null,
              ...(unitChanged
                ? { package: null, per_item: null, unit_kind: null }
                : {}),
            });
          }}
        />
      )}
      <Input
        label="Preparation, comma separated"
        value={choice.preparation.join(",")}
        onChange={(e) =>
          change({ ...choice, preparation: e.target.value.split(",") })
        }
      />
      <More title="Size, form and notes">
        <div className={PAIR}>
          <Input
            label="Size"
            maxLength={80}
            value={choice.size ?? ""}
            onChange={(e) =>
              change({ ...choice, size: e.target.value || null })
            }
          />
          <Input
            label="Form, such as whole or ground"
            maxLength={80}
            value={choice.form_constraint ?? ""}
            onChange={(e) =>
              change({ ...choice, form_constraint: e.target.value || null })
            }
          />
          <Input
            label="State, such as cooked"
            maxLength={100}
            value={stateField(choice.state ?? "")}
            onChange={(e) =>
              change({ ...choice, state: typedState(e.target.value) })
            }
          />
          <Input
            label="Purpose"
            maxLength={300}
            value={choice.purpose ?? ""}
            onChange={(e) =>
              change({ ...choice, purpose: e.target.value || null })
            }
          />
        </div>
        <Input
          label="Notes"
          maxLength={1000}
          value={choice.notes ?? ""}
          onChange={(e) => change({ ...choice, notes: e.target.value || null })}
        />
      </More>
      <OtherMeasures choice={choice} change={change} fault={fault} />
    </>
  );
}

/** Every field of what a line asks for. `onChange` gets each change at once. */
export function ReadingFields({
  reading,
  onChange,
  faults,
}: {
  reading: Interpretation;
  onChange: (reading: Interpretation) => void;
  faults?: Faults;
}) {
  const [cleared, setCleared] = useState(false);
  const { requirements } = reading;
  const change = (next: Requirement[]) =>
    onChange({ ...reading, requirements: next });
  return (
    <div className="grid gap-4">
      {cleared && (
        <p role="status" className="font-semibold">
          The food or amount changed. Check its preparation, package and other
          measures, because those of the old one were cleared.
        </p>
      )}
      {requirements.map((need, r) => {
        const set = (next: Partial<Requirement>) =>
          change(
            requirements.map((each, i) =>
              i === r ? { ...each, ...next } : each,
            ),
          );
        const { choices } = need;
        return (
          <fieldset key={r} className="grid min-w-0 gap-3">
            <legend
              className={
                requirements.length > 1 ? "text-lg font-bold" : "sr-only"
              }
            >
              Food {r + 1} of this line
            </legend>
            {choices.map((choice, c) => {
              const at = `${r}.${c}.`;
              return (
                <fieldset
                  key={c}
                  className={choices.length > 1 ? BOX : "grid min-w-0 gap-3"}
                >
                  <legend className={choices.length > 1 ? TITLE : "sr-only"}>
                    {c ? "Or alternative " + (c + 1) : "Choice 1"}
                  </legend>
                  <ChoiceFields
                    choice={choice}
                    change={(next) =>
                      set({
                        choices: choices.map((v, i) => (i === c ? next : v)),
                      })
                    }
                    cleared={() => setCleared(true)}
                    fault={(place) => faults?.get(at + place)}
                  />
                  {choices.length > 1 && (
                    <Button
                      className="justify-self-start"
                      onClick={() =>
                        set({ choices: choices.filter((_, i) => i !== c) })
                      }
                    >
                      Remove choice {c + 1}
                    </Button>
                  )}
                </fieldset>
              );
            })}
            <div className="flex flex-wrap gap-x-5">
              <Checkbox
                checked={need.optional}
                onChange={(e) => set({ optional: e.target.checked })}
              >
                Optional
              </Checkbox>
              <Checkbox
                checked={need.divided}
                onChange={(e) => set({ divided: e.target.checked })}
              >
                Divided between steps
              </Checkbox>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                onClick={() => set({ choices: [...choices, blankChoice()] })}
              >
                Add alternative
              </Button>
              <Button
                onClick={() => change(requirements.filter((_, i) => i !== r))}
              >
                Remove this food
              </Button>
            </div>
          </fieldset>
        );
      })}
      <Button
        className="justify-self-start"
        onClick={() =>
          change([
            ...requirements,
            { choices: [blankChoice()], optional: false, divided: false },
          ])
        }
      >
        Add a food to this line
      </Button>
      <TextArea
        label="Words that were not read, one per line"
        rows={2}
        value={reading.unresolved.join("\n")}
        onChange={(e) =>
          onChange({ ...reading, unresolved: e.target.value.split("\n") })
        }
      />
    </div>
  );
}
