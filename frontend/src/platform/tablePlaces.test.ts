import { expect, test } from "vitest";
import type { Document } from "./api";
import { layoutGraph } from "./diagram";
import { curry, shaped } from "./lanes.fixture";
import { lanesOf } from "./lanes";
import { tablePlaces } from "./tablePlaces";

function placed(document: Document) {
  const { order } = lanesOf(document);
  const layout = layoutGraph(
    document.engineering!,
    document.ingredients.map(({ id }) => id!),
  );
  return { order, layout, ...tablePlaces(layout, order) };
}

test("steps are read in order, in a row that they cover where they can", () => {
  const { cells, order, tracks } = placed(curry());
  expect(cells.map(({ id }) => id)).toEqual(order);
  expect(tracks).toBe(1);
  for (const { cell, readIn } of cells) {
    expect(readIn).toBeGreaterThanOrEqual(cell.row);
    expect(readIn).toBeLessThan(cell.row + cell.span);
  }
  // Two dishes that take turns: a page is read downward, so step 3 waits for the row of step 2.
  const turns = placed(
    shaped("Turns", [
      { lines: ["1 steak"] },
      { lines: ["1 onion"] },
      { takes: [1] },
      { takes: [2] },
    ]),
  );
  expect(turns.cells.map(({ readIn }) => readIn)).toEqual([0, 1, 1, 1]);
  expect(turns.cells.map(({ cell }) => cell.row)).toEqual([0, 1, 0, 1]);
});

test("steps that share a cell share its height", () => {
  const recipe = shaped("Butter", [{ lines: ["100 g butter"] }, {}, {}]);
  const butter = recipe.engineering!.actions[0].inputs[0];
  for (const each of recipe.engineering!.actions.slice(1))
    each.inputs.push({ ...butter });
  const { cells, tracks } = placed(recipe);
  expect(tracks).toBe(3);
  expect(cells.map(({ from, to }) => [from, to])).toEqual([
    [0, 1],
    [1, 2],
    [2, 3],
  ]);
  expect(cells.map(({ first, last }) => [first, last])).toEqual([
    [true, false],
    [false, false],
    [false, true],
  ]);
});

test("a loop never leads backward, and ends", () => {
  const { leads, cells } = placed(
    shaped("Round", [
      { lines: ["1 onion"], takes: [3] },
      { takes: [1] },
      { takes: [2] },
    ]),
  );
  const columnOf = new Map(cells.map(({ id, cell }) => [id, cell.column]));
  for (const { id: from } of cells)
    for (const { id: to } of cells)
      if (leads(from, to))
        expect(columnOf.get(from)).toBeLessThan(columnOf.get(to)!);
});

test("a row leads from a step to one other at most", () => {
  const recipes = [
    curry(),
    shaped("Water", [
      { lines: ["1 pasta"] },
      { lines: ["1 basil"], takes: [1] },
      { takes: [2, 1] },
      { takes: [3, 1] },
    ]),
    shaped("Split", [
      { lines: ["1 dough"] },
      { takes: [1] },
      { takes: [1] },
      { takes: [2, 3, 1] },
    ]),
    shaped("Two dishes", [
      { lines: ["1 steak"] },
      { lines: ["1 onion"] },
      { takes: [1] },
      { takes: [2, 1] },
      { takes: [3, 4] },
    ]),
  ];
  for (const recipe of recipes) {
    const { leads, cells } = placed(recipe);
    for (const { id } of cells)
      expect(cells.filter((to) => leads(id, to.id)).length).toBeLessThan(2);
  }
});
