import { describe, expect, test } from "vitest";
import { alice, pancakes, withAction, without } from "./placements.fixture";
import {
  branches,
  fitLayout,
  missingPlacements,
  moveBranch,
  moveRow,
  setStageWidth,
  stageWidths,
} from "./placements";

const AUTOMATIC = ["egg", "milk", "flour", "sugar", "lemon", "heat"];
const SWAPPED = ["flour", "sugar", "egg", "milk", "lemon", "heat"];

describe("moving branches", () => {
  test("swapping wet and dry keeps every merge whole", () => {
    expect(moveBranch(pancakes(), AUTOMATIC, "dry", "up")).toEqual({
      rows: SWAPPED,
    });
    expect(moveBranch(pancakes(), AUTOMATIC, "wet", "down")).toEqual({
      rows: SWAPPED,
    });
  });
});

describe("the other fixture moves", () => {
  const rows = (result: ReturnType<typeof moveBranch>) =>
    "rows" in result ? result.rows : result.refusal;

  test("a compatible ingredient row swaps with its neighbour", () => {
    expect(rows(moveRow(pancakes(), [], "milk", "up"))).toEqual([
      "milk",
      "egg",
      "flour",
      "sugar",
      "lemon",
      "heat",
    ]);
  });

  test("a row moved back leaves no saved order", () => {
    const moved = ["milk", "egg", "flour", "sugar", "lemon", "heat"];
    expect(rows(moveRow(pancakes(), moved, "egg", "up"))).toEqual([]);
  });

  test("the heat lane steps over whole branches and no lower than its user", () => {
    const first = rows(moveBranch(pancakes(), [], "heat", "up"));
    expect(first).toEqual(["egg", "milk", "flour", "sugar", "heat", "lemon"]);
    const top = rows(moveBranch(pancakes(), first as string[], "heat", "up"));
    expect(top).toEqual(["heat", "egg", "milk", "flour", "sugar", "lemon"]);
    expect(rows(moveBranch(pancakes(), top as string[], "heat", "down"))).toBe(
      "Cook pancakes needs Heat pan first, so it must stay below it.",
    );
  });

  test.each([
    [
      "a row that would split a merge",
      () => moveRow(pancakes(), [], "flour", "up"),
      "Whisk wet must keep its ingredients together.",
    ],
    [
      "a branch placed before its prerequisite",
      () => moveBranch(pancakes(), [], "zest", "up"),
      "Slice lemon needs Mix batter first, so it must stay below it.",
    ],
    [
      "a row already at the top",
      () => moveRow(pancakes(), [], "egg", "up"),
      "1 egg is already the first row.",
    ],
    [
      "a branch already at the bottom",
      () => moveBranch(pancakes(), [], "heat", "down"),
      "Heat pan is already the last row.",
    ],
  ])("refuses %s", (_, move, refusal) => {
    expect(move()).toEqual({ refusal });
  });

  test("lists each set of rows once, leaving out every ingredient at once", () => {
    expect(branches(pancakes(), []).map((b) => [b.label, b.rows])).toEqual([
      ["Whisk wet", ["egg", "milk"]],
      ["Whisk dry", ["flour", "sugar"]],
      ["Heat pan", ["heat"]],
      ["Mix batter", ["egg", "milk", "flour", "sugar"]],
      ["Slice lemon", ["lemon"]],
    ]);
  });
});

describe("stage widths", () => {
  test("a stage width is stored under each of its actions and can be cleared", () => {
    const widths = setStageWidth(pancakes(), {}, 0, 14);
    expect(widths).toEqual({ wet: 14, dry: 14, heat: 14 });
    expect(stageWidths(pancakes(), { ...widths, dry: 16 })).toEqual([
      16,
      undefined,
      undefined,
    ]);
    expect(setStageWidth(pancakes(), widths, 0, null)).toEqual({});
  });
});

describe("fitting a saved layout to a revision", () => {
  test("the saved revision draws as saved", () => {
    expect(fitLayout(pancakes(), alice())).toEqual({ ...alice(), dropped: [] });
  });

  test("removing an action drops only its own placements", () => {
    const fitted = fitLayout(without("heat"), alice());
    expect(fitted.rows).toEqual(["flour", "sugar", "egg", "milk", "lemon"]);
    expect(fitted.widths).toEqual({ wet: 14, dry: 14, zest: 20, cook: 20 });
    expect(stageWidths(without("heat"), fitted.widths)).toEqual([
      14,
      undefined,
      20,
    ]);
    const lost = [{ id: "heat", kinds: ["row", "width"].sort(), reason: null }];
    expect(
      fitted.dropped.map((d) => ({ ...d, kinds: [...d.kinds].sort() })),
    ).toEqual(lost);
    expect(
      missingPlacements(without("heat"), alice()).map((d) => d.id),
    ).toEqual(["heat"]);
  });

  test("an added ingredient joins without disturbing the saved order", () => {
    const doc = pancakes();
    doc.ingredients.splice(4, 0, { id: "vanilla", text: "vanilla" });
    const fitted = fitLayout(doc, alice());
    expect(fitted.rows).toEqual([
      "heat",
      "flour",
      "sugar",
      "egg",
      "milk",
      "vanilla",
      "lemon",
    ]);
    expect(fitted.dropped).toEqual([]);
  });

  test("only positions that now break a rule are dropped, with the reason", () => {
    const fitted = fitLayout(
      withAction("dry", { prerequisites: ["wet"] }),
      alice(),
    );
    expect(fitted.rows).toEqual([
      "heat",
      "egg",
      "milk",
      "flour",
      "sugar",
      "lemon",
    ]);
    const reason = "Whisk dry needs Whisk wet first";
    expect(fitted.dropped).toEqual([
      { id: "flour", kinds: ["row"], reason },
      { id: "sugar", kinds: ["row"], reason },
    ]);
  });

  test("an automatic order stays empty", () => {
    const fitted = fitLayout(pancakes(), { rows: [], widths: { wet: 14 } });
    expect(fitted).toEqual({ rows: [], widths: { wet: 14 }, dropped: [] });
  });
});
