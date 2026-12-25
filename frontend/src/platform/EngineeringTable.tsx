import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { readableFraction, typedAmount } from "./readableAmount";
import type {
  Document,
  Engineering,
  EngineeringAction,
  EngineeringInput,
  Line,
} from "./api";
import {
  classify,
  feedingIngredients,
  layoutGraph,
  referenceLinks,
  restInstruction,
  traceIngredient,
  type Kind,
  type Layout,
  type ReferenceLink,
  type Selection,
} from "./diagram";
import "./EngineeringTable.css";

export type ScaledInput = {
  action_id: string;
  source: string;
  source_id: string;
  resolved_quantity: string | null;
  quantity?: string;
  fraction?: string;
  remainder?: boolean;
  omitted?: boolean;
};

/** One change the reader's cooking plan makes to an ingredient line. */
export type PlanNote = {
  text: string;
  omitted?: boolean;
  /** Substitute quantity multiplier, applied to this line's allocations. */
  factor: string;
  /** The food the plan takes instead of the one written. */
  food?: string;
  /** Set when nobody checked that food's amount against the one the actions share out. */
  uncompared?: boolean;
};

const KIND_TEXT: Record<Kind, string> = {
  prep: "Prep",
  combine: "Combine",
  heat: "Heat",
  rest: "Rest",
  finish: "Finish",
};
/** Goes with the steps of a recipe that a plan changes. */
export const AS_WRITTEN =
  "Steps are as the author wrote them. Their amounts leave out your plan's changes, even where no note says so.";
/** What paper says for an allocation with no known amount. */
export const UNRESOLVED = "Amount unresolved";
/** What a plan makes of a result or a yield when nobody can tell. */
export const NOT_WORKED_OUT =
  "Not worked out, because the plan does not simply scale the whole recipe";
const DURATION =
  /\d\s*(seconds?|minutes?|mins?|hours?|hrs?|days?)\b|overnight/i;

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
  } else text = readableFraction(text, unit);
  return unit ? text + " " + unit : text;
}

/** What a plan multiplies a result by, or null when nobody can tell. The server decides which. */
export const resultScale = (
  {
    scale,
    changed_results,
  }: { scale?: string | null; changed_results?: string[] },
  output: string,
) => (changed_results?.includes(output) ? null : (scale ?? "1"));

/** The unit a share is measured in: its total's, or its result's. */
export const unitIn = (
  graph: Engineering,
  { source, source_id }: EngineeringInput,
) =>
  source === "ingredient"
    ? graph.totals.find((t) => t.ingredient_id === source_id)?.unit
    : graph.actions.flatMap((a) => a.outputs).find((o) => o.id === source_id)
        ?.unit;

/** Whether an input takes a measured share of a result, not all of it or a part nobody measured. */
export const sharesResult = (
  graph: Engineering,
  {
    source,
    source_id,
    quantity,
    fraction,
    remainder,
  }: Pick<ScaledInput, "source" | "source_id"> & Partial<ScaledInput>,
) =>
  source === "output" &&
  (quantity !== undefined ||
    ((fraction !== undefined || !!remainder) &&
      graph.actions
        .flatMap((a) => a.outputs)
        .some((o) => o.id === source_id && o.quantity !== undefined)));

/** Whether a line asks for several foods, so that a change to one is not a change to the line. */
export const severalFoods = (doc: Document, line: string) =>
  (doc.ingredients.find((l) => l.id === line)?.interpretation?.requirements
    .length ?? 0) > 1;

/**
 * What a plan gives one input of an action: an amount, "omitted", or null when nobody can tell.
 * The diagrams, paper and the list of actions all ask here. In a draft, a fraction or remainder
 * rests on a total nobody checked. No diagram draws a draft, and paper prints no such amount.
 */
