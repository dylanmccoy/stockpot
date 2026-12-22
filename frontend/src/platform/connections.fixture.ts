import type { Document, EngineeringAction } from "./api";

const act = (
  id: string,
  label: string,
  step_id: string,
  extra: Partial<EngineeringAction>,
): EngineeringAction => ({
  id,
  label,
  step_id,
  prerequisites: [],
  inputs: [],
  outputs: [],
  ...extra,
});

/** The ticket's fixture: the reserve goes into step 2 and can move to step 4. */
export function carbonara(complete = true): Document {
  return {
    version: 1,
    title: "Carbonara",
    ingredients: [
      { id: "spaghetti", text: "200 g spaghetti" },
      { id: "yolks", text: "80 g egg yolks" },
      { id: "pepper", text: "Black pepper" },
    ],
    steps: [
      { id: "s1", text: "Boil the spaghetti. Reserve pasta water [A]." },
      { id: "s2", text: "Loosen the yolks with [A]." },
      { id: "s3", text: "Toss the spaghetti with the sauce." },
      { id: "s4", text: "Finish over low heat." },
    ],
    engineering: {
      complete,
      totals: [
        { ingredient_id: "spaghetti", quantity: "200", unit: "g" },
        { ingredient_id: "yolks", quantity: "80", unit: "g" },
      ],
      actions: [
        act("boil", "Boil spaghetti", "s1", {
          inputs: [
            { source: "ingredient", source_id: "spaghetti", quantity: "200" },
          ],
          outputs: [
            { id: "drained", label: "Drained spaghetti" },
            {
              id: "water",
              label: "Pasta water",
              quantity: "150",
              unit: "ml",
              reference: "A",
            },
          ],
        }),
        act("loosen", "Loosen yolks", "s2", {
          inputs: [
            { source: "ingredient", source_id: "yolks", quantity: "80" },
            {
              source: "output",
              source_id: "water",
              quantity: "150",
              reference: "A",
            },
          ],
          outputs: [{ id: "sauce", label: "Sauce" }],
        }),
        act("toss", "Toss spaghetti", "s3", {
          inputs: [
            { source: "output", source_id: "drained" },
            { source: "output", source_id: "sauce" },
          ],
          outputs: [{ id: "tossed", label: "Tossed spaghetti" }],
        }),
        act("finish", "Finish pasta", "s4", {
          inputs: [{ source: "output", source_id: "tossed" }],
        }),
      ],
    },
  };
}
