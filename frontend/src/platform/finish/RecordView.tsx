import { useEffect, useId, useState } from "react";
import { stateWords } from "../foodState";
import type { Reply } from "../api";
import { partName } from "../cooking/cooks";
import { useLoad } from "../pages/useLoad";
import { Problem } from "../parts/Section";
import { Failed, Loading } from "../parts/States";
import { usePanelRequest } from "../usePanelRequest";
import { measured, readable, toNumber } from "../readableAmount";
import { Button } from "../parts/Button";
import { useUndoCook } from "./UndoCooks";
import {
  cookedOn,
  dayOf,
  FACES,
  failedWords,
  listOf,
  NOT_PLANNED,
  portionsWords,
  wentTo,
  whyWords,
  type CookRecord,
} from "./words";

type RecordLine = Reply<"CookRecordLine">;
type Balance = Reply<"UnusedStock">;

/** The form and package that tell one balance of a food from another. */
const kindOf = (balance: { state: string; basis: string }) =>
  [stateWords(balance.state), balance.basis]
    .filter(Boolean)
    .map((detail) => ` (${detail})`)
    .join("");

/** Stock of the food that a short line could not use, so that nobody takes it for none. */
export const unusedText = ({ unused }: { unused: Balance[] }, then = false) =>
  (then
    ? "In stock then, but not used for this: "
    : "In stock but not used for this: ") +
  unused
    .map(
      (each) =>
        measured(each.value, each.unit) +
        kindOf(each) +
        (each.stale ? ` (${then ? "needed" : "needs"} a new count)` : ""),
    )
    .join(", ");

export const TooManyLinks = () => (
  <p>
    This meal links to too many recipes to work out, so nothing leaves stock for
    any linked recipe.
  </p>
);

/** Portions that go straight from a batch of this meal into a dish or another batch. */
export function FreshPortions({
  fresh,
  nameOf,
}: {
  fresh: Array<Reply<"BatchPortion">>;
  nameOf: (scope: string) => string;
}) {
  if (!fresh.length) return null;
  return (
    <ul className="grid gap-1 py-2">
      {fresh.map((each, index) => (
        <li key={index}>
          <span className="font-bold">{each.label}</span>{" "}
          {measured(each.amount, each.unit)} comes from {nameOf(each.batch_id)},
          made in this cook, so nothing leaves stock for it.
        </li>
      ))}
    </ul>
  );
}

/** What each dish and batch of a record is called. */
const namesIn = ({ scopes }: Pick<CookRecord, "scopes">) =>
  Object.fromEntries(
    scopes.map((scope) => [
      scope.scope_id,
      // Its dish can be in another record.
      scope.batch_id && !scopes.some((each) => each.scope_id === scope.dish_id)
        ? `${scope.title} for ${scope.dish_title}`
        : partName(scopes, scope),
    ]),
  );