export function plannedInput(
  doc: Document,
  scaled: ScaledInput[],
  notes: Map<string, PlanNote[]> | undefined,
  action: EngineeringAction,
  position: number,
): string | null {
  const input = action.inputs[position];
  const same = (i: { source: string; source_id: string }) =>
    i.source === input.source && i.source_id === input.source_id;
  const changes = notes?.get(input.source_id) ?? [];
  const shared = severalFoods(doc, input.source_id);
  const note = shared ? undefined : changes[0];
  // The server keeps authored input order, so repeats match by position.
  const resolved = scaled.filter((i) => i.action_id === action.id && same(i))[
    action.inputs.slice(0, position).filter(same).length
  ];
  if (resolved?.omitted || note?.omitted) return "omitted";
  if (
    !resolved?.resolved_quantity ||
    changes.some((c) => c.uncompared) ||
    (shared &&
      changes.some((c) => !c.omitted && sumAmounts([c.factor]) !== "1/1"))
  )
    return null;
  return formatAmount(
    resolved.resolved_quantity,
    unitIn(doc.engineering!, input),
    note?.factor,
  );
}

/** What a diagram of several recipes needs to say that one recipe's does not. */
export type ReadingScope = {
  /** The dish, and linked recipe if any, that a line, step or action belongs to. */
  owners: Map<string, string>;
  /** The `resultScale` of each output. Every recipe has its own. */
  scales: Map<string, string | null>;
  /** Actions that only show where work meets. No recipe gives them a time or a step. */
  points: Set<string>;
  /** Sentences to show under an action. */
  remarks: Map<string, string[]>;
  /** What the plan changes in the foods a step names, by step. */
  stepNotes?: Map<string, string[]>;
  /** The state of stock for each line, while the reader asks for it. */
  stock?: Map<string, string[]>;
};

export type EngineeringReadingProps = {
  document: Document;
  /** Set when the document combines several recipes. */
  scope?: ReadingScope;
  scaled?: ScaledInput[] | null;
  scale?: string;
  /** The results `scaled` leaves unresolved. A `scope` says so in its `scales` instead. */
  changedResults?: string[];
  notes?: Map<string, PlanNote[]>;
  selection?: Selection | null;
  onSelect?: (selection: Selection | null) => void;
  collapsed?: ReadonlySet<string>;
  onToggleGroup?: (groupId: string) => void;
  quantityControl?: (line: Line, index: number) => ReactNode;
  /** A step for the servings shown. Left out, the steps are as the author wrote them. */
  stepText?: (step: Line) => string;
  /** Paper has no controls, and the sheet prints full steps once, below. */
  print?: boolean;
  /** Whose table this is. Its header row repeats on every page, and so does this. */
  title?: string;
  /** The stage columns to show, for a table split across pages. */
  columns?: number[];
  /** The reader's row order; empty or absent for the automatic order. */
  rowOrder?: string[];
  /** The reader's rem width for each stage; table only, never on paper. */
  widths?: Array<number | undefined>;
};

const ingredientSelector = (id: string) =>
  `[data-ingredient-control="${CSS.escape(id)}"]`;
const referenceSelector = (
  kind: "source" | "use",
  selection: Extract<Selection, { kind: "reference" }>,
) =>
  `[data-reference-${kind}="${CSS.escape(
    `${selection.source}:${selection.id}:${selection.actionId}:${selection.position}`,
  )}"]`;

/** The labels that follow an ingredient line. */
export function LineTags({ line }: { line: Line }) {
  const changed =
    line.interpretation?.source_text &&
    line.interpretation.source_text !== line.text;
  return (
    <>
      {line.optional && <span className="optional-tag"> (optional)</span>}
      {(line.interpretation?.needs_review || changed) && (
        <span className="unresolved-tag"> (interpretation needs review)</span>
      )}
      {!!line.interpretation?.unresolved.length && (
        <span className="unresolved-tag"> (partial interpretation)</span>
      )}
      {line.unresolved && (
        <span className="unresolved-tag">
          {" "}
          (unresolved — excluded from calculations)
        </span>
      )}
    </>
  );
}

