import {
  Fragment,
  useEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
} from "react";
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
  type Layout,
  type ReferenceLink,
  type Selection,
} from "./diagram";
import { DiagramStep, NotDrawn, RowHeader } from "./DiagramStep";
import { lanesOf } from "./lanes";
import { PaperTable } from "./PaperTable";
import type { Part } from "./recipe/lineWords";
import { tablePlaces } from "./tablePlaces";

export { AS_WRITTEN, LineTags } from "./LineTags";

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

/** What paper says for an allocation with no known amount. */
export const UNRESOLVED = "Amount unresolved";
/** What a plan makes of a result or a yield when nobody can tell. */
export const NOT_WORKED_OUT =
  "Not worked out, because the plan does not simply scale the whole recipe";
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
  /** How many steps of the meal come before a recipe that is told in words. By its point. */
  before?: Map<string, number>;
  /** Sentences to show under an action. */
  remarks: Map<string, string[]>;
  /** What the plan changes in the foods a step names, by step. */
  stepNotes?: Map<string, string[]>;
  /** The state of stock for each line, while the reader asks for it. */
  stock?: Map<string, string[]>;
};

/** An ingredient line for the servings on the page, as the list of the recipe shows it. */
export type LineAt = {
  parts: Part[];
  /** Amounts that its words have no place for. */
  added: string[];
  /** What the plan changes besides the size. */
  notes: string[];
};

