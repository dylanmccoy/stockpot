import { Checkbox } from "../parts/Checkbox";
import { AmountInput, Input, Select } from "../parts/Field";
import { measured } from "../readableAmount";
import {
  leftOf,
  NEW,
  planned,
  problemOf,
  RECORD,
  unusable,
  type BatchOutput,
  type Split,
} from "./split";

const LABELS = {
  made: "Made",
  used: "Used now",
  discarded: "Thrown away",
} as const;

/** What one batch made, and what of it goes in stock. Only a food chosen here gets any. */
export function KeptOutput({
  output,
  name,
  split,
  gone,
  onSplit,
}: {
  output: BatchOutput;
  /** What the batch is called on this page. */
  name: string;
  split?: Split;
  /** The foods that ran out, so nothing of them was kept. */
  gone: string[];
  onSplit: (split: Split | null) => void;
}) {
  const { unit, stock_unit, foods, planned_amount, needed_amount } = output;
  const about = <span className="sr-only"> of {name}</span>;
  const problem = split && problemOf(split, unit);
  const left = split && leftOf(split);
  const food = foods.find((each) => each.id === split?.food);
  const set = (patch: Partial<Split>) => onSplit({ ...split!, ...patch });
  return (
    <div className="grid gap-3 py-3">
      <Checkbox
        checked={!!split}
        onChange={(e) =>
          onSplit(e.target.checked ? planned(output, gone) : null)
        }
      >
        Add what you kept to stock{about}
      </Checkbox>
      {!split && planned_amount !== null && needed_amount !== null && (
        <p className="text-sm text-quiet">
          It makes {measured(planned_amount, unit)}, and this meal uses{" "}
          {measured(needed_amount, unit)}. Without the tick nothing of it goes
          in stock.
        </p>
      )}
      {split && (
        <>
          <div className="grid gap-3 md:grid-cols-3">
            {(["made", "used", "discarded"] as const).map((part) => (
              <AmountInput
                key={part}
                label={
                  <>
                    {LABELS[part]}
                    {unit !== "unit" && ` (${unit})`}
                    {about}
                  </>
                }
                value={split[part]}
                unit={unit}
                onEdit={(amount) => set({ [part]: amount })}
              />
            ))}
          </div>
          {left !== null && left !== undefined && (
            <p className="font-semibold">{measured(left, unit)} left to keep</p>
          )}
          {stock_unit === null ? (
            <p>
              Stock cannot count “{unit}”, so this is only written down with the
              cook.
            </p>
          ) : (
            <Select
              label={<>Keep it as{about}</>}
              value={split.food}
              onChange={(e) =>
                set({
                  food: e.target.value,
                  name:
                    foods.find((each) => each.id === e.target.value)?.name ??
                    "",
                })
              }
            >
              <option value="">Choose a food</option>
              {foods.map((each) => {
                const why = gone.includes(each.id)
                  ? "you said that it ran out"
                  : unusable(each, stock_unit);
                return (
                  <option key={each.id} value={each.id} disabled={!!why}>
                    {each.name}
                    {each.linked && " (this recipe’s own food)"}
                    {why && `. Not possible, because ${why}`}
                  </option>
                );
              })}
              <option value={NEW}>A new food…</option>
              <option value={RECORD}>
                Nothing in stock, only write it down
              </option>
            </Select>
          )}
          {split.food === NEW && (
            <Input
              label={<>Name of the new food{about}</>}
              value={split.name}
              maxLength={300}
              hint="Stock counts how much of it there is."
              onChange={(e) => set({ name: e.target.value })}
            />
          )}
          {food && !food.linked && (
            <p className="text-sm text-quiet">
              Recipes that link to this one use it later only once this food is
              linked in the recipe.
            </p>
          )}
          {problem && (
            <p role="status" className="font-semibold text-bad">
              {problem}
            </p>
          )}
        </>
      )}
    </div>
  );
}
