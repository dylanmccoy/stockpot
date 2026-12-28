import type { Body, Reply } from "../api";
import { sameValue } from "../draftMerge";
import { measured, toNumber, typedAmount } from "../readableAmount";
import {
  leftOf,
  minus,
  NEW,
  parse,
  parseTyped,
  plus,
  problemOf,
  RECORD,
  sameName,
  sentOutput,
  unusable,
  written,
  type Exact,
  type Split,
} from "./split";
import { FACES, placeWords, portionsWords, type Face } from "./words";

export type Review = Reply<"MealCookReview">;
export type ReviewLine = Reply<"CookReviewLine">;
type ReviewFood = Reply<"CookReviewFood">;
/** Done, as the server takes it. The key goes along when it is sent. */
export type Done = Omit<
  Body<"platform_app__meal_completion__Complete">,
  "operation_id" | "version"
>;

/**
 * What someone changed about one line of the stock list. The unit and the amount it was about go
 * along, because by the time of Done stock can be counted another way.
 */
export type LineAnswer = {
  food: string;
  unit: string | null;
  /** What the recipe asked in that unit, or null when nobody knows. */
  requested: string | null;
  /** As typed. */
  amount?: string;
  skip?: boolean;
  /** Does not take it, because it is an estimate. */
  decline?: boolean;
  note?: string;
};
export type Leftover = Omit<Reply<"SavedLeftovers">, "scope_id">;
/** The key of leftovers of the whole meal. The others go by their dish. */
export const WHOLE = "";

/** All that is answered on the finish page. This tab keeps it until the cook is saved. */
export type Answers = {
  /** The dishes and batches without a tick. */
  left: string[];
  deduct: boolean;
  faces: Record<string, Face>;
  notes: Record<string, string>;
  /** Foods that ran out, with their stock as it was then. It is null after an Undo. */
  gone: Record<string, { name: string; stock: string | null }>;
  leftovers: Record<string, Leftover>;
  lines: Record<string, LineAnswer>;
  splits: Record<string, Split>;
};
export const NOTHING: Answers = {
  ...{ left: [], deduct: true, faces: {}, notes: {}, gone: {} },
  ...{ leftovers: {}, lines: {}, splits: {} },
};

export const keyOf = (scope: string, line: string) =>
  JSON.stringify([scope, line]);
const scopeOf = (key: string) => (JSON.parse(key) as [string, string])[0];
export const linesOf = (review: Review) =>
  review.scopes.flatMap(({ scope_id, lines }) =>
    lines.map((line) => ({
      key: keyOf(scope_id, line.line_id),
      scope_id,
      line,
    })),
  );
/** What tells that the stock of a food is another one than someone saw. */
export const stockOf = ({ stock }: ReviewFood) =>
  JSON.stringify(
    stock.map(({ unit, state, basis, value }) => [unit, state, basis, value]),
  );
const less = (a: string, b: string) => {
  const [one, other] = [parse(a), parse(b)];
  return !!one && !!other && minus(one, other)[0] < 0n;
};
const moreFirst = (a: string, b: string) =>
  Number(less(a, b)) - Number(less(b, a));
const isNone = (amount: string) => parse(amount)?.[0] === 0n;
/** What the box of a line shows. */
export const amountShown = (line: ReviewLine, answer?: LineAnswer) =>
  answer?.amount ?? line.requested ?? "";
/** Whether an answer says anything about the line as it was shown. */
export const isChanged = (answer: LineAnswer) =>
  !!answer.skip ||
  !!answer.decline ||
  answer.amount !== undefined ||
  !!answer.note?.trim();

/**
 * What a line takes from stock with these answers, and whether other changes can make it less, or nothing.
 * It is `about` that when it takes all of an estimated amount, or all that is left of an estimated balance,
 * or a volume that counts by what a cup weighs.
 */
