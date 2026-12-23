/** The dishes and batches of a meal in words, as the screen and the printed sheet share them. */
import { amount, idIn, type Part, type Portion } from "./mealGraph";
import { typedAmount } from "./readableAmount";
import { RecipeProse } from "./RecipeProse";
import type { StockWords } from "./stockWords";

export const portionText = (portion: Portion, stock: boolean) =>
  portion.text + (stock && portion.bought ? " · Short" : "");

/** The portions to name under each action of a combined diagram. */
export const remarksOf = (
  portions: Map<string, Portion[]>,
  stock: boolean,
): Map<string, string[]> =>
  new Map(
    [...portions].map(([id, told]) => [
      id,
      told.map((portion) => portionText(portion, stock)),
    ]),
  );

/** How much of each recipe the plan makes. */
export function Amounts({ parts }: { parts: Part[] }) {
  return (
    <ul aria-label="Planned amounts">
      {parts.map(({ key, owner, dish, batch }) => (
        <li key={key}>
          {owner} ·{" "}
          {!batch
            ? typedAmount(dish.scale) + "×"
            : batch.total && !batch.problem
              ? "makes " + amount(batch.total, batch.unit)
              : "amount not worked out"}
        </li>
      ))}
    </ul>
  );
}

/** One dish or batch in full, with its planned amounts and where its linked portions go. */
export function PartProse({
  part,
  stock = null,
  level,
}: {
  part: Part;
  stock?: StockWords | null;
  level: 3 | 5;
}) {
  const { problem, uses, gives } = part;
  return (
    <>
      {problem && (
        <p>
          Not worked out. {problem} Amounts are as the recipe writes them, not
          what to use here.
        </p>
      )}
      {[...gives, ...uses].map((portion, i) => (
        <p key={i} className="reading-remark">
          {portionText(portion, !!stock)}
        </p>
      ))}
      <RecipeProse
        document={part.document}
        notes={part.notes}
        scaled={part.scaled}
        scale={(part.batch ?? part.dish).scale ?? "1"}
        changedResults={(part.batch ?? part.dish).changed_results}
        stepNotes={part.stepNotes}
        level={level}
        lineExtra={(line) =>
          line.id &&
          stock?.lines.get(idIn(part.key, line.id))?.map((text, i) => (
            <span key={i} className="reading-stock">
              {text}
            </span>
          ))
        }
      />
    </>
  );
}
