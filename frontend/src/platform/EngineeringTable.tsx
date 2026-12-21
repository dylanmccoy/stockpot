import type { Document, EngineeringAction, EngineeringInput } from "./api";
import { classify, layoutGraph, restInstruction, type Kind } from "./diagram";

export type ScaledInput = {
  action_id: string;
  source: string;
  source_id: string;
  resolved_quantity: string | null;
  remainder?: boolean;
  omitted?: boolean;
};

/** One change the reader's cooking plan makes to an ingredient line. */
export type PlanNote = {
  text: string;
  omitted?: boolean;
  /** Substitute quantity multiplier, applied to this line's allocations. */
  factor: string;
};

const KIND_TEXT: Record<Kind, string> = {
  prep: "Prep",
  combine: "Combine",
  heat: "Heat",
  rest: "Rest",
  finish: "Finish",
};
const DURATION =
  /\d\s*(seconds?|minutes?|mins?|hours?|hrs?|days?)\b|overnight/i;

/** Parse the server's exact fractions, for example "1/2". */
export function toNumber(raw: string): number {
  const [n, d] = raw.split("/");
  return d ? Number(n) / Number(d) : Number(n);
}

// Platform quantities are exact, nonnegative decimals or fractions.
function quantityParts(raw: string): [bigint, bigint] {
  const [value, denominator] = raw.split("/");
  const [whole, decimal = ""] = value.split(".");
  return [
    BigInt(whole + decimal),
    denominator ? BigInt(denominator) : 10n ** BigInt(decimal.length),
  ];
}

function reduceQuantity(
  numerator: bigint,
  denominator: bigint,
): [bigint, bigint] {
  let a = numerator,
    b = denominator;
  while (b) {
    [a, b] = [b, a % b];
  }
  return [numerator / a, denominator / a];
}

export function sumAmounts(amounts: string[]): string {
  let numerator = 0n,
    denominator = 1n;
  for (const amount of amounts) {
    const [n, d] = quantityParts(amount);
    [numerator, denominator] = reduceQuantity(
      numerator * d + n * denominator,
      denominator * d,
    );
  }
  return numerator + "/" + denominator;
}

export function formatAmount(raw: string, unit?: string, factor = "1"): string {
  const [a, b] = quantityParts(raw);
  const [c, d] = quantityParts(factor);
  const [n, den] = reduceQuantity(a * c, b * d);
  let text = n + "/" + den;
  if (den === 1n) text = String(n);
  else if ((n * 100n) % den === 0n) {
    const cents = (n * 100n) / den;
    text =
      String(cents / 100n) +
      "." +
      String(cents % 100n)
        .padStart(2, "0")
        .replace(/0$/, "");
  }
  return unit ? text + " " + unit : text;
}

