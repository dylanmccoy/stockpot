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
  rows, stages, layout, onChange,
}: {
  rows: Array<{ id: number; item: string }>;
  stages: Action[][];
  layout: DiagramLayout;
  onChange: (layout: DiagramLayout) => void;
}) {
  const moveRow = (index: number, offset: number) => {
    const next = rows.map((row) => row.id);
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    onChange({ ...layout, rows: next });
  };
  const moveStage = (index: number, offset: number) => {
    const next = stages.map((stage) => stage.map((action) => action.id));
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    onChange({ ...layout, branches: next });
  };
  const moveBranch = (stageIndex: number, index: number, offset: number) => {
    const next = stages.map((stage) => stage.map((action) => action.id));
    const group = next[stageIndex];
    [group[index], group[index + offset]] = [group[index + offset], group[index]];
    onChange({ ...layout, branches: next });
  };
  return (
    <details>
      <summary>Refine diagram layout</summary>
      <p>Arrange the reference without changing the recipe method.</p>
      <h3>Ingredient rows</h3>
      <ol>
        {rows.map((row, index) => (
          <li key={row.id}>
            {row.item}{" "}
            <button type="button" aria-label={`Move ${row.item} up`} disabled={index === 0} onClick={() => moveRow(index, -1)}>Up</button>{" "}
            <button type="button" aria-label={`Move ${row.item} down`} disabled={index === rows.length - 1} onClick={() => moveRow(index, 1)}>Down</button>
          </li>
        ))}
      </ol>
      <h3>Branches and widths</h3>
      <ol>
        {stages.map((stage, stageIndex) => (
          <li key={stage.map((a) => a.id).join("-")}>
            Stage {stageIndex + 1}{" "}
            <button type="button" aria-label={`Move stage ${stageIndex + 1} earlier`}
              disabled={stageIndex === 0 || !canSwapStages(stages[stageIndex - 1], stage)}
              onClick={() => moveStage(stageIndex, -1)}>Earlier</button>{" "}
            <button type="button" aria-label={`Move stage ${stageIndex + 1} later`}
              disabled={stageIndex === stages.length - 1 || !canSwapStages(stage, stages[stageIndex + 1])}
              onClick={() => moveStage(stageIndex, 1)}>Later</button>
            <ul>
              {stage.map((branch, index) => {
                const name = branch.action?.label || `Step ${branch.id}`;
                return (
                  <li key={branch.id}>
                    {name}{" "}
                    <button type="button" aria-label={`Move ${name} left`} disabled={index === 0}
                      onClick={() => moveBranch(stageIndex, index, -1)}>Left</button>{" "}
                    <button type="button" aria-label={`Move ${name} right`} disabled={index === stage.length - 1}
                      onClick={() => moveBranch(stageIndex, index, 1)}>Right</button>{" "}
                    <label>
                      Width for {name}{" "}
                      <select value={layout.widths[branch.id] ?? "normal"} onChange={(event) =>
                        onChange({ ...layout, widths: { ...layout.widths, [branch.id]: event.target.value as DiagramWidth } })
                      }>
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
      <button type="button" onClick={() => onChange(emptyDiagramLayout())}>Restore automatic layout</button>
    </details>
  );
}
