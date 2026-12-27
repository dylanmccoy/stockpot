import { Fragment, useEffect, useRef, useState, type RefObject } from "react";
import {
  type Document,
  type EngineeringAction,
  type EngineeringInput,
  type Recipe,
} from "./api";
import { read as readAmount } from "./connections";
import { ConversionTransfer } from "./ConversionTransfer";
import { actionText, amountText, type Share } from "./conversionText";
import { WHY, type Reason } from "./diagramCheck/review";
import { sameValue } from "./draftMerge";
import {
  EngineeringEditor,
  EngineeringSummary,
  Flag,
  type FieldWarning,
} from "./EngineeringEditor";
import {
  LocalConversionPanel,
  SENDING,
  STOPPING,
  type Applied,
  type Generation,
  type LocalQueue,
} from "./LocalConversionPanel";
import { Points } from "./Points";
import { Facts } from "./BundlePanel";
import { Button } from "./parts/Button";
import { Card } from "./parts/Card";
import { Close, Dialog } from "./parts/Dialog";
import { Input, Select } from "./parts/Field";
import { Problem, Section } from "./parts/Section";
import { Loading } from "./parts/States";
import { Tag } from "./parts/Tag";
import { PromptExchangePanel, RelinkWarnings } from "./PromptExchangePanel";
import { typedAmount } from "./readableAmount";
import { errorText, usePanelRequest, whyRefused } from "./usePanelRequest";
import { useRecoverableDraft } from "./useRecoverableDraft";

/** Words in the pinned source that the cook says give one ingredient's amount. */
export type Passage = { ingredient_id: string; line_id: string; text: string };

/** Something a transfer could not carry over on its own. */
export type Conflict = {
  id: string;
  kind: "action" | "allocation" | "passage";
  label: string;
  reason: string;
  previous: unknown;
  current: unknown;
  resolution: "repaired" | "discarded" | null;
  beside?: boolean;
};
type Resolutions = Record<string, "repaired" | "discarded">;
type Allocation = {
  total: { ingredient_id: string; quantity: string; unit: string } | null;
  shares: Share[];
};

export type Conversion = {
  id: string;
  recipe_id: string;
  state: "review" | "approved" | "rejected" | "cancelled";
  version: number;
  base_revision: string;
  current_revision: string;
  stale: boolean;
  source: Document;
  provenance: {
    method: string;
    revision_number: number;
    import_method?: string;
    origin?: string | null;
    source_image_id?: string;
    attribution?: string | null;
    captured_at?: string;
    transcript_version?: number;
    approved_revision?: string;
    exchange_id?: string;
    prompt_version?: string;
    prompt_sha256?: string;
    response_digest?: string;
  };
  exchange_id?: string | null;
  origin_engineering_conversion_id?: string | null;
  conflicts?: Conflict[];
  unlinked_components?: Array<{ id: string; label: string }>;
  document: Document;
  passages: Passage[];
  warnings: FieldWarning[];
  blockers: string[];
  allocations: Array<{
    action_id: string;
    source: string;
    source_id: string;
    remainder: boolean;
    quantity: string | null;
  }>;
  applied_revision: string | null;
  generation?: Generation | null;
  generated?: Applied | null;
  local?: LocalQueue;
};

/** A draft as its recipe lists it. */
type ConversionSummary = Pick<
  Conversion,
  "id" | "state" | "provenance" | "origin_engineering_conversion_id"
>;

