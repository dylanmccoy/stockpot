/** Puts the server's stock check for a meal into words. It works out no amount and no state. */
import type { Contribution, Need, StockRow, Totals } from "./mealApi";
import { idIn, type Part } from "./mealGraph";
import { lacking, uncovered } from "./MealTotals";
import { toNumber } from "./readableAmount";

type Share = Pick<Contribution, "dish_id" | "batch_id" | "requirement_id">;
const shareKey = (share: Share) =>
  JSON.stringify([share.dish_id, share.batch_id, share.requirement_id]);

const NOT_COUNTED = "Uncertain, not counted";
/** What stock can say about a line that has no amount to compare. */
const PRESENCE: Record<string, string> = {
  out: "out",
  low: "running low",
  available: "on hand",
  always: "always on hand",
};

/** An amount is a number. Any presence but "out" is something on hand. */
const holdsSome = (value: string) => value !== "out" && !(toNumber(value) <= 0);

/**
 * The one word for a line's state. `measured` is whether any total counts it, and `held`
 * whether the household has any food that would do for it, even if another line takes that.
 */
function stockWord(
  row: StockRow,
  measured: boolean,
  held: boolean,
): string | null {
  if (!row.included) return null;
  if (!measured) {
    const presence = PRESENCE[row.status];
    return "Unmeasured" + (presence ? ", " + presence : "");
  }
  if (row.status === "sufficient" || row.status === "always")
    return "Sufficient" + (row.estimated ? ", going by an estimate" : "");
  if (row.status === "out" || row.status === "short")
    return held ? "Short" : "Missing";
  if (row.status === "available" || row.status === "low")
    return "Uncertain, amount not checked";
  return "Uncertain";
}

const definite = (word: string | null) => /^(Short|Missing)/.test(word ?? "");

export type StockWords = {
  /** The states of each line, by its ID in the combined diagram. */
  lines: Map<string, string[]>;
  /** The whole dinner, as the server judges it. */
  overall: string[];
  /** Each need that stock may not cover, with what every dish asks of it. */
  shortfalls: Array<{ need: Need; text: string }>;
};

export function stockWords(plan: Totals, parts: Part[]): StockWords {
  const rows = new Map(plan.rows.map((row) => [shareKey(row), row]));
  const needOf = new Map<string, { need: Need; share: Contribution }>();
  for (const need of plan.needs)
    for (const share of need.contributions)
      if (share.requirement_id) needOf.set(shareKey(share), { need, share });

  const lineOf = new Map(
    parts.flatMap(({ dish, batch }) =>
      ((batch ?? dish).requirements ?? []).map((line) => [
        shareKey({
          dish_id: dish.dish_id,
          batch_id: batch?.batch_id ?? null,
          requirement_id: line.id,
        }),
        line,
      ]),
    ),
  );
  // A line's own row only tells of the food it settled on. Another line's tells of the rest.
  const heldFoods = new Set([
    ...plan.rows
      .filter((row) => row.stock_detail.some(({ value }) => holdsSome(value)))
      .map((row) => row.food_id),
    ...plan.prepared_stock
      .filter((balance) => holdsSome(balance.recorded))
      .map((balance) => balance.food_id),
  ]);
  const held = (row: StockRow) => {
    const line = lineOf.get(shareKey(row));
    const pinned = line?.selection.stock_food_id;
    // Another alternative or food would not do once the cook has picked one.
    const allowed = (option: StockRow["options"][number]) =>
      !line?.explicit ||
      (option.choice_id === row.choice_id &&
        (!pinned || option.food_id === pinned));
    return (
      row.stock_detail.some(({ value }) => holdsSome(value)) ||
      row.options.some(
        (option) =>
          option.food_id !== null &&
          heldFoods.has(option.food_id) &&
          allowed(option),
      )
    );
  };
  const wordOf = (row: StockRow) =>
    stockWord(row, needOf.has(shareKey(row)), held(row));
  const unread = new Set(
    plan.warnings
      .filter((warning) => warning.code === "unread_part")
      .map((w) => JSON.stringify([w.dish_id, w.batch_id, w.ingredient_id])),
  );

  const needWord = (need: Need) => {
    const lacks = lacking(need);
    const more = lacks ? " " + lacks : "";
    if (need.status === "sufficient")
      return "Sufficient" + (need.estimated ? ", going by an estimate" : "");
    if (need.status === "available" || need.status === "low")
      return "Uncertain, amount not checked";
    if (need.status === "unknown")
      return "Uncertain" + (lacks ? `, ${lacks} short` : "");
    const all = need.contributions.map((share) => rows.get(shareKey(share)));
    const none = all.every((row) => row && wordOf(row) === "Missing");
    return (none ? "Missing" : "Short") + (more || ", amount unknown");
  };

  const lines: StockWords["lines"] = new Map();
  for (const part of parts) {
    const { dish_id } = part.dish;
    const batch_id = part.batch?.batch_id ?? null;
    const requirements = (part.batch ?? part.dish).requirements ?? [];
    for (const line of part.document.ingredients) {
      if (!line.id) continue;
      const wanted = requirements.filter((r) => r.ingredient_id === line.id);
      const words = wanted.flatMap((requirement) => {
        if (!requirement.included) return [];
        const key = shareKey({
          dish_id,
          batch_id,
          requirement_id: requirement.id,
        });
        // The state is about one food, and the line can name several.
        const several = wanted.length > 1 || requirement.choices.length > 1;
        const food = several ? requirement.food + ": " : "";
        const row = rows.get(key);
        const counted = needOf.get(key);
        if (!row) return [food + NOT_COUNTED];
        const partly = unread.has(JSON.stringify([dish_id, batch_id, line.id]));
        const state = wordOf(row);
        const word =
          food +
          state +
          (partly && state?.startsWith("Sufficient")
            ? " for the part that was read"
            : "");
        if (!counted) return [word];
        const { need, share } = counted;
        const own = word + uncovered(share, need.unit);
        // A covered line can still share its food with one that goes without.
        return need.contributions.length > 1 && lacking(need)
          ? [own, `${need.food} for every dish: ${needWord(need)}`]
          : [own];
      });
      lines.set(idIn(part.key, line.id), wanted.length ? words : [NOT_COUNTED]);
    }
  }

  /** Whether a line or purchase that the dinner needs is told as going without. */
  const tellsWhich =
    plan.rows.some(
      (row) =>
        !row.optional &&
        row.included &&
        (row.status === "out" || definite(wordOf(row))),
    ) ||
    plan.needs.some((need) =>
      need.contributions.some((share) => !share.requirement_id),
    );
  const overall = [
    {
      ready: "Sufficient: everything needed is on hand.",
      short: "Short: some of what is needed is missing.",
      uncertain: "Uncertain: something needed is not settled yet.",
    }[plan.required],
  ];
  if (plan.required === "short" && !tellsWhich)
    overall.push("Nobody can tell which needed line goes without.");
  if (plan.optional !== "ready")
    overall.push(
      plan.optional === "short"
        ? "Short: some optional ingredients are missing."
        : "Uncertain: some optional ingredients are not settled yet.",
    );
  return {
    lines,
    overall,
    shortfalls: plan.needs
      .filter((need) => need.status !== "sufficient")
      .map((need) => ({ need, text: needWord(need) })),
  };
}
