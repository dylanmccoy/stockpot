import { useEffect, useRef, useState } from "react";
import { oneOf, sum } from "./FoodMerge";
import {
  between,
  capital,
  Effects,
  laterOf,
  stockIn,
  type Later,
  type Side,
  type UndoPreview,
} from "./foodMergeEffects";
import { Button } from "./parts/Button";
import { AmountInput, Select } from "./parts/Field";
import { Radio } from "./parts/Radio";
import { Problem } from "./parts/Section";
import { Tag } from "./parts/Tag";
import { capabilities } from "./PreferencesPanel";
import { readable } from "./readableAmount";
import { LEVELS } from "./stockLevels";
import {
  errorText,
  isFinal,
  usePanelRequest,
  whyRefused,
} from "./usePanelRequest";

/** What each food had when they were merged, by its ID. */
type Had = Record<string, string | null>;
type BalanceQuestion = {
  id: string;
  kind: "balance";
  unit: string;
  state: string;
  basis: string;
  now: string;
  estimated: boolean;
  needs_count: boolean;
  had: Had;
  later: Later[];
  later_truncated: boolean;
  foods: string[];
  required: boolean;
  shares: Record<string, string> | null;
  /** What no food has yet. Below 0 when they were given too much, and null for a word. */
  left: string | null;
};
type FoodQuestion = {
  id: string;
  kind: string;
  name: string;
  /** Those of the two foods it can be about. */
  foods: string[];
  /** A guess to look at. It is no answer. */
  proposed: string | null;
  required: boolean;
  food_id: string | null;
  line?: string;
  now?: string | null;
  had?: Had;
  /** It adds up what ingredients of each food need, and can name only one. */
  covers_both?: boolean;
  /** What kind of preference it taught, and how often. */
  capability?: string;
  count?: number;
  /** A later measurement took its place. */
  replaced?: boolean;
};
export type SplitQuestion = BalanceQuestion | FoodQuestion;
export type SplitPreview = UndoPreview & {
  confirmable: boolean;
  missing: string[];
  questions: SplitQuestion[];
};
/** A share as it was typed, or the food that is meant. Null is neither food. */
type Answer = Record<string, string> | string | null;
type Answers = Record<string, Answer>;
/** What was left of a balance when someone gave it to a food, by question. The app worked it out. */
type Rests = Record<string, string>;
type Parted = { source_id: string; survivor_id: string };

const VALUES = ["default", "accounting_unit", "setting"];
const NUMBER = /^(\d+(\.\d+)?|\d+\/0*[1-9]\d*)$/;
/** What the server takes from someone who types. The rest of a balance can be longer. */
const LIMIT = 1e12;
const within = (share: string) => {
  const [top, bottom = 1] = share.split("/").map(Number);
  return top / bottom <= LIMIT && bottom <= LIMIT;
};
/** The radio button for neither food. */
const NEITHER = "";

const isBalance = (question: SplitQuestion): question is BalanceQuestion =>
  question.kind === "balance";
const isShares = (
  answer: Answer | undefined,
): answer is Record<string, string> =>
  typeof answer === "object" && answer !== null;
const fits = (share: string, unit: string, rest?: string) =>
  unit === "presence"
    ? share in LEVELS
    : NUMBER.test(share.trim()) && (within(share.trim()) || share === rest);

const titleOf = (question: SplitQuestion) =>
  isBalance(question)
    ? stockIn(question)
    : [
        `${capital(oneOf(question.kind))} ${question.name}`,
        question.line,
        capabilities.find(([id]) => id === question.capability)?.[1],
      ]
        .filter(Boolean)
        .join(" · ");

type Assignment = { id: string } & (
  { shares: Record<string, string> } | { food_id: string | null }
);

/** The answers that can be sent: shares that are amounts, and foods the question still offers. */
function sendable(questions: SplitQuestion[], answers: Answers, rests: Rests) {
  return questions.flatMap((question): Assignment[] => {
    const answer = answers[question.id];
    if (answer === undefined) return [];
    if (isBalance(question)) {
      if (!isShares(answer)) return [];
      const shares = Object.entries(answer)
        .map(([food, share]) => [food, share.trim()])
        .filter(([, share]) => fits(share, question.unit, rests[question.id]));
      return shares.length
        ? [{ id: question.id, shares: Object.fromEntries(shares) }]
        : [];
    }
    if (isShares(answer)) return [];
    const offered =
      answer === null ? !question.required : question.foods.includes(answer);
    return offered ? [{ id: question.id, food_id: answer }] : [];
  });
}
/** What a question is about, apart from its answer. */
const aboutOf = (question: SplitQuestion) =>
  JSON.stringify({ ...question, shares: 0, left: 0, food_id: 0 });