export function useEngineeringRenderer(props: EngineeringReadingProps) {
  const {
    document: doc,
    scaled,
    scale,
    changedResults,
    notes,
    selection,
    onSelect,
    collapsed,
    onToggleGroup,
    quantityControl,
    print,
    rowOrder,
    scope,
  } = props;
  const unknown = print ? UNRESOLVED : "amount unknown";
  const graph: Engineering | undefined = doc.engineering ?? undefined;
  const pendingFocus = useRef<string | null>(null);

  useEffect(() => {
    if (!pendingFocus.current) return;
    const selector = pendingFocus.current;
    pendingFocus.current = null;
    const target = document.querySelector(selector);
    if (target instanceof HTMLElement) {
      target.focus({ preventScroll: true });
      target.scrollIntoView?.({ block: "center", inline: "center" });
    }
    // Focus follows the selection or an expansion that reveals the target.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection, collapsed]);

  const ingredients = doc.ingredients.filter((l) => l.id);
  const actionById = new Map(graph?.actions.map((a) => [a.id, a]) ?? []);
  const ownerOf = (id: string) => scope?.owners.get(id);
  /** An action's label. It names its recipe unless it is read beside one of the same recipe. */
  const labelOf = (id: string, beside?: string) => {
    const owner = ownerOf(id);
    const label = actionById.get(id)?.label ?? "action";
    return owner && (!beside || owner !== ownerOf(beside))
      ? `${label} (${owner})`
      : label;
  };
  /** An ingredient line read away from its row, with its recipe. */
  const lineNamed = (id: string | null, fallback = "Ingredient") => {
    const text = doc.ingredients.find((l) => l.id === id)?.text ?? fallback;
    const owner = id && ownerOf(id);
    return owner ? `${text} (${owner})` : text;
  };
  const outputs = new Map(
    graph?.actions.flatMap((a) => a.outputs).map((o) => [o.id, o]) ?? [],
  );
  const producerOf = new Map<string, string>();
  for (const a of graph?.actions ?? [])
    for (const o of a.outputs) producerOf.set(o.id, a.id);
  const writtenStep = (id: string) =>
    doc.steps.find((s) => s.id === id)?.text ?? "Missing step";
  const shownStep = (id: string) => {
    const step = doc.steps.find((s) => s.id === id);
    return step && props.stepText ? props.stepText(step) : writtenStep(id);
  };
  const lineIndex = (id: string) =>
    doc.ingredients.findIndex((l) => l.id === id);
  const links = graph ? referenceLinks(graph) : [];
  const linkForUse = (actionId: string, position: number) =>
    links.find((l) =>
      l.uses.some((u) => u.actionId === actionId && u.position === position),
    );
  const linkForOutput = (outputId: string) =>
    links.find((l) => l.source === "output" && l.sourceId === outputId);
  const traced = new Set(
    selection?.kind === "ingredient" && graph
      ? traceIngredient(graph, selection.id)
      : [],
  );
  const isTraced = (actionId: string) => traced.has(actionId);
  const referenceSelected = (
    link: ReferenceLink,
    use: { actionId: string; position: number },
  ) =>
    selection?.kind === "reference" &&
    selection.source === link.source &&
    selection.id === link.sourceId &&
    selection.actionId === use.actionId &&
    selection.position === use.position;
  const scaleOf = (outputId: string) =>
    scope?.scales.has(outputId)
      ? scope.scales.get(outputId)!
      : scaled
        ? resultScale({ scale, changed_results: changedResults }, outputId)
        : "1";
  /** Follows a result's written amount when the plan cannot say what becomes of it. */
  const resultNote = (outputId: string, shown: string | null) =>
    shown && scaleOf(outputId) === null ? NOT_WORKED_OUT : null;
  /** Tells a line's controls apart from those of an equal line. */
  const lineTag = (id: string) =>
    [`ingredient ${lineIndex(id) + 1}`, ownerOf(id)].filter(Boolean).join(", ");
  const collapsedGroupOf = new Map<string, string>();
  for (const line of ingredients)
    if (line.group && collapsed?.has(line.group))
      collapsedGroupOf.set(line.id!, line.group);
  const layout = graph
    ? layoutGraph(
        graph,
        ingredients.map((l) => l.id!),
        collapsedGroupOf,
        rowOrder,
      )
    : null;
  // Show the allocation unless it is exactly the line's whole leading amount
  // and no plan note changes the line's total. Labels such as "remainder"
  // and "omitted" are always shown.
  const displayQty = (
    qty: string | null,
    text: string,
    hasPlanNote = false,
  ) => {
    if (!qty || hasPlanNote) return qty;
    const leading =
      /^(\d+\/\d+(?:\s+\d+\/\d+)?|\d+(?:\.\d+)?(?:\s+\d+\/\d+)?)\s+(\S+)/.exec(
        text,
      );
    const allocation =
      /^(\d+\/\d+(?:\s+\d+\/\d+)?|\d+(?:\.\d+)?(?:\s+\d+\/\d+)?)\s+(\S+)/.exec(
        qty,
      );
    // The allocation may be rounded where the line is not.
    const whole = leading?.[1];
    if (
      leading &&
      whole &&
      allocation &&
      (allocation[1] === whole ||
        (!/\s|\/0/.test(whole) &&
          formatAmount(whole, leading[2]) === allocation[0])) &&
      allocation[2] === leading[2]
    )
      return null;
    return qty;
  };

  function amount(
    action: EngineeringAction,
    input: EngineeringInput,
    position: number,
  ): string | null {
    const written =
      input.source === "output" && scaleOf(input.source_id) === null;
    if (scaled && !written) {
      const planned = plannedInput(doc, scaled, notes, action, position);
      if (planned)
        return input.remainder && planned !== "omitted"
          ? planned + " (remainder)"
          : planned;
    } else {
      if (input.remainder) return "remainder";
      if (input.quantity !== undefined)
        return formatAmount(input.quantity, unitIn(graph!, input));
      if (input.fraction !== undefined)
        return typedAmount(input.fraction) + " of total";
    }
    // Using a whole intermediate result is not an unknown allocation.
    return input.source === "ingredient" ? unknown : null;
  }

  /** The reserve's amount at a source or use, falling back to the output's own quantity. */
  function reserveAmount(
    action: EngineeringAction,
    input: EngineeringInput,
    position: number,
  ): string | null {
    const shown = amount(action, input, position);
    if (shown && shown !== unknown) return shown;
    // The plan could not settle this line, so its authored amount would mislead.
    if (scaled && input.source === "ingredient") return null;
    if (input.quantity !== undefined)
      return formatAmount(
        input.quantity,
        unitIn(graph!, input),
        scaleOf(input.source_id) ?? "1",
      );
    const output = outputs.get(input.source_id);
    return output?.quantity !== undefined
      ? formatAmount(output.quantity, output.unit, scaleOf(output.id) ?? "1")
      : null;
  }

  function rest(action: EngineeringAction) {
    const own = (a: EngineeringAction) =>
      restInstruction(a.label) ?? restInstruction(a.cue ?? "");
    const sharing = graph!.actions.filter((a) => a.step_id === action.step_id);
    const written = restInstruction(writtenStep(action.step_id));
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

  const selectIngredient = (id: string) => {
    if (selection?.kind === "ingredient" && selection.id === id)
      onSelect?.(null);
    else onSelect?.({ kind: "ingredient", id });
  };

  const activateReference = (
    link: ReferenceLink,
    use: { actionId: string; position: number },
    from: "source" | "use",
  ) => {
    const next: Selection = {
      kind: "reference",
      source: link.source,
      id: link.sourceId,
      actionId: use.actionId,
      position: use.position,
    };
    onSelect?.(next);
    if (link.source === "ingredient") {
      const line = ingredients.find((l) => l.id === link.sourceId);
      if (line?.group && collapsed?.has(line.group))
        onToggleGroup?.(line.group);
    }
    pendingFocus.current = referenceSelector(
      from === "source" ? "use" : "source",
      next,
    );
  };

  const traceFromAction = (ingredientId: string) => {
    const line = ingredients.find((l) => l.id === ingredientId);
    if (line?.group && collapsed?.has(line.group)) {
      onToggleGroup?.(line.group);
      onSelect?.({ kind: "ingredient", id: ingredientId });
      pendingFocus.current = ingredientSelector(ingredientId);
      return;
    }
    selectIngredient(ingredientId);
  };

  const referenceUseButton = (
    link: ReferenceLink,
    use: { actionId: string; position: number },
    from: "source" | "use",
  ) => {
    const other =
      from === "source"
        ? labelOf(use.actionId)
        : link.sourceActionId
          ? labelOf(link.sourceActionId)
          : lineNamed(link.sourceId, "ingredient");
    const current = referenceSelected(link, use);
    if (print)
      return (
        <span key={`${from}:${link.reference}:${use.actionId}:${use.position}`}>
          [{link.reference}] {from === "source" ? "to" : "from"} {other}
        </span>
      );
    return (
      <button
        key={`${from}:${link.reference}:${use.actionId}:${use.position}`}
        type="button"
        className={current ? "reference-current" : undefined}
        {...{
          ["data-reference-" + from]:
            `${link.source}:${link.sourceId}:${use.actionId}:${use.position}`,
        }}
        aria-current={current || undefined}
        aria-label={`[${link.reference}] ${from === "source" ? "to" : "from"} ${other}`}
        onClick={() => activateReference(link, use, from)}
      >
        [{link.reference}] {from === "source" ? "to" : "from"} {other}
      </button>
    );
  };

  const renderAction = (id: string, vertical = false) => {
    const action = actionById.get(id)!;
    const resting = scope?.points.has(id) ? null : rest(action);
    const joins = !!scope?.points.has(id);
    const found = classify(
      action,
      new Set(
        action.inputs
          .filter((input) => input.source === "output")
          .map((input) => input.source_id),
      ).size,
      !!resting?.isRest,
    );
    const kind = joins ? null : found;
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
    const parents = layout?.parents.get(id) ?? [];

    const inputLines = action.inputs.flatMap((input, position) => {
      if (input.source === "output") {
        const output = outputs.get(input.source_id);
        const qty = reserveAmount(action, input, position);
        const link = linkForUse(action.id, position);
        const note = resultNote(input.source_id, qty);
        return [
          <p key={`use:${position}`}>
            {(output?.label ?? "Result") +
              " from " +
              labelOf(producerOf.get(input.source_id) ?? "", action.id)}
            {qty ? " · " + qty : ""}
            {note && <span className="plan-note">{"Plan: " + note}</span>}
            {link &&
              referenceUseButton(
                link,
                { actionId: action.id, position },
                "use",
              )}
          </p>,
        ];
      }
      const line = ingredients.find((l) => l.id === input.source_id);
      if (!line) return [];
      const hidden = !!line.group && collapsed?.has(line.group);
      const link = linkForUse(action.id, position);
      if (!vertical && !hidden && !link) return [];
      const qty = amount(action, input, position);
      const planNote =
        (line.interpretation?.requirements.length ?? 0) > 1
          ? undefined
          : notes?.get(line.id!)?.[0];
      const shownQty = displayQty(qty, line.text, !!planNote);
      const shownText = shownQty ? shownQty + " · " + line.text : line.text;
      if (vertical && hidden) {
        return [
          <p key={`in:${position}`} className="collapsed-input">
            {shownText}
            {planNote && (
              <span className="plan-note">{"Plan: " + planNote.text}</span>
            )}
            {link &&
              referenceUseButton(
                link,
                { actionId: action.id, position },
                "use",
              )}
            <button
              type="button"
              aria-pressed={
                selection?.kind === "ingredient" && selection.id === line.id
              }
              aria-label={`Trace ${shownText} (${lineTag(line.id!)}) from ${action.label}`}
              onClick={() => traceFromAction(line.id!)}
            >
              Trace · collapsed
            </button>
          </p>,
        ];
      }
      return [
        <p key={`in:${position}`}>
          {shownText}
          {planNote && (
            <span className="plan-note">{"Plan: " + planNote.text}</span>
          )}
          {link &&
            referenceUseButton(link, { actionId: action.id, position }, "use")}
          {!print && (
            <button
              type="button"
              aria-pressed={
                selection?.kind === "ingredient" && selection.id === line.id
              }
              aria-label={`Trace ${line.text} (${lineTag(line.id!)})${vertical ? " from " + action.label : ""}`}
              onClick={() => traceFromAction(line.id!)}
            >
              Trace
            </button>
          )}
        </p>,
      ];
    });

    const outputLines = action.outputs.flatMap((output) => {
      const link = linkForOutput(output.id);
      const qty =
        output.quantity !== undefined
          ? formatAmount(
              output.quantity,
              output.unit,
              scaleOf(output.id) ?? "1",
            )
          : null;
      const note = resultNote(output.id, qty);
      return [
        <p key={`out:${output.id}`}>
          {output.label}
          {qty ? " · " + qty : ""}
          {note && <span className="plan-note">{"Plan: " + note}</span>}
          {link &&
            link.uses.map((use) => referenceUseButton(link, use, "source"))}
        </p>,
      ];
    });

    return (
      <article
        key={id}
        className={"engineering-cell" + (isTraced(id) ? " in-trace" : "")}
        data-kind={kind ?? undefined}
        data-wait={waits ? "true" : undefined}
        data-traced={isTraced(id) || undefined}
        aria-label={labelOf(id)}
        onClick={(event) => {
          if (
            (event.target as HTMLElement).closest(
              "button, a, summary, select, input, label",
            )
          )
            return;
          if (!selection) return;
          if (selection.kind === "ingredient" && isTraced(id)) return;
          if (
            selection.kind === "reference" &&
            (selection.actionId === id ||
              action.outputs.some((o) => o.id === selection.id))
          )
            return;
          onSelect?.(null);
        }}
      >
        <h4>
          <span>{action.label}</span>
          {kind && <span className="kind-tag">{KIND_TEXT[kind]}</span>}
          {isTraced(id) && <span className="in-trace-tag">In trace</span>}
        </h4>
        {ownerOf(id) && <p className="reading-owner">{ownerOf(id)}</p>}
        {!joins && <p>{times.join(" · ")}</p>}
        {resting && <p>{resting.sentence}</p>}
        {action.temperature && <p>{action.temperature}</p>}
        {action.equipment && <p>{action.equipment}</p>}
        {action.cue && action.cue !== resting?.sentence && <p>{action.cue}</p>}
        {parents.length > 0 && (
          <p>After {parents.map((p) => labelOf(p, id)).join(" and ")}</p>
        )}
        {inputLines}
        {scope?.remarks.get(id)?.map((text, i) => (
          <p key={"remark:" + i} className="reading-remark">
            {text}
          </p>
        ))}
        {outputLines}
        {!print && !joins && (
          <details>
            <summary>
              Full step
              {scope && (
                <span className="visually-hidden"> of {labelOf(id)}</span>
              )}
            </summary>
            <p>{shownStep(action.step_id)}</p>
            {scope?.stepNotes?.has(action.step_id) && <p>{AS_WRITTEN}</p>}
            {scope?.stepNotes?.get(action.step_id)?.map((text, i) => (
              <p key={i} className="plan-note">
                {"Plan: " + text}
              </p>
            ))}
          </details>
        )}
      </article>
    );
  };

  /** Whose line this is, and what stock covers of it while the reader asks. */
  const lineScope = (id: string) =>
    scope && (
      <>
        <span className="reading-owner">{ownerOf(id)}</span>
        {scope.stock?.get(id)?.map((text, i) => (
          <span key={i} className="reading-stock">
            {text}
          </span>
        ))}
      </>
    );

  const renderIngredientHeader = (row: Layout["rows"][number]) => {
    if (row.groupId) {
      const title =
        doc.ingredient_groups?.find((g) => g.id === row.groupId)?.title ??
        "Group";
      const members = ingredients.filter((l) => l.group === row.groupId);
      return (
        <>
          <strong>
            {title} ({members.length} ingredients)
          </strong>
          <span className="collapsed-note">
            Collapsed · actions stay visible
          </span>
          <ul className="collapsed-group">
            {members.map((m) => (
              <li key={m.id}>
                <p>
                  {m.text} {lineScope(m.id!)}
                  {(notes?.get(m.id!) ?? []).map((change) => (
                    <span key={change.text} className="plan-note">
                      {"Plan: " + change.text}{" "}
                    </span>
                  ))}
                  <button
                    type="button"
                    data-ingredient-control={m.id}
                    aria-pressed={
                      selection?.kind === "ingredient" && selection.id === m.id
                    }
                    aria-label={`Trace ${m.text} (${lineTag(m.id!)})`}
                    onClick={() => traceFromAction(m.id!)}
                  >
                    Trace
                  </button>
                </p>
                <ul>
                  {graph!.actions.flatMap((action) =>
                    action.inputs.flatMap((input, position) =>
                      input.source === "ingredient" && input.source_id === m.id
                        ? [
                            <li key={action.id + ":" + position}>
                              {amount(action, input, position)} · {action.label}
                              {(() => {
                                const link = linkForUse(action.id, position);
                                return link
                                  ? referenceUseButton(
                                      link,
                                      { actionId: action.id, position },
                                      "source",
                                    )
                                  : null;
                              })()}
                            </li>,
                          ]
                        : [],
                    ),
                  )}
                </ul>
              </li>
            ))}
          </ul>
        </>
      );
    }
    if (row.ingredientId === null) {
      const rowIndex = layout!.rows.indexOf(row);
      const first =
        row.laneId ??
        layout!.actions.find((s) => s.row === rowIndex)?.actionIds[0];
      return (
        <>
          <strong>
            {row.shared
              ? "Shares ingredients above"
              : first && scope?.points.has(first)
                ? "Ingredients with the written method"
                : "No ingredients"}
          </strong>
          {first && ownerOf(first) && (
            <span className="reading-owner">{ownerOf(first)}</span>
          )}
        </>
      );
    }
    const line = ingredients.find((l) => l.id === row.ingredientId)!;
    const changes = notes?.get(row.ingredientId) ?? [];
    const wholeLine =
      changes.filter((c) => c.omitted).length >=
      Math.max(1, line.interpretation?.requirements.length ?? 0);
    const allocations = graph!.actions.flatMap((action) =>
      action.inputs.flatMap((input, position) =>
        input.source === "ingredient" && input.source_id === row.ingredientId
          ? [
              <li key={action.id + ":" + position}>
                {amount(action, input, position)} · {action.label}
                {(() => {
                  const link = linkForUse(action.id, position);
                  return link
                    ? referenceUseButton(
                        link,
                        { actionId: action.id, position },
                        "source",
                      )
                    : null;
                })()}
              </li>,
            ]
          : [],
      ),
    );
    return (
      <>
        <strong data-omitted={wholeLine || undefined}>
          {print ? (
            line.text
          ) : (
            <button
              type="button"
              data-ingredient-control={line.id}
              aria-pressed={
                selection?.kind === "ingredient" && selection.id === line.id
              }
              aria-label={`Trace ${line.text} (${lineTag(line.id!)})`}
              onClick={() => selectIngredient(line.id!)}
            >
              {line.text}
            </button>
          )}
        </strong>
        {print && <LineTags line={line} />}
        {lineScope(line.id!)}
        {changes.map((change) => (
          <span key={change.text} className="plan-note">
            {"Plan: " + change.text}
          </span>
        ))}
        {allocations.length > 0 && <ul>{allocations}</ul>}
        {quantityControl && quantityControl(line, lineIndex(line.id!))}
      </>
    );
  };

  const linked = new Set(graph?.actions.map((a) => a.step_id) ?? []);
  const loose = doc.steps.filter((s) => !linked.has(s.id ?? ""));

  const renderLoose = () =>
    loose.length > 0 ? (
      <section aria-label="Steps without actions">
        <h4>Steps without actions</h4>
        {loose.some((step) => scope?.stepNotes?.has(step.id!)) && (
          <p>{AS_WRITTEN}</p>
        )}
        <ul>
          {loose.map((step) => (
            <li key={step.id}>
              {(props.stepText ?? ((each) => each.text))(step)}
              {ownerOf(step.id!) && (
                <span className="reading-owner">{ownerOf(step.id!)}</span>
              )}
              {scope?.stepNotes?.get(step.id!)?.map((text, i) => (
                <span key={i} className="plan-note">
                  {"Plan: " + text}
                </span>
              ))}
            </li>
          ))}
        </ul>
      </section>
    ) : null;

  return {
    graph,
    layout,
    ingredients,
    renderAction,
    renderIngredientHeader,
    renderLoose,
    amount,
    reserveAmount,
    resultNote,
    links,
    lineText: lineNamed,
    labelOf,
    traced,
    selection,
    traceFromAction,
  };
}

export function EngineeringTable(props: EngineeringReadingProps) {
  const { scaled, scale } = props;
  const r = useEngineeringRenderer(props);
  const graph = r.graph;
  if (!graph?.complete || !r.layout) return null;
  const layout = r.layout;
  const columns =
    props.columns ?? Array.from({ length: layout.columns }, (_, c) => c);
  const widthOf = (column: number) =>
    props.print ? undefined : props.widths?.[column];
  const sized = columns.some((c) => widthOf(c) !== undefined);
  /** A saved width goes through a variable so narrow screens can ignore it. */
  const sizing = (column: number, className?: string) => {
    const width = widthOf(column);
    if (width === undefined) return { className };
    return {
      className: [className, "sized-stage"].filter(Boolean).join(" "),
      style: { "--stage-width": width + "rem" } as CSSProperties,
    };
  };
  const renderCell = (row: number, column: number) => {
    const span = layout.actions.find(
      (s) => s.column === column && s.row <= row && row < s.row + s.span,
    );
    if (span)
      return span.row === row ? (
        <td key={column} rowSpan={span.span} {...sizing(column)}>
          {span.actionIds.map((id) => r.renderAction(id))}
          {span.also?.map((m) => {
            const row = layout.rows[m.row];
            const members = row.groupId
              ? props.document.ingredients.filter(
                  (l) => l.group === row.groupId,
                )
              : row.ingredientId
                ? props.document.ingredients.filter(
                    (l) => l.id === row.ingredientId,
                  )
                : [];
            const feeding = feedingIngredients(
              graph,
              m.actionId,
              members.map((l) => l.id!),
            );
            const names = feeding.length
              ? feeding.map((id) => r.lineText(id))
              : [r.lineText(row.ingredientId)];
            return (
              <p key={m.actionId + m.row} className="engineering-also">
                {names.join(" and ")}
                {" also into "}
                {r.labelOf(m.actionId)}
              </p>
            );
          })}
        </td>
      ) : null;
    const at = (m: { row: number; column: number }) =>
      m.row === row && m.column === column;
    const connected = layout.connectors.filter(at);
    if (connected.length)
      return (
        <td key={column} {...sizing(column, "engineering-connector")}>
          <div>
            <span aria-hidden="true">↳ </span>Into{" "}
            {connected.map((m) => r.labelOf(m.actionId)).join(" and ")}
          </div>
        </td>
      );
    const idle = layout.idle.find(at);
    if (idle)
      return (
        <td key={column} {...sizing(column, "engineering-idle")}>
          Waiting
          <span className="visually-hidden">
            {" "}
            for {r.labelOf(idle.actionId)}
          </span>
          <span aria-hidden="true"> →</span>
        </td>
      );
    return <td key={column} {...sizing(column)} />;
  };

  return (
    <section
      aria-label="Engineering table"
      className="engineering-table-section"
    >
      <h3>Engineering table</h3>
      {scaled && !props.scope && <p>Amounts for scale {scale ?? "1"}.</p>}
      <div
        className="engineering-table-scroll"
        tabIndex={0}
        role="region"
        aria-label="Scrollable engineering table"
      >
        <table className="engineering-table" data-sized={sized || undefined}>
          <caption className="visually-hidden">
            Phases run left to right. Each row is one ingredient; a tall cell
            joins the rows it covers.
          </caption>
          <thead>
            {props.title && (
              <tr>
                <th scope="colgroup" colSpan={columns.length + 1}>
                  {props.title}
                </th>
              </tr>
            )}
            <tr>
              <th scope="col" className="sticky-ingredients">
                Ingredients and amounts
              </th>
              {columns.map((c) => (
                <th scope="col" key={c} {...sizing(c)}>
                  Phase {c + 1}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {layout.rows.map((row, rIdx) => (
              <tr
                key={
                  row.groupId ??
                  row.ingredientId ??
                  (row.laneId ? "lane-" + row.laneId : "shared-" + rIdx)
                }
              >
                <th scope="row" className="sticky-ingredients">
                  {r.renderIngredientHeader(row)}
                </th>
                {columns.map((c) => renderCell(rIdx, c))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!props.print && r.renderLoose()}
    </section>
  );
}
