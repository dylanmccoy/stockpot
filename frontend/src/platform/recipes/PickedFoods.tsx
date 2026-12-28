import { useState, type ReactNode, type RefObject } from "react";
import { FoodPicker, foodTitle } from "../Catalog";
import { Button } from "../parts/Button";
import { Chip, Chips } from "../parts/Chip";
import { Sheet } from "../parts/Dialog";
import { focusInPlace } from "../steadyPage";
import { useFocusLost } from "../useFocusLost";
import { MOST_FOODS, type Uses } from "./useUses";

/** What goes by a press. The focus then moves `to` a control that stays. */
export function KeepsFocus({
  to,
  children,
}: {
  to: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const box = useFocusLost<HTMLDivElement>(() => focusInPlace(to.current));
  return (
    <div ref={box} className="contents">
      {children}
    </div>
  );
}

/** Picks one more food that the listed recipes have to use. */
export function PickFood({
  uses,
  button,
}: {
  uses: Uses;
  button: RefObject<HTMLButtonElement | null>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Sheet
      title="Recipes that use…"
      description="Pick a food. Only recipes that use every picked food then show."
      open={open}
      onOpenChange={setOpen}
      returnTo={() => button.current}
      trigger={
        <Button
          ref={button}
          disabled={uses.picked.length >= MOST_FOODS}
          focusableWhenDisabled
        >
          Uses…
        </Button>
      }
    >
      <FoodPicker
        plain
        initial=""
        onSelect={({ id, name, form }) => {
          setOpen(false);
          uses.pick({ id, name, form });
        }}
      />
    </Sheet>
  );
}

/** Each food goes with one press. */
export function PickedFoods({
  uses,
  button,
}: {
  uses: Uses;
  button: RefObject<HTMLButtonElement | null>;
}) {
  const { picked, notFound, drop } = uses;
  return (
    <>
      {!!picked.length && (
        <div className="mt-3 grid gap-1">
          <Chips label="Picked foods" wrap>
            {picked.map((food) => {
              const name = foodTitle(food) || "This food";
              return (
                <KeepsFocus key={food.id} to={button}>
                  <Chip
                    aria-label={"Take away " + name}
                    onClick={() => drop(food.id)}
                  >
                    {name}
                    <span aria-hidden>×</span>
                  </Chip>
                </KeepsFocus>
              );
            })}
          </Chips>
          {picked.length >= MOST_FOODS && (
            <p>That is {MOST_FOODS} foods. No more can be added.</p>
          )}
        </div>
      )}
      <p role="status" className="mt-3 empty:hidden">
        {notFound &&
          (picked.length
            ? "One food was not found."
            : "This food was not found, so no food is picked.")}
      </p>
    </>
  );
}
