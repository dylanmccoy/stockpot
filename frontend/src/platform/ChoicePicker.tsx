import { useState } from "react";
import { FoodPicker, type Food } from "./Catalog";
import type { Amount } from "./IngredientReview";
import { multiplyAmount, type Picked } from "./lineFood";
import { Button } from "./parts/Button";
import { Card } from "./parts/Card";
import { Problem } from "./parts/Section";

/** Picks a food for one choice of a line. A substitution is asked about first. */
export function ChoicePicker({
  initial,
  amount,
  atOnce,
  onSelect,
}: {
  initial: string;
  /** How much the recipe asks for. A substitute is worked out from it. */
  amount: Amount;
  /** Search for `initial` when it opens. */
  atOnce?: boolean;
  onSelect: (picked: Picked) => void;
}) {
  const [pending, setPending] = useState<Food | null>(null);
  const [error, setError] = useState("");
  const { quantity_factor, requested_unit, substitute_unit } =
    pending?.relationship ?? {};
  const fits = !!amount.unit && amount.unit.toLowerCase() === requested_unit;
  return (
    <div data-ui className="grid gap-3">
      <FoodPicker
        initial={initial}
        atOnce={atOnce}
        onSelect={(food) => {
          setError("");
          if (food.relationship?.kind === "substitute") setPending(food);
          else {
            setPending(null);
            onSelect({ food });
          }
        }}
      />
      {pending && (
        <Card tone="notice" className="p-4">
          <fieldset className="grid justify-items-start gap-3">
            <legend className="float-left font-bold">
              Confirm substitution
            </legend>
            <p>
              Use {pending.name} with quantity factor {quantity_factor}. The
              original wording remains available.
            </p>
            {!fits && (
              <p role="status">
                The requested unit must match {requested_unit}.
              </p>
            )}
            {error && <Problem>{error}</Problem>}
            <div className="flex flex-wrap gap-2">
              <Button
                look="main"
                disabled={amount.kind !== "measured" || !!amount.sum || !fits}
                onClick={() => {
                  if (!quantity_factor || !substitute_unit) return;
                  try {
                    multiplyAmount(amount, quantity_factor);
                  } catch {
                    setError(
                      "Enter a positive number or fraction, or an ordered range, before applying a substitution.",
                    );
                    return;
                  }
                  onSelect({
                    food: pending,
                    factor: quantity_factor,
                    unit: substitute_unit,
                  });
                  setPending(null);
                }}
              >
                Apply substitution
              </Button>
              <Button onClick={() => setPending(null)}>
                Cancel substitution
              </Button>
            </div>
          </fieldset>
        </Card>
      )}
    </div>
  );
}
