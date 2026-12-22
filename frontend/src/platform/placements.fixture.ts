/** The E02B2 pancake fixture: two branches, a later step and an ingredient-free lane. */
import type { Document, EngineeringAction, EngineeringInput } from "./api";
import type { SavedLayout } from "./placements";

const ing = (id: string): EngineeringInput => ({
  source: "ingredient",
  source_id: id,
});
const out = (id: string): EngineeringInput => ({
  source: "output",
  source_id: id,
});
const act = (
  id: string,
  label: string,
  inputs: EngineeringInput[],
  extra: Partial<EngineeringAction> = {},
): EngineeringAction => ({
  id,
  step_id: "s-" + id,
  label,
  prerequisites: [],
  inputs,
  outputs: [{ id: id + "-out", label: label + " result" }],
  ...extra,
});

export function pancakes(): Document {
  const lines = [
    ["egg", "1 egg"],
    ["milk", "250 ml milk"],
    ["flour", "125 g flour"],
    ["sugar", "20 g sugar"],
    ["lemon", "1 lemon"],
  ];
  const actions = [
    act("wet", "Whisk wet", [ing("egg"), ing("milk")]),
    act("dry", "Whisk dry", [ing("flour"), ing("sugar")]),
    act("mix", "Mix batter", [out("wet-out"), out("dry-out")]),
    act("zest", "Slice lemon", [ing("lemon")], { prerequisites: ["mix"] }),
    act("heat", "Heat pan", []),
    act("cook", "Cook pancakes", [out("mix-out")], { prerequisites: ["heat"] }),
  ];
  return {
    version: 1,
    title: "Pancakes",
    ingredients: lines.map(([id, text]) => ({ id, text })),
    steps: actions.map((a) => ({ id: a.step_id, text: a.label + "." })),
    engineering: { complete: true, totals: [], actions },
  };
}

/** Alice's saved layout at the first revision. */
export const alice = (): SavedLayout => ({
  rows: ["heat", "flour", "sugar", "egg", "milk", "lemon"],
  widths: { wet: 14, dry: 14, heat: 14, zest: 20, cook: 20 },
});

/** The recipe with one action removed. */
export function without(actionId: string): Document {
  const doc = pancakes();
  doc.engineering!.actions = doc
    .engineering!.actions.filter((a) => a.id !== actionId)
    .map((a) => ({
      ...a,
      prerequisites: a.prerequisites.filter((p) => p !== actionId),
    }));
  return doc;
}

/** The recipe with one action changed. */
export function withAction(
  actionId: string,
  extra: Partial<EngineeringAction>,
): Document {
  const doc = pancakes();
  doc.engineering!.actions = doc.engineering!.actions.map((a) =>
    a.id === actionId ? { ...a, ...extra } : a,
  );
  return doc;
}
