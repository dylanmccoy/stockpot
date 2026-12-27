// The reader keeps what a cook does to a food as “chop before measuring”. These are its words for a page.
const DONE: Record<string, string> = {
  mince: "minced",
  chop: "chopped",
  dice: "diced",
  drain: "drained",
  slice: "sliced",
  grate: "grated",
  beat: "beaten",
};
const VERBS = Object.fromEntries(
  Object.entries(DONE).map(([verb, done]) => [done, verb]),
);
const STAGE = /^(.+) (before|after) measuring$/i;

const each = (state: string, change: (stage: string) => string) =>
  state.split("; ").map(change).join("; ");

/** A state as a cook reads it: “chopped”, or “chopped after measuring” where the time matters. */
export const stateWords = (state: string) =>
  each(stateField(state), (stage) => stage.replace(/ before measuring$/, ""));

/** A state in a box where it can be changed, so it always says when. */
export const stateField = (state: string) =>
  each(state, (stage) =>
    stage.replace(
      STAGE,
      (_, did: string, when: string) => `${DONE[did] ?? did} ${when} measuring`,
    ),
  );

/** What was typed there, as the reader writes it. Conversions compare the two. */
export const typedState = (typed: string) =>
  each(typed, (stage) =>
    stage.replace(
      STAGE,
      (_, did: string, when: string) =>
        `${VERBS[did.toLowerCase()] ?? did} ${when.toLowerCase()} measuring`,
    ),
  );

const HOW = "very finely coarsely roughly thinly thickly lightly freshly".split(
  " ",
);
/** The words of a cut that is made at home, as `stocked_food.py` has them. */
export const CUTS = new Set([
  ...Object.entries(DONE).flat(),
  ...HOW,
  ...["peeled", "seeded", "deseeded", "cored", "pitted", "stemmed"],
  ...["trimmed", "shelled", "washed", "rinsed", "halved", "quartered"],
  ...["cubed", "and"],
]);
const SIZE =
  "(?:(?:extra|x) ?)?(?:small|medium|med|large|big|jumbo|xl)(?: sized?)?";
const SIZES = new RegExp(`^${SIZE}(?: ?(?:or|to|/) ?${SIZE})*$`);
const CONTAINERS =
  "bag bottle box can carton container envelope jar pack package packet punnet sachet tin tub".split(
    " ",
  );
const wordsOf = (text: string) =>
  text.normalize("NFKC").toLowerCase().split(/\s+/).filter(Boolean).join(" ");

const AT_HOME = "drain drained rinsed washed beat beaten".split(" ");
/** The cut that a food is sold with, or nothing where it was only drained or washed. */
function asSold(did: string) {
  const cut = did
    .split(" ")
    .filter((word) => !AT_HOME.includes(word))
    .join(" ")
    .replace(/\band( and)+\b/g, "and")
    .replace(/^and | and$/g, "");
  const none = cut
    .split(" ")
    .every((word) => !word || word === "and" || HOW.includes(word));
  return none ? "" : (DONE[cut] ?? cut);
}

/**
 * Where the server keeps what was typed: a cut that is made at home and a size are no part of which
 * balance it is, and a can of diced tomatoes is one of its own. `stocked_food.py` owns this rule, and
 * both read the same cases in their tests.
 */
export function stockedAs<
  Typed extends { unit: string; state: string; basis: string },
>(typed: Typed): Typed {
  const { unit, state, basis } = typed;
  const packed = CONTAINERS.includes(unit);
  const kept = (stage: string) => {
    const [, did, when] = STAGE.exec(wordsOf(stage)) ?? [];
    if (!did || !did.split(" ").every((word) => CUTS.has(word))) return stage;
    if (when === "after") return "";
    return unit === "ml" ? stage : packed ? asSold(did) : "";
  };
  const sized = !packed && SIZES.test(wordsOf(basis.replace(/-/g, " ")));
  return {
    ...typed,
    state: state.split("; ").map(kept).filter(Boolean).join("; "),
    basis: sized ? "" : basis,
  };
}
