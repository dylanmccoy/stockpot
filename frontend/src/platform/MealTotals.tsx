import type { ComponentProps, ReactNode } from "react";
import { stateWords } from "./foodState";
import type { Contribution, MealPreview, Need, Totals } from "./mealApi";
import { pathNames } from "./PlanBatches";
import { PreparedBalances } from "./PreparedStock";
import { readable, readableAdjustment } from "./readableAmount";
import { Card } from "./parts/Card";
import { More } from "./parts/More";

const REQUIRED = {
  ready: "Everything the dinner needs is on hand.",
  short: "Short: some of what the dinner needs is missing.",
  uncertain: "Uncertain: something the dinner needs is not settled yet.",
};
const OPTIONAL = {
  short: "Some optional ingredients are missing.",
  uncertain: "Some optional ingredients are not settled yet.",
};

/** Household units such as kg read as decimals too. */
const rounded = (value: string, unit: string | null) =>
  readable(value, unit && /^([km]?g|m?l)$/.test(unit) ? "g" : unit);
const amount = (value: string, unit: string | null) =>
  rounded(value, unit) + (unit && unit !== "unit" ? " " + unit : "");
const range = ([low, high]: [string, string], unit: string | null) =>
  low === high
    ? amount(low, unit)
    : rounded(low, unit) + "–" + amount(high, unit);

/** What one line lacks, or nothing when stock covers it. */
export function uncovered(share: Contribution): string {
  const { unit } = share;
  if (!share.shortfall && /^(unknown|unresolved)$/.test(share.status))
    return " · stock unknown";
  if (!share.shortfall || share.shortfall === "0") return "";
  const about =
    share.amount_estimated || share.shortfall_estimated ? "about " : "";
  const most = amount(share.shortfall, unit);
  if (share.shortfall_min === share.shortfall)
    return ` · ${about}${most} not covered`;
  return share.shortfall_min === "0"
    ? ` · up to ${about}${most} not covered`
    : ` · ${about}${rounded(share.shortfall_min, unit)}–${most} not covered`;
}

/** What one line asks for, in the author's words when it has no measured amount. */
export const shareText = (share: Contribution) =>
  (share.needed
    ? (share.amount_estimated ? "about " : "") + range(share.needed, share.unit)
    : share.original) +
  (share.optional ? " · Optional" : "") +
  uncovered(share);

/** Stock for a line with no amount to compare. */
const PRESENCE: Record<string, string> = { out: "Out", low: "Running low" };

/** How much of a need is missing for certain, or might be. Null when nobody can tell. */
export function lacking(need: Need): string | null {
  const told = need.accounting ?? need;
  const say = (value: string) => amount(value, told.unit);
  const least = told.shortfall_min ?? "0";
  // Stock or a conversion can be an estimate, and so is what it leaves missing.
  const about = told.estimated || need.shortfall_estimated ? "about " : "";
  if (need.status === "unknown")
    return told.shortfall && told.shortfall !== "0"
      ? `up to ${about}${say(told.shortfall)}`
      : null;
  if (least === "0") return null;
  if (told.shortfall === null) return `at least ${about}${say(least)}`;
  return told.shortfall === least
    ? about + say(least)
    : `${about}${say(least)} to ${say(told.shortfall)}`;
}

/** What a need lacks. Only what is certainly missing reads as short. */
function missing(need: Need): string {
  const amounts = lacking(need);
  if (need.status === "sufficient")
    return need.estimated ? "Covered, going by an estimate" : "Covered";
  if (need.status === "available") return "On hand, amount not checked";
  if (need.status === "low") return "Running low, amount not checked";
  if (need.status === "unknown")
    return amounts
      ? `Stock uncertain · ${amounts} short`
      : // It is enough only if the estimate is right.
        need.estimated && need.shortfall === "0"
        ? "Close to what is needed, so check it"
        : "Stock unknown";
  return amounts ? `Short ${amounts}` : "Short, amount unknown";
}

/** The dinner's needs as of one request. Read only: the editor owns the plan. */
export function MealTotals({
  result,
  names,
  current,
}: {
  result: MealPreview;
  /** Each dish as the editor calls it, by its ID when the totals were worked out. */
  names: Record<string, string>;
  /** Whether the plan is still the one these totals are for. */
  current: boolean;
}) {
  return (
    <section
      data-ui
      aria-label="Meal totals"
      className="grid gap-3 wrap-anywhere"
    >
      <h3 className="text-xl font-bold">Meal totals</h3>
      {!current && (
        <Notice role="status">
          Out of date: the plan was changed or saved after these totals were
          worked out.
        </Notice>
      )}
      {result.plan ? (
        <Worked plan={result.plan} names={names} />
      ) : (
        <p>
          Stock was not checked, because the meal is not ready. Repair or omit
          the dishes it names first.
        </p>
      )}
    </section>
  );
}

const Notice = (props: ComponentProps<typeof Card>) => (
  <Card tone="notice" {...props} className="p-3" />
);
const SUB = "pt-2 text-lg font-bold";