export function EngineeringTable({
  document: doc,
  scaled,
  scale,
  notes,
}: {
  document: Document;
  scaled?: ScaledInput[] | null;
  scale?: string;
  notes?: Map<string, PlanNote[]>;
}) {
  const graph = doc.engineering;
  if (!graph?.complete) return null;
  const ingredients = doc.ingredients.filter((l) => l.id);
  const layout = layoutGraph(
    graph,
    ingredients.map((l) => l.id!),
  );
  const actionById = new Map(graph.actions.map((a) => [a.id, a]));
  const labelOf = (id: string) => actionById.get(id)?.label ?? "action";
  const outputs = new Map(
    graph.actions.flatMap((a) => a.outputs).map((o) => [o.id, o]),
  );
  const stepText = (id: string) =>
    doc.steps.find((s) => s.id === id)?.text ?? "Missing step";

  function amount(
    action: EngineeringAction,
    input: EngineeringInput,
    position: number,
  ): string | null {
    const unit =
      input.source === "ingredient"
        ? graph!.totals.find((t) => t.ingredient_id === input.source_id)?.unit
        : outputs.get(input.source_id)?.unit;
    const same = (i: { source: string; source_id: string }) =>
      i.source === input.source && i.source_id === input.source_id;
    // A change to one of several requirements does not apply to a whole line.
    const changes = notes?.get(input.source_id);
    const note =
      (doc.ingredients.find((l) => l.id === input.source_id)?.interpretation
        ?.requirements.length ?? 0) > 1
        ? undefined
        : changes?.[0];
    const suffix = input.remainder ? " (remainder)" : "";
    if (scaled) {
      // The server keeps authored input order, so repeats match by position.
      const resolved = scaled.filter(
        (i) => i.action_id === action.id && same(i),
      )[action.inputs.slice(0, position).filter(same).length];
      if (resolved?.omitted || note?.omitted) return "omitted";
      if (resolved?.resolved_quantity)
        return (
          formatAmount(resolved.resolved_quantity, unit, note?.factor) + suffix
        );
    } else {
      if (input.remainder) return "remainder";
      if (input.quantity !== undefined)
        return formatAmount(input.quantity, unit);
      if (input.fraction !== undefined) return input.fraction + " of total";
    }
    // Using a whole intermediate result is not an unknown allocation.
    return input.source === "ingredient" ? "amount unknown" : null;
  }

  function rest(action: EngineeringAction) {
    const own = (a: EngineeringAction) =>
      restInstruction(a.label) ?? restInstruction(a.cue ?? "");
    const sharing = graph!.actions.filter((a) => a.step_id === action.step_id);
    const written = restInstruction(stepText(action.step_id));
    const marked = own(action);
    if (marked)
      return { sentence: written ?? action.cue ?? marked, isRest: true };
    // A rest later in the step does not rename an action that already has a stage.
    if (sharing.length === 1 && written)
      return { sentence: written, isRest: !classify(action, 0, false) };
    // A shared step cannot say which action rests, so keep its words readable.
    if (
      written &&
      !sharing.some(own) &&
      sharing[sharing.length - 1]?.id === action.id
    )
      return { sentence: written, isRest: false };
    return null;
  }

  const renderAction = (id: string) => {
    const action = actionById.get(id)!;
    const resting = rest(action);
    const kind = classify(
      action,
      new Set(
        action.inputs
          .filter((input) => input.source === "output")
          .map((input) => input.source_id),
      ).size,
      !!resting?.isRest,
    );
    const waits = kind !== "rest" && Number(action.passive_minutes ?? 0) > 0;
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
    const uses = action.inputs.flatMap((input, position) => {
      if (input.source !== "output") return [];
      const quantity = amount(action, input, position);
      return quantity
        ? [(outputs.get(input.source_id)?.label ?? "Result") + " · " + quantity]
        : [];
    });
    const parents = layout.parents.get(id)!;
    return (
      <article
        key={id}
        className="engineering-cell"
        data-kind={kind ?? undefined}
        data-wait={waits ? "true" : undefined}
      >
        <h4>
          <span>{action.label}</span>
          {kind && <span className="kind-tag">{KIND_TEXT[kind]}</span>}
        </h4>
        <p>{times.join(" · ")}</p>
        {resting && <p>{resting.sentence}</p>}
        {action.temperature && <p>{action.temperature}</p>}
        {action.equipment && <p>{action.equipment}</p>}
        {action.cue && action.cue !== resting?.sentence && <p>{action.cue}</p>}
        {parents.length > 0 && (
          <p>After {parents.map(labelOf).join(" and ")}</p>
        )}
        {uses.map((use) => (
          <p key={use}>{use}</p>
        ))}
        <details>
          <summary>Full step</summary>
          <p>{stepText(action.step_id)}</p>
        </details>
      </article>
    );
  };

  const lineText = (id: string | null) =>
    ingredients.find((l) => l.id === id)?.text ?? "Ingredient";
  const columns = Array.from({ length: layout.columns }, (_, c) => c);
  const renderCell = (row: number, column: number) => {
    const span = layout.actions.find(
      (s) => s.column === column && s.row <= row && row < s.row + s.span,
    );
    if (span)
      return span.row === row ? (
        <td key={column} rowSpan={span.span}>
          {span.actionIds.map(renderAction)}
          {span.also?.map((m) => (
            <p key={m.actionId + m.row} className="engineering-also">
              {lineText(layout.rows[m.row].ingredientId)} also into{" "}
              {labelOf(m.actionId)}
            </p>
          ))}
        </td>
      ) : null;
    const at = (m: { row: number; column: number }) =>
      m.row === row && m.column === column;
    const connected = layout.connectors.filter(at);
    if (connected.length)
      return (
        <td key={column} className="engineering-connector">
          <span aria-hidden="true">↳ </span>Into{" "}
          {connected.map((m) => labelOf(m.actionId)).join(" and ")}
        </td>
      );
    const idle = layout.idle.find(at);
    if (idle)
      return (
        <td key={column} className="engineering-idle">
          Waiting
          <span className="visually-hidden"> for {labelOf(idle.actionId)}</span>
          <span aria-hidden="true"> →</span>
        </td>
      );
    return <td key={column} />;
  };

  const rowHeader = ({
    ingredientId,
    shared,
  }: (typeof layout.rows)[number]) => {
    if (ingredientId === null)
      return (
        <strong>
          {shared ? "Shares ingredients above" : "No ingredients"}
        </strong>
      );
    const line = ingredients.find((l) => l.id === ingredientId)!;
    const changes = notes?.get(ingredientId) ?? [];
    const wholeLine =
      changes.filter((c) => c.omitted).length >=
      Math.max(1, line.interpretation?.requirements.length ?? 0);
    const allocations = graph.actions.flatMap((action) =>
      action.inputs.flatMap((input, position) =>
        input.source === "ingredient" && input.source_id === ingredientId
          ? [
              <li key={action.id + ":" + position}>
                {amount(action, input, position)} · {action.label}
              </li>,
            ]
          : [],
      ),
    );
    return (
      <>
        <strong data-omitted={wholeLine || undefined}>{line.text}</strong>
        {changes.map((change) => (
          <span key={change.text} className="plan-note">
            {"Plan: " + change.text}
          </span>
        ))}
        {allocations.length > 0 && <ul>{allocations}</ul>}
      </>
    );
  };

  const linked = new Set(graph.actions.map((a) => a.step_id));
  const loose = doc.steps.filter((s) => !linked.has(s.id ?? ""));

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
            Stages run left to right. Each row is one ingredient; a tall cell
            joins the rows it covers.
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
            {layout.rows.map((row, r) => (
              <tr key={row.ingredientId ?? "lane-" + r}>
                <th scope="row" className="sticky-ingredients">
                  {rowHeader(row)}
                </th>
                {columns.map((c) => renderCell(r, c))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {loose.length > 0 && (
        <section aria-label="Steps without actions">
          <h4>Steps without actions</h4>
          <ul>
            {loose.map((step) => (
              <li key={step.id}>{step.text}</li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}
