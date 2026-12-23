import {
  type BatchOutput,
  type FreshPortion,
  type OutputFood,
  type RecordedOutput,
  type SentOutput,
} from "./cookSessionApi";
import { exact, measured, readable } from "./readableAmount";

type Exact = [bigint, bigint];
const PARTS = ["used", "kept", "discarded"] as const;
type Part = (typeof PARTS)[number];
/** What was entered in one box, and the exact amount behind it if the cook left it alone. */
type Amount = { text: string; raw?: string };
/** How the cook splits what one batch made. Nothing is kept as stock until a food is picked. */
export type Split = Record<Part | "made", Amount> & {
  /** A food ID, `NEW` or nothing. */
  food: string;
  name: string;
  /** The cook confirmed that the new food is counted. */
  counted: boolean;
};
export const NEW = "new";

/** The amount as an exact fraction, or null when it is none the server takes. */
function parse(raw: string): Exact | null {
  if (raw.length > 60 || !/^\d+(\.\d+|\/\d+)?$/.test(raw)) return null;
  const [value, over] = raw.split("/");
  const [whole, decimal = ""] = value.split(".");
  const denominator = over ? BigInt(over) : 10n ** BigInt(decimal.length);
  return denominator ? [BigInt(whole + decimal), denominator] : null;
}
const plus = ([a, b]: Exact, [c, d]: Exact): Exact => [a * d + c * b, b * d];
const minus = ([a, b]: Exact, [c, d]: Exact): Exact => [a * d - c * b, b * d];
function written([n, d]: Exact) {
  let [a, b] = [n, d];
  while (b) [a, b] = [b, a % b];
  return d / a === 1n ? String(n / a) : `${n / a}/${d / a}`;
}

const filled = (raw: string, unit: string): Amount => ({
  text: readable(raw, unit),
  raw,
});
const amountOf = ({ text, raw }: Amount, unit: string) =>
  exact(text.trim(), raw, unit);

/** What is left to keep, or null when that cannot be told. */
function leftOf(split: Split, unit: string): string | null {
  const [made, used, discarded] = (["made", "used", "discarded"] as const).map(
    (name) => parse(amountOf(split[name], unit)),
  );
  if (!made || !used || !discarded) return null;
  const left = minus(made, plus(used, discarded));
  return left[0] < 0n ? null : written(left);
}

/** The split as it was planned, for the cook to correct. */
export function planned({
  unit,
  planned_amount,
  needed_amount,
}: BatchOutput): Split {
  const split = {
    made: filled(planned_amount ?? "", unit),
    used: filled(needed_amount ?? "", unit),
    kept: { text: "" },
    discarded: filled("0", unit),
    food: "",
    name: "",
    counted: false,
  };
  const left = leftOf(split, unit);
  return left === null ? split : { ...split, kept: filled(left, unit) };
}

/** Why a food cannot take what was kept, or nothing. */
export function unusable(food: OutputFood, unit: string | null) {
  if (food.mode !== "quantity") return "it is not tracked by quantity";
  if (unit && food.counted_in.length && !food.counted_in.includes(unit))
    return `it is counted in ${food.counted_in.join(", ")}`;
  if (food.needs_count) return "it waits for a count on the Stock screen";
  return "";
}

/** What must be put right before this split can be recorded, or nothing. */
export function problemOf(split: Split, { unit }: BatchOutput): string {
  const [made, ...parts] = (["made", ...PARTS] as const).map((name) =>
    parse(amountOf(split[name], unit)),
  );
  if (!made || parts.some((part) => !part))
    return "Enter each amount, such as 80 or 1/2. Enter 0 for none.";
  const sum = parts.reduce<Exact>((all, part) => plus(all, part!), [0n, 1n]);
  const [over] = minus(sum, made);
  if (over) {
    const text = PARTS.map((name) => measured(split[name].text.trim(), unit));
    return `This does not add up. ${text[0]} used, ${text[1]} kept and ${text[2]} thrown away is ${measured(written(sum), unit)}, which is ${over > 0n ? "more" : "less"} than the ${measured(split.made.text.trim(), unit)} made.`;
  }
  if (!split.food) return "";
  if (!parts[1]![0])
    return "Nothing is kept, so there is nothing to add to stock.";
  if (split.food !== NEW) return "";
  if (!split.name.trim()) return "Name the new food.";
  return split.counted
    ? ""
    : "Confirm that the new food is tracked by quantity, or it cannot hold what you kept.";
}

/** The split as the server takes it. */
export const sentOutput = (
  scope_id: string,
  split: Split,
  { unit }: BatchOutput,
): SentOutput => ({
  scope_id,
  actual_amount: amountOf(split.made, unit),
  used_amount: amountOf(split.used, unit),
  retained_amount: amountOf(split.kept, unit),
  discarded_amount: amountOf(split.discarded, unit),
  credit: !split.food
    ? null
    : split.food === NEW
      ? { new_food: { name: split.name.trim(), mode: "quantity" } }
      : { food_id: split.food },
});

const LABELS = {
  made: "Made",
  used: "Used now",
  kept: "Kept",
  discarded: "Thrown away",
} as const;

