import { useEffect, useRef, useState } from "react";
import {
  canSwapStages,
  type DiagramLayout,
  type DiagramWidth,
  emptyDiagramLayout,
} from "./diagramLayout";
import type { RecipeRead } from "../types";

type Action = {
  id: number;
  action: RecipeRead["step_actions"][number];
  rows: Set<number>;
};

export function DiagramRefinement({
  rows,
  stages,
  layout,
  onChange,
}: {
  rows: Array<{ id: number; item: string }>;
  stages: Action[][];
  layout: DiagramLayout;
  onChange: (layout: DiagramLayout) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDetailsElement>(null);
  const focus = useRef<{
    id: number;
    direction: string;
    kind: "branch" | "row";
  } | null>(null);
  useEffect(() => {
    if (!focus.current) return;
    const { id, direction, kind } = focus.current;
    const controls = root.current?.querySelectorAll<HTMLButtonElement>(
      `button[data-${kind}-id="${id}"]`,
    );
    const buttons = Array.from(controls ?? []);
    (
      buttons.find(
        (button) => button.dataset.direction === direction && !button.disabled,
      ) ?? buttons.find((button) => !button.disabled)
    )?.focus();
    focus.current = null;
  }, [layout]);

  const moveRow = (index: number, offset: number) => {
    const next = rows.map((row) => row.id);
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    focus.current = {
      id: rows[index].id,
      direction: offset < 0 ? "up" : "down",
      kind: "row",
    };
    onChange({ ...layout, rows: next });
  };
  const moveBranch = (stageIndex: number, index: number, offset: number) => {
    const next = stages.map((stage) => stage.map((action) => action.id));
    const group = next[stageIndex];
    const id = group[index];
    [group[index], group[index + offset]] = [
      group[index + offset],
      group[index],
    ];
    focus.current = {
      id,
      kind: "branch",
      direction: offset < 0 ? "left" : "right",
    };
    onChange({ ...layout, branches: next });
  };
  const moveAcross = (stageIndex: number, index: number, offset: number) => {
    const next = stages.map((stage) => stage.map((action) => action.id));
    const [id] = next[stageIndex].splice(index, 1);
    const destination = stageIndex + offset;
    next.splice(offset < 0 ? destination : destination + 1, 0, [id]);
    focus.current = {
      id,
      kind: "branch",
      direction: offset < 0 ? "earlier" : "later",
    };
    onChange({ ...layout, branches: next.filter((group) => group.length) });
  };
  return (
    <details ref={root} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Refine diagram layout</summary>
      {open && (
        <>
          <p>Arrange the reference without changing the recipe method.</p>
          <h3>Ingredient rows</h3>
          <ol>
            {rows.map((row, index) => (
              <li key={row.id}>
                {row.item}{" "}
                <button
                  type="button"
                  data-row-id={row.id}
                  data-direction="up"
                  aria-label={`Move ${row.item} up`}
                  disabled={index === 0}
                  onClick={() => moveRow(index, -1)}
                >
                  Up
                </button>{" "}
                <button
                  type="button"
                  data-row-id={row.id}
                  data-direction="down"
                  aria-label={`Move ${row.item} down`}
                  disabled={index === rows.length - 1}
                  onClick={() => moveRow(index, 1)}
                >
                  Down
                </button>
              </li>
            ))}
          </ol>
          <h3>Branches and widths</h3>
          <ol>
            {stages.map((stage, stageIndex) => (
              <li
                key={stage
                  .map((a) => a.id)
                  .sort((a, b) => a - b)
                  .join("-")}
              >
                Stage {stageIndex + 1}
                <ul>
                  {stage.map((branch, index) => {
                    const name = branch.action?.label || `Step ${branch.id}`;
                    const earlier =
                      stageIndex > 0 &&
                      canSwapStages([branch], stages[stageIndex - 1]);
                    const later =
                      stageIndex + 1 < stages.length &&
                      canSwapStages([branch], stages[stageIndex + 1]);
                    return (
                      <li key={branch.id}>
                        {name}{" "}
                        <button
                          type="button"
                          data-branch-id={branch.id}
                          data-direction="left"
                          aria-label={`Move ${name} left`}
                          disabled={index === 0}
                          onClick={() => moveBranch(stageIndex, index, -1)}
                        >
                          Left
                        </button>{" "}
                        <button
                          type="button"
                          data-branch-id={branch.id}
                          data-direction="right"
                          aria-label={`Move ${name} right`}
                          disabled={index === stage.length - 1}
                          onClick={() => moveBranch(stageIndex, index, 1)}
                        >
                          Right
                        </button>{" "}
                        <button
                          type="button"
                          data-branch-id={branch.id}
                          data-direction="earlier"
                          aria-label={`Move ${name} earlier`}
                          disabled={!earlier}
                          onClick={() => moveAcross(stageIndex, index, -1)}
                        >
                          Earlier
                        </button>{" "}
                        <button
                          type="button"
                          data-branch-id={branch.id}
                          data-direction="later"
                          aria-label={`Move ${name} later`}
                          disabled={!later}
                          onClick={() => moveAcross(stageIndex, index, 1)}
                        >
                          Later
                        </button>{" "}
                        <label>
                          Width for {name}{" "}
                          <select
                            value={layout.widths[branch.id] ?? "normal"}
                            onChange={(event) =>
                              onChange({
                                ...layout,
                                widths: {
                                  ...layout.widths,
                                  [branch.id]: event.target
                                    .value as DiagramWidth,
                                },
                              })
                            }
                          >
                            <option value="compact">Compact</option>
                            <option value="normal">Normal</option>
                            <option value="wide">Wide</option>
                          </select>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ol>
          <button type="button" onClick={() => onChange(emptyDiagramLayout())}>
            Restore automatic layout
          </button>
        </>
      )}
    </details>
  );
}