export type Taking = {
  amount: string;
  upTo?: boolean;
  orNone?: boolean;
  about?: boolean;
};
export const takingWords = (
  { amount, upTo, about }: Taking,
  unit: string | null,
) => (upTo ? "up to " : "") + (about ? "about " : "") + measured(amount, unit);
/** Less than any amount, and more than any. It stays that, whatever is added. */
const UNKNOWN: [Exact, Exact] = [
  [-1n, 0n],
  [1n, 0n],
];
/** What each line takes, by its key. An amount that nobody can read takes nothing. */
export function takingOf(
  review: Review,
  answers: Answers,
): Record<string, Taking> {
  const found: Record<string, Taking> = {};
  /** The balances that a line has, and the unit that it counts them in. */
  const sourcesOf = ({ unit, on_hand }: ReviewLine) =>
    JSON.stringify([
      unit,
      on_hand.map(({ unit, state, basis }) => [unit, state, basis]),
    ]);
  const alike = new Map<string, ReturnType<typeof linesOf>>();
  for (const each of linesOf(review)) {
    const { food, food_id } = each.line;
    // A review from before an update names no food. Two foods can have one name.
    const of = food_id ? "id " + food_id : "name " + food;
    alike.set(of, [...(alike.get(of) ?? []), each]);
  }
  for (const lines of alike.values()) {
    // As the server goes: what was made earlier first, and the optional ones last. Each has what those
    // before it left, so the most is first.
    const inTurn = [...lines].sort(
      (a, b) =>
        Number(b.line.kind === "prepared") -
          Number(a.line.kind === "prepared") ||
        Number(a.line.optional) - Number(b.line.optional) ||
        moreFirst(a.line.available ?? "0", b.line.available ?? "0"),
    );
    /** What each line so far leaves more than `available` counts on: at least, and at most. */
    const before: Array<{
      line: ReviewLine;
      more: Exact[];
      changed: boolean;
      /** Nobody knows how much it leaves. */
      guess: boolean;
    }> = [];
    for (const { key, line } of inTurn) {
      const answer = answers.lines[key];
      const room = parse(line.available ?? "0")!;
      const asked = amountShown(line, answer).trim();
      const [least, most] = [0, 1].map((end) => {
        const left = before.reduce((sum, { line: other, more }) => {
          if (sourcesOf(other) === sourcesOf(line)) return plus(sum, more[end]);
          // What one of them lacks may be used up, or be stock that it cannot use. So this one may
          // see all of the change or nothing of it.
          const [some] = more[end];
          if (end ? some <= 0n : some >= 0n) return sum;
          return other.unit === line.unit ? plus(sum, more[end]) : UNKNOWN[end];
        }, room);
        const [amount, by] = left;
        return alone(
          {
            ...line,
            available:
              line.available &&
              (amount < 0n ? "0" : by ? written(left) : asked),
          },
          answer,
          before.some(({ changed }) => changed),
        );
      });
      const rough =
        isRough(review, line) ||
        // What a volume gives a line in grams goes by what a cup weighs.
        (line.estimated &&
          line.on_hand.some((held) => held.unit !== line.unit)) ||
        before.some(({ line: other, guess }) => guess && share(other, line));
      const takes = !isNone(most);
      found[key] = {
        amount: most,
        ...(takes &&
          (less(most, asked)
            ? rough
            : line.amount_estimated && answer?.amount === undefined) && {
            about: true,
          }),
        ...(less(least, most) && { upTo: true }),
        ...(isNone(least) && !isNone(most) && { orNone: true }),
      };
      // Not `taken`, because `available` still has what an estimate takes only once it is approved.
      const counted = parse(line.actual)!;
      before.push({
        line,
        more: [most, least].map((taken) => minus(counted, parse(taken)!)),
        changed: most !== line.taken || least !== line.taken,
        guess:
          takes &&
          (rough ||
            !!line.amount_estimated ||
            (line.estimated && !line.on_hand.some((one) => one.estimated))),
      });
    }
  }
  return found;
}
type Place = Pick<ReviewLine["on_hand"][number], "unit" | "state" | "basis">;
const isAt = (a: Place) => (b: Place) =>
  a.unit === b.unit && a.state === b.state && a.basis === b.basis;
/** Whether two lines can use the same stock. One with nothing left names none. */
const share = (a: ReviewLine, b: ReviewLine) =>
  !a.on_hand.length ||
  !b.on_hand.length ||
  a.on_hand.some((one) => b.on_hand.some(isAt(one)));
/** Whether stock that a line can use was an estimate before this cook. `on_hand` can count what other lines take. */
const isRough = ({ foods }: Review, { food_id, on_hand }: ReviewLine) =>
  !!foods
    .find(({ id }) => id === food_id)
    ?.stock.some(
      (held) =>
        held.estimated &&
        !!toNumber(held.value) &&
        (!on_hand.length || on_hand.some(isAt(held))),
    );
