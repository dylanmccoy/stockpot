import { expect, test } from "vitest";
import type { Document, EngineeringAction } from "../api";
import {
  canFollow,
  follow,
  happensAfter,
  moveChange,
  unfollow,
  waitsForItself,
} from "./happensAfter";

const act = (
  id: string,
  step: string,
  prerequisites: string[] = [],
  more: Partial<EngineeringAction> = {},
): EngineeringAction => ({
  ...{ id, step_id: step, label: id, prerequisites, inputs: [], outputs: [] },
  ...more,
});
const takes = (id: string) => ({ source: "output" as const, source_id: id });
const doc = (...actions: EngineeringAction[]): Document => ({
  version: 1,
  title: "Soup",
  ingredients: [],
  steps: ["1", "2", "3", "4", "5"].map((id) => ({ id, text: "Step " + id })),
  engineering: { complete: false, totals: [], actions },
});
const needs = (document: Document) =>
  Object.fromEntries(
    document.engineering!.actions.map(({ id, prerequisites, inputs }) => [
      id,
      [...prerequisites, ...inputs.map((input) => input.source_id)],
    ]),
  );
const steps = (document: Document, step: string) =>
  happensAfter(document, step).map((each) => each.step);

/** Stock of step 1 goes into steps 2 and 3. */
const stock = doc(
  act("simmer", "1", [], { outputs: [{ id: "stock", label: "Stock" }] }),
  act("chop", "2", [], { inputs: [takes("stock")] }),
  act("fry", "2", ["chop"]),
  act("boil", "3", ["simmer"], { inputs: [takes("stock")] }),
  act("drain", "3", ["boil"]),
);

test("the list names each other step once, with the results it gives", () => {
  expect(happensAfter(stock, "3")).toEqual([
    { step: "1", takes: [{ id: "stock", label: "Stock" }] },
  ]);
  // What links the actions inside a step does not show.
  expect(happensAfter(stock, "1")).toEqual([]);
  expect(canFollow(stock, "3")).toEqual(["2"]);
  expect(canFollow(stock, "2")).toEqual([]);
  // The diagram leaves step 4 out.
  expect(canFollow(stock, "4")).toEqual([]);
});

test("add and remove a step", () => {
  const added = follow(stock, "3", "2");
  expect(needs(added)).toEqual({
    ...needs(stock),
    boil: ["simmer", "fry", "stock"],
  });
  const without = unfollow(stock, "3", "1");
  expect(needs(without)).toEqual({ ...needs(stock), boil: [] });
  // Added again it only waits, so one step takes the stock.
  expect(needs(follow(without, "3", "1")).boil).toEqual(["simmer"]);
  // Actions that nothing links all come first, and all come last.
  const apart = doc(act("a", "1"), act("b", "1"), act("c", "2"), act("d", "2"));
  expect(needs(follow(apart, "2", "1"))).toMatchObject({
    c: ["a", "b"],
    d: ["a", "b"],
  });
});

test("a loop", () => {
  const later = doc(
    act("a", "1", ["c"]),
    act("b", "2", ["d"]),
    act("c", "3", ["b"]),
    act("d", "5"),
  );
  expect(waitsForItself(later, "2")).toBe(false);
  expect(waitsForItself(follow(later, "5", "2"), "5")).toBe(true);
  // Over several steps too. Another step of the recipe is not to blame.
  const round = follow(later, "5", "1");
  expect(waitsForItself(round, "5")).toBe(true);
  expect(waitsForItself(follow(later, "5", "2"), "1")).toBe(false);
});

test("a change moves onto what someone else saved", () => {
  const theirs: Document = {
    ...stock,
    engineering: {
      ...stock.engineering!,
      actions: stock.engineering!.actions.map((action) =>
        action.id === "chop" ? { ...action, label: "Slice" } : action,
      ),
    },
  };
  const mine = follow(stock, "3", "2");
  const moved = moveChange("3", stock, mine, theirs);
  expect(steps(moved, "3")).toEqual(["1", "2"]);
  expect(moved.engineering!.actions[1].label).toBe("Slice");
  // Taken out and added again.
  const again = follow(unfollow(stock, "3", "1"), "3", "1");
  expect(needs(moveChange("3", stock, again, theirs)).boil).toEqual(["simmer"]);
  // What they did themselves is not done twice, and a step that is gone stays out.
  expect(moveChange("3", stock, mine, mine)).toEqual(mine);
  const fewer = doc(
    ...stock.engineering!.actions.filter((a) => a.step_id !== "2"),
  );
  expect(moveChange("3", stock, mine, fewer)).toEqual(fewer);
});
