import type { Line, Reply } from "../../api";
import type { Amount, Choice } from "../../IngredientReview";
import { amountWords } from "../amountWords";
import type { LineAmounts } from "./useLineAmounts";

type Way = Reply<"AmountResolution">;

/** What each choice of units is called. */
export const CONVENTIONS = {
  us_customary: "US customary",
  metric: "Metric",
  uk: "UK imperial",
} as const;
const FROM = {
  override: "picked for this view",
  source: "as the recipe says",
  fallback: "because the recipe names none",
} as const;
const STATUS: Record<Way["status"], string> = {
  exact: "Worked out exactly",
  estimated: "An estimate",
  conflict: "The sources disagree",
  unavailable: "Could not be worked out",
};

/** The server leaves out what a source does not say. */
export const said = (amount: unknown) => amountWords(amount as Amount);

/** The server's name for what a cup of a food typically weighs. */
const TYPICAL = "typical-weight";
type Fact = Reply<"ConversionFact">;

function TypicalWeight({ fact }: { fact: Fact }) {
  return (
    <p>
      Typical weight: {said(fact.from_amount)} is about {said(fact.to_amount)}.
      The figure is from USDA, the US food agency. If you save what yours
      weighs, that counts instead.
    </p>
  );
}

/** How an amount came to its unit, with every source that it rests on. */
export function Evidence({ way }: { way: Way }) {
  const typical = way.evidence?.find(({ id }) => id === TYPICAL);
  const others = (way.evidence ?? []).filter((each) => each !== typical);
  return (
    <div className="grid gap-1">
      <p>
        {STATUS[way.status]}
        {way.reason && ". " + way.reason}
      </p>
      {typical && <TypicalWeight fact={typical} />}
      {others.length > 0 && (
        <ul className="grid list-disc gap-1 pl-5">
          {others.map((each) => (
            <li key={each.id}>
              {each.from_amount &&
                each.to_amount &&
                `${said(each.from_amount)} = ${said(each.to_amount)}. `}
              {each.source}, {each.certainty}
              {each.context && ", " + each.context}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** What is saved for a food of a line, before any other unit. */
function readAs(food: string, choice: Choice | undefined) {
  const amount = choice && amountWords(choice.amount);
  if (!amount) return `No amount of ${food} is saved for this line`;
  if (!choice.substitution) return `This line is read as ${amount} of ${food}`;
  const { requested_amount, requested_food } = choice.substitution;
  const asked = [amountWords(requested_amount), requested_food]
    .filter(Boolean)
    .join(" of ");
  return `The recipe asks for ${asked}. This line uses ${amount} of ${food} instead`;
}

/** Where the amounts of a line come from. */
export function HowWorkedOut({
  line,
  amounts: { answer },
}: {
  line: Line;
  amounts: LineAmounts;
}) {
  const choices = (line.interpretation?.requirements ?? []).flatMap(
    (need) => need.choices,
  );
  if (!answer) return <p className="text-quiet">Nothing was worked out yet.</p>;
  return (
    <>
      {answer.amounts.map((each) => {
        const written = choices.find((choice) => choice.id === each.id);
        const ways = each.ways.flatMap(({ resolution }) => resolution ?? []);
        const [way] = ways;
        const typical = each.ways.find((shown) => shown.typical_weight);
        return (
          <div key={each.id} className="grid gap-1">
            <p>
              {readAs(each.food, written)}
              {written?.basis && written.basis !== "consumption"
                ? `, ${written.basis === "purchase" ? "as bought" : "the usable part"}`
                : ""}
              .
            </p>
            {way ? (
              <Evidence way={way} />
            ) : (
              <p>
                Other units of the same kind need no other source. They are
                rounded for reading.
              </p>
            )}
            {typical && !way?.evidence?.some(({ id }) => id === TYPICAL) && (
              <TypicalWeight fact={typical.typical_weight!} />
            )}
          </div>
        );
      })}
      {answer.convention && (
        <p>
          Cups and spoons: {CONVENTIONS[answer.convention.convention]},{" "}
          {FROM[answer.convention.basis]}.
        </p>
      )}
    </>
  );
}