export type EngineeringReadingProps = {
  document: Document;
  /** Whether the controls show, and what only goes with them. They do unless this says no. */
  tools?: boolean;
  /** Left out, a line keeps its own words, with the planned amount beside them. */
  lineAt?: (line: Line) => LineAt;
  /** Set when the document combines several recipes. */
  scope?: ReadingScope;
  scaled?: ScaledInput[] | null;
  scale?: string;
  /** The same in words, such as “4 servings”. Without it the table names the scale. */
  size?: string;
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
  /** Lines whose number is the size of one piece, by ID. It is no amount, so none is shown. */
  sizes?: ReadonlySet<string>;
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
    print,
    rowOrder,
    scope,
    sizes,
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
    if (sizes?.has(input.source_id))
      return input.fraction !== undefined
        ? typedAmount(input.fraction) + " of total"
        : null;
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
    if (sizes?.has(input.source_id)) return null;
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

  /** What a step takes of a line that several share, or null when it takes the whole line. */
  const shareOf = (
    action: EngineeringAction,
    input: EngineeringInput,
    position: number,
  ): { amount: string | null } | null => {
    const uses = graph!.actions
      .flatMap((a) => a.inputs)
      .filter(
        (i) => i.source === "ingredient" && i.source_id === input.source_id,
      );
    const total = graph!.totals.find(
      (t) => t.ingredient_id === input.source_id,
    )?.quantity;
    const { quantity, fraction } = input;
    const whole =
      input.remainder ||
      (quantity === undefined
        ? fraction === undefined || sumAmounts([fraction]) === "1/1"
        : !!total && sumAmounts([quantity]) === sumAmounts([total]));
    if (uses.length === 1 && whole) return null;
    const shown = amount(action, input, position);
    if (!shown || shown === unknown) return { amount: null };
    if (shown === "remainder") return { amount: "The rest" };
    return { amount: shown.replace(/ (?:\(remainder\)|of total)$/, "") };
  };

  /** The number of an action's step in its own recipe. */
  const numberOf = (id: string) => {
    const { step_id } = actionById.get(id)!;
    const own = doc.steps.filter(
      (step) => ownerOf(step.id ?? "") === ownerOf(step_id),
    );
    return own.findIndex((step) => step.id === step_id) + 1 || null;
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

  /** What an action is, and the sentence of the recipe that tells to rest. */
  const natureOf = (action: EngineeringAction) => {
    if (scope?.points.has(action.id)) return { kind: null, resting: null };
    const resting = rest(action);
    const taken = new Set(
      action.inputs.flatMap((input) =>
        input.source === "output" ? [input.source_id] : [],
      ),
    );
    return { kind: classify(action, taken.size, !!resting?.isRest), resting };
  };

  const linked = new Set(graph?.actions.map((a) => a.step_id) ?? []);
  return {
    graph,
    layout,
    ingredients,
    actionById,
    outputs,
    producerOf,
    collapsedGroupOf,
    links,
    linkForUse,
    linkForOutput,
    amount,
    reserveAmount,
    resultNote,
    scaleOf,
    shareOf,
    displayQty,
    numberOf,
    natureOf,
    /** What a result comes to, or null without an amount. */
    resultAmount: (output: EngineeringAction["outputs"][number]) =>
      output.quantity === undefined
        ? null
        : formatAmount(output.quantity, output.unit, scaleOf(output.id) ?? "1"),
    /** Whether the plan leaves out every food of a line. */
    isOmitted: (line: Line) =>
      (notes?.get(line.id!) ?? []).filter((change) => change.omitted).length >=
      Math.max(1, line.interpretation?.requirements.length ?? 0),
    /** What stands for the ingredient in a row of the table that has none. */
    emptyRow(row: Layout["rows"][number]) {
      const first =
        row.laneId ??
        layout!.actions.find((s) => s.row === layout!.rows.indexOf(row))
          ?.actionIds[0];
      return {
        first,
        words: row.shared
          ? "Shares ingredients above"
          : first && scope?.points.has(first)
            ? "Ingredients with the written method"
            : "No ingredients",
      };
    },
    lineText: lineNamed,
    lineTag,
    labelOf,
    ownerOf,
    shownStep,
    /** Steps without an action. */
    loose: doc.steps.filter((s) => !linked.has(s.id ?? "")),
    traced,
    selection,
    selectIngredient,
    traceFromAction,
    referenceSelected,
    activateReference,
  };
}
/** What `useEngineeringRenderer` knows about a diagram, for the parts that draw it. */
export type Reader = ReturnType<typeof useEngineeringRenderer>;

export function EngineeringTable(props: EngineeringReadingProps) {
  const r = useEngineeringRenderer(props);
  if (!r.graph?.complete || !r.layout) return null;
  if (props.print) return <PaperTable {...props} r={r} />;
  return <ScreenTable {...props} r={r} />;
}

/** The cell of a step and the words beside it, centered in the rows that it covers. */
const CELL = "flex flex-col justify-center bg-notice text-center ";
/** A column is as wide as its words need, and at least this. */
const WIDE = "@min-[20.5rem]:min-w-32 ";
/** The ingredients stay in sight while the table scrolls, unless large text leaves no room. */
const FIRST = "@min-[20.5rem]:sticky @min-[20.5rem]:left-0 ";

/**
 * One row for each ingredient and one column for each stage, from left to right. A grid puts every
 * cell in its place, so the steps can stand in the page in the order to read them.
 */
function ScreenTable({ r, ...props }: EngineeringReadingProps & { r: Reader }) {
  const { tools = true, widths, rowOrder, scope } = props;
  const layout = r.layout!;
  const { tracks, cells, leads } = tablePlaces(
    layout,
    lanesOf(props.document, rowOrder, scope?.before).order,
  );
  const columns = Array.from({ length: layout.columns }, (_, c) => c);
  const sized = widths?.some((width) => width !== undefined);
  /** From one line of the grid to another. The heads of the columns stand in the first row. */
  const area = (from: number, to: number, column: number) => ({
    gridArea: `${from + 2} / ${column + 1} / ${to + 2} / ${column + 2}`,
  });
  const inRow = (row: number, column: number) =>
    area(row * tracks, (row + 1) * tracks, column);

  const step = ({
    id,
    cell,
    from,
    to,
    first,
    last,
  }: (typeof cells)[number]) => (
    <td
      key={id}
      style={area(from, to, cell.column + 1)}
      className={
        CELL +
        WIDE +
        // Steps that share a cell look like one.
        (first ? "rounded-t-md " : "-mt-0.75 ") +
        (last ? "rounded-b-md" : "")
      }
    >
      <DiagramStep
        {...{ r, props, id }}
        told={(need) => (leads(need, id) ? "above" : "apart")}
        inTable
      />
      {last &&
        cell.also?.map((mark) => {
          const { groupId, ingredientId } = layout.rows[mark.row];
          const members = groupId
            ? r.ingredients.filter((line) => line.group === groupId)
            : r.ingredients.filter((line) => line.id === ingredientId);
          const feeding = feedingIngredients(
            r.graph!,
            mark.actionId,
            members.map((line) => line.id!),
          );
          const names = feeding.length ? feeding : [ingredientId];
          return (
            <p key={mark.actionId + mark.row} className="px-3 pb-2 text-sm">
              {names.map((id) => r.lineText(id)).join(" and ")}
              {" also into "}
              {r.labelOf(mark.actionId)}
            </p>
          );
        })}
    </td>
  );
  /** A place with nothing in it. A screen reader counts places, so each row has all of them. */
  const empty = (column: number) => <td key={column} className="sr-only" />;
  /** A place without a step says where its row goes on. */
  const between = (row: number, column: number) => {
    const at = (mark: { row: number; column: number }) =>
      mark.row === row && mark.column === column;
    const into = layout.connectors.filter(at);
    const idle = layout.idle.find(at);
    const place = {
      style: inRow(row, column + 1),
    };
    if (into.length)
      return (
        <td
          key={column}
          data-goes-on
          {...place}
          className={WIDE + "self-center px-2 text-center text-sm"}
        >
          <span aria-hidden="true">↳ </span>Into{" "}
          {into.map((mark) => r.labelOf(mark.actionId)).join(" and ")}
        </td>
      );
    return (
      idle && (
        <td key={column} data-idle {...place}>
          <span className="sr-only">
            Waiting for {r.labelOf(idle.actionId)}
          </span>
        </td>
      )
    );
  };
  /** The heads of the columns are for who arranges them, and for screen readers. */
  const head = (words: string) =>
    tools ? words : <span className="sr-only">{words}</span>;
  const headLook = tools
    ? "sticky top-0 bg-page px-2 py-1 text-left text-sm font-bold "
    : "";

  return (
    <section
      data-ui
      aria-label="Steps as a table"
      className="@container grid w-full gap-5"
    >
      {tools && props.scaled && !scope && (
        <p className="text-sm">
          Amounts for {props.size ?? "scale " + (props.scale ?? "1")}.
        </p>
      )}
      <div
        className={
          "relative overflow-auto " +
          (tools ? "@min-[20.5rem]:max-h-[80vh]" : "")
        }
        tabIndex={0}
        role="region"
        aria-label="Table of the diagram"
      >
        <table
          data-sized={sized || undefined}
          style={
            {
              "--plain": `repeat(${columns.length + 1}, auto)`,
              // A saved width counts only where there is room for it. It leaves the others alone.
              "--columns": [
                "var(--first)",
                ...columns.map((column) =>
                  widths?.[column] !== undefined
                    ? widths[column] + "rem"
                    : sized
                      ? "fit-content(16rem)"
                      : "auto",
                ),
              ].join(" "),
            } as CSSProperties
          }
          className={
            (sized ? "@min-[20.5rem]:w-max " : "min-w-full ") +
            "grid w-min gap-0.75 [--first:12rem] [grid-template-columns:var(--plain)] @min-[20.5rem]:[grid-template-columns:var(--columns)] @min-[44rem]:[--first:18rem]"
          }
        >
          <caption className="sr-only">
            Each ingredient has a row, and so has each step, in the order of the
            recipe. A step stands in the column of its phase and says what it
            needs.
          </caption>
          <thead className="contents">
            <tr className="contents">
              <th
                scope="col"
                style={area(-1, 0, 0)}
                className={headLook + FIRST + "z-2"}
              >
                {head("Ingredients and amounts")}
              </th>
              {columns.map((column) => (
                <th
                  scope="col"
                  key={column}
                  style={area(-1, 0, column + 1)}
                  className={headLook + WIDE + "z-1"}
                >
                  {head(`Phase ${column + 1}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="contents">
            {layout.rows.map((row, index) => (
              <Fragment
                key={
                  row.groupId ??
                  row.ingredientId ??
                  (row.laneId ? "lane-" + row.laneId : "shared-" + index)
                }
              >
                <tr className="contents">
                  <th
                    scope="row"
                    style={inRow(index, 0)}
                    className={
                      FIRST +
                      "z-1 flex flex-col justify-center rounded-md bg-soft px-3 py-2 text-left font-normal"
                    }
                  >
                    <RowHeader {...{ r, props, row }} />
                  </th>
                  {columns.map(
                    (column) => between(index, column) || empty(column),
                  )}
                </tr>
                {cells
                  .filter(({ readIn }) => readIn === index)
                  .map((each) => (
                    <tr key={each.id} className="contents">
                      {[-1, ...columns].map((column) =>
                        column === each.cell.column
                          ? step(each)
                          : empty(column),
                      )}
                    </tr>
                  ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      <NotDrawn {...{ r, props }} />
    </section>
  );
}
