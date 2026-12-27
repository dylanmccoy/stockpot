import type { Document } from "./api";
import { job } from "./fakeServer";
import type { ImageSource, Recognition, Transcript } from "./images/image";
import type { Decisions, Span } from "./pageReading";
import { FLOUR, lines, SALT } from "./review.fixture";

/** The page of the ticket, one line of text after the other. */
export const CURRY = [
  "Weeknight curry",
  "Serves 4",
  "Ingredients",
  "2 cups flour",
  "1 lb chicken",
  "Salt and pepper, to taste",
  "Steps",
  "Brown the chicken for 5 minutes.",
  "Season with salt and pepper.",
].join("\n");
export const curry: Document = {
  version: 1,
  title: "Weeknight curry",
  servings: null,
  total_minutes: null,
  ...{ convention: null, engineering: null, outputs: [], components: [] },
  ingredient_groups: [],
  ingredients: lines(
    "i",
    "2 cups flour",
    "1 lb chicken",
    "Salt and pepper, to taste",
  ),
  instruction_groups: [],
  steps: lines(
    "s",
    "Brown the chicken for 5 minutes.",
    "Season with salt and pepper.",
  ),
};

/** The local AI of a household that set it up for images. */
export const LOCAL: ImageSource["local"] = {
  configured: true,
  images: true,
  destination: "http://127.0.0.1:8080",
  reason: null,
  can_recognize: true,
  worker: { alive: true },
} as ImageSource["local"];
const OFF: ImageSource["local"] = {
  ...LOCAL,
  configured: false,
  images: false,
  destination: null,
  reason: "Local AI is not configured",
  can_recognize: false,
};

/** An image as `GET /image-sources/s` replies, in a household without a local AI. */
export const image = (changes: Partial<ImageSource> = {}): ImageSource => ({
  id: "s",
  state: "review",
  version: 2,
  attribution: "Nan’s card",
  captured_at: "2026-12-21T10:00:00Z",
  recipe_id: null,
  recipe_removed: false,
  transcript_id: "t",
  origin: null,
  approved_version: null,
  approved_revision: null,
  reading_rules: null,
  digest: "digest-of-the-image",
  media_type: "image/png",
  byte_size: 1000,
  width: 1200,
  height: 1600,
  recognition: null,
  local: OFF,
  ...changes,
});

/** Its text, with nothing to check unless told so. */
export const words = (
  text = CURRY,
  version = 2,
  changes: Partial<Transcript> = {},
): Transcript => {
  const document =
    text === CURRY
      ? curry
      : {
          ...curry,
          title: text.split("\n")[0].trim(),
          ingredients: [],
          steps: [],
        };
  const used = [
    document.title,
    "Ingredients",
    "Steps",
    ...[...document.ingredients, ...document.steps].map((line) => line.text),
  ];
  return {
    id: "t",
    source_id: "s",
    version,
    text,
    drawing: null,
    doubts: [],
    review_reasons: [],
    reason_lines: {},
    split_lines: {},
    reading: {
      rules: "1",
      document,
      lines: text
        .split("\n")
        .map((each, locator) => ({
          locator,
          text: each,
          unused: !used.includes(each.trim()),
        }))
        .filter((line) => line.text.trim()),
      unassigned: [],
      warnings: [],
    },
    ...changes,
  };
};
/** What the server asks about the curry. */
export const ASKED: Partial<Transcript> = {
  doubts: [FLOUR, { ...SALT, line_id: "i3" }],
  review_reasons: ["lines_left_out"],
  split_lines: { salt: ["Salt, to taste", "Pepper, to taste"] },
};

const span = (
  id: string,
  line: number,
  [left, top, right, bottom]: number[],
  kind: Span["kind"],
  reading: string | null,
  uncertain = false,
): Span => ({
  id,
  line,
  region: { left, top, right, bottom },
  kind,
  reading,
  uncertain,
  needs_decision: kind !== "text" || uncertain || reading === null,
});
/** The worked page of E03B2. */
export const SPANS = [
  span("s1", 1, [0.1, 0.05, 0.6, 0.1], "text", "Lemon cake"),
  span("s2", 2, [0.1, 0.14, 0.4, 0.17], "text", "Ingredients"),
  span("s3", 3, [0.1, 0.2, 0.15, 0.23], "amount", "1½"),
  span("s4", 3, [0.16, 0.2, 0.4, 0.23], "text", "cup sugar"),
  span("s5", 4, [0.1, 0.25, 0.15, 0.28], "amount", null, true),
  span("s6", 4, [0.16, 0.25, 0.4, 0.28], "text", "cup milk"),
  span("s7", 5, [0.1, 0.33, 0.25, 0.36], "text", "Steps"),
  span("s8", 6, [0.1, 0.39, 0.16, 0.42], "text", "Add"),
  span("s9", 6, [0.17, 0.39, 0.36, 0.42], "allocation", "half of the", true),
  span("s10", 6, [0.37, 0.39, 0.5, 0.42], "text", "sugar"),
  span("s11", 7, [0.1, 0.45, 0.17, 0.48], "text", "Bake"),
  span("s12", 7, [0.18, 0.45, 0.34, 0.48], "time", "25 minutes", true),
];
export const DECISIONS: Decisions = {
  s3: { action: "correct", text: "½" },
  s5: { action: "unreadable" },
  s9: { action: "keep" },
  s12: { action: "correct", text: "35 minutes" },
};
export const ACCEPTED =
  "Lemon cake\nIngredients\n½ cup sugar\n[unreadable] cup milk\nSteps\nAdd half of the sugar\nBake 35 minutes";

export const recognition = (
  state: Recognition["state"],
  changes: Partial<Recognition> = {},
): Recognition => ({
  ...job(state),
  attempt: 1,
  input_version: 2,
  image_digest: "digest-of-the-page",
  versions: { workflow: "w", prompt: "p1", schema: "s1", validator: "v1" },
  outcome: null,
  provider_status: null,
  requested: { model_policy: "default", priority: 0 },
  execution: null,
  retries_left: 3,
  reading: null,
  ...changes,
});
/** A reading of that page which nobody has used yet. */
export const read = (changes: Partial<Recognition> = {}, spans = SPANS) =>
  recognition("complete", {
    outcome: "read",
    reading: { spans, decisions: null, accepted_version: null },
    ...changes,
  });
