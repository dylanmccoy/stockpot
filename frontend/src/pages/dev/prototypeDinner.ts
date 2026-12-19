import {
  step,
  type Ingredient,
  type Action,
  type Recipe,
} from "./prototypeRecipes";

type Dish = {
  name: string;
  equipment: string;
  ingredients: Ingredient[];
  // Minutes before serving, followed by the action on this dish's local rows.
  steps: Array<[number, Action]>;
};

export const dishes: Dish[] = [
  {
    name: "Pan-seared steak",
    equipment: "Large skillet",
    ingredients: [
      ["Strip steaks", 4, ""],
      ["Sea salt", 1, "tsp"],
      ["Olive oil", 1, "tbsp"],
      ["Butter", 20, "g"],
    ],
    steps: [
      [
        30,
        step(
          0,
          0,
          1,
          "prep",
          "Pat dry & salt",
          "Both sides",
          "Pat the steaks dry, season on both sides and set aside while the potatoes cook.",
        ),
      ],
      [
        19,
        step(
          1,
          2,
          2,
          "heat",
          "Heat skillet",
          "High · 2 min",
          "Heat a skillet large enough for the steaks in one layer. Add oil just before searing.",
        ),
      ],
      [
        17,
        step(
          2,
          0,
          3,
          "heat",
          "Sear & baste",
          "8 min · skillet",
          "Sear the steaks on both sides. Lower the heat, add butter and baste until cooked to your preferred doneness. Timing varies with thickness.",
        ),
      ],
      [
        9,
        step(
          3,
          0,
          3,
          "rest",
          "Rest steaks",
          "8 min",
          "Transfer to a warm plate and tent loosely. Slice just before serving.",
        ),
      ],
    ],
  },
  {
    name: "Garlic mashed potatoes",
    equipment: "Pot · burner 1",
    ingredients: [
      ["Potatoes", 900, "g"],
      ["Garlic", 4, "cloves"],
      ["Sea salt", 1, "tsp"],
      ["Butter", 60, "g"],
      ["Milk", 120, "ml"],
    ],
    steps: [
      [
        45,
        step(
          0,
          0,
          1,
          "prep",
          "Peel & cut",
          "3 cm chunks",
          "Cut potatoes evenly and peel the garlic. Put both in a pot and cover with cold water.",
        ),
      ],
      [
        37,
        step(
          1,
          0,
          2,
          "heat",
          "Boil until tender",
          "25 min · pot",
          "Salt the water, bring to a boil and simmer until fork-tender.",
        ),
      ],
      [
        12,
        step(
          2,
          0,
          2,
          "prep",
          "Drain",
          "Steam dry · 2 min",
          "Drain the potatoes and garlic. Return them to the warm pot to release steam.",
        ),
      ],
      [
        10,
        step(
          3,
          0,
          4,
          "mix",
          "Mash & cover",
          "Butter and milk",
          "Mash the garlic and potatoes with butter. Stir in milk gradually, then cover and keep warm.",
        ),
      ],
    ],
  },
  {
    name: "Roasted asparagus",
    equipment: "Oven · sheet pan",
    ingredients: [
      ["Asparagus", 500, "g"],
      ["Olive oil", 1, "tbsp"],
      ["Sea salt", 0.5, "tsp"],
      ["Lemon", 1, ""],
    ],
    steps: [
      [
        28,
        step(
          0,
          0,
          0,
          "prep",
          "Trim spears",
          "Preheat to 220°C",
          "Preheat the oven to 220°C. Snap off woody ends and dry the spears.",
        ),
      ],
      [
        21,
        step(
          1,
          0,
          2,
          "mix",
          "Season",
          "Sheet pan",
          "Toss with oil and salt. Arrange in a single layer on a sheet pan.",
        ),
      ],
      [
        15,
        step(
          2,
          0,
          2,
          "heat",
          "Roast",
          "220°C · 12 min",
          "Roast until tender and lightly browned at the tips.",
        ),
      ],
      [
        3,
        step(
          3,
          0,
          3,
          "finish",
          "Add lemon",
          "Fresh squeeze",
          "Remove from the oven and squeeze lemon over the spears.",
        ),
      ],
    ],
  },
  {
    name: "Peppercorn sauce",
    equipment: "Saucepan · burner 2",
    ingredients: [
      ["Black peppercorns", 2, "tsp"],
      ["Butter", 20, "g"],
      ["Beef stock", 180, "ml"],
      ["Cream", 120, "ml"],
    ],
    steps: [
      [
        25,
        step(
          0,
          0,
          0,
          "prep",
          "Crush pepper",
          "Coarse",
          "Lightly crush the peppercorns with a mortar or the base of a pan.",
        ),
      ],
      [
        23,
        step(
          1,
          0,
          1,
          "heat",
          "Bloom in butter",
          "1 min · medium",
          "Melt butter in a small saucepan and stir in the crushed pepper until fragrant.",
        ),
      ],
      [
        22,
        step(
          2,
          0,
          2,
          "heat",
          "Reduce stock",
          "10 min · simmer",
          "Add the stock and simmer until reduced by about half.",
        ),
      ],
      [
        12,
        step(
          3,
          0,
          3,
          "heat",
          "Stir in cream",
          "8 min · low",
          "Stir in cream and simmer until the sauce coats a spoon. Keep warm until serving.",
        ),
      ],
    ],
  },
];

export function dinner(portions: number[]) {
  const ingredients: Ingredient[] = [];
  const groups: NonNullable<Recipe["groups"]> = [];
  const schedule: Array<{
    minutes: number;
    dish: string;
    equipment: string;
    action: Action;
  }> = [];
  const totals = new Map<string, Ingredient>();
  dishes.forEach((dish, index) => {
    const servings = portions[index];
    if (!servings) return;
    const offset = ingredients.length;
    dish.ingredients.forEach(([name, base, unit]) => {
      const quantity = (base * servings) / 4;
      ingredients.push([name, quantity, unit]);
      const key = name + "|" + unit;
      const previous = totals.get(key);
      totals.set(key, [name, quantity + (previous?.[1] ?? 0), unit]);
    });
    groups.push([dish.name, offset, ingredients.length - 1]);
    for (const [minutes, a] of dish.steps) {
      schedule.push({
        minutes,
        dish: dish.name,
        equipment: dish.equipment,
        action: { ...a, start: a.start + offset, end: a.end + offset },
      });
    }
  });
  schedule.sort((a, b) => b.minutes - a.minutes);
  const recipe: Recipe = {
    id: "steak-dinner",
    tab: "Steak Dinner",
    title: "Steak dinner",
    time: schedule[0].minutes + " min",
    serves: 4,
    ingredients,
    groups,
    stages: ["Prepare", "Start", "Cook", "Finish", "Serve"],
    actions: [
      ...schedule.map((row) => row.action),
      step(
        4,
        0,
        ingredients.length - 1,
        "finish",
        "Plate together",
        "Serve hot",
        "Slice the rested steaks across the grain. Arrange the selected dishes on warm plates and serve immediately.",
      ),
    ],
  };
  return { recipe, schedule, totals: Array.from(totals.values()) };
}

export function clock(time: string, minutes: number) {
  const [hour, minute] = time.split(":").map(Number);
  const start = (hour * 60 + minute - minutes + 1440) % 1440;
  return (
    Math.floor(start / 60)
      .toString()
      .padStart(2, "0") +
    ":" +
    (start % 60).toString().padStart(2, "0")
  );
}