/** What a line takes when no other one takes of the same food. */
function alone(line: ReviewLine, answer?: LineAnswer, again = false): string {
  const { available, estimated, taken, requested } = line;
  if (available === null || answer?.skip) return "0";
  if (answer?.decline && estimated) return "0";
  if (answer?.amount === undefined && !again) return taken;
  const asked = (answer?.amount ?? requested ?? "0").trim();
  if (!parse(asked)) return "0";
  return less(available, asked) ? available : asked;
}

/** How many amounts leave stock at most, and how many of those are estimates. */
export function leaving(review: Review, answers: Answers) {
  const taking = takingOf(review, answers);
  const taken = linesOf(review).filter(
    ({ key }) => !isNone(taking[key].amount),
  );
  return {
    count: taken.length,
    upTo: taken.some(({ key }) => taking[key].orNone),
    estimates: taken.filter(({ line }) => line.estimated).length,
  };
}
/** The foods marked as gone of which Done really takes something, as `run_out` in stock.py does. */
export const emptied = (review: Review, answers: Answers) =>
  review.foods.filter(({ id, mode, stock }) => {
    if (!(id in answers.gone)) return false;
    if (mode === "quantity") return stock.some(({ value }) => toNumber(value));
    return (
      mode === "presence" &&
      (!stock.length || stock.some(({ value }) => value !== "out"))
    );
  });
/** The line just above Done. */
export function stockLine(review: Review, answers: Answers) {
  const gone = !!emptied(review, answers).length;
  if (!answers.deduct)
    return (
      "This cook does not lower stock" +
      (gone ? ", apart from what ran out" : "")
    );
  const { count, upTo, estimates } = leaving(review, answers);
  if (!count)
    return gone ? "Only what ran out leaves stock" : "Nothing leaves stock";
  const all =
    (upTo ? "Up to " : "") +
    (count === 1 ? "1 amount leaves stock" : `${count} amounts leave stock`);
  if (!estimates) return all;
  if (count === 1) return all + ", and it is an estimate";
  return `${all}, ${estimates} of them ${estimates === 1 ? "an estimate" : "estimates"}`;
}

/** What must be put right before Done, or "". */
export function wrongIn(
  review: Review,
  answers: Answers,
  nameOf: (scope: string) => string,
): string {
  for (const { key, line } of linesOf(review)) {
    const { amount, skip } = answers.lines[key] ?? {};
    if (
      amount !== undefined &&
      !skip &&
      line.available !== null &&
      !parseTyped(amount)
    )
      return `${line.food} needs an amount, such as 80 or 1/2.`;
  }
  for (const { scope_id, output } of review.scopes) {
    const split = answers.splits[scope_id];
    const wrong = split && output && problemOf(split, output.unit);
    if (wrong) return `${nameOf(scope_id)}: ${wrong}`;
  }
  return "";
}

/** The answers as Done sends them. It leaves out what is not in this review. */
export function doneWith(
  review: Review,
  answers: Answers,
  /** Whether this finishes all of a saved meal. */
  whole: boolean,
): Done {
  const dishes = review.scopes.filter(({ batch_id }) => !batch_id);
  const rests = dishes.filter(({ scope_id }) => answers.leftovers[scope_id]);
  return {
    review_id: review.id,
    deduct: answers.deduct,
    edits: linesOf(review).flatMap(({ key, scope_id, line }) => {
      const answer = answers.lines[key];
      if (!answer || !isChanged(answer)) return [];
      const { amount, skip, decline, note } = answer;
      return {
        ...{ scope_id, line_id: line.line_id, note: note?.trim() ?? "" },
        amount:
          line.available === null || skip ? null : (amount?.trim() ?? null),
        skip: line.available !== null && !!skip,
        ...(decline && line.estimated && { accept_estimate: false }),
      } as Done["edits"][number];
    }),
    outputs: review.scopes.flatMap(({ scope_id, output }) =>
      output && answers.splits[scope_id]
        ? sentOutput(scope_id, answers.splits[scope_id])
        : [],
    ),
    dishes: dishes
      .map(({ scope_id }) => ({
        scope_id,
        rating: answers.faces[scope_id] ?? null,
        note: answers.notes[scope_id]?.trim() || null,
      }))
      .filter(({ rating, note }) => rating || note),
    ran_out: review.foods
      .map(({ id }) => id)
      .filter((id) => id in answers.gone),
    leftovers:
      whole && answers.leftovers[WHOLE]
        ? [{ scope_id: null, ...answers.leftovers[WHOLE] }]
        : rests.map(({ scope_id }) => ({
            scope_id,
            ...answers.leftovers[scope_id],
          })),
  };
}

