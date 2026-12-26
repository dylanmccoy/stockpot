import { useEffect, useState } from "react";
import type { PlanSelection } from "../../PlanBatches";
import { Checkbox } from "../../parts/Checkbox";
import { AmountInput, Input, Select } from "../../parts/Field";
import { More } from "../../parts/More";
import { Radio } from "../../parts/Radio";
import type { Plan, PlannedNeed, StockRow } from "./choices";
import { badFactor } from "./factors";

/** What stock says of one food that would do. */
function optionWord({ status, available }: StockRow["options"][number]) {
  if (["sufficient", "available", "always"].includes(status)) return "On hand";
  if (status === "low") return "Running low";
  if (status === "short") return available ? "Not enough" : "Missing";
  return status === "out" ? "Missing" : "Not sure";
}

type Set = (patch: Partial<PlanSelection>) => void;
const NO_SUBSTITUTE = { substitute: null, substitution_factor: "1" };

/** How much of a line is used, for a recipe or for a batch of a linked one. */
export function AmountMode({
  food,
  selection,
  recipeScales,
  onChange,
}: {
  /** The food, and its batch if it is in one. Every control carries it. */
  food: string;
  selection: PlanSelection;
  /** The recipe has a scaling of its own for the line. */
  recipeScales: boolean;
  onChange: Set;
}) {
  const { scale_mode, custom_factor } = selection;
  return (
    <div className="grid items-start gap-3 md:grid-cols-2">
      <Select
        label={"Amount of " + food}
        value={scale_mode}
        onChange={(e) =>
          onChange({
            scale_mode: e.target.value as PlanSelection["scale_mode"],
          })
        }
      >
        <option value="normal">
          {recipeScales ? "As the recipe scales it" : "Follow the servings"}
        </option>
        <option value="fixed">Keep the original amount</option>
        <option value="custom">Multiply the original amount</option>
      </Select>
      {scale_mode === "custom" && (
        <AmountInput
          label={`Multiply ${food} by`}
          value={custom_factor}
          maxLength={20}
          error={badFactor(custom_factor)}
          onEdit={(next) => onChange({ custom_factor: next })}
        />
      )}
    </div>
  );
}

/** The food that stock would pick. It is asked for only while another one is chosen. */
function usePicked(
  auto: boolean,
  now: string,
  ask: () => Promise<string | undefined>,
) {
  const [food, setFood] = useState(auto ? now : "");
  useEffect(() => {
    if (auto) return setFood(now);
    let current = true;
    void ask().then((found) => current && setFood(found ?? ""));
    return () => {
      current = false;
    };
  }, [auto, now]); // eslint-disable-line react-hooks/exhaustive-deps
  return food;
}

