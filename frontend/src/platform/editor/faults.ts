import type { Amount, Interpretation } from "../IngredientReview";

/** What is wrong in a reading, by the place of its field, such as `0.1.amount.value`. */
export type Faults = Map<string, string>;

const NUMBER =
  "Write a number or a fraction above zero, such as 2, 0.5 or 1/2.";
const isAmount = (value: string | null) =>
  !!value &&
  value.length <= 40 &&
  /^\d+(?:\.\d+|\/\d+)?$/.test(value) &&
  value.split("/").every((part) => Number(part) > 0);
const numberOf = (value: string) => {
  const [n, d = "1"] = value.split("/");
  return Number(n) / Number(d);
};

/** The fields of a reading that the server would refuse. */
export function faultsOf({ requirements }: Interpretation): Faults {
  const faults: Faults = new Map();
  const need = (at: string, value: unknown, words: string) => {
    if (typeof value !== "string" || !value.trim()) faults.set(at, words);
  };
  function amount(at: string, each: Amount, withUnit = false) {
    if (each.kind !== "measured") {
      if (withUnit) faults.set(`${at}.kind`, "Write how much it is.");
      return;
    }
    if (each.sum) {
      each.sum.forEach((term, i) => amount(`${at}.sum.${i}`, term, true));
      return;
    }
    if (each.min !== null || each.max !== null) {
      for (const end of ["min", "max"] as const)
        if (!isAmount(each[end])) faults.set(`${at}.${end}`, NUMBER);
      if (
        isAmount(each.min) &&
        isAmount(each.max) &&
        numberOf(each.min!) > numberOf(each.max!)
      )
        faults.set(`${at}.max`, "The second amount must be the larger one.");
    } else if (!isAmount(each.value)) faults.set(`${at}.value`, NUMBER);
    if (withUnit) need(`${at}.unit`, each.unit, "Write a unit, such as g.");
  }
  requirements.forEach(({ choices }, r) =>
    choices.forEach((choice, c) => {
      const at = `${r}.${c}`;
      need(`${at}.food`, choice.food, "Write the name of the food.");
      amount(`${at}.amount`, choice.amount);
      let depth = `${at}.package`;
      for (let part = choice.package; part; part = part.package ?? null) {
        amount(depth, part, true);
        depth += ".package";
      }
      if (choice.per_item) amount(`${at}.per_item`, choice.per_item, true);
      choice.additional?.forEach((extra, i) => {
        amount(`${at}.additional.${i}`, extra);
        need(
          `${at}.additional.${i}.purpose`,
          extra.purpose,
          "Say what this amount is for.",
        );
      });
      const evidence = [
        ...(choice.equivalents ?? []).map(
          (each, i) => [`${at}.equivalents.${i}`, each] as const,
        ),
        ...(choice.yield ? [[`${at}.yield`, choice.yield] as const] : []),
      ];
      for (const [place, each] of evidence) {
        amount(`${place}.amount`, each.amount, true);
        need(`${place}.source`, each.source ?? "author", "Say who says so.");
      }
      if (choice.yield)
        need(
          `${at}.yield.state`,
          choice.yield.state,
          "Say in which state, such as drained.",
        );
    }),
  );
  return faults;
}