/** Only the entries that pass. */
const only = <T>(all: Record<string, T>, keep: (key: string) => boolean) =>
  Object.fromEntries(Object.entries(all).filter(([key]) => keep(key)));

/** The answers about these dishes and batches, or about all the others. Foods go by `foods`. */
export function about(
  answers: Answers,
  is: (scope: string) => boolean,
  foods: (id: string) => boolean,
): Answers {
  return {
    ...{ left: answers.left.filter(is), deduct: answers.deduct },
    faces: only(answers.faces, is),
    notes: only(answers.notes, is),
    gone: only(answers.gone, foods),
    leftovers: only(answers.leftovers, is),
    lines: only(answers.lines, (key) => is(scopeOf(key))),
    splits: only(answers.splits, is),
  };
}

const inUnit = (unit: string | null) =>
  !unit || unit === "unit" ? "by count" : "in " + unit;
/** The answer to a line, for the line as it is now, and what to say about that. */
function lineNow(answer: LineAnswer, line: ReviewLine) {
  const { food, unit, requested, available } = line;
  const { amount, note } = answer;
  const now = { ...answer, food, unit, requested };
  if (available === null) {
    if (isChanged({ ...answer, note: "" }))
      return {
        answer: { food, unit, requested, note },
        said: `Your change to ${food} no longer applies. ${line.reason}.`,
      };
    return { answer: now, said: "" };
  }
  if (amount === undefined || answer.unit === unit)
    return { answer: now, said: "" };
  const { amount: _, ...others } = now;
  const typed = amount.trim();
  const share = answer.requested
    ? toNumber(typed) / toNumber(answer.requested)
    : NaN;
  const became = String(
    Number((share * toNumber(requested ?? "")).toPrecision(6)),
  );
  if (!parse(typed) || !parse(became))
    return {
      answer: others,
      said: `${food} is measured ${inUnit(unit)} now, so enter your amount again.`,
    };
  return {
    answer: { ...others, amount: became },
    said: `${food} is measured ${inUnit(unit)} now, so your ${measured(typed, answer.unit)} became ${measured(became, unit)}.`,
  };
}

/**
 * The answers with a new review. What no longer fits is taken back or worked out again, and `said`
 * tells each time. Nothing that `said` tells about may be recorded before someone has read it.
 */
export function follow(answers: Answers, review: Review) {
  const said: string[] = [];
  const next: Answers = { ...answers, lines: {}, gone: {}, splits: {} };
  const lines = new Map(linesOf(review).map(({ key, line }) => [key, line]));
  const reviewed = new Set(review.scopes.map(({ scope_id }) => scope_id));
  for (const [key, answer] of Object.entries(answers.lines)) {
    const line = lines.get(key);
    if (line) {
      const now = lineNow(answer, line);
      if (now.said) said.push(now.said);
      next.lines[key] = now.answer;
    } else if (!reviewed.has(scopeOf(key))) next.lines[key] = answer;
  }
  const foods = new Map(review.foods.map((food) => [food.id, food]));
  for (const [id, was] of Object.entries(answers.gone)) {
    const food = foods.get(id);
    if (!food && answers.left.length) next.gone[id] = was;
    else if (!food)
      said.push(
        `${was.name} is no longer one of the foods here, so it is not marked as gone.`,
      );
    else if (was.stock === null || was.stock === stockOf(food))
      next.gone[id] = { name: food.name, stock: stockOf(food) };
    else
      said.push(
        `The stock of ${food.name} changed, so it is no longer marked as gone. Choose it again if it is.`,
      );
  }
  for (const [scope, split] of Object.entries(answers.splits)) {
    const output = review.scopes.find(
      (each) => each.scope_id === scope,
    )?.output;
    next.splits[scope] = split;
    if (!output || ["", NEW, RECORD].includes(split.food)) continue;
    const food = output.foods.find((each) => each.id === split.food);
    const why = food
      ? unusable(food, output.stock_unit)
      : "it can no longer hold it";
    if (!why) {
      next.splits[scope] = { ...split, name: food!.name };
      continue;
    }
    next.splits[scope] = { ...split, food: "" };
    said.push(
      `What you kept is not added to ${food?.name ?? split.name}, because ${why}.`,
    );
  }
  return { answers: sameValue(next, answers) ? answers : next, said };
}

