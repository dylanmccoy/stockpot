import { amountText, exactDecimal } from "./amountText";
import type { ComponentChoice } from "./PlanBatches";
import "./PreparedStock.css";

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
const REVIEW: Record<string, string> = {
  unmapped: "No food is linked to this output",
  untracked: "This food is not tracked",
  presence: "Only presence is recorded, not an amount",
  stale: "A balance needs a new count",
  state: "A balance with a state is not used",
  measure: "A balance cannot be converted to this unit",
};

/** A choice's source in words, for a merge conflict. */
/** Saved amounts come back as fractions. The inputs show the decimal the cook typed. */
export function readableChoices(choices: ComponentChoice[] = []) {
  return choices.map((choice) => ({
    ...choice,
    ...(choice.stock_amount && {
      stock_amount: exactDecimal(choice.stock_amount),
    }),
    ...(choice.extra_amount && {
      extra_amount: exactDecimal(choice.extra_amount),
    }),
  }));
}

export function describeSupply(choice: ComponentChoice) {
  return [
    choice.sourcing && SOURCES[choice.sourcing],
    choice.stock_amount && amountText(choice.stock_amount) + " from stock",
    choice.extra_amount && amountText(choice.extra_amount) + " extra",
    choice.retained_food_id && "Keep the extra",
  ]
    .filter(Boolean)
    .join(" · ");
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
  return (
    <div className="prepared-use">
      <p>
        Stored {amountText(supply.stored)} {supply.unit} · Buy{" "}
        {amountText(supply.bought)} {supply.unit} · Make{" "}
        {amountText(supply.made)} {supply.unit}
        {supply.unresolved !== "0" &&
          " · Unresolved " + amountText(supply.unresolved) + " " + supply.unit}
      </p>
      <p>
        {COVERAGE[supply.coverage]}
        {supply.review.map((reason) => " · " + (REVIEW[reason] ?? reason))}
      </p>
      {unused.map((row, i) => (
        <p key={i}>
          Not counted: {amountText(row.value)} {row.unit} {row.state}{" "}
          {row.basis}
          {!!row.stale && " · Count required"}
        </p>
      ))}
      {supply.held !== "0" && (
        <p>
          {amountText(supply.held)} {supply.unit} is held for this use but not
          needed.{" "}
          <button
            type="button"
            onClick={() => onPreview({ stock_amount: undefined })}
          >
            Allocate automatically for {name}
          </button>
        </p>
      )}
      {editable && (
        <>
          <label>
            Source for {name}
            <select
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
            </select>
          </label>
          {!food && <p>Link a food to this output in {recipe} to buy it.</p>}
          {food && sourcing !== "make_all" && supply.coverage !== "always" && (
            <label>
              From stock for {name} ({supply.unit})
              <input
                value={choice?.stock_amount ?? ""}
                placeholder="Automatic"
                inputMode="decimal"
                maxLength={32}
                onChange={(e) =>
                  onChange({ stock_amount: e.target.value || undefined })
                }
              />
            </label>
          )}
          {yieldUnit && (
            <label>
              Extra to make for {name} ({yieldUnit})
              <input
                value={choice?.extra_amount ?? ""}
                inputMode="decimal"
                maxLength={32}
                onChange={(e) =>
                  onChange({
                    extra_amount: e.target.value || undefined,
                    ...(e.target.value ? {} : { retained_food_id: undefined }),
                  })
                }
              />
            </label>
          )}
          {yieldUnit && food && (
            <label className="prepared-keep">
              <input
                type="checkbox"
                checked={!!choice?.retained_food_id}
                disabled={!choice?.extra_amount}
                onChange={(e) =>
                  onChange({
                    retained_food_id: e.target.checked ? food.id : undefined,
                  })
                }
              />{" "}
              Plan to keep the extra as {food.name}, for {name}
            </label>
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
    <section aria-label="Prepared stock">
      <h5>Prepared stock</h5>
      <p>
        Planned only. Nothing is taken from or added to stock until you record
        it.
      </p>
      <ul>
        {balances.map((b) => (
          <li key={[b.food_id, b.unit, b.state, b.basis].join("\n")}>
            {b.food} · {amountText(b.recorded)} {b.unit} {b.basis} recorded
            {b.estimated && " (estimated)"} · {amountText(b.allocated)} {b.unit}{" "}
            planned here · {amountText(b.remaining)} {b.unit} left
            {b.held !== "0" &&
              " · " + amountText(b.held) + " " + b.unit + " held"}
          </li>
        ))}
      </ul>
    </section>
  );
}
