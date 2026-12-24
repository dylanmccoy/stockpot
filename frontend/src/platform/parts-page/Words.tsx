import type { ReactNode } from "react";
import { DishDrawing, IngredientDrawing } from "../dish/DishDrawing";
import { dishTone } from "../dish/colors";
import {
  DISH_TYPES,
  FOOD_COLORS,
  INGREDIENTS,
  type DishWords,
} from "../dish/words";
import { Band } from "../parts/Band";
import { Card } from "../parts/Card";
import { SampleFrame } from "./SampleFrame";

const spoken = (word: string) => word.replace(/_/g, " ");

/** One word of a list, with its drawing and its name. */
function Word({ word, words }: { word: string; words?: DishWords }) {
  return (
    <li className="grid">
      <Card
        tone={words ? dishTone(words) : "plain"}
        className="grid content-start justify-items-center gap-2 p-3 text-center"
      >
        {words ? (
          <DishDrawing words={words} className="w-full" />
        ) : (
          <IngredientDrawing word={word} className="w-full" />
        )}
        <span className="font-semibold">{spoken(word)}</span>
      </Card>
    </li>
  );
}

function List({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="grid gap-3">
      <h2 className="text-xl font-bold">{title}</h2>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-3">
        {children}
      </ul>
    </section>
  );
}

/** Every word that a dish is drawn from. */
export function Words() {
  return (
    <SampleFrame>
      <Band title="Words of a drawing" />
      <div className="mx-auto grid max-w-page gap-8 px-4 py-5 md:px-6">
        <List title="Dish types">
          {DISH_TYPES.map((type) => (
            <Word
              key={type}
              word={type}
              words={{ dish_type: type, color: USUAL[type], ingredients: [] }}
            />
          ))}
        </List>
        <List title="Colors">
          {FOOD_COLORS.map((name) => (
            <Word
              key={name}
              word={name}
              words={{ dish_type: "soup", color: name, ingredients: [] }}
            />
          ))}
        </List>
        <List title="Ingredients">
          {INGREDIENTS.map((word) => (
            <Word key={word} word={word} />
          ))}
        </List>
      </div>
    </SampleFrame>
  );
}

/** A color that such a dish often has. */
const USUAL: Record<string, string> = Object.fromEntries(
  [
    "white rice noodles",
    "cream porridge dip dumplings",
    "yellow pasta eggs drink",
    "golden pancakes casserole flatbread muffins cookies plate",
    "orange curry",
    "red soup pizza jar pie",
    "pink ice_cream",
    "green salad vegetables bowl",
    "brown stew stir_fry roast skewers sandwich burger taco wrap bread sauce",
    "dark_brown cake bars",
    "yellow pudding",
  ].flatMap((line) => {
    const [name, ...types] = line.split(" ");
    return types.map((type) => [type, name]);
  }),
);