/** One cook as it was recorded: how it was, and what left stock. */
export function RecordView({
  record,
  names = namesIn(record),
  answers = true,
}: {
  record: CookRecord;
  names?: Record<string, string>;
  /** Whether to say how each dish was. */
  answers?: boolean;
}) {
  const nameOf = (scope: string) => names[scope] ?? "another part of this meal";
  const today = dayOf(Date.now());
  const several = record.scopes.length > 1;
  return (
    <div className="grid gap-3">
      {!record.deducted && (
        <p>This cook did not lower stock by what was used.</p>
      )}
      {record.expansion.problem && <TooManyLinks />}
      {record.scopes.map((scope) => (
        <section
          key={scope.scope_id}
          aria-label={nameOf(scope.scope_id)}
          className="grid gap-1"
        >
          {several && (
            <h3 className="text-lg font-bold">{nameOf(scope.scope_id)}</h3>
          )}
          {answers && scope.rating && <p>{FACES[scope.rating]}</p>}
          {answers && scope.note && <p>Note: {scope.note}</p>}
          {scope.lines.length ? (
            <ul className="divide-y divide-line">
              {scope.lines.map((line) => (
                <li key={line.line_id} className="py-2">
                  <Recorded line={line} />
                </li>
              ))}
            </ul>
          ) : (
            <p>It used nothing from stock.</p>
          )}
          <FreshPortions fresh={scope.fresh} nameOf={nameOf} />
          {scope.batch_id && <Made output={scope.output} />}
        </section>
      ))}
      {!!record.ran_out?.length && (
        <section aria-label="What ran out">
          <p>
            Ran out:{" "}
            {record.ran_out
              .map(
                ({ food, shopping_item_id: added }) =>
                  food +
                  (added
                    ? " (added to Shopping)"
                    : " (was already on the list)"),
              )
              .join(", ")}
          </p>
          <div className="text-sm text-quiet">
            {record.ran_out.map((gone) => (
              <Emptied key={gone.food_id} gone={gone} />
            ))}
          </div>
        </section>
      )}
      {!!record.leftovers?.length && (
        <ul>
          {record.leftovers.map((rest) => (
            <li key={rest.scope_id ?? ""}>
              Leftovers of{" "}
              {rest.scope_id ? nameOf(rest.scope_id) : "the whole meal"}:{" "}
              {portionsWords(rest.portions)}
              {rest.planned_meal_id
                ? " for " + wentTo(rest, today)
                : rest.problem && `. ${NOT_PLANNED[rest.problem]}`}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** What running out did to stock then. Stock can have more of it by now. */
function Emptied({ gone }: { gone: Reply<"RanOut"> }) {
  const { food, mode, stock_changes: changes } = gone;
  if (mode === "presence")
    return !!changes.length && <p>Stock of {food} was set to out</p>;
  return changes
    .filter(({ before }) => toNumber(before))
    .map((change) => (
      <p key={change.id}>
        Stock of {food}
        {kindOf(change)} went from {measured(change.before, change.unit)} to{" "}
        {measured(change.after, change.unit)}
      </p>
    ));
}

function Recorded({ line }: { line: RecordLine }) {
  const { food, original, unit, requested, actual, changes, note } = line;
  const less = requested !== null && toNumber(actual) < toNumber(requested);
  const short = !changes.length || less;
  // All that is left of an estimated balance is an estimate, whatever the line asks for. So is what a
  // volume gives a line in grams.
  const about = less
    ? changes.some(
        (change) =>
          change.before_estimated || (line.estimated && change.unit !== unit),
      )
    : line.amount_estimated;
  return (
    <>
      <p>
        <span className="font-bold">{food}</span>{" "}
        {changes.length
          ? (about ? "about " : "") + measured(actual, unit)
          : "took nothing"}
        {line.estimated && !!changes.length && ", an estimate"}
      </p>
      <div className="text-sm text-quiet">
        {original !== food && <p>The recipe says: {original}</p>}
        {changes.map((change) => (
          <p key={change.id}>
            Stock{kindOf(change)} went from{" "}
            {change.before_estimated && "about "}
            {measured(change.before, change.unit)} to{" "}
            {change.estimated && "about "}
            {measured(change.after, change.unit)}
          </p>
        ))}
        {short && <p>{whyWords(line.reason, !changes.length)}</p>}
        {line.unused.length > 0 && <p>{unusedText(line, true)}</p>}
        {note && <p>Note: {note}</p>}
      </div>
    </>
  );
}

function Made({ output }: { output: Reply<"MadeOutput"> | null }) {
  if (!output)
    return <p>Nobody wrote down how much it made, so none went in stock.</p>;
  const { unit, credit } = output;
  const of = (amount: string) => measured(amount, unit);
  return (
    <p>
      Made {of(output.actual_amount)}: {of(output.used_amount)} used,{" "}
      {of(output.retained_amount)} kept and {of(output.discarded_amount)} thrown
      away.{" "}
      {credit
        ? `${credit.food}${credit.new_food ? " (a new food)" : ""} in stock went from ${readable(credit.before, credit.unit)} to ${measured(credit.after, credit.unit)}.`
        : "None went in stock."}
    </p>
  );
}

/** “this cook”, or the dishes that this record is about while the others are in no record or another. */
const whatOf = (
  { scopes }: CookRecord,
  names: Record<string, string> | undefined,
) =>
  names && scopes.length < Object.keys(names).length
    ? listOf(scopes.map(({ scope_id }) => names[scope_id]))
    : "this cook";

/** Reads one record and shows it. With `said` it begins with who finished the cook and when. */
export function RecordOf({
  id,
  names,
  answers,
  said = false,
}: {
  id: string;
  names?: Record<string, string>;
  answers?: boolean;
  said?: boolean;
}) {
  const { state, data, error, again } = useLoad((read) =>
    read<CookRecord>("/cook-records/meals/" + encodeURIComponent(id)),
  );
  if (data)
    return (
      <div className="grid gap-3">
        {said && (
          <p className="text-xl leading-snug font-bold">
            {data.recorded_by} finished {whatOf(data, names)} on{" "}
            {cookedOn(data.created_at, dayOf(Date.now()))}
          </p>
        )}
        <RecordView record={data} names={names} answers={answers} />
      </div>
    );
  if (state === "loading") return <Loading words="Loading what was used…" />;
  return (
    <Failed title="What was used could not load." onRetry={() => void again()}>
      <p>{error || "It is no longer there."}</p>
    </Failed>
  );
}

/** Takes a cook back, or says why the server would refuse that. */
export function UndoCook({ id, name }: { id: string; name: string }) {
  const undo = useUndoCook();
  const why = useId();
  const { busy, run } = usePanelRequest();
  const { read } = usePanelRequest();
  const [check, setCheck] = useState<Reply<"UndoCheck"> | null>(null);
  const [failed, setFailed] = useState("");
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    let on = true;
    setFailed("");
    read<Reply<"UndoCheck">>(
      `/cook-records/meals/${encodeURIComponent(id)}/undo/preview`,
      {},
    ).then(
      (found) => on && found && setCheck(found),
      (e: unknown) => on && setFailed(failedWords(e)),
    );
    return () => {
      on = false;
    };
  }, [read, id, asked]);
  if (failed)
    return (
      <div className="grid justify-items-start gap-2">
        <Problem>
          Nobody can tell yet whether this can be undone. {failed}
        </Problem>
        <Button onClick={() => setAsked(asked + 1)}>Check again</Button>
      </div>
    );
  if (!check) return <p role="status">Checking whether this can be undone…</p>;
  if (check.problem) return <p>{check.reason}</p>;
  return (
    <div className="grid justify-items-start gap-2">
      <p id={why} className="text-sm text-quiet">
        Undo puts the stock back and opens the cook again.
        {check.kept.map((each) => ` ${each.name}: ${each.reason}.`)}
      </p>
      <Button
        aria-describedby={why}
        busy={busy && "Taking it back…"}
        onClick={() => void run(() => undo(id))}
      >
        Undo<span className="sr-only"> the cook of {name}</span>
      </Button>
    </div>
  );
}
