import type { Document, EngineeringAction } from "./api";
import { layoutGraph, type Kind, type LayoutCell } from "./diagram";

export type ScaledInput = {
  action_id: string;
  source: "ingredient" | "output";
  source_id: string;
  resolved_quantity: string | null;
  remainder?: boolean;
};

const KIND_TEXT: Record<Kind, string> = {
  prep: "Prep",
  combine: "Combine",
  heat: "Heat",
  rest: "Rest",
  finish: "Finish",
};

/** Exact fractions from the server (for example "1/2") shown as decimals to two places. */
export function formatAmount(
  raw: string | null | undefined,
  unit?: string,
): string {
  if (raw === null || raw === undefined) return "amount unknown";
  const [n, d] = raw.split("/");
  const value = d ? Number(n) / Number(d) : Number(n);
  const text = Number.isInteger(value)
    ? String(value)
    : value.toFixed(2).replace(/\.?0+$/, "");
  return unit ? text + " " + unit : text;
}

function timeText(action: EngineeringAction, kind: Kind): string {
  const parts: string[] = [];
  if (action.active_minutes === undefined) parts.push("Active time unknown");
  else parts.push("Active " + action.active_minutes + " min");
  if (action.passive_minutes !== undefined) {
    parts.push(
      (kind === "rest" ? "Rest " : "Wait ") + action.passive_minutes + " min",
    );
  }
  return parts.join(" · ");
}

