import type { Reply } from "../api";
import { useMode } from "../mode";
import { useLoad } from "../pages/useLoad";
import { Button } from "../parts/Button";
import { Failed, Loading } from "../parts/States";
import { stockAction } from "../stockLevels";
import { isHeld, type Fix } from "./Fix";
import { newChange } from "./useCorrections";
import { balanceAt, levelBalance } from "./units";
import { balanceWords, MODES } from "./words";

type Entry = Reply<"StockEntry">;
const CAN_UNDO = ["add", "remove", "recalibrate"];
const DID: Record<string, string> = {
  add: "Added",
  remove: "Removed",
  recalibrate: "Counted",
  reverse: "Undone",
  mode: "Tracked another way",
};
const when = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
const capital = (words: string) =>
  words.charAt(0).toUpperCase() + words.slice(1);

const didWords = ({ action, unit }: Entry) =>
  action === "recalibrate" && unit === "presence"
    ? "Set"
    : (DID[action] ?? capital(stockAction(action)));
const valueWords = (entry: Entry, value: string, estimated: number) =>
  entry.unit === "mode"
    ? ((MODES as Record<string, string>)[value] ?? value)
    : balanceWords({ ...entry, value, estimated });

/** What was there before it is not known. The server says 0. */
const isFirstCount = ({ action, unit, version }: Entry) =>
  action === "recalibrate" && unit !== "presence" && version === 1;

/** The server ends the reason of a cook or a purchase with its ID. */
const withoutId = (reason: string) =>
  reason.replace(/ [0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, "");

/** Every change to the stock of a food, newest first, each with a way to take it back. */
export function FoodHistory(fix: Fix) {
  const { food, corrections } = fix;
  const { dev } = useMode();
  const { state, data, error, again } = useLoad(
    async (read) =>
      (
        await read<Reply<"StockHistory">>(
          "/stock/history/" + encodeURIComponent(food.id),
        )
      )?.changes ?? null,
    // Read again once its stock is another.
    {
      key: [
        food.mode,
        ...food.balances.map(({ unit, version }) => unit + version),
      ].join(" "),
    },
  );
  const held = isHeld(fix);
  const change = corrections.entries[food.id]?.change;
  const undo = (entry: Entry) => {
    const balance =
      entry.unit === "presence" ? levelBalance(food) : balanceAt(food, entry);
    void corrections.send(
      newChange(
        food,
        {
          action: "reverse",
          reverse_id: entry.id,
          version: balance?.version ?? 0,
          unit: entry.unit,
          state: entry.state,
          basis: entry.basis,
        },
        { kind: "undo", of: entry.id },
      ),
    );
  };
  return (
    <>
      {state === "loading" && <Loading words="Loading the history…" />}
      {error && (
        <Failed
          title="The history could not load."
          onRetry={() => void again()}
        >
          <p>{error}</p>
        </Failed>
      )}
      {data && !data.length && <p>Nothing has changed its stock yet.</p>}
      {!!data?.length && (
        <ol aria-label={"History of " + food.name} className="grid gap-3">
          {data.map((entry) => {
            const did = didWords(entry);
            const undoing =
              change?.saves.kind === "undo" && change.saves.of === entry.id;
            return (
              <li
                key={entry.id}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-line pt-2"
              >
                <div className="grow basis-40">
                  <p>
                    <b className="font-semibold">{did}</b>{" "}
                    {!isFirstCount(entry) &&
                      valueWords(
                        entry,
                        entry.before_value,
                        entry.before_estimated,
                      ) + " → "}
                    {valueWords(entry, entry.after_value, entry.estimated)}
                  </p>
                  <p className="text-sm text-quiet">
                    {entry.actor}, {when.format(new Date(entry.created_at))}
                    {entry.reason &&
                      ` · ${dev ? entry.reason : withoutId(entry.reason)}`}
                    {entry.reversed_by && " · Taken back"}
                  </p>
                </div>
                {!entry.reversed_by && CAN_UNDO.includes(entry.action) && (
                  <Button
                    disabled={
                      held && !(undoing && !corrections.sending.has(food.id))
                    }
                    busy={
                      undoing && corrections.sending.has(food.id) && "Undoing…"
                    }
                    // The same press again sends the same request.
                    onClick={() =>
                      undoing ? void corrections.send(change) : undo(entry)
                    }
                  >
                    Undo
                    <span className="sr-only">
                      : {did} {when.format(new Date(entry.created_at))}
                    </span>
                  </Button>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </>
  );
}
