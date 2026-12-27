import type { Recipe } from "../../api";
import { stateWords } from "../../foodState";
import { NOT_WORKED_OUT, resultScale, sharesResult } from "../../planAmounts";
import { More } from "../../parts/More";
import {
  readable,
  readableAdjustment,
  readableDetail,
  readableFraction,
  readableText,
} from "../../readableAmount";
import { recorded } from "../../stockLevels";
import type { Plan, PlannedNeed } from "./choices";

// What only dev mode shows of a plan: how each amount came about.

const words = (parts: Array<string | false | null | undefined>) =>
  parts.filter(Boolean).join(" · ");

/** What stock has for one line, and what the line takes of it. */
export function StockDetails({
  plan,
  need,
}: {
  plan: Plan;
  need: PlannedNeed;
}) {
  const row = plan.stock_check?.rows.find(
    ({ requirement_id }) => requirement_id === need.id,
  );
  const amount = (raw: string) => readable(raw, row?.unit) + " " + row?.unit;
  return (
    <More title="Stock details">
      <p>
        {words([
          "Line: " + need.original,
          need.practical && "Practical amount: " + need.practical,
          ...need.details.map(readableDetail),
        ])}
      </p>
      {row && (
        <p>
          {words([
            row.food,
            row.needed &&
              "needs " +
                [...new Set(row.needed.map((n) => readable(n, row.unit)))].join(
                  "–",
                ) +
                " " +
                row.unit,
            row.allocated !== null && "takes " + amount(row.allocated),
            row.shortfall &&
              row.shortfall !== "0" &&
              "lacks " + amount(row.shortfall),
            row.approximate && "estimated",
            row.quantity_unverified && "only a level is known",
          ])}
        </p>
      )}
      <ul>
        {row?.stock_detail.map((balance, i) => (
          <li key={i}>
            Recorded {recorded(balance.value, balance.unit)}{" "}
            {stateWords(balance.state)} {balance.basis}
            {balance.stale
              ? " · needs a count"
              : balance.estimated
                ? " · estimated"
                : ""}
          </li>
        ))}
      </ul>
    </More>
  );
}

export function PlanDetails({ plan, recipe }: { plan: Plan; recipe: Recipe }) {
  return (
    <More title="How this is worked out">
      {plan.stock_check?.search_limited && (
        <p>Some competing choices need a look by hand.</p>
      )}
      {!!plan.prepared_stock?.length && (
        <section aria-label="Prepared stock">
          <h4 className="font-bold">Prepared stock</h4>
          <p className="text-sm text-quiet">
            Planned only. Stock changes at Finish, and not before.
          </p>
          <ul>
            {plan.prepared_stock.map((balance) => (
              <li
                key={[
                  ...[balance.food_id, balance.unit],
                  ...[balance.state, balance.basis],
                ].join("\n")}
              >
                {words([
                  balance.food,
                  `${readable(balance.recorded, balance.unit)} ${balance.unit} ${balance.basis} recorded${balance.estimated ? " (estimated)" : ""}`,
                  `${readable(balance.allocated, balance.unit)} ${balance.unit} planned here`,
                  `${readable(balance.remaining, balance.unit)} ${balance.unit} left`,
                  balance.held !== "0" &&
                    `${readable(balance.held, balance.unit)} ${balance.unit} held`,
                ])}
              </li>
            ))}
          </ul>
        </section>
      )}
      {plan.batches?.some(({ scale }) => scale) && (
        <section aria-label="Batches of linked recipes">
          <h4 className="font-bold">Batches of linked recipes</h4>
          <ul>
            {plan.batches.map(
              ({ batch_id, output_label, scale, yield: made }) =>
                scale &&
                made && (
                  <li key={batch_id}>
                    {output_label} · Scale {readableFraction(scale)} of a{" "}
                    {readable(made.amount, made.unit)} {made.unit} batch
                  </li>
                ),
            )}
          </ul>
        </section>
      )}
      {plan.engineering_inputs && (
        <section aria-label="Amounts of each action">
          <h4 className="font-bold">Amounts of each action</h4>
          <ul>
            {plan.engineering_inputs.map((item, i) => (
              <li key={i}>
                {item.action_label} · {item.source_label}{" "}
                {item.omitted
                  ? "left out"
                  : resultScale(plan, item.source_id) === null &&
                      sharesResult(recipe.document.engineering!, item)
                    ? NOT_WORKED_OUT
                    : readableFraction(
                        item.resolved_quantity ?? "Unknown quantity",
                      )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section aria-label="Planned steps">
        <h4 className="font-bold">Planned steps</h4>
        <ol className="grid gap-1">
          {plan.steps.map((step) => (
            <li key={step.id}>
              {step.planned_text}
              {step.adjustments?.map((text, i) => (
                <span key={i} className="block text-sm text-quiet">
                  {readableAdjustment(text)}
                </span>
              ))}
            </li>
          ))}
        </ol>
        <p className="text-sm text-quiet">
          Steps keep the words of the recipe. Compare them with the adjustments.
        </p>
      </section>
      {plan.adjustments.length > 0 && (
        <section aria-label="Adjustments">
          <h4 className="font-bold">Adjustments</h4>
          <ul>
            {plan.adjustments.map((text, i) => (
              <li key={i}>{readableAdjustment(text)}</li>
            ))}
          </ul>
        </section>
      )}
      {plan.unresolved.length > 0 && (
        <section aria-label="Not read">
          <h4 className="font-bold">Not read</h4>
          <ul>
            {plan.unresolved.map(({ text, fragments }, i) => (
              <li key={i}>
                {words([readableText(text), ...(fragments ?? [])])}
              </li>
            ))}
          </ul>
        </section>
      )}
    </More>
  );
}