function Worked({
  plan,
  names,
}: {
  plan: Totals;
  names: Record<string, string>;
}) {
  const dishes = new Map(plan.dishes.map((dish) => [dish.dish_id, dish]));
  const from = (share: { dish_id: string; batch_id?: string | null }) => {
    const batch = dishes
      .get(share.dish_id)
      ?.batches?.find((b) => b.batch_id === share.batch_id);
    return names[share.dish_id] + (batch ? `, for its ${batch.title}` : "");
  };
  const warning = (found: Totals["warnings"][number]): ReactNode => {
    if (found.code === "unresolved_line")
      return `“${found.text}” is not read as an ingredient, so it is not counted.`;
    if (found.code === "unread_part")
      return `“${found.fragments?.join("”, “")}” in “${found.text}” was not read. Check this line yourself.`;
    if (found.code === "unverified_substitute")
      return `${found.text}: check this substitute yourself. Stock cannot confirm it.`;
    if (found.code === "pending_scale")
      return `“${found.text}” is not counted until you confirm its amount.`;
    const uses = dishes.get(found.dish_id)?.uses ?? [];
    const name = pathNames(uses).get(JSON.stringify(found.path));
    return `${name ?? "A linked recipe"} is not worked out, so its ingredients are not counted.`;
  };
  // Lines with no amount to add up, which no total shows.
  const unmeasured = plan.suggestions.filter(
    (entry) =>
      entry.requirements.length &&
      entry.contributions.every((share) => !share.needed),
  );
  const adjusted = plan.dishes.filter((dish) => dish.adjustments.length);
  return (
    <>
      <p role="status" className="font-semibold">
        {REQUIRED[plan.required]}
      </p>
      {plan.optional !== "ready" && <p>{OPTIONAL[plan.optional]}</p>}
      <p className="text-quiet">
        Planned only. Nothing is reserved or taken from stock.
      </p>
      {plan.expansion.problem && (
        <Notice>
          This meal links too many recipes, or links them too deeply, so no
          linked recipe is counted. The totals are incomplete.
        </Notice>
      )}
      {plan.search_limited && (
        <Notice>
          Some lines compete for the same stock in more ways than were compared.
          Those not covered read as uncertain.
        </Notice>
      )}
      {!!plan.warnings.length && (
        <>
          <h4 className={SUB}>Needs your review</h4>
          <ul className="grid gap-1">
            {plan.warnings.map((found, i) => (
              <li key={i}>
                {warning(found)} ({from(found)})
              </li>
            ))}
          </ul>
        </>
      )}
      <h4 className={SUB}>Combined needs</h4>
      {plan.needs.length ? (
        <ul aria-label="Combined needs">
          {plan.needs.map((need, i) => (
            <NeedRow key={i} need={need} from={from} />
          ))}
        </ul>
      ) : (
        <p>No measured ingredients.</p>
      )}
      {!!unmeasured.length && (
        <>
          <h4 className={SUB}>No amount to add up</h4>
          <ul className="grid gap-1">
            {unmeasured.map((entry, i) => (
              <li key={i}>
                {entry.original} ({from(entry.contributions[0])}) ·{" "}
                {PRESENCE[entry.contributions[0].status] ?? "Stock unknown"}
              </li>
            ))}
          </ul>
        </>
      )}
      {!!plan.prepared_stock.length && (
        <PreparedBalances balances={plan.prepared_stock} />
      )}
      {adjusted.map((dish) => (
        <More
          key={dish.dish_id}
          title={"Amounts to use for " + names[dish.dish_id]}
        >
          <ul className="grid gap-1">
            {dish.adjustments.map((text, i) => (
              <li key={i}>{readableAdjustment(text)}</li>
            ))}
          </ul>
        </More>
      ))}
    </>
  );
}

/** Whether what leaves stock for a need is an estimate. */
function takesAbout(need: Need): boolean {
  const told = need.accounting ?? need;
  if (!told.shortfall || told.shortfall === "0") return told.estimated;
  // It takes all that is left. That is exact, unless something outside this need took an estimate before.
  return (
    need.contributions.some((share) => share.shortfall_estimated) &&
    !need.contributions.some(
      (share) => share.amount_estimated && !share.shortfall_estimated,
    )
  );
}

function NeedRow({
  need,
  from,
}: {
  need: Need;
  from: (share: Contribution) => string;
}) {
  const told = need.accounting ?? need;
  const detail = [stateWords(need.state), need.basis]
    .filter(Boolean)
    .join(", ");
  return (
    <li className="border-t border-line py-3">
      <p>
        <strong className="font-bold">
          {need.food}
          {detail && ` (${detail})`}
        </strong>{" "}
        ·{" "}
        {told.needed
          ? (told.estimated ? "about " : "") +
            range(told.needed, told.unit) +
            " needed"
          : "amounts that cannot be added up"}
        {told.allocated && told.allocated !== "0" && (
          <>
            {" "}
            · {takesAbout(need) && "about "}
            {amount(told.allocated, told.unit)} from stock
          </>
        )}
      </p>
      <p className={need.status === "sufficient" ? undefined : "font-semibold"}>
        {missing(need)}
        {!need.food_id && " · No food is linked"}
      </p>
      <ul className="text-sm text-quiet">
        {need.contributions.map((share, i) => (
          <li key={i}>
            {from(share)} · {shareText(share)}
          </li>
        ))}
      </ul>
    </li>
  );
}
