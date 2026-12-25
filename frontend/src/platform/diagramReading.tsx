/** How a reader looks at a diagram: layout, trace and collapsed groups. None of it is saved. */
import { useEffect, useState, type ReactNode } from "react";
import type { Document } from "./api";
import { traceIngredient, type Selection } from "./diagram";
import { Button } from "./parts/Button";
import { Chip } from "./parts/Chip";
import { useMedia } from "./useMedia";

type LayoutChoice = "auto" | "table" | "vertical";
const LAYOUTS: Record<LayoutChoice, string> = {
  auto: "Auto",
  table: "Table",
  vertical: "Vertical",
};

export const useNarrowLayout = () => useMedia("(max-width: 47.99rem)");

/** Pass whether the diagram is on screen, so Escape clears its trace only then. */
export function useDiagramReading(active: boolean) {
  const [layoutChoice, setLayoutChoice] = useState<LayoutChoice>("auto");
  const [selection, setSelection] = useState<Selection | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const narrow = useNarrowLayout();

  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) setSelection(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [active]);

  const layout: "table" | "vertical" =
    layoutChoice === "auto" ? (narrow ? "vertical" : "table") : layoutChoice;
  return {
    layout,
    layoutChoice,
    setLayoutChoice,
    selection,
    /** Traces a line or reference, or clears it. `reached` names groups to open for it. */
    select(next: Selection | null, reached: string[] = []) {
      setSelection(next);
      if (reached.length)
        setCollapsed(
          (prev) => new Set([...prev].filter((id) => !reached.includes(id))),
        );
    },
    collapsed,
    toggleGroup(groupId: string) {
      // What the reader saw decides, so opening a group twice at once leaves it open.
      const open = collapsed.has(groupId);
      setCollapsed((prev) => {
        const next = new Set(prev);
        if (open) next.delete(groupId);
        else next.add(groupId);
        return next;
      });
    },
    /** Starts over for another document. */
    reset() {
      setSelection(null);
      setCollapsed(new Set());
    },
    clearTrace() {
      const prev = selection;
      setSelection(null);
      if (!prev) return;
      const selector =
        prev.kind === "ingredient"
          ? `[data-ingredient-control="${CSS.escape(prev.id)}"]`
          : `[data-reference-use="${CSS.escape(`${prev.source}:${prev.id}:${prev.actionId}:${prev.position}`)}"]`;
      (
        (document.querySelector(selector) as HTMLElement | null) ??
        (document.querySelector(
          'button[aria-label^="Trace "], button[aria-label="Diagram options"]',
        ) as HTMLElement | null)
      )?.focus();
    },
  };
}
export type DiagramReading = ReturnType<typeof useDiagramReading>;

export function LayoutSwitch({
  reading,
  children,
}: {
  reading: DiagramReading;
  children?: ReactNode;
}) {
  return (
    <div
      data-ui
      role="group"
      aria-label="Layout"
      className="flex flex-wrap gap-2"
    >
      {(Object.keys(LAYOUTS) as LayoutChoice[]).map((choice) => (
        <Chip
          key={choice}
          chosen={reading.layoutChoice === choice}
          onClick={() => reading.setLayoutChoice(choice)}
        >
          {LAYOUTS[choice]}
        </Chip>
      ))}
      {children}
    </div>
  );
}

/** One button per group of lines. */
export function GroupSwitch({
  document,
  reading: { collapsed, toggleGroup },
  label = "Ingredient groups",
}: {
  document: Document;
  reading: DiagramReading;
  label?: string;
}) {
  if (!document.ingredient_groups?.length) return null;
  return (
    <div
      data-ui
      role="group"
      aria-label={label}
      className="flex flex-wrap gap-2"
    >
      {document.ingredient_groups.map((group) => {
        const count = document.ingredients.filter(
          (l) => l.group === group.id,
        ).length;
        return (
          <Button
            key={group.id}
            aria-expanded={!collapsed.has(group.id!)}
            aria-label={`${group.title} (${count})`}
            onClick={() => toggleGroup(group.id!)}
          >
            {group.title} ({count})
            {collapsed.has(group.id!) ? " · collapsed" : ""}
          </Button>
        );
      })}
    </div>
  );
}

/** Says what is traced. `owners` names the recipe of each line and action, if there are several. */
export function TraceStatus({
  document,
  reading: { selection, clearTrace },
  owners,
}: {
  document: Document;
  reading: Pick<DiagramReading, "selection" | "clearTrace">;
  owners?: Map<string, string>;
}) {
  const graph = document.engineering;
  if (!selection || !graph) return null;
  const named = (id: string | undefined, label: string) => {
    const owner = id && owners?.get(id);
    return owner ? `${label} (${owner})` : label;
  };
  const line = document.ingredients.find((l) => l.id === selection.id);
  let text: string;
  if (selection.kind === "ingredient") {
    const reached = traceIngredient(graph, selection.id);
    const labels = graph.actions
      .filter((a) => reached.has(a.id))
      .map((a) => named(a.id, a.label));
    text = [
      "Tracing " + named(selection.id, line?.text ?? "ingredient"),
      ...(labels.length ? [labels.join(", ")] : []),
    ].join(" · ");
  } else {
    const use = graph.actions.find((a) => a.id === selection.actionId);
    const source = graph.actions.find((a) =>
      a.outputs.some((o) => o.id === selection.id),
    );
    const reference =
      source?.outputs.find((o) => o.id === selection.id)?.reference ??
      use?.inputs[selection.position]?.reference ??
      use?.inputs.find((i) => i.source_id === selection.id)?.reference;
    const from =
      selection.source === "output"
        ? named(source?.id, source?.label ?? "output")
        : named(selection.id, line?.text ?? "source");
    text = `Tracing [${reference ?? "reference"}] · ${from} to ${named(use?.id, use?.label ?? "use")}`;
  }
  return (
    <div data-ui className="flex flex-wrap items-center gap-3">
      <p role="status">{text}</p>
      <Button onClick={clearTrace}>Clear trace</Button>
    </div>
  );
}
