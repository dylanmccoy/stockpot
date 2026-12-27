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
const STAGE = /^(.+) (before|after) measuring$/;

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
        `${VERBS[did] ?? did} ${when} measuring`,
    ),
  );
