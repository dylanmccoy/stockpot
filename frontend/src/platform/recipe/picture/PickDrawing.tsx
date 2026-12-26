import { dishTone } from "../../dish/colors";
import { DishDrawing, IngredientDrawing } from "../../dish/DishDrawing";
import { DISH_TYPES, FOOD_COLORS, type DishWords } from "../../dish/words";
import { Card } from "../../parts/Card";
import { Chip, Chips } from "../../parts/Chip";
import { Select } from "../../parts/Field";
import { INGREDIENT_GROUPS, MOST, readable } from "./drawingWords";

const options = (words: string[]) =>
  words.map((word) => (
    <option key={word} value={word}>
      {readable(word)}
    </option>
  ));

/** A drawing from a dish, a color and what lies on it. */
export function PickDrawing({
  words,
  still,
  onPick,
}: {
  words: DishWords;
  /** It stays as it is: while it is being saved, or once the recipe takes no change. */
  still: boolean;
  onPick: (words: DishWords) => void;
}) {
  const { dish_type, color, ingredients } = words;
  const full = ingredients.length >= MOST;
  return (
    <div className="grid gap-4">
      <Card tone={dishTone(words)} className="p-2">
        <DishDrawing words={words} className="mx-auto block w-44" />
      </Card>
      <div className="grid grid-cols-2 gap-3">
        <Select
          label="Dish"
          value={dish_type}
          disabled={still}
          onChange={(event) =>
            onPick({ ...words, dish_type: event.target.value })
          }
        >
          {options(DISH_TYPES)}
        </Select>
        <Select
          label="Color"
          value={color}
          disabled={still}
          onChange={(event) => onPick({ ...words, color: event.target.value })}
        >
          {options(FOOD_COLORS)}
        </Select>
      </div>
      <section aria-label="Ingredients" className="grid gap-3">
        <div>
          <h3 className="font-semibold">Ingredients</h3>
          <p role="status" className="text-sm">
            {full
              ? "Six is the most. Take one away first."
              : ingredients.length
                ? "The first one shows most: " +
                  ingredients.map(readable).join(", ")
                : "Up to six. The first one shows most."}
          </p>
        </div>
        {INGREDIENT_GROUPS.map((group) => (
          <div key={group.title} className="grid gap-1">
            <h4 className="text-sm text-quiet">{group.title}</h4>
            <Chips label={group.title}>
              {group.words.map((word) => {
                const chosen = ingredients.includes(word);
                return (
                  <Chip
                    key={word}
                    chosen={chosen}
                    disabled={still || (full && !chosen)}
                    onClick={() =>
                      onPick({
                        ...words,
                        ingredients: chosen
                          ? ingredients.filter((each) => each !== word)
                          : [...ingredients, word],
                      })
                    }
                  >
                    <IngredientDrawing word={word} className="size-7" />
                    {readable(word)}
                  </Chip>
                );
              })}
            </Chips>
          </div>
        ))}
      </section>
    </div>
  );
}
