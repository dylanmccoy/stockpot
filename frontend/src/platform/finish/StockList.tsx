import { Checkbox } from "../parts/Checkbox";
import { AmountInput, Input } from "../parts/Field";
import { More } from "../parts/More";
import { measured, toNumber, typedAmount } from "../readableAmount";
import {
  amountShown,
  isChanged,
  keyOf,
  takingOf,
  takingWords,
  type Answers,
  type LineAnswer,
  type Review,
  type ReviewLine,
  type Taking,
} from "./answers";
import { KeptOutput } from "./KeptOutput";
import { FreshPortions, TooManyLinks, unusedText } from "./RecordView";
import { shortWords, whyWords } from "./words";

/** Every amount that leaves stock, with what can be changed about it. */
export function StockList({
  review,
  answers,
  nameOf,
  onLine,
  onSplit,
}: {
  review: Review;
  answers: Answers;
  nameOf: (scope: string) => string;
  onLine: (key: string, answer: LineAnswer) => void;
  onSplit: (scope: string, split: Answers["splits"][string] | null) => void;
}) {
  const taking = takingOf(review, answers);
  return (
    <>
      {review.expansion.problem && <TooManyLinks />}
      {review.scopes.map(({ scope_id, lines, fresh, output }) => {
        const name = nameOf(scope_id);
        return (
          <section key={scope_id} aria-label={"Stock for " + name}>
            {review.scopes.length > 1 && (
              <h3 className="text-lg font-bold">{name}</h3>
            )}
            {lines.length ? (
              <ul className="divide-y divide-line">
                {lines.map((line) => {
                  const key = keyOf(scope_id, line.line_id);
                  return (
                    <li key={key}>
                      <Line
                        line={line}
                        dish={name}
                        deduct={answers.deduct}
                        taking={taking[key]}
                        answer={answers.lines[key]}
                        onAnswer={(answer) => onLine(key, answer)}
                      />
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p>It uses nothing from stock.</p>
            )}
            <FreshPortions fresh={fresh} nameOf={nameOf} />
            {output && (
              <KeptOutput
                output={output}
                name={name}
                split={answers.splits[scope_id]}
                gone={Object.keys(answers.gone)}
                onSplit={(split) => onSplit(scope_id, split)}
              />
            )}
          </section>
        );
      })}
    </>
  );
}

/** Why a line takes less than the recipe asks for, or "". */
function whyLess(line: ReviewLine, taking: Taking, answer?: LineAnswer) {
  if (line.available === null) return line.reason;
  if (answer?.skip) return "You left it out";
  if (answer?.decline && line.estimated)
    return "You do not take it, because it is an estimate";
  const asked = answer?.amount?.trim() ?? line.requested!;
  if (toNumber(taking.amount) >= toNumber(asked)) return "";
  // The server's own reason can be that nobody approved an estimate yet, and Done does that.
  const own = !line.needs_approval && line.taken !== line.requested;
  const none = !toNumber(line.available);
  const words =
    own && line.reason ? whyWords(line.reason, none) : shortWords(none);
  return line.unused.length ? `${words}. ${unusedText(line)}` : words;
}

function Line({
  line,
  dish,
  deduct,
  taking,
  answer,
  onAnswer,
}: {
  line: ReviewLine;
  dish: string;
  deduct: boolean;
  taking: Taking;
  answer?: LineAnswer;
  onAnswer: (answer: LineAnswer) => void;
}) {
  const { food, original, unit, requested, available } = line;
  const { estimated, optional, on_hand } = line;
  const now: LineAnswer = { ...answer, food, unit, requested };
  const set = (patch: Partial<LineAnswer>) => onAnswer({ ...now, ...patch });
  const none = !toNumber(taking.amount);
  const why = deduct ? whyLess(line, taking, answer) : "";
  const of = <span className="sr-only">{` of ${food} for ${dish}`}</span>;
  return (
    <More
      title={
        <>
          <span className="font-bold">{food}</span>{" "}
          <span className="font-normal">
            {!deduct || none
              ? "takes nothing"
              : takingWords(taking, unit, line, answer) +
                (estimated ? ", an estimate" : "")}
          </span>
          {why && (
            <span className="block text-sm font-normal text-quiet">{why}</span>
          )}
          {answer && isChanged(answer) && (
            <span className="block text-sm font-normal text-quiet">
              You changed this
            </span>
          )}
        </>
      }
    >
      <p className="text-sm text-quiet">
        The recipe says: {original}
        {optional && !/\boptional\b/i.test(original) && " (optional)"}
        {available !== null &&
          requested !== null &&
          `. It asks for ${line.amount_estimated ? "about " : ""}${measured(requested, unit)}, and ${on_hand.some((held) => held.estimated) ? "about " : ""}${measured(available, unit)} can be used.`}
      </p>
      {available !== null && (
        <>
          <AmountInput
            className="max-w-60"
            label={
              <>
                Amount used{unit && unit !== "unit" && ` (${unit})`}
                {of}
              </>
            }
            value={amountShown(line, answer)}
            unit={unit ?? undefined}
            disabled={!!answer?.skip}
            onEdit={(amount) =>
              set({
                amount:
                  amount.trim() === typedAmount(requested!, unit ?? undefined)
                    ? undefined
                    : amount,
              })
            }
          />
          <Checkbox
            checked={!!answer?.skip}
            onChange={(e) => set({ skip: e.target.checked })}
          >
            Leave this out{of}
          </Checkbox>
          {estimated && (
            <Checkbox
              checked={!answer?.decline}
              disabled={!!answer?.skip}
              onChange={(e) => set({ decline: !e.target.checked })}
            >
              Take it although it is an estimate{of}
            </Checkbox>
          )}
        </>
      )}
      <Input
        label={<>Note{of}</>}
        value={answer?.note ?? ""}
        maxLength={1000}
        onChange={(e) => set({ note: e.target.value })}
      />
    </More>
  );
}
