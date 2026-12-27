import { useId } from "react";
import { stateWords } from "./foodState";
import { Button } from "./parts/Button";
import { Checkbox } from "./parts/Checkbox";
import { AmountInput, Select } from "./parts/Field";
import type { ComponentChoice } from "./PlanBatches";
import { readable, typedAmount } from "./readableAmount";
import { recorded } from "./stockLevels";

export type Sourcing = "make" | "buy" | "make_all";
type Recorded = {
  unit: string;
  state: string;
  basis: string;
  value: string;
  stale: number;
  estimated: number;
};
export type Supply = {
  unit: string;
  needed: string;
  stored: string;
  bought: string;
  made: string;
  unresolved: string;
  held: string;
  sourcing: Sourcing;
  stock_amount: string | null;
  coverage:
    "not_needed" | "skipped" | "always" | "covered" | "unknown" | "short";
  review: string[];
  food: { id: string; name: string } | null;
  recorded: Recorded[];
};
export type PreparedBalance = {
  food_id: string;
  food: string;
  unit: string;
  state: string;
  basis: string;
  version: number;
  estimated: boolean;
  recorded: string;
  allocated: string;
  held: string;
  remaining: string;
};

const SOURCES: Record<Sourcing, string> = {
  make: "Use available then make",
  buy: "Buy remainder",
  make_all: "Make all",
};
const COVERAGE = {
  not_needed: "Not needed",
  skipped: "Stock left untouched",
  always: "Always available",
  covered: "Covered from stock",
  unknown: "Stock unknown",
  short: "Not fully covered by stock",
};
export const REVIEW: Record<string, string> = {
  unmapped: "No food is linked to this output",
  untracked: "This food is not tracked",
  presence: "Only presence is recorded, not an amount",
  stale: "A balance needs a new count",
  state: "A balance with a state is not used",
  measure: "A balance cannot be converted to this unit",
};

/** Saved choices with long fractions as the decimals the cook typed. */
export function typedChoices(choices: ComponentChoice[] = []) {
  return choices.map((c) => ({
    ...c,
    ...(c.stock_amount && { stock_amount: typedAmount(c.stock_amount) }),
    ...(c.extra_amount && { extra_amount: typedAmount(c.extra_amount) }),
  }));
}

export function UseSupply({
  name,
  recipe,
  supply,
  choice,
  usable,
  yieldUnit,
  editable,
  onChange,
  onPreview,
}: {
  /** The use's path in words. Every control carries it. */
  name: string;
  /** The child recipe, where an output's food is linked. */
  recipe: string;
  supply: Supply;
  choice: ComponentChoice | undefined;
  /** The balances a use could draw on. Anything else recorded is not counted. */
  usable: PreparedBalance[];
  yieldUnit: string | null;
  /** A changed or broken link takes no source until it is reviewed. */
  editable: boolean;
  onChange: (patch: Partial<ComponentChoice>) => void;
  onPreview: (patch: Partial<ComponentChoice>) => void;
}) {
  const sourcing = choice ? (choice.sourcing ?? "make") : supply.sourcing;
  const food = supply.food;
  const unused = supply.review.length
    ? supply.recorded.filter(
        (row) =>
          !usable.some(
            (balance) =>
              balance.food_id === food?.id &&
              balance.unit === row.unit &&
              balance.state === row.state &&
              balance.basis === row.basis,
          ),
      )
    : [];
  const about = useId();
  return (
    <div className="grid gap-2">
      <p>
        Stored {readable(supply.stored, supply.unit)} {supply.unit} · Buy{" "}
        {readable(supply.bought, supply.unit)} {supply.unit} · Make{" "}
        {readable(supply.made, supply.unit)} {supply.unit}
        {supply.unresolved !== "0" &&
          " · Unresolved " +
            readable(supply.unresolved, supply.unit) +
            " " +
            supply.unit}
      </p>
      <p>
        {COVERAGE[supply.coverage]}
        {supply.review.map((reason) => " · " + (REVIEW[reason] ?? reason))}
      </p>
      {unused.map((row, i) => (
        <p key={i}>
          Not counted: {recorded(row.value, row.unit)} {stateWords(row.state)}{" "}
          {row.basis}
          {!!row.stale && " · Count required"}
        </p>
      ))}
      {supply.held !== "0" && (
        <div className="grid justify-items-start gap-2">
          <p>
            {readable(supply.held, supply.unit)} {supply.unit} is held for this
            use but not needed.
          </p>
          <Button onClick={() => onPreview({ stock_amount: undefined })}>
            Allocate automatically for {name}
          </Button>
        </div>
      )}
      {editable && (
        <>
          <Select
            label={`Source for ${name}`}
            className="max-w-text"
            value={sourcing}
            onChange={(e) => {
              const next = e.target.value as Sourcing;
              onPreview({
                sourcing: next === "make" ? undefined : next,
                ...(next === "make_all" ? { stock_amount: undefined } : {}),
              });
            }}
          >
            {Object.entries(SOURCES).map(([value, label]) => (
              <option
                key={value}
                value={value}
                disabled={value === "buy" && !food}
              >
                {label}
              </option>
            ))}
          </Select>
          {!food && <p>Link a food to this output in {recipe} to buy it.</p>}
          {food && sourcing !== "make_all" && supply.coverage !== "always" && (
            <AmountInput
              label={`From stock for ${name} (${supply.unit})`}
              className="max-w-text"
              value={choice?.stock_amount}
              placeholder="Automatic"
              maxLength={32}
              onEdit={(amount) =>
                onChange({ stock_amount: amount || undefined })
              }
            />
          )}
          {yieldUnit && (
            <AmountInput
              label={`Extra to make for ${name} (${yieldUnit})`}
              className="max-w-text"
              value={choice?.extra_amount}
              maxLength={32}
              onEdit={(amount) =>
                onChange({
                  extra_amount: amount || undefined,
                  ...(amount ? {} : { retained_food_id: undefined }),
                })
              }
            />
          )}
          {yieldUnit && food && (
            <div>
              <Checkbox
                checked={!!choice?.retained_food_id}
                disabled={!choice?.extra_amount}
                aria-describedby={choice?.extra_amount ? undefined : about}
                onChange={(e) =>
                  onChange({
                    retained_food_id: e.target.checked ? food.id : undefined,
                  })
                }
              >
                Plan to keep the extra as {food.name}, for {name}
              </Checkbox>
              {!choice?.extra_amount && (
                <p id={about} className="text-sm text-quiet">
                  First say how much extra to make.
                </p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function PreparedBalances({
  balances,
}: {
  balances: PreparedBalance[];
}) {
  return (
    <section aria-label="Prepared stock" className="grid gap-1">
      <h5 className="pt-2 text-lg font-bold">Prepared stock</h5>
      <p className="text-sm text-quiet">
        Planned only. Nothing is taken from or added to stock until you record
        it.
      </p>
      <ul className="grid gap-1">
        {balances.map((b) => (
          <li key={[b.food_id, b.unit, b.state, b.basis].join("\n")}>
            {b.food} · {readable(b.recorded, b.unit)} {b.unit} {b.basis}{" "}
            recorded
            {b.estimated && " (estimated)"} · {readable(b.allocated, b.unit)}{" "}
            {b.unit} planned here · {readable(b.remaining, b.unit)} {b.unit}{" "}
            left
            {b.held !== "0" &&
              " · " + readable(b.held, b.unit) + " " + b.unit + " held"}
          </li>
        ))}
      </ul>
    </section>
  );
}