export function EngineeringTable({
  document: doc,
  scaled,
  scale,
}: {
  document: Document;
  scaled?: ScaledInput[] | null;
  scale?: string;
}) {
  const graph = doc.engineering;
  if (!graph) return null;
  if (!graph.complete) {
    return (
      <p role="status">
        Draft graph. Traditional prose is shown.{" "}
        <a href="#engineering-actions">
          Repair the links in Engineering actions
        </a>{" "}
        to see the table.
      </p>
    );
  }
  const layout = layoutGraph(graph);
  const actionById = new Map(graph.actions.map((a) => [a.id, a]));
  const stepText = (id: string) =>
    doc.steps.find((s) => s.id === id)?.text ?? "Missing step";
  const label = (source: string, id: string) =>
    source === "ingredient"
      ? (doc.ingredients.find((l) => l.id === id)?.text ?? "Missing ingredient")
      : (graph.actions.flatMap((a) => a.outputs).find((o) => o.id === id)
          ?.label ?? "Missing result");
  const unitOf = (source: string, id: string) =>
    source === "ingredient"
      ? graph.totals.find((t) => t.ingredient_id === id)?.unit
      : graph.actions.flatMap((a) => a.outputs).find((o) => o.id === id)?.unit;
  // Without a saved plan the table shows the authored quantities (undefined); with one, resolved amounts or null.
  const amountFor = (
    actionId: string,
    source: string,
    sourceId: string,
    occurrence: number,
  ) => {
    if (!scaled) return undefined;
    const matches = scaled.filter(
      (i) =>
        i.action_id === actionId &&
        i.source === source &&
        i.source_id === sourceId,
    );
    return matches[occurrence] ?? null;
  };
  // Amount for a row's ingredient, using the first allocation of that input in its action.
  const rowAmount = (
    actionId: string,
    input: {
      source: "ingredient" | "output";
      source_id: string;
      remainder?: boolean;
      quantity?: string;
    },
    occurrence: number,
  ) => {
    const resolved = amountFor(
      actionId,
      input.source,
      input.source_id,
      occurrence,
    );
    const unit = unitOf(input.source, input.source_id);
    if (resolved === undefined)
      return input.remainder
        ? "remainder"
        : input.quantity !== undefined
          ? formatAmount(input.quantity, unit)
          : null;
    if (resolved === null) return "amount unknown";
    return (
      formatAmount(resolved.resolved_quantity, unit) +
      (input.remainder ? " (remainder)" : "")
    );
  };
  const rowLabel = (row: number) =>
    layout.standaloneRow === row ? "Standalone" : "Row " + (row + 1);
  const rows = Array.from({ length: layout.rows }, (_, r) => r);
  const columns = Array.from({ length: layout.columns }, (_, c) => c);

  const renderCell = (cell: LayoutCell) => {
    const action = actionById.get(cell.actionId)!;
    const seen = new Map<string, number>();
    const inputs = action.inputs.map((input) => {
      const key = input.source + ":" + input.source_id;
      const occurrence = seen.get(key) ?? 0;
      seen.set(key, occurrence + 1);
      const name = label(input.source, input.source_id);
      const resolved = amountFor(
        action.id,
        input.source,
        input.source_id,
        occurrence,
      );
      const unit = unitOf(input.source, input.source_id);
      const amount =
        resolved === undefined
          ? input.remainder
            ? "remainder"
            : input.quantity !== undefined
              ? formatAmount(input.quantity, unit)
              : null
          : resolved === null
            ? "amount unknown"
            : formatAmount(resolved.resolved_quantity, unit) +
              (input.remainder ? " (remainder)" : "");
      return (
        <li key={key + occurrence}>
          {name}
          {amount && " · " + amount}
        </li>
      );
    });
    const joins = cell.joins.map((p) => actionById.get(p)?.label ?? "action");
    return (
      <article
        className="engineering-cell"
        data-kind={cell.kind}
        data-wait={cell.wait ? "true" : undefined}
        data-rest={cell.kind === "rest" ? "true" : undefined}
      >
        <h4>
          <span>{action.label}</span>{" "}
          <span className="kind-tag">{KIND_TEXT[cell.kind]}</span>
        </h4>
        <p>{timeText(action, cell.kind)}</p>
        {action.temperature && <p>{action.temperature}</p>}
        {action.equipment && <p>{action.equipment}</p>}
        {action.cue && <p>{action.cue}</p>}
        {joins.length > 0 && (
          <p>Joins {joins.join(" and ")} from another row</p>
        )}
        {cell.skips.length > 0 && (
          <p>
            Connects from{" "}
            {cell.skips
              .map((p) => actionById.get(p)?.label ?? "action")
              .join(" and ")}{" "}
            across stages
          </p>
        )}
        {inputs.length > 0 && <ul>{inputs}</ul>}
        <details>
          <summary>Full step</summary>
          <p>{stepText(action.step_id)}</p>
        </details>
      </article>
    );
  };

  return (
    <section
      aria-label="Engineering table"
      className="engineering-table-section"
    >
      <h3>Engineering table</h3>
      {scaled && <p>Amounts for scale {scale ?? "1"}.</p>}
      <div
        className="engineering-table-scroll"
        tabIndex={0}
        role="region"
        aria-label="Scrollable engineering table"
      >
        <table className="engineering-table">
          <caption className="visually-hidden">
            Stages run left to right. Each row is one chain; standalone actions
            sit last.
          </caption>
          <thead>
            <tr>
              <th scope="col" className="sticky-ingredients">
                Ingredients and amounts
              </th>
              {columns.map((c) => (
                <th scope="col" key={c}>
                  Stage {c + 1}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r}>
                <th scope="row" className="sticky-ingredients">
                  {rowLabel(r)}
                  <ul>
                    {layout.cells
                      .filter((c) => c.row === r)
                      .flatMap((c) => {
                        const action = actionById.get(c.actionId)!;
                        return action.inputs.flatMap((input, idx) => {
                          if (input.source !== "ingredient") return [];
                          // Occurrence counts earlier uses of the same ingredient in this action.
                          const occurrence = action.inputs
                            .slice(0, idx)
                            .filter(
                              (j) =>
                                j.source === input.source &&
                                j.source_id === input.source_id,
                            ).length;
                          const amount = rowAmount(
                            action.id,
                            input,
                            occurrence,
                          );
                          return [
                            <li key={c.actionId + ":" + idx}>
                              {label(input.source, input.source_id)}
                              {amount && " · " + amount}
                            </li>,
                          ];
                        });
                      })}
                  </ul>
                </th>
                {columns.map((c) => {
                  const cell = layout.cells.find(
                    (x) => x.row === r && x.column === c,
                  );
                  return <td key={c}>{cell && renderCell(cell)}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