/** What takes another amount than the page showed, or is less sure. Each in words. */
export function movedAmounts(
  was: Review,
  now: Review,
  answers: Answers,
  nameOf: (scope: string) => string,
): string[] {
  if (!answers.deduct) return [];
  const [before, after] = [was, now].map((review) => takingOf(review, answers));
  const old = new Map(linesOf(was).map(({ key, line }) => [key, line]));
  return linesOf(now).flatMap(({ key, scope_id, line }) => {
    const last = old.get(key);
    if (!last) return [];
    const [amount, wasAmount] = [after[key].amount, before[key].amount];
    const unit = line.unit ?? last.unit;
    const what =
      now.scopes.length > 1
        ? `${line.food} for ${nameOf(scope_id)}`
        : line.food;
    if (amount !== wasAmount || (line.unit !== last.unit && !isNone(amount)))
      return `${what}: ${takingWords(after[key], unit)}, was ${takingWords(before[key], last.unit ?? unit)}`;
    return line.estimated && !last.estimated && !isNone(amount)
      ? `${what}: ${takingWords(after[key], unit)} is an estimate now`
      : [];
  });
}

/** Takes back the food of what was kept that the server refused. */
export const withoutKept = (
  answers: Answers,
  food: { food_id?: string; name?: string },
): Answers => ({
  ...answers,
  splits: Object.fromEntries(
    Object.entries(answers.splits).map(([scope, split]) => [
      scope,
      food.food_id
        ? split.food === food.food_id
          ? { ...split, food: "" }
          : split
        : split.food === NEW && sameName(split.name, food.name ?? "")
          ? { ...split, food: "" }
          : split,
    ]),
  ),
});

/**
 * The answers of a cook that was taken back. Its record knows the names and the units. Where someone
 * typed an amount, `requested` of the record is that amount, so `asked` has what the recipe asks.
 */
export function answersOf(
  saved: Reply<"SavedAnswers">,
  asked: Array<Reply<"AskedAmount">>,
  record: Reply<"MealCookRecord"> | null,
): Answers {
  const recipe = new Map(
    asked.map((each) => [keyOf(each.scope_id, each.line_id), each.amount]),
  );
  const lines = new Map(
    record?.scopes.flatMap(({ scope_id, lines }) =>
      lines.map((line) => [keyOf(scope_id, line.line_id), line] as const),
    ),
  );
  const outputs = new Map(
    record?.scopes.map(({ scope_id, output }) => [scope_id, output?.credit]),
  );
  const names = new Map(
    record?.ran_out?.map(({ food_id, food }) => [food_id, food]),
  );
  const by = <T, U>(
    all: T[],
    key: (each: T) => string,
    value: (each: T) => U | undefined,
  ) =>
    Object.fromEntries(
      all.flatMap((each) => {
        const found = value(each);
        return found === undefined ? [] : [[key(each), found] as const];
      }),
    );
  return {
    ...{ left: [], deduct: saved.deduct },
    faces: by(
      saved.dishes,
      ({ scope_id }) => scope_id,
      ({ rating }) => rating ?? undefined,
    ),
    notes: by(
      saved.dishes,
      ({ scope_id }) => scope_id,
      ({ note }) => note || undefined,
    ),
    gone: by(
      saved.ran_out,
      (id) => id,
      (id) => ({ name: names.get(id) ?? "A food", stock: null }),
    ),
    leftovers: by(
      saved.leftovers,
      ({ scope_id }) => scope_id ?? WHOLE,
      ({ scope_id: _, ...rest }) => rest,
    ),
    lines: by(
      saved.edits,
      (edit) => keyOf(edit.scope_id, edit.line_id),
      ({ scope_id, line_id, amount, skip, accept_estimate, note }) => {
        const key = keyOf(scope_id, line_id);
        const line = lines.get(key);
        const answer: LineAnswer = {
          food: line?.food ?? "A food",
          unit: line?.unit ?? null,
          requested: recipe.get(key) ?? null,
          ...(amount && { amount }),
          ...(skip && { skip }),
          ...(accept_estimate === false && { decline: true }),
          ...(note && { note }),
        };
        return isChanged(answer) ? answer : undefined;
      },
    ),
    splits: by(
      saved.outputs,
      ({ scope_id }) => scope_id,
      ({ scope_id, credit, ...output }) => ({
        made: output.actual_amount,
        used: output.used_amount,
        discarded: output.discarded_amount,
        food: credit?.new_food ? NEW : (credit?.food_id ?? RECORD),
        name: credit?.new_food?.name ?? outputs.get(scope_id)?.food ?? "",
      }),
    ),
  };
}