/** Marks a disagreement between the reviewer's draft and a local answer. */
const GENERATED = /^generated:/;
/** A conflict's subject. A generated one also names its value, so a choice cannot settle a different value. */
const subjectOf = (id: string) =>
  GENERATED.test(id) ? id.replace(GENERATED, "").replace(/#.*$/, "") : id;
/** What was chosen for the conflicts this review still has. */
const stillOpen = <T,>(chosen: Record<string, T>, review: Conversion) =>
  Object.fromEntries(
    Object.entries(chosen).filter(([id]) =>
      review.conflicts?.some((conflict) => conflict.id === id),
    ),
  );

const MARKER = /\s*\[([A-Za-z0-9_-]{1,12})\]/g;

/** A reference nothing links to any more is removed, keeping the source's own brackets. */
export function dropUnlinkedReferences(
  document: Document,
  source: Document,
): Document {
  const graph = document.engineering;
  const declared = new Set(
    (graph?.actions ?? []).flatMap((a) =>
      [...a.inputs, ...a.outputs].map((item) => item.reference),
    ),
  );
  return {
    ...document,
    steps: document.steps.map((step) => {
      const original =
        source.steps.find((line) => line.id === step.id)?.text ?? "";
      const kept = new Map<string, number>();
      for (const [, token] of original.matchAll(MARKER))
        kept.set(token, (kept.get(token) ?? 0) + 1);
      const text = step.text.replace(MARKER, (marker, token: string) => {
        const left = kept.get(token) ?? 0;
        kept.set(token, left - 1);
        return left > 0 || declared.has(token) ? marker : "";
      });
      return text === step.text ? step : { ...step, text };
    }),
  };
}

/** The whole source line, with every marked passage highlighted where the checks read it. */
function Highlighted({ text, passages }: { text: string; passages: string[] }) {
  const ranges = passages
    .map((passage) => [text.indexOf(passage), passage.length] as const)
    .filter(([start]) => start >= 0)
    .map(([start, length]) => [start, start + length])
    .sort((a, b) => a[0]! - b[0]!);
  const merged: number[][] = [];
  for (const [start, end] of ranges) {
    const last = merged[merged.length - 1];
    if (last && start! <= last[1]!) last[1] = Math.max(last[1]!, end!);
    else merged.push([start!, end!]);
  }
  let shown = 0;
  return (
    <>
      {merged.map(([start, end]) => {
        const before = text.slice(shown, start);
        shown = end!;
        return (
          <Fragment key={start}>
            {before}
            <mark className="rounded-sm bg-tint-yellow text-ink underline">
              {text.slice(start, end)}
            </mark>
          </Fragment>
        );
      })}
      {text.slice(shown)}
    </>
  );
}

/** A form, not a text selection, so it works by keyboard and by tapping. */
function PassageMarker({
  source,
  onMark,
}: {
  source: Document;
  onMark: (passage: Passage) => void;
}) {
  const [ingredient, setIngredient] = useState("");
  const [line, setLine] = useState("");
  const [text, setText] = useState("");
  const lines = [
    ...source.steps.map((item, i) => ({
      id: item.id,
      text: item.text,
      name: `Step ${i + 1}: ${item.text}`,
    })),
    ...source.ingredients.map((item, i) => ({
      id: item.id,
      text: item.text,
      name: `Ingredient ${i + 1}: ${item.text}`,
    })),
  ];
  const chosen = lines.find((item) => item.id === line);
  const copied = !!chosen && !!text && chosen.text.includes(text);
  return (
    <fieldset className="grid gap-3 rounded-xl border border-line bg-card p-4 md:p-5">
      <legend className="float-left text-xl font-bold">
        Mark the passage that states an amount
      </legend>
      <p className="max-w-text">
        Use this when the draft says an amount is not stated but the source does
        state it.
      </p>
      <p className="max-w-text">
        A marked amount is taken on your word: check the rest of its step, such
        as “for each tin”.
      </p>
      <div className="grid items-start gap-3 md:grid-cols-3">
        <Select
          label="Amount of"
          value={ingredient}
          onChange={(e) => setIngredient(e.target.value)}
        >
          <option value="">Choose an ingredient</option>
          {source.ingredients.map((item, i) => (
            <option key={item.id} value={item.id ?? ""}>
              {i + 1}. {item.text}
            </option>
          ))}
        </Select>
        <Select
          label="Source line"
          value={line}
          onChange={(e) => {
            setLine(e.target.value);
            setText(
              lines.find((item) => item.id === e.target.value)?.text ?? "",
            );
          }}
        >
          <option value="">Choose a line</option>
          {lines.map((item) => (
            <option key={item.id} value={item.id ?? ""}>
              {item.name}
            </option>
          ))}
        </Select>
        <Input
          label="Passage"
          value={text}
          maxLength={4000} // As long as a step, because choosing one fills it in.
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      {!!chosen && !!text && !copied && (
        <p>Copy the words exactly as the source has them.</p>
      )}
      <Button
        className="justify-self-start"
        disabled={!ingredient || !copied}
        onClick={() => {
          onMark({ ingredient_id: ingredient, line_id: line, text });
          setLine("");
          setText("");
        }}
      >
        Mark passage
      </Button>
    </fieldset>
  );
}

/** Whether an unfinished draft holding this graph would still save. */
function savable(
  graph: NonNullable<Document["engineering"]>,
  source: Document,
) {
  const outputs = graph.actions.flatMap((action) => action.outputs);
  const ids = [...graph.actions, ...outputs].map((item) => item.id);
  const readings = source.ingredients
    .flatMap((line) => line.interpretation?.requirements ?? [])
    .flatMap((requirement) => [requirement, ...requirement.choices]);
  const taken = new Set(
    [
      source.ingredients,
      source.steps,
      source.ingredient_groups ?? [],
      source.instruction_groups ?? [],
      readings,
    ]
      .flat()
      .map((item) => item.id),
  );
  if (new Set(ids).size !== ids.length || ids.some((id) => taken.has(id)))
    return false;
  // One inline name stands for one source, and one source has one name.
  const names = graph.actions
    .flatMap((action) => [
      ...action.inputs.map((input) => [
        input.reference,
        input.source + ":" + input.source_id,
      ]),
      ...action.outputs.map((output) => [
        output.reference,
        "output:" + output.id,
      ]),
    ])
    .filter(([name]) => name);
  if (
    names.some(([name, key]) =>
      names.some(
        ([other, otherKey]) => (name === other) !== (key === otherKey),
      ),
    )
  )
    return false;
  const totalled = new Set([
    ...graph.totals.map((total) => "ingredient:" + total.ingredient_id),
    ...outputs
      .filter((output) => output.quantity)
      .map((output) => "output:" + output.id),
  ]);
  if (
    graph.actions.some((action) =>
      action.inputs.some(
        (input) =>
          input.fraction && !totalled.has(input.source + ":" + input.source_id),
      ),
    )
  )
    return false;
  const producer = new Map(
    graph.actions.flatMap((action) =>
      action.outputs.map((output) => [output.id, action.id]),
    ),
  );
  const pending = new Map(
    graph.actions.map((action) => [
      action.id,
      [
        ...action.prerequisites,
        ...action.inputs
          .filter((input) => input.source === "output")
          .map((input) => producer.get(input.source_id) ?? ""),
      ],
    ]),
  );
  for (let size = -1; size !== pending.size;) {
    size = pending.size;
    for (const [id, priors] of pending)
      if (!priors.some((prior) => pending.has(prior))) pending.delete(id);
  }
  return !pending.size;
}

/** Whether an action waits for another one, by its order or by a result. */
const needs = (action: EngineeringAction, other: EngineeringAction) =>
  action.prerequisites.includes(other.id) ||
  action.inputs.some(
    (input) =>
      input.source === "output" &&
      other.outputs.some((output) => output.id === input.source_id),
  );

/**
 * The actions with one that the draft lacks: before the first one of its step that needs it, or last.
 * What it needs itself moves before it if that came back too late, as nothing told its place then.
 */
function withAction(action: EngineeringAction, others: EngineeringAction[]) {
  const at = others.findIndex(
    (other) => other.step_id === action.step_id && needs(other, action),
  );
  if (at < 0) return [...others, action];
  const before = new Set([action]);
  // A set also visits what is added to it on the way.
  for (const one of before)
    for (const other of others)
      if (other.step_id === action.step_id && needs(one, other))
        before.add(other);
  const late = others.filter((other, n) => n >= at && before.has(other));
  return [
    ...others.slice(0, at),
    ...late,
    action,
    ...others.slice(at).filter((other) => !late.includes(other)),
  ];
}

/**
 * The corrected value put back into the new draft. Null when any of it has no place
 * there or the draft would no longer save, so nothing moves to another step or drops
 * a use without the cook seeing it.
 */
export function putBack(
  conflict: Conflict,
  document: Document,
  passages: Passage[],
  source: Document,
) {
  const key = subjectOf(conflict.id);
  const graph = document.engineering ?? {
    complete: false,
    totals: [],
    actions: [],
  };
  if (conflict.kind === "passage") {
    const passage = conflict.previous as Passage;
    const line = [...source.steps, ...source.ingredients].find(
      (item) => item.id === passage.line_id,
    );
    if (
      !line?.text.includes(passage.text) ||
      !source.ingredients.some((item) => item.id === passage.ingredient_id)
    )
      return null;
    const present = passages.some(
      (item) =>
        item.ingredient_id === passage.ingredient_id &&
        item.line_id === passage.line_id &&
        item.text === passage.text,
    );
    return { document, passages: present ? passages : [...passages, passage] };
  }
  const restored = (next: NonNullable<Document["engineering"]>) =>
    savable(next, source)
      ? { document: { ...document, engineering: next }, passages }
      : null;
  if (conflict.kind === "action") {
    const previous = conflict.previous as EngineeringAction | null;
    const id = key.slice("action:".length);
    const others = graph.actions.filter((action) => action.id !== id);
    if (!previous) return restored({ ...graph, actions: others });
    const known = new Set(source.ingredients.map((line) => line.id));
    if (
      !source.steps.some((line) => line.id === previous.step_id) ||
      previous.inputs.some(
        (input) => input.source === "ingredient" && !known.has(input.source_id),
      )
    )
      return null;
    const at = graph.actions.findIndex((item) => item.id === id);
    return restored({
      ...graph,
      actions:
        at < 0
          ? withAction(previous, others)
          : graph.actions.map((item) => (item.id === id ? previous : item)),
    });
  }
  const ingredient = key.slice("allocation:".length);
  const { total, shares } = conflict.previous as Allocation;
  if (!source.ingredients.some((line) => line.id === ingredient)) return null;
  const uses = (input: EngineeringInput) =>
    input.source === "ingredient" && input.source_id === ingredient;
  // A link the draft lost cannot be rebuilt here, since its scaling and name are not in the conflict.
  if (
    shares.some(
      (share) =>
        (graph.actions
          .find((action) => action.id === share.action_id)
          ?.inputs.filter(uses).length ?? 0) <
        shares.filter((item) => item.action_id === share.action_id).length,
    )
  )
    return null;
  const totals = [
    ...graph.totals.filter((item) => item.ingredient_id !== ingredient),
    ...(total ? [total] : []),
  ];
  const actions = graph.actions.map((action) => {
    // One action can use an ingredient twice, so its shares are handed back in order.
    const held = shares.filter((item) => item.action_id === action.id);
    let next = 0;
    return {
      ...action,
      inputs: action.inputs.map((input) => {
        const share = uses(input) ? held[next++] : undefined;
        // A share with no amount was only a link, so it leaves what the draft holds.
        if (!share || !(share.quantity || share.fraction || share.remainder))
          return input;
        return {
          ...input,
          quantity: share.quantity,
          fraction: share.fraction,
          remainder: !!share.remainder,
        };
      }),
    };
  });
  return restored({ ...graph, totals, actions });
}

function conflictText(
  conflict: Conflict,
  source: Document,
  document: Document,
) {
  if (conflict.kind === "action") {
    const words = (value: unknown) =>
      typeof value === "string"
        ? value
        : value
          ? actionText(value as EngineeringAction, document, source)
          : "removed";
    return {
      previous: words(conflict.previous),
      current: words(conflict.current),
    };
  }
  if (conflict.kind === "allocation") {
    const { total, shares } = conflict.previous as Allocation;
    const amounts = (held: Allocation["total"], uses: Share[]) =>
      [
        held && `Total ${typedAmount(held.quantity, held.unit)} ${held.unit}`,
        ...uses.map(
          (share) => share.label + " " + amountText(share, held?.unit),
        ),
      ]
        .filter(Boolean)
        .join(", ") || "no amounts";
    if (GENERATED.test(conflict.id)) {
      const id = subjectOf(conflict.id).slice("allocation:".length);
      const graph = document.engineering;
      return {
        previous: amounts(total, shares),
        current: amounts(
          graph?.totals.find((item) => item.ingredient_id === id) ?? null,
          (graph?.actions ?? []).flatMap((action) =>
            action.inputs
              .filter(
                (input) =>
                  input.source === "ingredient" && input.source_id === id,
              )
              .map(
                (input) =>
                  ({
                    ...input,
                    action_id: action.id,
                    label: action.label,
                  }) as Share,
              ),
          ),
        ),
      };
    }
    return {
      previous: amounts(total, shares),
      current:
        typeof conflict.current === "string" ? conflict.current : "removed",
    };
  }
  return {
    previous: "“" + (conflict.previous as Passage).text + "”",
    current:
      typeof conflict.current === "string" ? conflict.current : "removed",
  };
}

/** What the draft holds for a generated disagreement's subject, so taking the generated value can be undone. */
type Held =
  | { action: EngineeringAction | null }
  | {
      total: NonNullable<Document["engineering"]>["totals"][number] | null;
      inputs: Record<string, EngineeringInput[]>;
    };

function heldBy(conflict: Conflict, document: Document): Held {
  const graph = document.engineering ?? {
    complete: false,
    totals: [],
    actions: [],
  };
  const subject = subjectOf(conflict.id);
  if (conflict.kind === "action")
    return {
      action:
        graph.actions.find(
          (action) => action.id === subject.slice("action:".length),
        ) ?? null,
    };
  const ingredient = subject.slice("allocation:".length);
  return {
    total:
      graph.totals.find((total) => total.ingredient_id === ingredient) ?? null,
    inputs: Object.fromEntries(
      graph.actions.map((action) => [
        action.id,
        action.inputs.filter(
          (input) =>
            input.source === "ingredient" && input.source_id === ingredient,
        ),
      ]),
    ),
  };
}

const AMOUNT_FIELDS =
  /^(quantity|fraction|custom_factor|active_minutes|passive_minutes)$/;

/** What a graph value says, without the defaults a save fills in or how an amount is written. */
function meaning(value: unknown): unknown {
  const reduced = (raw: string) => {
    const amount = readAmount(raw);
    if (!amount) return raw;
    let [a, b] = amount;
    while (b) [a, b] = [b, a % b];
    return amount[0] / a + "/" + amount[1] / a;
  };
  return value
    ? JSON.parse(
        JSON.stringify(value, (key, part: unknown) => {
          if (part === null || part === false) return undefined;
          if (key === "scale_mode" && part === "proportional") return undefined;
          if (key === "prerequisites") return [...(part as string[])].sort();
          return typeof part === "string" && AMOUNT_FIELDS.test(key)
            ? reduced(part)
            : part;
        }),
      )
    : null;
}

/** Whether taking a generated value would change nothing, because the draft already holds it. */
function holdsGenerated(conflict: Conflict, document: Document) {
  const same = (a: unknown, b: unknown) => sameValue(meaning(a), meaning(b));
  const held = heldBy(conflict, document);
  if ("action" in held) return same(held.action, conflict.previous);
  const { total, shares } = conflict.previous as Allocation;
  const seen = new Map<string, number>();
  return (
    same(held.total, total) &&
    shares.every(({ action_id, quantity, fraction, remainder }) => {
      const at = seen.get(action_id) ?? 0;
      seen.set(action_id, at + 1);
      const input = held.inputs[action_id]?.[at];
      // A share with no amount was only a link, as in `putBack`.
      return (
        !!input &&
        (!(quantity || fraction || remainder) ||
          same(
            { quantity, fraction, remainder },
            {
              quantity: input.quantity,
              fraction: input.fraction,
              remainder: input.remainder,
            },
          ))
      );
    })
  );
}

function giveBack(
  conflict: Conflict,
  held: Held,
  document: Document,
): Document {
  const graph = document.engineering ?? {
    complete: false,
    totals: [],
    actions: [],
  };
  const subject = subjectOf(conflict.id);
  if ("action" in held) {
    const id = subject.slice("action:".length);
    const { action } = held;
    const actions = !action
      ? graph.actions.filter((item) => item.id !== id)
      : graph.actions.some((item) => item.id === id)
        ? graph.actions.map((item) => (item.id === id ? action : item))
        : [...graph.actions, action];
    return { ...document, engineering: { ...graph, actions } };
  }
  const ingredient = subject.slice("allocation:".length);
  const totals = [
    ...graph.totals.filter((total) => total.ingredient_id !== ingredient),
    ...(held.total ? [held.total] : []),
  ];
  const actions = graph.actions.map((action) => {
    const own = [...(held.inputs[action.id] ?? [])];
    return {
      ...action,
      inputs: action.inputs.map((input) =>
        input.source === "ingredient" && input.source_id === ingredient
          ? (own.shift() ?? input)
          : input,
      ),
    };
  });
  return { ...document, engineering: { ...graph, totals, actions } };
}

/** What a cook changes in a draft. */
type Work = {
  document: Document;
  passages: Passage[];
  resolutions: Resolutions;
  taken: Record<string, Held>;
  /** The saved version these edits started from. Keeping them over a newer one leaves it. */
  from: number;
};
const untouched = (saved: Conversion): Work => ({
  document: saved.document,
  passages: saved.passages,
  resolutions: {},
  taken: {},
  from: saved.version,
});
/** Edits that say what `saved` says are none, whichever version they started from. */
function onto(work: Work, saved: Conversion): Work {
  const clean = untouched(saved);
  return sameValue({ ...work, from: clean.from }, clean) ? clean : work;
}
/** What the server reports about a draft while its saved version stays the same. */
type Report = Partial<
  Pick<
    Conversion,
    "generation" | "local" | "stale" | "current_revision" | "state"
  >
>;

const ORIGIN = "Opening the original draft…";
const STARTING = "Starting the draft…";
const SAVING = "Saving the draft…";
const ENDING = {
  approve: "Saving the recipe…",
  reject: "Rejecting the draft…",
  cancel: "Cancelling the draft…",
};

export function ConversionReview({
  recipe,
  prompt = false,
  titleRef,
  onClose,
  onApproved,
}: {
  recipe: Recipe;
  /** The cook asked for the prompt exchange, so the focus goes there, or to the title if a draft hides it. */
  prompt?: boolean;
  titleRef?: RefObject<HTMLHeadingElement | null>;
  onClose: () => void;
  onApproved: (recipe: Recipe) => void;
}) {
  const [reviews, setReviews] = useState<ConversionSummary[]>([]);
  const [comparing, setComparing] = useState(false);
  const [ended, setEnded] = useState("");
  const [reported, setReported] = useState<Report>({});
  const [loaded, setLoaded] = useState(false);
  const [unread, setUnread] = useState(false);
  /** What it is doing, in the words of the button that started it. */
  const [doing, setDoing] = useState("");
  /** An unconfirmed save is being settled, so there is no draft to show yet. */
  const [opening, setOpening] = useState(false);
  const [status, setStatus] = useState("");
  const [why, setWhy] = useState<Reason | "">("");
  /** What would throw the unsaved edits away, while the dialog asks about it. */
  const [asking, setAsking] = useState<"reject" | "cancel" | null>(null);
  const {
    read,
    write,
    run: runOnce,
    busy,
    error,
    setError,
  } = usePanelRequest();
  const draft = useRecoverableDraft<Conversion, Work>({
    scope: (saved) => "conversion:" + saved.id,
    revision: (saved) => String(saved.version),
    value: untouched,
    prepare: (work) => work,
    // Action IDs come from this screen, so a save names nothing new.
    adopt: (work, sent, saved) => {
      const since = <T,>(chosen: Record<string, T>) =>
        Object.fromEntries(
          Object.entries(chosen).filter(
            ([id]) => work.resolutions[id] !== sent.resolutions[id],
          ),
        );
      return {
        document: sameValue(work.document, sent.document)
          ? saved.document
          : work.document,
        passages: sameValue(work.passages, sent.passages)
          ? saved.passages
          : work.passages,
        resolutions: since(work.resolutions),
        taken: since(work.taken),
        from: saved.from,
      };
    },
    merge: (work, latest) =>
      onto(
        {
          ...work,
          resolutions: stillOpen(work.resolutions, latest),
          taken: stillOpen(work.taken, latest),
        },
        latest,
      ),
    send: ({ id, revision, value }, saved) => {
      const version = Number(revision);
      const { document, passages, resolutions, from } = value;
      return write<Conversion>(
        "/engineering-conversions/" + saved.id,
        "PATCH",
        {
          operation_id: id,
          version,
          document,
          passages,
          ...(Object.keys(resolutions).length ? { resolutions } : {}),
          ...(from === version ? {} : { drafted_from: from }),
        },
      );
    },
  });
  const { record, value: work, latest: elsewhere } = draft;
  // A decision names the version on screen, which a reload can leave behind the record's.
  const review = record && {
    ...record,
    ...reported,
    version: Number(draft.revision),
  };
  const document = work?.document;
  const {
    passages,
    resolutions,
    taken,
  }: Pick<Work, "passages" | "resolutions" | "taken"> = work ?? {
    passages: [],
    resolutions: {},
    taken: {},
  };
  const closed = !!review && review.state !== "review";
  // After a lost reply the server may hold either version.
  const dirty = !!review && !closed && (draft.changed || draft.unconfirmed);
  const amend = (patch: Partial<Work>) =>
    draft.change(onto({ ...work!, ...patch }, record!));

  const run = (action: () => Promise<void>, words = "") =>
    runOnce(async () => {
      setStatus("");
      setDoing(words);
      try {
        await action();
      } catch (e) {
        await explain(e);
      } finally {
        setDoing("");
      }
    });

  /** Shows a refusal, and what the server has now when the draft or the recipe moved on. */
  async function explain(e: unknown) {
    const code = whyRefused(e)?.code;
    const moved = code === "recipe_changed";
    setError(
      moved
        ? "The recipe changed since this draft was pinned. Your edits are preserved here. Compare them with the latest revision to carry them into a new draft."
        : errorText(e),
    );
    if (!review || !(moved || code === "engineering_conversion_changed"))
      return;
    const latest = await read<Conversion>(
      "/engineering-conversions/" + review.id,
    ).catch(() => null);
    if (!latest) return;
    if (moved)
      setReported((now) => ({
        ...now,
        stale: true,
        current_revision: latest.current_revision,
      }));
    // A closed review offers no choice to keep edits, so `receive` leaves them on screen.
    else if (dirty && latest.state !== review.state) receive(latest);
    else draft.review(latest);
  }

  /** Shows `next` with this tab's edits to it. Waits while an unconfirmed save is settled. */
  async function open(next: Conversion) {
    setReported({});
    setComparing(false);
    setReviews((items) =>
      items.some((item) => item.id === next.id)
        ? items.map((item) => (item.id === next.id ? next : item))
        : [next, ...items],
    );
    if (next.state !== "review") {
      draft.close();
      draft.start(next);
      return;
    }
    const settling = draft.open(next);
    if (!settling) return;
    setOpening(true);
    try {
      // The cook's own earlier save leaves nothing to choose.
      if (await settling) draft.keep();
    } finally {
      setOpening(false);
    }
  }

  /** A newer copy of the open review. Unsaved edits are never replaced without a choice. */
  function receive(next: Conversion) {
    if (next.id !== review?.id || next.version < review.version) return;
    const { generation, local, stale, current_revision, state } = next;
    if (state !== review.state && dirty) {
      // A closed review shows its saved draft, which would hide what was typed here.
      setReported((now) => ({ ...now, generation, local }));
      setError(
        `This draft was ${state} elsewhere. Your unsaved edits are still shown. Copy what you need, ` +
          "then open the recipe again.",
      );
      return;
    }
    if (next.version === review.version) {
      setReported({ generation, local, stale, current_revision, state });
      return;
    }
    if (dirty || elsewhere) {
      setReported((now) => ({ ...now, generation, local }));
      // An unconfirmed save may be what made it newer. Saving again settles that first.
      if (!draft.unconfirmed) draft.review(next);
      return;
    }
    show(next);
    if (generation?.outcome === "applied")
      setStatus("The local answer updated this draft.");
  }

  const load = () =>
    run(async () => {
      setUnread(true);
      const saved = await read<{
        engineering_conversions: ConversionSummary[];
      }>("/recipes/" + recipe.id + "/engineering-conversions");
      if (!saved) return;
      const items = saved.engineering_conversions;
      const listed = items.find((item) => item.state === "review");
      const unfinished = listed
        ? await read<Conversion>("/engineering-conversions/" + listed.id)
        : null;
      if (listed && !unfinished) return;
      setReviews(items);
      setEnded(unfinished ? "" : (items[0]?.state ?? ""));
      setUnread(false);
      try {
        if (unfinished) await open(unfinished);
      } finally {
        setLoaded(true);
      }
    });
  useEffect(() => {
    void load();
    // Load once per recipe. The helpers only close over refs and state setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipe.id]);

  const promptTitle = useRef<HTMLHeadingElement>(null);
  const led = useRef(!prompt);
  useEffect(() => {
    if (led.current || !loaded || opening) return;
    led.current = true;
    (promptTitle.current ?? titleRef?.current)?.focus();
  });

  /** Opens what another panel brought, outside `run`. */
  const show = (next: Conversion) =>
    void open(next).catch((e) => setError(errorText(e)));

  async function start() {
    const next = await write<Conversion>(
      "/recipes/" + recipe.id + "/engineering-conversions",
      "POST",
      {
        base_revision: recipe.revision_id,
        document: {
          ...recipe.document,
          engineering: recipe.document.engineering ?? {
            complete: false,
            totals: [],
            actions: [],
          },
        },
      },
    );
    if (next) await open(next);
  }

  async function save() {
    let outcome = await draft.save();
    if (outcome?.edited) {
      // Only an earlier save of these same edits came first, so the rest can follow it.
      draft.keep();
      outcome = await draft.save();
    }
    if (!outcome) return;
    await open(outcome.saved);
    setStatus("Draft saved.");
  }

  async function decide(decision: "approve" | "reject" | "cancel") {
    const next = await write<Conversion>(
      "/engineering-conversions/" + review!.id + "/" + decision,
      "POST",
      {
        version: review!.version,
        ...(decision === "reject" && why && { reason: why }),
      },
    );
    if (!next) return;
    draft.discard();
    setWhy("");
    setReviews((items) =>
      items.map((item) => (item.id === next.id ? next : item)),
    );
    setEnded(next.state);
    if (decision !== "approve") {
      setStatus(
        decision === "reject"
          ? "Draft rejected. The recipe is unchanged."
          : "Draft cancelled. The recipe is unchanged.",
      );
      return;
    }
    setStatus("Approved and saved.");
    setLoaded(false);
    try {
      const saved = await read<Recipe>("/recipes/" + recipe.id);
      if (saved) onApproved(saved);
    } catch {
      setError(
        "The recipe was saved but could not be reloaded. Close the engineering conversion to reload it.",
      );
    }
  }

  /** Ends the draft, but asks first if that throws edits away. */
  const end = (decision: "reject" | "cancel") =>
    dirty
      ? setAsking(decision)
      : void run(() => decide(decision), ENDING[decision]);

  const source = review?.source;
  const flagged = (field: string) =>
    review?.warnings.filter((w) => w.field === field) ?? [];
  const marks = (lineId: string) =>
    passages
      .filter((mark) => mark.line_id === lineId)
      .map((mark) => {
        const number =
          (source?.ingredients.findIndex(
            (item) => item.id === mark.ingredient_id,
          ) ?? -1) + 1;
        return (
          <p key={mark.ingredient_id + mark.text}>
            Marked for ingredient {number},{" "}
            {source?.ingredients[number - 1]?.text}: “{mark.text}”{" "}
            <Button
              look="link"
              aria-label={`Remove marked passage “${mark.text}”`}
              onClick={() =>
                amend({ passages: passages.filter((item) => item !== mark) })
              }
            >
              Remove
            </Button>
          </p>
        );
      });
  const highlighted = (
    line: Document["steps"][number] | Document["ingredients"][number],
  ) => (
    <Highlighted
      text={line.text}
      passages={passages
        .filter((mark) => mark.line_id === line.id)
        .map((mark) => mark.text)}
    />
  );
  const total = (id: string) =>
    document?.engineering?.totals.find((t) => t.ingredient_id === id)?.unit ??
    "";
  const originOf = (item: ConversionSummary) =>
    reviews.find((other) => other.id === item.origin_engineering_conversion_id);
  const reviewName = (item: ConversionSummary) =>
    `Revision ${item.provenance.revision_number} · ${item.state === "review" ? "draft" : item.state}` +
    (item.provenance.exchange_id ? " · from a pasted response" : "") +
    (item.origin_engineering_conversion_id
      ? ` · carried from revision ${originOf(item)?.provenance.revision_number ?? "?"}`
      : "");
  const opened = (item: ConversionSummary) => `Opening ${reviewName(item)}…`;
  const conflicts = review?.conflicts ?? [];
  const generatedElsewhere =
    !!elsewhere?.generated &&
    elsewhere.generated.input_version >= (review?.version ?? 0);
  const whyNotApproved = !review
    ? ""
    : elsewhere
      ? "Choose which saved draft to keep first."
      : review.stale
        ? "The recipe changed after this draft was pinned."
        : dirty
          ? "Save the draft first."
          : review.blockers.length
            ? "Fix what is listed before approval."
            : "";
  const lines = (field: "ingredients" | "steps") =>
    source?.[field].map((line) => (
      <li key={line.id} className="wrap-anywhere">
        {highlighted(line)}
        {flagged(field + "." + line.id).map((w) => (
          <Flag key={w.message}>Check: {w.message}</Flag>
        ))}
        {marks(line.id!)}
      </li>
    ));
  return (
    <section aria-label="Engineering conversion" className="grid gap-4">
      <div className="grid justify-items-start gap-3">
        <h2 className="text-xl font-bold">Convert {recipe.document.title}</h2>
        <Button onClick={onClose}>Close engineering conversion</Button>
        {error && <Problem>{error}</Problem>}
        {status && <p role="status">{status}</p>}
        {unread && !busy && (
          <Button onClick={() => void load()}>Load the drafts again</Button>
        )}
      </div>
      {unread && busy && <Loading words="Loading the drafts…" />}
      {(reviews.length > 1 || (!review && reviews.length > 0)) && (
        <nav
          aria-label="Conversion drafts of this recipe"
          className="grid gap-2"
        >
          <h3 className="text-lg font-bold">
            Conversion drafts of this recipe
          </h3>
          <ul className="grid gap-2">
            {reviews.map((item) => (
              <li key={item.id}>
                <Button
                  disabled={busy}
                  busy={doing === opened(item) && opened(item)}
                  aria-current={item.id === review?.id ? "true" : undefined}
                  onClick={() =>
                    void run(async () => {
                      const next = await read<Conversion>(
                        "/engineering-conversions/" + item.id,
                      );
                      if (next) await open(next);
                    }, opened(item))
                  }
                >
                  {reviewName(item)}
                </Button>
                {item.id === review?.id && " (open)"}
              </li>
            ))}
          </ul>
        </nav>
      )}
      {loaded && !review && !opening && (
        <>
          <Section title="A draft of your own">
            {ended && <p>The last draft was {ended}.</p>}
            <p className="max-w-text">
              Draft engineering actions against revision {recipe.number}. The
              recipe changes only when you approve.
            </p>
            <Button
              look="main"
              disabled={busy}
              busy={doing === STARTING && STARTING}
              onClick={() => void run(start, STARTING)}
            >
              Start conversion draft
            </Button>
          </Section>
          <PromptExchangePanel
            key={recipe.id}
            recipe={recipe}
            titleRef={promptTitle}
            onOpened={(next) => {
              setError("");
              show(next);
            }}
          />
        </>
      )}
      {review && source && document && (
        <>
          {/* A save locks the draft, so that nothing typed meanwhile is lost. */}
          <fieldset disabled={busy} className="grid gap-4">
            {elsewhere && (
              <Card
                role="group"
                aria-label="Draft changed elsewhere"
                tone="notice"
                className="grid gap-3 p-4"
              >
                <p>
                  {generatedElsewhere
                    ? "The local answer updated the saved draft."
                    : "This draft was saved again after you started these edits."}{" "}
                  Your edits are still here.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    onClick={() => {
                      draft.keep();
                      setReported({});
                      setError("");
                    }}
                  >
                    Keep my edits
                  </Button>
                  <Button
                    onClick={() => {
                      draft.start(elsewhere);
                      setReported({});
                      setError("");
                    }}
                  >
                    Use the saved draft
                  </Button>
                </div>
              </Card>
            )}
            <div className="grid justify-items-start gap-3">
              <Tag strong>
                {closed
                  ? "Draft " + review.state + " · read only"
                  : "Draft · saved version " + review.version}
              </Tag>
              {!closed && (
                <p>
                  The prompt exchange for outside tools comes back once this
                  draft is approved, rejected or cancelled.
                </p>
              )}
              {closed && (
                <Button onClick={draft.close}>Back to new draft</Button>
              )}
              {review.provenance.exchange_id && (
                <Facts
                  label="Response provenance"
                  rows={[
                    ["Prompt version", review.provenance.prompt_version ?? ""],
                    ["Prompt digest", review.provenance.prompt_sha256 ?? ""],
                    [
                      "Response digest",
                      review.provenance.response_digest ?? "",
                    ],
                  ]}
                />
              )}
              {review.origin_engineering_conversion_id && (
                <>
                  <p>
                    Corrections carried from the draft of revision{" "}
                    {originOf(review)?.provenance.revision_number ?? "unknown"}.
                  </p>
                  <Button
                    busy={doing === ORIGIN && ORIGIN}
                    onClick={() =>
                      void run(async () => {
                        const next = await read<Conversion>(
                          "/engineering-conversions/" +
                            review.origin_engineering_conversion_id,
                        );
                        if (next) await open(next);
                      }, ORIGIN)
                    }
                  >
                    Open the original draft
                  </Button>
                </>
              )}
              {!closed && review.stale && (
                <Card role="status" tone="notice" className="w-full p-4">
                  Warning: the recipe changed after this draft was pinned, so it
                  cannot be approved. Your edits stay here.
                </Card>
              )}
              {!closed && review.stale && !comparing && (
                <>
                  <Button
                    disabled={dirty || !!elsewhere}
                    onClick={() => setComparing(true)}
                  >
                    Compare with latest revision
                  </Button>
                  {(dirty || !!elsewhere) && (
                    <p>Save your edits before comparing.</p>
                  )}
                </>
              )}
            </div>
            {comparing && (
              <ConversionTransfer
                key={review.id}
                review={review}
                onCancel={() => setComparing(false)}
                onTransferred={(next) => {
                  show(next);
                  setError("");
                  setStatus(
                    "Opened a new draft on the latest revision. The earlier draft is unchanged.",
                  );
                }}
              />
            )}
            <LocalConversionPanel
              key={"local:" + review.id}
              review={review}
              dirty={dirty}
              choosing={!!elsewhere}
              doing={doing}
              onPolled={(next) => {
                if (!busy) receive(next);
              }}
              onRequest={() =>
                void run(async () => {
                  try {
                    const next = await write<Conversion>(
                      "/engineering-conversions/" + review.id + "/generate",
                      "POST",
                      { version: review.version },
                    );
                    if (next) receive(next);
                  } catch (e) {
                    // Another tab or device may have asked first, or closed or archived this. Show how it is now.
                    const code = whyRefused(e)?.code;
                    if (
                      code === "blocked" ||
                      code === "already_closed" ||
                      code === "recipe_archived"
                    ) {
                      const latest = await read<Conversion>(
                        "/engineering-conversions/" + review.id,
                      ).catch(() => null);
                      if (latest) receive(latest);
                    }
                    throw e;
                  }
                }, SENDING)
              }
              onCancel={(jobId) =>
                void run(async () => {
                  const next = await write<Conversion>(
                    "/engineering-conversions/" +
                      review.id +
                      "/generate/cancel",
                    "POST",
                    { job_id: jobId },
                  );
                  if (next) receive(next);
                }, STOPPING)
              }
            />
            <Section
              title={"Source · revision " + review.provenance.revision_number}
              label="Source"
            >
              {review.provenance.import_method && (
                <p className="wrap-anywhere">
                  Imported by {review.provenance.import_method}
                  {review.provenance.origin &&
                    " from " + review.provenance.origin}
                </p>
              )}
              {review.provenance.source_image_id && (
                <Facts
                  label="Image provenance"
                  rows={[
                    [
                      "Attribution",
                      review.provenance.attribution ?? "None recorded",
                    ],
                    [
                      "Captured",
                      new Date(review.provenance.captured_at!).toLocaleString(),
                    ],
                    ["Image", review.provenance.source_image_id],
                    [
                      "Transcript version",
                      String(review.provenance.transcript_version ?? ""),
                    ],
                    [
                      "Approved revision",
                      String(review.provenance.approved_revision ?? ""),
                    ],
                  ]}
                />
              )}
              <div className="grid w-full gap-4 md:grid-cols-2">
                <div className="grid content-start gap-2">
                  <h3 className="text-lg font-bold">Ingredients</h3>
                  <Points>{lines("ingredients")}</Points>
                </div>
                <div className="grid content-start gap-2">
                  <h3 className="text-lg font-bold">Steps</h3>
                  <ol className="grid list-decimal gap-1 pl-6">
                    {lines("steps")}
                  </ol>
                </div>
              </div>
            </Section>
            {!!conflicts.length && (
              <Section title="Conflicts">
                <ul className="grid w-full gap-4">
                  {conflicts.map((conflict) => {
                    const words = conflictText(conflict, source, document);
                    const repaired = putBack(
                      conflict,
                      document,
                      passages,
                      source,
                    );
                    const marked =
                      resolutions[conflict.id] ?? conflict.resolution;
                    const as = (value: "repaired" | "discarded") => ({
                      resolutions: { ...resolutions, [conflict.id]: value },
                    });
                    const generated = GENERATED.test(conflict.id);
                    // Each choice holds what stood just before it, so choices that share a value come back newest first.
                    const later =
                      taken[conflict.id] &&
                      conflicts.find(
                        (other) =>
                          other.id ===
                          Object.keys(taken)[
                            Object.keys(taken).indexOf(conflict.id) + 1
                          ],
                      );
                    // Saved as used, so nothing here remembers what the generated value replaced.
                    const used =
                      generated && marked === "repaired" && !taken[conflict.id];
                    const settled = used && holdsGenerated(conflict, document);
                    // Another device's choice, or a later edit, can leave the draft without it.
                    const resolution = used && !settled ? null : marked;
                    const whyNotMine = later
                      ? "Press “Keep mine” for " +
                        later.label +
                        " first, since it was chosen later."
                      : settled
                        ? "The generated value is saved. Change the draft by hand to take it out."
                        : "";
                    return (
                      <li
                        key={conflict.id}
                        className="grid gap-2 border-t border-line pt-3 wrap-anywhere"
                      >
                        <p>
                          <strong className="font-bold">
                            {resolution ? "Resolved" : "Conflict"} ·{" "}
                            {conflict.label}
                          </strong>
                          : {conflict.reason}
                        </p>
                        <p>
                          {generated
                            ? "Your version: " + words.current
                            : "Your correction: " + words.previous}
                        </p>
                        <p>
                          {!generated
                            ? "Latest version: " + words.current
                            : (conflict.beside
                                ? "Also generated: "
                                : "Generated version: ") + words.previous}
                        </p>
                        {resolution && <p>Marked {resolution}.</p>}
                        {used && !settled && (
                          <p>
                            “{conflict.beside ? "Add as well" : "Use generated"}
                            ” was saved, but this draft holds something else.
                          </p>
                        )}
                        {!closed && generated && (
                          <>
                            <div className="flex flex-wrap gap-2">
                              <Button
                                disabled={!!whyNotMine}
                                aria-label={"Keep mine for " + conflict.label}
                                onClick={() => {
                                  const held = taken[conflict.id];
                                  amend({
                                    ...(held && {
                                      document: giveBack(
                                        conflict,
                                        held,
                                        document,
                                      ),
                                      taken: Object.fromEntries(
                                        Object.entries(taken).filter(
                                          ([id]) => id !== conflict.id,
                                        ),
                                      ),
                                    }),
                                    ...as("discarded"),
                                  });
                                }}
                              >
                                Keep mine
                              </Button>
                              <Button
                                disabled={!repaired || settled}
                                aria-label={
                                  conflict.beside
                                    ? "Add " + conflict.label + " as well"
                                    : "Use generated for " + conflict.label
                                }
                                onClick={() =>
                                  amend({
                                    ...repaired!,
                                    ...as("repaired"),
                                    // Newest last. A value taken twice keeps what it first replaced.
                                    taken: taken[conflict.id]
                                      ? taken
                                      : {
                                          ...taken,
                                          [conflict.id]: heldBy(
                                            conflict,
                                            document,
                                          ),
                                        },
                                  })
                                }
                              >
                                {conflict.beside
                                  ? "Add as well"
                                  : "Use generated"}
                              </Button>
                            </div>
                            {whyNotMine && <p>{whyNotMine}</p>}
                            {!repaired && (
                              <p>
                                The generated value cannot be put into this
                                draft as it stands. Keep yours, or change the
                                draft by hand first.
                              </p>
                            )}
                          </>
                        )}
                        {!closed && !generated && (
                          <>
                            <div className="flex flex-wrap gap-2">
                              <Button
                                disabled={!repaired}
                                aria-label={"Put back " + conflict.label}
                                onClick={() =>
                                  amend({ ...repaired!, ...as("repaired") })
                                }
                              >
                                Put it back
                              </Button>
                              <Button
                                aria-label={"Mark repaired " + conflict.label}
                                onClick={() => amend(as("repaired"))}
                              >
                                Mark repaired
                              </Button>
                              <Button
                                aria-label={"Discard " + conflict.label}
                                onClick={() => amend(as("discarded"))}
                              >
                                Discard
                              </Button>
                            </div>
                            {!repaired && (
                              <p>
                                It cannot be put back exactly in this draft. Put
                                back what it relies on first, or repair it by
                                hand and mark it, or discard it.
                              </p>
                            )}
                          </>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </Section>
            )}
            <RelinkWarnings uses={review.unlinked_components} />
            {closed ? (
              <Section title="Final actions">
                <EngineeringSummary document={review.document} />
              </Section>
            ) : (
              <>
                <PassageMarker
                  key={review.id}
                  source={source}
                  onMark={(mark) =>
                    amend({
                      passages: [
                        ...passages.filter(
                          (item) =>
                            JSON.stringify(item) !== JSON.stringify(mark),
                        ),
                        mark,
                      ],
                    })
                  }
                />
                <section
                  aria-label="Draft actions"
                  className="grid gap-4 border-t border-line pt-4"
                >
                  <h2 className="text-xl font-bold">Draft actions</h2>
                  <EngineeringEditor
                    document={document}
                    flags={dirty ? [] : review.warnings}
                    wayBack="Until you save the draft, the saved draft still has it."
                    onChange={(next) =>
                      amend({ document: dropUnlinkedReferences(next, source) })
                    }
                  />
                  <EngineeringSummary document={document} />
                </section>
              </>
            )}
          </fieldset>
          {dirty && <p>Save the draft to refresh the checks below.</p>}
          {!!review.allocations.length && (
            <Section title="Resolved amounts">
              <Points>
                {review.allocations
                  .filter(
                    (a) => a.quantity !== null && a.source === "ingredient",
                  )
                  .map((a, i) => (
                    <li key={i}>
                      {
                        review.document.engineering?.actions.find(
                          (v) => v.id === a.action_id,
                        )?.label
                      }
                      {" · "}
                      {
                        review.document.ingredients.find(
                          (line) => line.id === a.source_id,
                        )?.text
                      }
                      {": "}
                      {a.remainder ? "remainder " : ""}
                      {typedAmount(a.quantity!, total(a.source_id))}{" "}
                      {total(a.source_id)}
                    </li>
                  ))}
              </Points>
            </Section>
          )}
          {!closed && !!review.warnings.length && (
            <Section title="Uncertain fields">
              <Points>
                {review.warnings.map((w, i) => (
                  <li key={i}>
                    {w.kind} · {w.subject}: {w.message}
                  </li>
                ))}
              </Points>
            </Section>
          )}
          {!!review.blockers.length && (
            <Section title="Before approval">
              <Points>
                {review.blockers.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </Points>
            </Section>
          )}
          {!closed && (
            <div className="grid justify-items-start gap-4 border-t border-line pt-4">
              {whyNotApproved && <p>Approval unavailable: {whyNotApproved}</p>}
              <div className="flex flex-wrap gap-2">
                <Button
                  look={dirty ? "main" : "plain"}
                  disabled={busy || !dirty || !!elsewhere}
                  busy={doing === SAVING && SAVING}
                  onClick={() => void run(save, SAVING)}
                >
                  Save draft
                </Button>
                <Button
                  look="main"
                  disabled={busy || !!whyNotApproved}
                  busy={doing === ENDING.approve && ENDING.approve}
                  onClick={() =>
                    void run(() => decide("approve"), ENDING.approve)
                  }
                >
                  Approve and save recipe
                </Button>
              </div>
              <Select
                label="Why (optional)"
                className="w-full max-w-dialog"
                disabled={busy}
                value={why}
                onChange={(e) => setWhy(e.target.value as typeof why)}
              >
                <option value="">No reason</option>
                {WHY.map(([reason, words]) => (
                  <option key={reason} value={reason}>
                    {words}
                  </option>
                ))}
              </Select>
              <div className="flex flex-wrap gap-2">
                <Button
                  look="danger"
                  disabled={busy}
                  busy={doing === ENDING.reject && ENDING.reject}
                  onClick={() => end("reject")}
                >
                  Reject draft
                </Button>
                <Button
                  look="danger"
                  disabled={busy}
                  busy={doing === ENDING.cancel && ENDING.cancel}
                  onClick={() => end("cancel")}
                >
                  Cancel draft
                </Button>
              </div>
            </div>
          )}
        </>
      )}
      <Dialog
        open={asking !== null}
        onOpenChange={(open) => open || setAsking(null)}
        title={
          asking === "cancel" ? "Cancel this draft?" : "Reject this draft?"
        }
        description="Your unsaved edits go with it."
        actions={
          <>
            <Close>
              <Button>Keep the draft</Button>
            </Close>
            <Button
              look="danger"
              onClick={() => {
                const decision = asking!;
                setAsking(null);
                void run(() => decide(decision), ENDING[decision]);
              }}
            >
              {asking === "cancel" ? "Cancel draft" : "Reject draft"}
            </Button>
          </>
        }
      />
    </section>
  );
}
