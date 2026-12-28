import type { Reply } from "../api";
import { useMode } from "../mode";
import { useSteadyLoad } from "../recipes/useSteadyLoad";
import { Button } from "../parts/Button";
import { Failed, Loading } from "../parts/States";
import { drawInPlace } from "../steadyPage";
import { stockAction } from "../stockLevels";
import { isHeld, type Fix } from "./Fix";
import { newChange } from "./useCorrections";
import { balanceAt, levelBalance } from "./units";
import { balanceWords, MODES, NEEDS_COUNT } from "./words";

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
/** What it was and what it is now. A first amount has nothing before it, and an undo can leave none. */
function changeWords(entry: Entry) {
  const { before_said, before_value, before_estimated, after_said } = entry;
  const before =
    before_said && valueWords(entry, before_value, before_estimated);
  const after = after_said
    ? valueWords(entry, entry.after_value, entry.estimated)
    : NEEDS_COUNT;
  return before ? `${before} → ${after}` : after;
}

/** The server ends the reason of a cook or a purchase with its ID. */
const withoutId = (reason: string) =>
  reason.replace(/ [0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, "");

/**
 * Every change to the stock of a food, newest first, each with a way to take it back. An undo is a
 * change too and comes at the top. The row that was pressed stays where it is meanwhile, so whoever
 * taps twice takes no other change back.
 */
export function FoodHistory(fix: Fix) {
  const { food, corrections, room } = fix;
  const { dev } = useMode();
  const { data, problem, retry } = useSteadyLoad(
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
      room,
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
      {!data && !problem && <Loading words="Loading the history…" />}
      {problem && (
        <Failed
          title="The history could not load."
          onRetry={() => void retry()}
        >
          <p>{problem}</p>
        </Failed>
      )}
      {data && !data.length && <p>Nothing has changed its stock yet.</p>}
      {!!data?.length && (
        <ol
          aria-label={"History of " + food.name}
          data-rooms
          className="grid gap-3"
        >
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
                    <b className="font-semibold">{did}</b> {changeWords(entry)}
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
                    // What went wrong before goes with it, from above the list.
                    onClick={() =>
                      drawInPlace(
                        () =>
                          undoing ? void corrections.send(change) : undo(entry),
                        room.current,
                      )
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
