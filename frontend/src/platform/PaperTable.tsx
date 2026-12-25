import type { EngineeringAction, Line } from "./api";
import type { EngineeringReadingProps, Reader } from "./EngineeringTable";
import { feedingIngredients, type Kind, type Layout } from "./diagram";
import { LineTags } from "./LineTags";
import "./PaperTable.css";

const KIND_TEXT: Record<Kind, string> = {
  prep: "Prep",
  combine: "Combine",
  heat: "Heat",
  rest: "Rest",
  finish: "Finish",
};
const DURATION =
  /\d\s*(seconds?|minutes?|mins?|hours?|hrs?|days?)\b|overnight/i;

/** What the plan changes, beside a line or an amount. */
const Note = ({ text }: { text: string }) => (
  <span className="plan-note">{"Plan: " + text}</span>
);

/** The diagram as it is printed. It has no controls, and the sheet prints full steps below it. */
export function PaperTable({
  r,
  title,
  columns: shown,
  scaled,
  scale,
  scope,
  notes,
}: EngineeringReadingProps & { r: Reader }) {
  const graph = r.graph!;
  const layout = r.layout!;
  const columns =
    shown ?? Array.from({ length: layout.columns }, (_, column) => column);

  const reference = (
    from: "source" | "use",
    link: Reader["links"][number],
    use: { actionId: string; position: number },
  ) => (
    <span key={`${from}:${link.reference}:${use.actionId}:${use.position}`}>
      [{link.reference}] {from === "source" ? "to" : "from"}{" "}
      {from === "source"
        ? r.labelOf(use.actionId)
        : link.sourceActionId
          ? r.labelOf(link.sourceActionId)
          : r.lineText(link.sourceId, "ingredient")}
    </span>
  );

  const taken = (action: EngineeringAction) =>
    action.inputs.flatMap((input, position) => {
      const link = r.linkForUse(action.id, position);
      const from =
        link && reference("use", link, { actionId: action.id, position });
      if (input.source === "output") {
        const amount = r.reserveAmount(action, input, position);
        const note = r.resultNote(input.source_id, amount);
        return [
          <p key={"use:" + position}>
            {(r.outputs.get(input.source_id)?.label ?? "Result") +
              " from " +
              r.labelOf(r.producerOf.get(input.source_id) ?? "", action.id)}
            {amount ? " · " + amount : ""}
            {note && <Note text={note} />}
            {from}
          </p>,
        ];
      }
      const line = r.ingredients.find((each) => each.id === input.source_id);
      if (!line || !link) return [];
      const note =
        (line.interpretation?.requirements.length ?? 0) > 1
          ? undefined
          : notes?.get(line.id!)?.[0];
      const amount = r.displayQty(
        r.amount(action, input, position),
        line.text,
        !!note,
      );
      return [
        <p key={"in:" + position}>
          {amount ? amount + " · " + line.text : line.text}
          {note && <Note text={note.text} />}
          {from}
        </p>,
      ];
    });

  const cell = (id: string) => {
    const action = r.actionById.get(id)!;
    const { kind, resting } = r.natureOf(action);
    const joins = !!scope?.points.has(id);
    const times = [
      action.active_minutes === undefined
        ? "Active time unknown"
        : "Active " + action.active_minutes + " min",
    ];
    if (action.passive_minutes !== undefined)
      times.push(
        (kind === "rest" ? "Rest " : "Wait ") + action.passive_minutes + " min",
      );
    else if (kind === "rest")
      times.push(
        DURATION.test(resting!.sentence + " " + action.label)
          ? "Rest time as written"
          : "Rest time unknown",
      );
    const parents = layout.parents.get(id) ?? [];
    return (
      <article
        key={id}
        className="engineering-cell"
        data-kind={kind ?? undefined}
        aria-label={r.labelOf(id)}
      >
        <h4>
          <span>{action.label}</span>
          {kind && <span className="kind-tag">{KIND_TEXT[kind]}</span>}
        </h4>
        {r.ownerOf(id) && <p className="reading-owner">{r.ownerOf(id)}</p>}
        {!joins && <p>{times.join(" · ")}</p>}
        {resting && <p>{resting.sentence}</p>}
        {action.temperature && <p>{action.temperature}</p>}
        {action.equipment && <p>{action.equipment}</p>}
        {action.cue && action.cue !== resting?.sentence && <p>{action.cue}</p>}
        {parents.length > 0 && (
          <p>After {parents.map((p) => r.labelOf(p, id)).join(" and ")}</p>
        )}
        {taken(action)}
        {scope?.remarks.get(id)?.map((text, i) => (
          <p key={"remark:" + i} className="reading-remark">
            {text}
          </p>
        ))}
        {action.outputs.map((output) => {
          const amount = r.resultAmount(output);
          const note = r.resultNote(output.id, amount);
          const link = r.linkForOutput(output.id);
          return (
            <p key={"out:" + output.id}>
              {output.label}
              {amount ? " · " + amount : ""}
              {note && <Note text={note} />}
              {link?.uses.map((use) => reference("source", link, use))}
            </p>
          );
        })}
      </article>
    );
  };

  const lineHeader = (line: Line) => {
    const id = line.id!;
    const changes = notes?.get(id) ?? [];
    const allocations = graph.actions.flatMap((action) =>
      action.inputs.flatMap((input, position) => {
        if (input.source !== "ingredient" || input.source_id !== id) return [];
        const link = r.linkForUse(action.id, position);
        const amount = r.amount(action, input, position);
        return [
          <li key={action.id + ":" + position}>
            {amount && amount + " · "}
            {action.label}
            {link &&
              reference("source", link, { actionId: action.id, position })}
          </li>,
        ];
      }),
    );
    return (
      <>
        <strong data-omitted={r.isOmitted(line) || undefined}>
          {line.text}
        </strong>
        <LineTags line={line} />
        {scope && <span className="reading-owner">{r.ownerOf(id)}</span>}
        {scope?.stock?.get(id)?.map((text, i) => (
          <span key={i} className="reading-stock">
            {text}
          </span>
        ))}
        {changes.map((change) => (
          <Note key={change.text} text={change.text} />
        ))}
        {allocations.length > 0 && <ul>{allocations}</ul>}
      </>
    );
  };

  const header = (row: Layout["rows"][number]) => {
    const line = r.ingredients.find((each) => each.id === row.ingredientId);
    if (line) return lineHeader(line);
    const { words, first } = r.emptyRow(row);
    return (
      <>
        <strong>{words}</strong>
        {first && r.ownerOf(first) && (
          <span className="reading-owner">{r.ownerOf(first)}</span>
        )}
      </>
    );
  };

  const drawn = (row: number, column: number) => {
    const span = layout.actions.find(
      (s) => s.column === column && s.row <= row && row < s.row + s.span,
    );
    if (span)
      return span.row === row ? (
        <td key={column} rowSpan={span.span}>
          {span.actionIds.map(cell)}
          {span.also?.map((mark) => {
            const { ingredientId } = layout.rows[mark.row];
            const feeding = feedingIngredients(
              graph,
              mark.actionId,
              ingredientId ? [ingredientId] : [],
            );
            const names = feeding.length ? feeding : [ingredientId];
            return (
              <p key={mark.actionId + mark.row} className="engineering-also">
                {names.map((id) => r.lineText(id)).join(" and ")}
                {" also into "}
                {r.labelOf(mark.actionId)}
              </p>
            );
          })}
        </td>
      ) : null;
    const at = (mark: { row: number; column: number }) =>
      mark.row === row && mark.column === column;
    const into = layout.connectors.filter(at);
    if (into.length)
      return (
        <td key={column} className="engineering-connector">
          <div>
            <span aria-hidden="true">↳ </span>Into{" "}
            {into.map((mark) => r.labelOf(mark.actionId)).join(" and ")}
          </div>
        </td>
      );
    const idle = layout.idle.find(at);
    if (idle)
      return (
        <td key={column} className="engineering-idle">
          Waiting
          <span className="visually-hidden">
            {" "}
            for {r.labelOf(idle.actionId)}
          </span>
          <span aria-hidden="true"> →</span>
        </td>
      );
    return <td key={column} />;
  };

  // The sheet of a meal gets the new words with its page.
  const name = scope ? "Engineering table" : "Diagram";
  return (
    <section aria-label={name} className="engineering-table-section">
      <h3>{name}</h3>
      {scaled && !scope && <p>Amounts for scale {scale ?? "1"}.</p>}
      <div className="engineering-table-scroll">
        <table className="engineering-table">
          <caption className="visually-hidden">
            Phases run left to right. Each row is one ingredient; a tall cell
            joins the rows it covers.
          </caption>
          <thead>
            {title && (
              <tr>
                <th scope="colgroup" colSpan={columns.length + 1}>
                  {title}
                </th>
              </tr>
            )}
            <tr>
              <th scope="col" className="sticky-ingredients">
                Ingredients and amounts
              </th>
              {columns.map((column) => (
                <th scope="col" key={column}>
                  Phase {column + 1}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {layout.rows.map((row, index) => (
              <tr
                key={
                  row.ingredientId ??
                  (row.laneId ? "lane-" + row.laneId : "shared-" + index)
                }
              >
                <th scope="row" className="sticky-ingredients">
                  {header(row)}
                </th>
                {columns.map((column) => drawn(index, column))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