/** Splits what one batch made. Only a food picked here gets any of it. */
export function OutputReview({
  output,
  name,
  split,
  onSplit,
}: {
  output: BatchOutput;
  /** What the batch is called on this screen. */
  name: string;
  /** Nothing until the cook asks to record it. */
  split?: Split;
  onSplit: (split: Split | undefined) => void;
}) {
  const { unit, stock_unit, foods, planned_amount, needed_amount } = output;
  const about = <span className="visually-hidden"> for {name}</span>;
  const problem = split && problemOf(split, output);
  const left = split && leftOf(split, unit);
  const intended = foods.filter(
    (food) => food.planned && !unusable(food, stock_unit),
  );
  const chosen = foods.find((food) => food.id === split?.food);
  const set = (patch: Partial<Split>) => onSplit({ ...split!, ...patch });
  return (
    <div className="meal-output">
      <h5>What it made</h5>
      {planned_amount !== null && needed_amount !== null && (
        <p>
          Planned to make {measured(planned_amount, unit)}, of which this meal
          uses {measured(needed_amount, unit)}.
        </p>
      )}
      <label>
        <input
          type="checkbox"
          checked={!!split}
          onChange={(e) =>
            onSplit(e.target.checked ? planned(output) : undefined)
          }
        />{" "}
        Record how much it made and what you kept{about}
      </label>
      {!split && <p>Nothing it made is added to stock.</p>}
      {split && (
        <>
          <div className="line-controls">
            {(["made", ...PARTS] as const).map((part) => (
              <label key={part}>
                <span>
                  {LABELS[part]}
                  {unit !== "unit" && ` (${unit})`}
                  {about}
                </span>
                <input
                  inputMode="decimal"
                  value={split[part].text}
                  onChange={(e) =>
                    set({ [part]: { ...split[part], text: e.target.value } })
                  }
                />
              </label>
            ))}
          </div>
          {left !== null &&
            left !== undefined &&
            amountOf(split.kept, unit) !== left && (
              <button
                type="button"
                onClick={() => set({ kept: filled(left, unit) })}
              >
                Keep the other {measured(left, unit)}
                {about}
              </button>
            )}
          {needed_amount !== null &&
            amountOf(split.used, unit) !== needed_amount && (
              <p>
                The meal was planned to use {measured(needed_amount, unit)} of
                it. The difference is not taken from or added to any stock.
              </p>
            )}
          {stock_unit === null ? (
            <p>
              Stock cannot count “{unit}”, so what you kept cannot be added to
              it.
            </p>
          ) : (
            <>
              {intended.length > 0 && !split.food && (
                <p>
                  You planned to keep some as{" "}
                  {intended.map((food) => food.name).join(", ")}. Pick it to add
                  it to stock.
                </p>
              )}
              <label>
                <span>Add what you kept to stock{about}</span>
                <select
                  value={split.food}
                  onChange={(e) => set({ food: e.target.value })}
                >
                  <option value="">Do not add it to stock</option>
                  {foods.map((food) => {
                    const why = unusable(food, stock_unit);
                    return (
                      <option key={food.id} value={food.id} disabled={!!why}>
                        {food.name}
                        {food.linked && " (this recipe’s own food)"}
                        {why && `. Not possible, because ${why}`}
                      </option>
                    );
                  })}
                  <option value={NEW}>A new food…</option>
                </select>
              </label>
              {split.food === NEW && (
                <>
                  <label>
                    <span>Name of the new food{about}</span>
                    <input
                      value={split.name}
                      maxLength={300}
                      onChange={(e) => set({ name: e.target.value })}
                    />
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={split.counted}
                      onChange={(e) => set({ counted: e.target.checked })}
                    />{" "}
                    Track the new food by quantity{about}
                  </label>
                </>
              )}
              {split.food && !problem && (
                <p className="line-taking">
                  Adds {measured(split.kept.text.trim(), unit)} to{" "}
                  {chosen?.name ?? split.name.trim()} in stock.
                </p>
              )}
              {split.food && !chosen?.linked && (
                <p>
                  Recipes that link to this one use this food later only if its
                  output is linked to the food. You can link it in the recipe.
                </p>
              )}
            </>
          )}
          {problem && (
            <p role="status">
              <strong>To put right:</strong> {problem}
            </p>
          )}
        </>
      )}
    </div>
  );
}

/**
 * Portions planned to go straight from a batch of this meal into a dish or another batch.
 * What was used is in the record of the batch, if it has one.
 */
export function FreshPortions({
  fresh,
  names,
}: {
  fresh: FreshPortion[];
  names: Record<string, string>;
}) {
  if (!fresh.length) return null;
  return (
    <div>
      <h5>From other parts of this meal</h5>
      <ul>
        {fresh.map((each, index) => (
          <li key={index}>
            <strong>{each.label}</strong> · Planned to use{" "}
            {measured(each.amount, each.unit)} from{" "}
            {names[each.batch_id] ?? "a batch that is not in this record"}.
            Nothing is taken from stock for it.
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What a recorded batch made and where it went. */
export function OutputRecord({ output }: { output: RecordedOutput | null }) {
  if (!output)
    return <p>How much it made was not recorded. None was added to stock.</p>;
  const { unit, credit } = output;
  return (
    <p>
      Made {measured(output.actual_amount, unit)} · Used now{" "}
      {measured(output.used_amount, unit)} · Kept{" "}
      {measured(output.retained_amount, unit)} · Thrown away{" "}
      {measured(output.discarded_amount, unit)} ·{" "}
      {credit ? (
        <>
          Added to stock: <strong>{credit.food}</strong>
          {credit.new_food && " (new food)"}{" "}
          {measured(credit.before, credit.unit)} →{" "}
          {measured(credit.after, credit.unit)}
        </>
      ) : (
        "Nothing was added to stock"
      )}
    </p>
  );
}
