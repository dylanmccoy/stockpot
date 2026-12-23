import { useCallback, useEffect, useState } from "react";
import {
  scopeNames,
  startedAt,
  type CookRecord,
  type CookRecordSummary,
  type RecordLine,
} from "./cookSessionApi";
import { readable } from "./readableAmount";
import { usePanelRequest } from "./usePanelRequest";
import "./MealRecord.css";

/** An amount with its unit. Counted things need none. */
export const measured = (amount: string, unit: string | null) =>
  readable(amount, unit) + (unit && unit !== "unit" ? " " + unit : "");

/** The form and package that tell one balance of a food from another. */
export const kept = (balance: { state: string; basis: string }) =>
  [balance.state, balance.basis]
    .filter(Boolean)
    .map((detail) => ` (${detail})`)
    .join("");

/** Stock of the food that a short line could not use, so that nobody takes it for none. */
export const unusedText = ({ unused }: Pick<RecordLine, "unused">) =>
  "In stock but not used for this line: " +
  unused
    .map(
      (each) =>
        measured(each.value, each.unit) +
        kept(each) +
        (each.stale ? " (waiting for a new count)" : ""),
    )
    .join(", ");

function Recorded({ line }: { line: RecordLine }) {
  return (
    <li>
      <strong>{line.food}</strong>
      {line.original !== line.food && <> · {line.original}</>}
      {line.kind === "prepared" && <> · Prepared portion</>}
      {line.requested !== null && (
        <>
          {" "}
          · Requested {measured(line.requested, line.unit)} · Taken{" "}
          {measured(line.actual, line.unit)}
        </>
      )}
      {line.changes.map((change) => (
        <span key={change.id}>
          {" "}
          · Stock{kept(change)} {measured(change.before, change.unit)} →{" "}
          {measured(change.after, change.unit)}
        </span>
      ))}{" "}
      · {line.reason}
      {line.unused.length > 0 && <> · {unusedText(line)}</>}
      {line.estimated && line.changes.length > 0 && <> · Estimated</>}
      {line.note && <> · Note: {line.note}</>}
    </li>
  );
}

/** One recorded meal: what every dish and batch asked for and took from stock. */
export function MealRecord({
  id,
  saved = null,
  names,
  nested = false,
}: {
  id: string;
  /** The record, when this device just made it. */
  saved?: CookRecord | null;
  names?: Record<string, string>;
  /** Shown below a heading of level 4. */
  nested?: boolean;
}) {
  const [found, setFound] = useState<CookRecord | null>(null);
  const { read, run, busy, error } = usePanelRequest();
  const record = saved?.id === id ? saved : found?.id === id ? found : null;
  const load = useCallback(
    () =>
      run(async () => {
        const data = await read<CookRecord>(
          "/cook-records/meals/" + encodeURIComponent(id),
        );
        if (data) setFound(data);
      }),
    [id, read, run],
  );
  const missing = !record;
  useEffect(() => {
    if (missing) void load();
  }, [missing, load]);
  if (!record)
    return (
      <>
        {busy && <p role="status">Loading the cook record…</p>}
        {error && (
          <>
            <p role="alert">The cook record could not be loaded. {error}</p>
            <button type="button" disabled={busy} onClick={() => void load()}>
              Load the cook record again
            </button>
          </>
        )}
      </>
    );
  const named = names ?? scopeNames(record.scopes);
  const [Title, Part] = nested
    ? (["h5", "h6"] as const)
    : (["h3", "h4"] as const);
  return (
    <section aria-label="Cook record" className="meal-record">
      <Title>Cook record</Title>
      <p>
        {record.meal_name && record.meal_name + " · "}Recorded{" "}
        {startedAt(record.created_at)} by {record.recorded_by}.
        {!record.deducted && " Nothing was taken from stock."}
      </p>
      {record.expansion.problem && <TooManyLinks />}
      {record.scopes.map((scope) => (
        <section key={scope.scope_id} aria-label={named[scope.scope_id]}>
          <Part>{named[scope.scope_id]}</Part>
          {scope.lines.length ? (
            <ul>
              {scope.lines.map((line) => (
                <Recorded key={line.line_id} line={line} />
              ))}
            </ul>
          ) : (
            <p>It uses nothing from stock.</p>
          )}
        </section>
      ))}
    </section>
  );
}

/** The recorded meals that used one recipe, as a dish or linked. Each opens its whole record. */
export function MealHistory({ recipeId }: { recipeId: string }) {
  const [meals, setMeals] = useState<CookRecordSummary[]>([]);
  const [open, setOpen] = useState("");
  const [all, setAll] = useState(false);
  const { read, run, busy, error } = usePanelRequest();
  const load = useCallback(
    () =>
      run(async () => {
        const data = await read<{ cook_records: CookRecordSummary[] }>(
          "/cook-records/meals?recipe_id=" + encodeURIComponent(recipeId),
        );
        if (data) setMeals(data.cook_records);
      }),
    [recipeId, read, run],
  );
  useEffect(() => {
    void load();
  }, [load]);
  if (!meals.length && !error) return null;
  return (
    <section aria-label="Meals cooked with this recipe">
      <h4>Meals cooked with this recipe</h4>
      {error && (
        <>
          <p role="alert">Recorded meals could not be loaded. {error}</p>
          <button type="button" disabled={busy} onClick={() => void load()}>
            Load recorded meals again
          </button>
        </>
      )}
      {(all ? meals : meals.slice(0, 10)).map((meal) => {
        const name = `${meal.meal_name ?? meal.dish_titles.join(", ")}, ${startedAt(meal.created_at)}`;
        return (
          <article key={meal.id}>
            <button
              type="button"
              aria-expanded={open === meal.id}
              onClick={() => setOpen(open === meal.id ? "" : meal.id)}
            >
              {name}
            </button>
            {open === meal.id && <MealRecord id={meal.id} nested />}
          </article>
        );
      })}
      {!all && meals.length > 10 && (
        <button type="button" onClick={() => setAll(true)}>
          Show {meals.length - 10} earlier meals
        </button>
      )}
    </section>
  );
}

export const TooManyLinks = () => (
  <p>
    This meal links to too many recipes to work out, so nothing is taken from
    stock for any linked recipe.
  </p>
);
