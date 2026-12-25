/** Where each step stands in the table of a diagram, and in which row it is read. */
import type { Layout, Span } from "./diagram";

export type StepCell = {
  id: string;
  cell: Span;
  /** The row that has it in the page. */
  readIn: number;
  /** The tracks that it covers, from the first up to the one after its last. */
  from: number;
  to: number;
  /** Whether it is the topmost and the lowest step of its cell. */
  first: boolean;
  last: boolean;
};

/**
 * The steps in the order to read them. A page is read row by row, so a step that comes after one of
 * a lower row waits for that row. `tracks` is how many parts a row has: more than one only where
 * several steps share a cell with fewer rows than steps.
 */
export function tablePlaces({ actions }: Layout, order: string[]) {
  const cellOf = new Map(
    actions.flatMap((cell) => cell.actionIds.map((id) => [id, cell] as const)),
  );
  const tracks = Math.max(
    1,
    ...actions.map((cell) => Math.ceil(cell.actionIds.length / cell.span)),
  );
  let readIn = 0;
  const cells = order.map((id): StepCell => {
    const cell = cellOf.get(id)!;
    const together = order.filter((other) => cellOf.get(other) === cell);
    const i = together.indexOf(id);
    const start = (n: number) =>
      cell.row * tracks +
      Math.floor((n * cell.span * tracks) / together.length);
    readIn = Math.max(readIn, cell.row);
    return {
      ...{ id, cell, readIn, from: start(i), to: start(i + 1) },
      ...{ first: i === 0, last: i === together.length - 1 },
    };
  });

  const end = (cell: Span) => cell.row + cell.span;
  return {
    tracks,
    cells,
    /** Whether the rows of a step run into the cell of a later one, with nothing in between. */
    leads(from: string, to: string) {
      const [a, b] = [cellOf.get(from)!, cellOf.get(to)!];
      return (
        a.row >= b.row &&
        end(a) <= end(b) &&
        !actions.some(
          (cell) =>
            cell.column > a.column &&
            cell.column < b.column &&
            cell.row < end(a) &&
            end(cell) > a.row,
        )
      );
    },
  };
}
