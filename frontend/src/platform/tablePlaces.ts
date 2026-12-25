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
export function tablePlaces(
  { actions, connectors, parents }: Layout,
  order: string[],
) {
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
  const covers = (row: number, cell: Span) =>
    cell.row <= row && row < end(cell);
  /** The steps that a row names last before a column, in a cell or as “Into”. */
  const before = (row: number, column: number) => {
    const named = [
      ...actions.filter((cell) => covers(row, cell)),
      ...connectors
        .filter((mark) => mark.row === row)
        .map((mark) => ({ ...mark, actionIds: [mark.actionId] })),
    ].filter((mark) => mark.column < column);
    const last = Math.max(...named.map((mark) => mark.column));
    return named
      .filter((mark) => mark.column === last)
      .flatMap((mark) => mark.actionIds);
  };
  return {
    tracks,
    cells,
    /**
     * Whether the table itself tells that a step goes on to a later one: it is the last thing in
     * all of its rows before that step, which has its cell to itself, and no row leads there from
     * a step that it does not need.
     */
    leads(from: string, to: string) {
      const [a, b] = [cellOf.get(from)!, cellOf.get(to)!];
      const rows = (cell: Span) =>
        Array.from({ length: cell.span }, (_, n) => cell.row + n);
      return (
        a.column < b.column &&
        b.actionIds.length === 1 &&
        rows(a).every(
          (row) => covers(row, b) && before(row, b.column).includes(from),
        ) &&
        rows(b).every((row) =>
          before(row, b.column).every((id) => parents.get(to)!.includes(id)),
        )
      );
    },
  };
}
