import type { Page } from "@playwright/test";
import { call, make, type Seeded } from "./cooking";

// The examples of U11A. Pasta serves 4 and takes 100 g of Red sauce, which makes 400 g.

type Food = [food: string, food_id: string | null, value: string, unit: string];
const line = (id: string, text: string, foods: Food[], optional = false) => ({
  ...{ id: "temp:" + id, text },
  interpretation: {
    requirements: [
      {
        optional,
        choices: foods.map(([food, food_id, value, unit]) => ({
          ...{ food, food_id, amount: { value, unit } },
        })),
      },
    ],
  },
});
const butter = (value: string): Food => ["butter", "food:butter", value, "g"];
const oil = (value: string): Food => [
  "olive oil",
  "food:olive-oil",
  value,
  "g",
];
export const butterOrOil = (value: string, less = value) =>
  line("fat" + value, `${value} g butter or olive oil`, [
    butter(value),
    oil(less),
  ]);

export const redSauce = (
  food_id: string,
  fat = line("fat", "200 g butter", [butter("200")]),
) => ({
  title: "Red sauce",
  ingredients: [fat],
  steps: [{ id: "temp:melt", text: "Melt it." }],
  outputs: [
    {
      ...{ id: "temp:sauce", label: "Red sauce", food_id },
      yield: { amount: "400", unit: "g" },
    },
  ],
});
export const pasta = (sauce?: Seeded) => ({
  ...{ title: "Pasta", servings: 4 },
  ingredients: [
    butterOrOil("100"),
    line("eggs", "2 eggs", [["egg", "food:egg", "2", "unit"]]),
    line(
      "parsley",
      "1 tbsp parsley (optional)",
      [["parsley", "food:parsley", "1", "tbsp"]],
      true,
    ),
  ],
  steps: [
    { id: "temp:fry", text: "Fry the eggs for 8 minutes." },
    { id: "temp:mix", text: "Mix with the sauce." },
  ],
  components: sauce
    ? [
        {
          ...{ label: "Red sauce", amount: "100", unit: "g" },
          ...{ recipe_id: sauce.id, revision_id: sauce.revision_id },
          output_id: sauce.document.outputs![0].id,
        },
      ]
    : [],
});

type Fat = ReturnType<typeof butterOrOil>;
/** Saves Pasta with its sauce and the food that this makes. `fat` is what the sauce takes. */
export async function savedPasta(
  page: Page,
  { linked = true, fat }: { linked?: boolean; fat?: Fat } = {},
) {
  if (!linked) return { ...(await make(page, pasta())), sauce: undefined };
  const { id: sauce } = await call<{ id: string }>(
    page,
    ...(["POST", "/catalog/foods"] as const),
    { name: "Red sauce", form: "" },
  );
  const recipe = await make(page, redSauce(sauce, fat));
  return { ...(await make(page, pasta(recipe))), sauce, recipe };
}