/** Everything about one ingredient: which food, in or out, how much and how it is measured. */
export function NeedSettings({
  need,
  selection,
  stock,
  line,
  onChange,
  askPicked,
}: {
  need: PlannedNeed;
  selection: PlanSelection;
  stock?: StockRow;
  /** What it comes to now. */
  line?: NonNullable<Plan["summary"]>["lines"][number];
  onChange: Set;
  askPicked: () => Promise<string | undefined>;
}) {
  const written = need.choices[0]?.food ?? need.food;
  const { substitute, explicit, included, stock_food_id, choice_id } =
    selection;
  const auto = !explicit && !substitute;
  // Until its name is typed, a substitute changes nothing.
  const [typing, setTyping] = useState(false);
  const other = typing || !!substitute;
  const picked = usePicked(auto, line?.food ?? need.food, askPicked);
  const options = (stock?.options ?? []).filter((each) => each.food_id);
  /** The stock food that a food of the recipe is, if it is one and the same. */
  const own = ({ id, food }: PlannedNeed["choices"][number]) =>
    options.find(
      (each) =>
        each.choice_id === id && each.food.toLowerCase() === food.toLowerCase(),
    );
  /** What stock adds to the foods of the recipe. Without any of it there is nothing to take. */
  const further = options.filter(
    (option) =>
      (option.available ||
        option.status === "unknown" ||
        stock_food_id === option.food_id) &&
      !need.choices.some(
        (choice) => own(choice) === option && stock_food_id !== option.food_id,
      ),
  );
  const pick = (patch: Partial<PlanSelection>) => {
    setTyping(false);
    onChange({ stock_food_id: null, ...NO_SUBSTITUTE, ...patch });
  };
  const name = "food:" + need.id;
  return (
    <>
      {need.optional && (
        <div>
          <Checkbox
            checked={!included}
            onChange={(e) =>
              onChange({
                included: !e.target.checked,
                inclusion_explicit: true,
              })
            }
          >
            Leave out {written}
          </Checkbox>
          {need.optional_preference && !selection.inclusion_explicit && (
            <p className="text-sm text-quiet">
              {need.optional_preference.reason}
            </p>
          )}
        </div>
      )}
      {included && (
        <>
          <fieldset className="grid gap-1">
            <legend className="font-semibold">What to use for {written}</legend>
            <Radio
              name={name}
              checked={auto && !other}
              onChange={() =>
                pick({ explicit: false, choice_id: need.choices[0]?.id })
              }
            >
              Pick for me
              {picked && (
                <span className="text-quiet"> · takes {picked} now</span>
              )}
            </Radio>
            {auto && stock?.food_preference && (
              <p className="pl-10 text-sm text-quiet">
                {stock.food_preference.reason}. What is on hand comes first.
              </p>
            )}
            {need.choices.map((choice) => {
              const inStock = own(choice);
              return (
                <Radio
                  key={choice.id}
                  name={name}
                  checked={
                    explicit &&
                    !other &&
                    !stock_food_id &&
                    choice_id === choice.id
                  }
                  onChange={() =>
                    pick({ explicit: true, choice_id: choice.id })
                  }
                >
                  {choice.food}
                  {inStock && (
                    <span className="text-quiet"> · {optionWord(inStock)}</span>
                  )}
                </Radio>
              );
            })}
            {further.map((option) => {
              const { choice_id: of, food_id, food } = option;
              return (
                <Radio
                  key={of + ":" + food_id}
                  name={name}
                  checked={
                    !other && stock_food_id === food_id && choice_id === of
                  }
                  onChange={() =>
                    pick({
                      explicit: true,
                      choice_id: of,
                      stock_food_id: food_id,
                    })
                  }
                >
                  {food}
                  <span className="text-quiet">
                    {" "}
                    · {optionWord(option)}, from your stock
                  </span>
                </Radio>
              );
            })}
            <Radio name={name} checked={other} onChange={() => setTyping(true)}>
              Something else
            </Radio>
          </fieldset>
          {other && (
            <div className="grid items-start gap-3 md:grid-cols-2">
              <Input
                label={`What you use instead of ${written}`}
                value={substitute ?? ""}
                maxLength={100}
                hint={
                  substitute
                    ? `Nothing is taken from stock for ${substitute}.`
                    : "Type its name. Nothing changes until then."
                }
                onChange={(e) => {
                  setTyping(true);
                  onChange(
                    e.target.value
                      ? {
                          substitute: e.target.value,
                          stock_food_id: null,
                          explicit: true,
                          // Its share is of what the recipe asks for first.
                          choice_id: need.choices[0]?.id,
                        }
                      : {
                          ...NO_SUBSTITUTE,
                          ...{ stock_food_id: null, explicit: false },
                          choice_id: need.choices[0]?.id,
                        },
                  );
                }}
              />
              {substitute && (
                <AmountInput
                  label={`How much ${substitute}, as a share`}
                  value={selection.substitution_factor}
                  maxLength={20}
                  hint={`1 is as much as the recipe has of ${written}. 3/4 is less.`}
                  error={badFactor(selection.substitution_factor)}
                  onEdit={(next) =>
                    onChange({ substitution_factor: next, explicit: true })
                  }
                />
              )}
            </div>
          )}
          <AmountMode
            food={written}
            selection={selection}
            recipeScales={need.recipe_scaling}
            onChange={onChange}
          />
          <More title="How it is measured">
            <Input
              label={`How ${written} is measured`}
              hint="Such as packed, melted or chopped. It helps to turn cups into grams."
              value={selection.measurement_context ?? ""}
              maxLength={300}
              onChange={(e) =>
                onChange({ measurement_context: e.target.value })
              }
            />
          </More>
        </>
      )}
    </>
  );
}
