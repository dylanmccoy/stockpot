import type { Document, Line } from "./api";
import type { Doubt, Import } from "./review/draft";

/** Lines with IDs such as `i1`. A line can name its group: `["2 eggs", "g"]`. */
export const lines = (
  prefix: string,
  ...all: Array<string | [string, string]>
): Line[] =>
  all.map((each, at) => {
    const [text, group] = typeof each === "string" ? [each, null] : each;
    return { id: prefix + (at + 1), text, group };
  });

export const dal: Document = {
  version: 1,
  title: "Coconut dal",
  servings: 4,
  total_minutes: 45,
  ...{ convention: null, engineering: null, outputs: [], components: [] },
  ingredient_groups: [],
  ingredients: lines("i", "2 cups flour", "Salt and pepper, to taste"),
  instruction_groups: [],
  steps: lines("s", "Rinse the lentils.", "Bake at 375 degrees."),
};

export const doubt = (changes: Partial<Doubt> & { id: string }): Doubt => ({
  rule: "no_step_uses",
  field: "ingredients",
  line_id: null,
  more_line_ids: [],
  after_line_id: null,
  page_text: null,
  data_text: null,
  answers: ["remove", "keep"],
  ...changes,
});
export const FLOUR = doubt({ id: "flour", line_id: "i1" });
export const SALT = doubt({
  id: "salt",
  rule: "two_foods",
  line_id: "i2",
  answers: ["split", "keep"],
});
export const MILK = doubt({
  id: "milk",
  rule: "texts_differ",
  after_line_id: "i1",
  page_text: "3 cups milk",
  answers: ["add", "leave_out"],
});
export const HEAT = doubt({
  id: "heat",
  rule: "texts_differ",
  field: "steps",
  line_id: "s2",
  page_text: "Bake at 350 degrees.",
  data_text: "Bake at 375 degrees.",
  answers: ["page", "data"],
});

/** An import as `GET /imports/i` replies. */
export const imported = (changes: Partial<Import> = {}): Import => {
  const { document = dal, evidence, source, ...rest } = changes;
  const texts = [...document.ingredients, ...document.steps];
  return {
    id: "i",
    draft_id: "one",
    state: "review",
    recipe_id: null,
    recipe_removed: false,
    document,
    original_document: document,
    original_revision: "one",
    doubts: [],
    review_reasons: [],
    reason_lines: {},
    left_out_lines: [],
    split_lines: {},
    drawing: null,
    source: {
      digest: "0123abcd",
      origin: "https://www.example.com/dal",
      method: "url",
      media_type: "text/html",
      captured_at: "2026-12-24T10:00:00Z",
      ...source,
    } as Import["source"],
    evidence: {
      version: "1",
      ingredients: [],
      steps: [],
      unassigned: [],
      warnings: [],
      spans: texts.map(({ text }, locator) => ({ locator, kind: "li", text })),
      selected: 0,
      ...evidence,
    } as Import["evidence"],
    ...rest,
  };
};
