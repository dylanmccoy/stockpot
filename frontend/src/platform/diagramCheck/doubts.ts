import type { Document } from "../api";
import type { Conflict } from "../ConversionReview";
import { isNone } from "../recipe/exact";
import { listed } from "../recipe/shoppingWords";
import { typedAmount } from "../readableAmount";
import { happensAfter } from "./happensAfter";
import { missed, openConflicts } from "./leftOut";
import { isModels, stepNumber, type Review } from "./review";

/** Where the page shows something: an ingredient or a step, by its ID. */
export type Place = { kind: "ingredient" | "step"; id: string };
/** One thing to look at. */
export type Doubt = {
  id: string;
  /** Nowhere means above Accept. */
  places: Place[];
  words: string;
  /** Accept is refused while it is there. */
  blocks: boolean;
  /** This page can settle it. */
  fixable: boolean;
  conflict?: Conflict;
};

/** Which kind of problem the server means. A sentence that is not here is told as something else. */
const SENTENCES: Array<[RegExp, Kind]> = [
  [/^Tick Complete graph when every link is reviewed\.$/, "never"],
  [/^Resolve the conflict in /, "conflict"],
  [/ is not stated in the source step\. Use the source's amounts/, "amount"],
  [/^Add at least one action\.$/, "empty"],
  [/^The total for .* is not used by any action\.$/s, "unused"],
  [
    /^Complete allocation must match its total or include a remainder$/,
    "short",
  ],
  [/^Shared allocations require quantities or an explicit remainder$/, "share"],
  [/^Prose order violates an action dependency$/, "order"],
  [/^Unknown (prerequisite|input source|prose step|ingredient total)$/, "gone"],
  [/^Review the (changed ingredient|ingredient amount) before /, "reading"],
  [/^A total cannot represent multiple ingredient requirements$/, "reading"],
  [/^Engineering total needs an exact ingredient amount$/, "reading"],
];
type Kind =
  | "never"
  | "conflict"
  | "amount"
  | "empty"
  | "unused"
  | "short"
  | "share"
  | "order"
  | "gone"
  | "reading";

function placeOf(conflict: Conflict, doc: Document): Place[] {
  const at = (kind: Place["kind"], id: string | undefined): Place[] =>
    (kind === "step" ? doc.steps : doc.ingredients).some(
      (line) => line.id === id,
    )
      ? [{ kind, id: id! }]
      : [];
  const { kind, previous, current } = conflict;
  if (kind === "allocation") {
    const id = conflict.id.replace(/^(generated:)?allocation:/, "");
    return at("ingredient", id.replace(/#.*$/, ""));
  }
  if (kind === "passage") {
    const { line_id } = previous as { line_id: string };
    return [...at("step", line_id), ...at("ingredient", line_id)];
  }
  const step = (value: unknown) =>
    (value as { step_id?: string } | null)?.step_id;
  const known = at("step", step(previous));
  return known.length ? known : at("step", step(current));
}

/** Everything that a cook should look at, what holds Accept back first. */
export function doubtsOf(review: Review, blockers = review.blockers): Doubt[] {
  const { document: doc, warnings } = review;
  const graph = doc.engineering ?? { totals: [], actions: [] };
  const { actions } = graph;
  const sentences = blockers.flatMap((sentence) => {
    const kind = SENTENCES.find(([words]) => words.test(sentence))?.[1];
    return kind === "never" ? [] : [(kind ?? null) as Kind | null];
  });
  const refused = sentences.length > 0;
  const told = new Set<Kind>();
  const found: Doubt[] = [];
  const add = (
    kind: Kind | null,
    doubt: Pick<Doubt, "id" | "places" | "words"> & Partial<Doubt>,
  ) => {
    if (kind) told.add(kind);
    const blocks = !!kind && sentences.includes(kind);
    found.push({ blocks, fixable: false, ...doubt });
  };
  const number = (id: string) => stepNumber(doc, id);
  const line = (id: string) => doc.ingredients.find((each) => each.id === id);
  const measured = (id: string) =>
    graph.totals.some((total) => total.ingredient_id === id);
  const back = refused ? missed(review) : [];

  for (const [n, warning] of warnings.entries()) {
    const { kind, field, message } = warning;
    if (!["reading", "allocation", "dependency"].includes(kind)) continue;
    const [group, id, part, index] = field.split(".");
    const key = `${n}:${field}`;
    if (group === "ingredients") {
      const places: Place[] = [{ kind: "ingredient", id }];
      if (kind === "reading")
        add(measured(id) ? "reading" : null, {
          id: key,
          places,
          words: message.startsWith("This line has more than one")
            ? "There is more than one food on this line."
            : "It has no exact amount.",
        });
      else
        add(measured(id) ? "unused" : null, {
          id: key,
          places,
          words: "No step of the diagram uses it.",
          fixable: back.some(({ food }) => food === id),
        });
      continue;
    }
    if (group === "steps") {
      add(actions.length ? null : "empty", {
        id: key,
        places: [{ kind: "step", id }],
        words: "The diagram leaves this step out.",
      });
      continue;
    }
    const action = actions.find((each) => each.id === id);
    if (!action) continue;
    // Two actions of one step can say the same.
    const several = actions.filter((a) => a.step_id === action.step_id).length;
    const about = several > 1 ? action.label + ": " : "";
    const places: Place[] = [{ kind: "step", id: action.step_id }];
    const input = part === "inputs" ? action.inputs[Number(index)] : undefined;
    const food = input && line(input.source_id)?.text;
    if (/ is missing\.$/.test(message))
      add("gone", {
        id: key,
        places,
        words: about + "It needs something that is gone.",
      });
    else if (part === "prerequisites")
      add(null, {
        id: key,
        places,
        words:
          about +
          "Nothing says what this waits for, so it can start at any time.",
      });
    else if (/ is not stated in the source step\.$/.test(message)) {
      const amount = input?.quantity ?? input?.fraction ?? "";
      add("amount", {
        id: key,
        places,
        words: `${about}The step does not say ${typedAmount(amount)} for ${food}.`,
      });
    } else {
      // Only a food that several uses share has to say how much goes where, and only if the recipe
      // gives an amount of it. The server says which it is.
      const unstated = message === "The recipe gives no amount for this use.";
      const uses = actions
        .flatMap((each) => each.inputs)
        .filter((each) => each.source_id === input?.source_id).length;
      add(uses > 1 && !unstated ? "share" : null, {
        id: key,
        places,
        words: `${about}Nothing says how much ${food} goes in here.`,
      });
    }
  }

  // What the server tells only as a sentence. It has a place here, if this finds the reason.
  if (refused) {
    for (const { id } of doc.steps)
      for (const { step } of happensAfter(doc, id!))
        if (number(step) > number(id!))
          add("order", {
            id: `order:${id}:${step}`,
            places: [{ kind: "step", id: id! }],
            words: `This step waits for a later one, step ${number(step)}.`,
            fixable: true,
          });
    for (const maker of actions)
      for (const output of maker.outputs) {
        const uses = actions.flatMap((action) =>
          action.inputs
            .filter((i) => i.source === "output" && i.source_id === output.id)
            .map((input) => ({ step: action.step_id, input })),
        );
        const open = uses.some(
          ({ input }) =>
            !input.remainder &&
            isNone(input.quantity) &&
            isNone(input.fraction),
        );
        if (uses.length < 2 || !open) continue;
        const steps = doc.steps
          .map((step) => step.id!)
          .filter((id) => uses.some((use) => use.step === id));
        const from = number(maker.step_id);
        const result = `${output.label} from step ${from}`;
        const names = listed(steps.map((id) => String(number(id))));
        // A step does not wait for itself, so its own uses stay as they are.
        const own = uses.filter((use) => use.step === maker.step_id).length;
        const words =
          steps.length === 1
            ? `Step ${names} takes ${result} more than once, and nothing says how much.`
            : `Steps ${names} ${steps.length > 2 ? "all" : "both"} take ${result}, and nothing says how much.`;
        const way =
          steps.length === 1
            ? ` Take step ${from} out of it and add it again. It then only waits for it.`
            : steps.length === 2
              ? ` Take step ${from} out of one of them and add it again. That one then only waits for it.`
              : ` Take step ${from} out of all but one of them and add it again. Those then only wait for it.`;
        add("share", {
          id: "share:" + output.id,
          places: steps.map((id) => ({ kind: "step", id })),
          words: words + (own > 1 ? "" : way),
          fixable: own < 2,
        });
      }
  }

  for (const { conflict, food } of back) {
    const used = graph.actions.some((action) =>
      action.inputs.some(({ source_id }) => source_id === food),
    );
    add(used ? "short" : "unused", {
      id: "conflict:" + conflict.id,
      places: placeOf(conflict, doc),
      words: `Nothing takes ${used ? "the rest of " : ""}${line(food)?.text} now, because this was left out: ${conflict.label}`,
      fixable: true,
      blocks: true,
      conflict,
    });
  }
  for (const conflict of openConflicts(review))
    add("conflict", {
      id: "conflict:" + conflict.id,
      places: placeOf(conflict, doc),
      words: isModels(conflict)
        ? "The model has another answer here: " + conflict.label
        : "The recipe changed here, so this was left out: " + conflict.label,
      fixable: true,
      blocks: true,
      conflict,
    });

  if (sentences.some((kind) => !kind || !told.has(kind)))
    add(null, {
      id: "other",
      places: [],
      words: "Something in this diagram does not fit together.",
      blocks: true,
    });
  return [
    ...found.filter((doubt) => doubt.blocks),
    ...found.filter((doubt) => !doubt.blocks),
  ];
}