/** One answer in words, and what to say when it was taken back again. */
type Said = { key: string; words: string; none: string };
function saidIn(
  answers: Answers,
  nameOf: (scope: string) => string,
  today: string,
): Said[] {
  const entries = <T>(all: Record<string, T>) => Object.entries(all);
  const whose = (scope: string) =>
    scope === WHOLE ? "the whole meal" : nameOf(scope);
  return [
    ...(answers.deduct
      ? []
      : [
          {
            key: "deduct",
            words: "This cook does not lower stock",
            none: "This cook lowers stock",
          },
        ]),
    ...entries(answers.faces).map(([scope, face]) => ({
      key: "face " + scope,
      words: `${nameOf(scope)}: ${FACES[face]}`,
      none: `${nameOf(scope)}: no rating`,
    })),
    ...entries(answers.notes)
      .filter(([, note]) => note.trim())
      .map(([scope, note]) => ({
        key: "note " + scope,
        words: `Note for ${nameOf(scope)}: “${note.trim()}”`,
        none: `No note for ${nameOf(scope)}`,
      })),
    ...entries(answers.gone).map(([id, { name }]) => ({
      key: "gone " + id,
      words: `${name} ran out`,
      none: `${name} did not run out`,
    })),
    ...entries(answers.leftovers).map(([scope, rest]) => ({
      key: "rest " + scope,
      words: `Leftovers of ${whose(scope)}: ${portionsWords(rest.portions)} to ${placeWords(rest, today)}`,
      none: `No leftovers of ${whose(scope)}`,
    })),
    ...entries(answers.lines)
      .filter(([, answer]) => isChanged(answer))
      .map(([key, answer]) => ({
        key: "line " + key,
        words: `${answer.food} for ${nameOf(scopeOf(key))}: ${lineWords(answer)}`,
        none: `${answer.food} for ${nameOf(scopeOf(key))}: as planned`,
      })),
    ...entries(answers.splits).map(([scope, split]) => ({
      key: "split " + scope,
      words: `${nameOf(scope)}: ${splitWords(split)}`,
      none: `${nameOf(scope)}: nothing about what was kept`,
    })),
  ];
}
const lineWords = ({ amount, unit, skip, decline, note }: LineAnswer) =>
  [
    skip && "left out",
    !skip && decline && "estimate not taken",
    !skip && amount !== undefined && measured(amount.trim(), unit),
    note?.trim() && `note “${note.trim()}”`,
  ]
    .filter(Boolean)
    .join(", ");
const splitWords = (split: Split) => {
  const left = leftOf(split);
  const amount = left === null ? "what is left" : typedAmount(left);
  return split.food === RECORD || !split.food
    ? `${amount} kept, not in stock`
    : `${amount} kept as ${split.name}`;
};

/** Every answer in words. */
export const inWords = (...asked: Parameters<typeof saidIn>) =>
  saidIn(...asked).map(({ words }) => words);

/** What `now` says and `saved` does not, in words. */
export function notIn(
  saved: Answers,
  now: Answers,
  nameOf: (scope: string) => string,
  today: string,
) {
  const [had, has] = [saved, now].map(
    (each) =>
      new Map(saidIn(each, nameOf, today).map((said) => [said.key, said])),
  );
  return [
    ...[...has.values()]
      .filter(({ key, words }) => had.get(key)?.words !== words)
      .map(({ words }) => words),
    ...[...had.values()]
      .filter(({ key }) => !has.has(key))
      .map(({ none }) => none),
  ];
}
