import { useState } from "react";
import { DishDrawing } from "../dish/DishDrawing";
import { DISH_TYPES, FOOD_COLORS, INGREDIENTS } from "../dish/words";
import { Band } from "../parts/Band";
import { Button } from "../parts/Button";
import { SampleFrame } from "./SampleFrame";

/** 300 different drawings with one to six ingredients, as a large household has. */
const MANY = Array.from({ length: 300 }, (_, i) => ({
  dish_type: DISH_TYPES[i % DISH_TYPES.length],
  color: FOOD_COLORS[i % 11],
  ingredients: Array.from(
    { length: (i % 6) + 1 },
    (_, k) => INGREDIENTS[(i * 7 + k * 11) % INGREDIENTS.length],
  ),
}));

/** For timing: one press makes all of them. */
export function Many() {
  const [shown, setShown] = useState(false);
  return (
    <SampleFrame>
      <Band title="300 drawings" />
      <div className="mx-auto grid max-w-page justify-items-start gap-4 px-4 py-5">
        <Button look="main" onClick={() => setShown(!shown)}>
          {shown ? "Clear" : "Draw"}
        </Button>
        <div className="grid w-full grid-cols-2 gap-3 md:grid-cols-4">
          {shown &&
            MANY.map((words, i) => (
              <DishDrawing key={i} words={words} className="w-full" />
            ))}
        </div>
      </div>
    </SampleFrame>
  );
}
