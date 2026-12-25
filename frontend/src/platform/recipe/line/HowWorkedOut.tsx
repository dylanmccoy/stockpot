import type { Line, Reply } from "../../api";
import type { Amount } from "../../IngredientReview";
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
const said = (amount: unknown) => amountWords(amount as Amount);

/** How an amount came to its unit, with every source that it rests on. */
export function Evidence({ way }: { way: Way }) {
  return (
    <div className="grid gap-1">
      <p>
        {STATUS[way.status]}
        {way.reason && ". " + way.reason}
      </p>
      {!!way.evidence?.length && (
        <ul className="grid list-disc gap-1 pl-5">
          {way.evidence.map((each) => (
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
        return (
          <div key={each.id} className="grid gap-1">
            <p>
              The recipe says{" "}
              {(written && amountWords(written.amount)) || "no amount"} of{" "}
              {each.food}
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
