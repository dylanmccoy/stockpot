import { useEffect, useRef, type RefObject } from "react";
import type { Document, Engineering, Group, Line } from "../api";
import { sameValue } from "../draftMerge";
import { say } from "../parts/Toast";
import { graphNames, rowsOf, type EditorDraft, type LineField } from "./draft";

const GROUPS = {
  ingredients: "ingredient_groups",
  steps: "instruction_groups",
} as const;

type Removed = {
  field: LineField;
  line: Line;
  /** The names of all lines as they stood, with those that can still come back. */
  order: string[];
  group?: { entry: Group; order: string[] };
  close: () => void;
};

/** Where an entry goes among `present`: after the nearest one that stood before it. */
function placeOf(id: string, order: string[], present: string[]) {
  for (let i = order.indexOf(id) - 1; i >= 0; i--) {
    const at = present.indexOf(order[i]);
    if (at >= 0) return at + 1;
  }
  return 0;
}
const insert = <T>(list: T[], at: number, entry: T) => [
  ...list.slice(0, at),
  entry,
  ...list.slice(at),
];
const ids = (entries: Array<{ id: string | null }>) =>
  entries.map(({ id }) => id ?? "");

/**
 * Takes a line out at once and offers Undo, which puts it back in the draft as that reads then.
 * `end` takes the offers away, once what they would undo is settled.
 */
export function useRemovals(
  draft: RefObject<EditorDraft | null>,
  change: (document: Document) => void,
  /** Moves the focus to a line, or to the button that adds one if none is left. */
  focus: (line: string | null) => void,
) {
  const offers = useRef<Removed[]>([]);
  /** The finished diagram before a removal left it unfinished. */
  const finished = useRef<Engineering | null>(null);
  // Both change with each render, and an offer outlives several.
  const latest = useRef({ change, focus });
  latest.current = { change, focus };

  function undo(offer: Removed) {
    const document = draft.current?.document;
    if (!document || !offers.current.includes(offer)) return;
    offers.current = offers.current.filter((other) => other !== offer);
    const { field, line, order } = offer;
    const next = { ...document };
    let { group } = line;
    if (offer.group && !document[GROUPS[field]]?.some((g) => g.id === group)) {
      const { entry } = offer.group;
      const groups = document[GROUPS[field]] ?? [];
      const same = groups.find((g) => g.title === entry.title);
      if (same) group = same.id;
      else
        next[GROUPS[field]] = insert(
          groups,
          placeOf(entry.id!, offer.group.order, ids(groups)),
          entry,
        );
    }
    next[field] = insert(
      document[field],
      placeOf(line.id!, order, ids(document[field])),
      group === line.group ? line : { ...line, group },
    );
    const graph = document.engineering;
    const present = new Set([...ids(next.ingredients), ...ids(next.steps)]);
    if (
      graph &&
      finished.current &&
      sameValue({ ...graph, complete: true }, finished.current) &&
      [...graphNames(next)].every((id) => present.has(id))
    ) {
      next.engineering = finished.current;
      // From here on it is a diagram like any other, which someone can leave unfinished.
      finished.current = null;
    }
    latest.current.change(next);
    latest.current.focus(line.id!);
  }

  function remove(field: LineField, id: string) {
    const document = draft.current?.document;
    const at = document?.[field].findIndex((line) => line.id === id) ?? -1;
    if (!document || at < 0) return;
    const line = document[field][at];
    const graph = document.engineering;
    const used = graphNames(document).has(id);
    const left = document[field].filter((each) => each !== line);
    const groups = document[GROUPS[field]] ?? [];
    const entry = groups.find((group) => group.id === line.group);
    const order = offers.current
      .filter((offer) => offer.field === field)
      .reduceRight(
        (all, offer) =>
          insert(
            all,
            placeOf(offer.line.id!, offer.order, all),
            offer.line.id!,
          ),
        ids(document[field]),
      );
    if (used && graph?.complete) finished.current = graph;
    latest.current.change({
      ...document,
      [field]: left,
      ...(used && graph ? { engineering: { ...graph, complete: false } } : {}),
    });
    const [words = "an empty line"] = rowsOf(line.text);
    const offer: Removed = {
      field,
      line,
      order,
      ...(entry?.id ? { group: { entry, order: ids(groups) } } : {}),
      close: () => undefined,
    };
    offer.close = say(
      `Removed: ${words}` +
        (!used
          ? ""
          : graph?.complete
            ? ". The diagram used it and is unfinished now."
            : ". The diagram used it."),
      () => undo(offer),
    );
    offers.current.push(offer);
    latest.current.focus((left[at] ?? left[at - 1])?.id ?? null);
  }

  function end() {
    for (const { close } of offers.current) close();
    offers.current = [];
    finished.current = null;
  }
  const atEnd = useRef(end);
  atEnd.current = end;
  useEffect(() => () => atEnd.current(), []);

  return { remove, end };
}
