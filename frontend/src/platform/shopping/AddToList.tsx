import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../parts/Button";
import { exact, times, written } from "../recipe/exact";
import { AMOUNT } from "./lines";
import { useShoppingList } from "./ShoppingList";
import type { Dish } from "./waiting";

/** Why a scale cannot be sent, or nothing. `what` names it. */
export const badScale = (scale: string, what: string) =>
  AMOUNT.test(scale.trim()) && exact(scale.trim())[0] > 0n
    ? ""
    : `Type a number for ${what}, such as 2 or 1/2.`;

/** What a dish is multiplied by, once for each of these: the dish, its meal and the plan of the week. */
export const scaleOf = (...factors: string[]) =>
  written(
    factors.map((factor) => exact(factor.trim())).reduce(times, exact("1")),
  );

/**
 * Puts what these dishes lack on the shopping list, as they are on screen. It saves nothing else.
 * `about` names the plan or meal in this tab, so that a request without an answer still shows here
 * after a reload.
 */
export function AddToList({
  about,
  dishes,
  blocked,
  fresh = false,
}: {
  about: string;
  /** Asked for on a press. */
  dishes: () => Dish[];
  /** Why they cannot be added now, or nothing. */
  blocked: string;
  /** It stands among the new parts and not in an old panel. */
  fresh?: boolean;
}) {
  const { waiting, addRecipes } = useShoppingList();
  const [refused, setRefused] = useState("");
  const why = useId();
  const Add = fresh ? Button : "button";
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const asked = waiting.find(
    (each) => each.kind === "recipes" && each.about === about,
  );
  const text =
    asked?.state === "unanswered"
      ? "Not saved yet. It is sent again by itself."
      : asked
        ? "Adding to the shopping list…"
        : blocked;
  return (
    <div className={fresh ? "grid justify-items-start gap-1" : undefined}>
      {refused && <p role="alert">{refused}</p>}
      <Add
        disabled={!!asked || !!blocked}
        aria-describedby={text ? why : undefined}
        onClick={() => {
          setRefused("");
          addRecipes(about, dishes(), (reason) => {
            if (!here.current) return false;
            setRefused(reason);
          });
        }}
      >
        Add to shopping list
      </Add>
      {text && <p id={why}>{text}</p>}
    </div>
  );
}