/** Asks what belongs to which food of a merge that cannot be undone, and splits it once that is confirmed. */
export function FoodSplit({
  merge,
  onSplit,
  onClosed,
}: {
  merge: { id: string; source: Side; survivor: Side };
  onSplit: (source: string, survivor: string) => void;
  /** Someone else ended the merge first. */
  onClosed: (message: string) => void;
}) {
  const { read, write, run, busy, error } = usePanelRequest();
  const [shown, setShown] = useState<SplitPreview | null>(null);
  const [answers, setAnswers] = useState<Answers>({});
  /** The questions that changed after they were first shown. */
  const [changed, setChanged] = useState<ReadonlySet<string>>(new Set());
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  // The server may have split it although no reply came.
  const [unanswered, setUnanswered] = useState(false);
  // An answer can be given while the one before is still on its way.
  const latest = useRef<{ answers: Answers; shown: SplitPreview | null }>({
    answers: {},
    shown: null,
  });
  const rests = useRef<Rests>({});
  /** The answers that `shown` includes. */
  const checked = useRef<Assignment[]>([]);
  const heading = useRef<HTMLHeadingElement>(null);
  const url = `/foods/merges/${encodeURIComponent(merge.id)}/split`;
  const foods = [merge.source, merge.survivor];
  const nameOf = (id: string) => foods.find((food) => food.id === id)!.name;

  const waiting = () =>
    sendable(
      latest.current.shown?.questions ?? [],
      latest.current.answers,
      rests.current,
    );
  const isChecked = () =>
    JSON.stringify(waiting()) === JSON.stringify(checked.current);

  async function ask(assignments: Assignment[]) {
    const result = await read<SplitPreview>(url + "/preview", { assignments });
    if (!result) return false;
    const before = latest.current.shown;
    if (before && before.preview_digest !== result.preview_digest) {
      const old = new Map(before.questions.map((q) => [q.id, aboutOf(q)]));
      const differs = result.questions.filter(
        (q) => old.get(q.id) !== aboutOf(q),
      );
      setChanged((known) => new Set([...known, ...differs.map((q) => q.id)]));
    }
    checked.current = assignments;
    latest.current.shown = result;
    setShown(result);
    return true;
  }

  /** Sends the answers until the preview includes the newest. */
  async function catchUp() {
    while (!latest.current.shown || !isChecked())
      if (!(await ask(waiting()))) return;
  }

  /** Reads the questions again and keeps every answer that still fits one. */
  async function askAgain() {
    const given = Object.keys(latest.current.answers);
    const before = latest.current.shown?.questions ?? [];
    if (!(await ask([]))) return "";
    // A rest that is too long to type is no rest of another balance.
    for (const question of latest.current.shown!.questions) {
      const old = before.find(({ id }) => id === question.id);
      if (isBalance(question) && old && aboutOf(old) !== aboutOf(question))
        dropRest(question);
    }
    const open = new Set(latest.current.shown!.questions.map((q) => q.id));
    const kept = new Set(waiting().map(({ id }) => id));
    const dropped = given.filter((id) => {
      const answer = latest.current.answers[id];
      // A share that is still being typed stays in its box.
      return !open.has(id) || !(kept.has(id) || isShares(answer));
    });
    give((all) =>
      Object.fromEntries(
        Object.entries(all).filter(([id]) => !dropped.includes(id)),
      ),
    );
    await catchUp();
    return dropped.length
      ? ` ${dropped.length} of your answers no longer ${dropped.length === 1 ? "applies" : "apply"}.`
      : "";
  }

  const refused = (e: unknown) => {
    const why = whyRefused(e);
    if (why?.code === "already_closed") onClosed(why.message);
    throw e;
  };

  function check() {
    // Leaving a box that nobody changed says nothing new.
    if (latest.current.shown && isChecked()) return;
    void run(async () => {
      setNote("");
      setUnanswered(false);
      try {
        await catchUp();
      } catch (e) {
        if (whyRefused(e)?.code !== "invalid_request") return refused(e);
        // A question can be gone since, and then the server refuses its answer.
        setNote(
          "These foods changed. Check the questions." + (await askAgain()),
        );
      }
    });
  }

  useEffect(() => {
    // The button that opened this is gone.
    heading.current?.focus();
    check();
    // Only once: the parent gives each merge a panel of its own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function give(change: (all: Answers) => Answers) {
    latest.current.answers = change(latest.current.answers);
    setAnswers(latest.current.answers);
  }

  function choose(question: SplitQuestion, answer: Answer) {
    give((all) => ({ ...all, [question.id]: answer }));
    check();
  }

  /** Empties the box that holds a rest nobody could type. It is offered again. */
  function dropRest({ id }: SplitQuestion) {
    const rest = rests.current[id];
    delete rests.current[id];
    if (rest === undefined || within(rest)) return;
    give((all) => {
      const shares = all[id];
      if (!isShares(shares)) return all;
      const kept = Object.entries(shares).filter(([, share]) => share !== rest);
      return { ...all, [id]: Object.fromEntries(kept) };
    });
  }

  function share(
    question: SplitQuestion,
    food: string,
    value: string,
    rest = false,
  ) {
    // It was the rest beside the other share as that was.
    dropRest(question);
    if (rest) rests.current[question.id] = value;
    give((all) => {
      const before = all[question.id];
      return {
        ...all,
        [question.id]: { ...(isShares(before) ? before : {}), [food]: value },
      };
    });
  }

  /** Whether what is left of a balance takes these shares into account. */
  const isCurrent = (question: BalanceQuestion) => {
    const [now] = sendable([question], answers, rests.current);
    const then = checked.current.find(({ id }) => id === question.id);
    return JSON.stringify(now) === JSON.stringify(then);
  };

  const ready = !!shown?.confirmable && isChecked();

  // A repeat of the same request is the same split, so it can follow a lost reply.
  const split = () =>
    void run(async () => {
      if (!shown || !ready) return;
      setSaving(true);
      setNote("");
      setUnanswered(false);
      try {
        const done = await write<Parted>(url, "POST", {
          assignments: checked.current,
          preview_digest: shown.preview_digest,
        });
        if (done) onSplit(done.source_id, done.survivor_id);
      } catch (e) {
        if (whyRefused(e)?.code === "preview_changed") {
          setSaving(false);
          const nothing = "Nothing was split, because these foods changed. ";
          try {
            const dropped = await askAgain();
            setNote(nothing + "Check your answers and split again." + dropped);
          } catch (failed) {
            throw new Error(
              nothing + "The new preview failed: " + errorText(failed),
            );
          }
          return;
        }
        setUnanswered(!isFinal(e));
        refused(e);
      } finally {
        setSaving(false);
      }
    });

  /** Whether the server has an answer, there is one still to finish, or none. */
  function stateOf(question: SplitQuestion) {
    const answered = isBalance(question)
      ? !shown!.missing.includes(question.id)
      : checked.current.some(({ id }) => id === question.id);
    if (answered) return "Assigned";
    return question.required ? "Open" : "Open, can stay open";
  }

  const questions = shown?.questions ?? [];
  const proposals = questions.filter(
    (question): question is FoodQuestion =>
      !isBalance(question) &&
      question.proposed !== null &&
      answers[question.id] === undefined,
  );
  const open = shown?.missing.length ?? 0;

  function why() {
    if (!shown) return "";
    if (shown.blockers.length)
      return "A later merge has to be undone or split first.";
    if (!ready)
      return open === 1
        ? "One question still needs an answer."
        : open
          ? `${open} questions still need an answer.`
          : "Your last answer is not checked yet.";
    return `${merge.source.name} becomes a food of its own again, with what you gave it.`;
  }

  const list = (required: boolean, title: string, about: string) => {
    const some = questions.filter((question) => question.required === required);
    if (!some.length) return null;
    return (
      <section aria-label={title} className="grid gap-2">
        <h5 className="font-bold">{title}</h5>
        <p>{about}</p>
        <ul className="grid gap-4">
          {some.map((question) => (
            <li key={question.id}>
              <fieldset className="grid gap-2 border-t border-line pt-3">
                <legend className="float-left font-semibold">
                  {titleOf(question)}
                </legend>
                <span className="flex flex-wrap gap-1">
                  <Tag strong={stateOf(question) === "Open"}>
                    {stateOf(question)}
                  </Tag>
                  {changed.has(question.id) && (
                    <Tag strong>Changed since you opened it</Tag>
                  )}
                </span>
                {isBalance(question) ? (
                  <Shares
                    question={question}
                    nameOf={nameOf}
                    given={answers[question.id]}
                    rest={rests.current[question.id]}
                    current={isCurrent(question)}
                    onType={(food, value) => share(question, food, value)}
                    onRest={(food, value) => share(question, food, value, true)}
                    onCheck={check}
                  />
                ) : (
                  <Choice
                    question={question}
                    nameOf={nameOf}
                    given={answers[question.id]}
                    onChoose={(answer) => choose(question, answer)}
                  />
                )}
              </fieldset>
            </li>
          ))}
        </ul>
      </section>
    );
  };

  return (
    <section aria-label={"Split " + between(merge)} className="grid gap-4">
      <h4 ref={heading} tabIndex={-1} className="text-lg font-bold">
        What belongs to which food?
      </h4>
      {shown && (
        <>
          {/* Only while it is saved. A check must not take the focus away. */}
          <fieldset className="grid gap-5" disabled={saving}>
            {proposals.length > 0 && (
              <div className="grid justify-items-start gap-2">
                <Button
                  onClick={() => {
                    give((all) => ({
                      ...all,
                      ...Object.fromEntries(
                        proposals.map((q) => [q.id, q.proposed]),
                      ),
                    }));
                    heading.current?.focus();
                    check();
                  }}
                >
                  Use all proposed foods ({proposals.length})
                </Button>
                <p>Until you choose, a proposal is no answer.</p>
              </div>
            )}
            {list(
              true,
              "Needs your answer",
              "These changed while the foods were one. Only you can say which food they are about.",
            )}
            {list(
              false,
              "Saved while they were one food",
              "What you leave open counts for neither food.",
            )}
          </fieldset>
          <p>
            What other members’ own choices taught since the merge counts for
            neither food.
          </p>
          <Effects result={shown} asked />
          <Button
            look="main"
            className="justify-self-start"
            disabled={busy || !ready}
            // Otherwise it would lose the focus and could not say why.
            focusableWhenDisabled
            busy={saving && "Splitting the foods…"}
            aria-describedby="food-split-reason"
            onClick={split}
          >
            Split into two foods
          </Button>
          <p id="food-split-reason">{why()}</p>
        </>
      )}
      <p role="status">
        {busy ? (saving ? "" : "Checking your answers…") : error ? "" : note}
      </p>
      {error && (
        <Problem>
          {error}
          {unanswered
            ? " It is not known whether the foods were split. Split them again to find out. It cannot happen twice."
            : shown && " Your answers are still here."}
        </Problem>
      )}
      {!busy && (!shown || (error && !isChecked())) && (
        <Button className="justify-self-start" onClick={check}>
          Try again
        </Button>
      )}
    </section>
  );
}

function Shares({
  question,
  nameOf,
  given,
  rest,
  current,
  onType,
  onRest,
  onCheck,
}: {
  question: BalanceQuestion;
  nameOf: (id: string) => string;
  given: Answer | undefined;
  /** The rest that was given to a food. It may be longer than anyone could type. */
  rest?: string;
  /** Whether `question.left` takes these shares into account. */
  current: boolean;
  onType: (food: string, share: string) => void;
  onRest: (food: string, share: string) => void;
  onCheck: () => void;
}) {
  const boxes = useRef<Record<string, HTMLDivElement | null>>({});
  const { unit, now, left, foods, had } = question;
  const shares = isShares(given) ? given : {};
  const words = unit === "presence";
  const place = stockIn(question).toLowerCase();
  const later = laterOf(question);
  const empty = foods.filter((food) => !shares[food]?.trim());
  const over = !!left?.startsWith("-");
  return (
    <>
      <span>
        {sum(now, unit)} now
        {question.estimated && " (estimated)"}
        {question.needs_count && " (needs a count)"}. When they were merged,{" "}
        {foods
          .map(
            (food) =>
              `${nameOf(food)} had ${had[food] === null ? "nothing" : sum(had[food], unit)}`,
          )
          .join(" and ")}
        .
      </span>
      {later && <span>{later}</span>}
      <div className="flex flex-wrap gap-3">
        {foods.map((food) => {
          const share = shares[food] ?? "";
          const name = {
            label: nameOf(food),
            "aria-label": `${nameOf(food)}, share of ${place}`,
          };
          return (
            <div
              key={food}
              className="min-w-[min(100%,10rem)] flex-1"
              ref={(box) => {
                boxes.current[food] = box;
              }}
            >
              {words ? (
                <Select
                  {...name}
                  value={share}
                  onChange={(e) => {
                    onType(food, e.target.value);
                    onCheck();
                  }}
                >
                  <option value="">Choose</option>
                  {Object.entries(LEVELS).map(([value, word]) => (
                    <option key={value} value={value}>
                      {word}
                    </option>
                  ))}
                </Select>
              ) : (
                <AmountInput
                  {...name}
                  error={
                    !!share.trim() &&
                    !fits(share, unit, rest) &&
                    "Give an amount from 0 up to a trillion, such as 12.5 or 1/3."
                  }
                  autoComplete="off"
                  // Nobody could check a rest of 30 digits. What is sent stays exact.
                  value={
                    share === rest && !within(share)
                      ? readable(share, unit)
                      : share
                  }
                  unit={unit}
                  onEdit={(value) => onType(food, value)}
                  onBlur={onCheck}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") onCheck();
                  }}
                />
              )}
            </div>
          );
        })}
      </div>
      {left !== null && (
        <span>
          {!current
            ? "What is left is not worked out yet"
            : over
              ? `${sum(left.slice(1), unit)} too much`
              : left === "0"
                ? "Nothing left to assign"
                : `${sum(left, unit)} left to assign`}
        </span>
      )}
      {left !== null && (!over || !current) && empty.length === 1 && (
        <Button
          className="justify-self-start"
          onClick={() => {
            // Leaving the box asks for it already, unless that failed.
            if (!current) return onCheck();
            onRest(empty[0], left);
            boxes.current[empty[0]]?.querySelector("input")?.focus();
            onCheck();
          }}
        >
          {current
            ? `Give ${nameOf(empty[0])} the ${sum(left, unit)} left`
            : "Work out what is left"}
        </Button>
      )}
    </>
  );
}

function Choice({
  question,
  nameOf,
  given,
  onChoose,
}: {
  question: FoodQuestion;
  nameOf: (id: string) => string;
  given: Answer | undefined;
  onChoose: (food: string | null) => void;
}) {
  const { kind, foods, proposed, required, now, had, count } = question;
  const title = titleOf(question);
  const options = [...foods, ...(required ? [] : [NEITHER])];
  return (
    <>
      {VALUES.includes(kind) && had && (
        <span>
          {now ? `${now} now` : "Cleared since"}. When they were merged,{" "}
          {foods
            .map((food) => `${nameOf(food)} had ${had[food] ?? "none"}`)
            .join(" and ")}
          . The food you choose gets what is saved now, and the other gets back
          what it had.
        </span>
      )}
      {!!count && (
        <span>Taught {count === 1 ? "once" : `${count} times`} since.</span>
      )}
      {question.covers_both && (
        <span>
          This line adds up what both foods are needed for, and can name only
          one. It keeps its whole amount.
        </span>
      )}
      {question.replaced && <span>A later measurement replaced it.</span>}
      <div className="grid gap-1">
        {options.map((food) => {
          const name = food === NEITHER ? "Neither food" : nameOf(food);
          return (
            <Radio
              key={food}
              name={question.id}
              aria-label={`${name}${food === proposed ? " (proposed)" : ""} for ${title}`}
              checked={given !== undefined && (given ?? NEITHER) === food}
              onChange={() => onChoose(food === NEITHER ? null : food)}
            >
              {name}
              {food === proposed && " (proposed)"}
            </Radio>
          );
        })}
      </div>
    </>
  );
}
