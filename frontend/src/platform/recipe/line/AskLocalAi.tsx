import { Button } from "../../parts/Button";
import { Problem } from "../../parts/Section";
import { Leaves } from "./Leaves";
import type { Comparison, Ranking } from "./useRanking";

const WAITING = {
  queued: "Waiting to be sent to the local AI.",
  sending: "Sending it to the local AI.",
  submitted: "The local AI is looking at it.",
};

/** What became of the question, in words. */
function said({ ranking, worker }: Comparison): string {
  if (!ranking) return "";
  const { state, problem, reason, result } = ranking;
  if (problem === "queue_unreachable" || problem === "poll_failed")
    return (
      "The local AI cannot be reached." +
      (worker.alive ? " Stockpot keeps trying." : "")
    );
  switch (state) {
    case "queued":
    case "sending":
    case "submitted":
      return WAITING[state];
    case "complete":
      if (result?.decision === "none")
        return "The local AI found no matching food. The line is unchanged.";
      if (result?.decision === "unknown")
        return "The local AI could not tell which food this is. The line is unchanged.";
      return "The local AI ranked these foods. Nothing is saved until you choose one.";
    case "uncertain":
      return "It is not sure that the local AI got this. Asking again may run it twice.";
    case "cancelled":
      return "The ranking was cancelled.";
    case "superseded":
      return "The recipe changed before this was sent.";
    default:
      return [
        problem === "invalid_result"
          ? "The answer of the local AI was not usable."
          : "The ranking failed.",
        reason,
      ]
        .filter(Boolean)
        .join(" ");
  }
}

/** Asks the local AI to order the foods of one choice, and shows what it answered. */
export function AskLocalAi({
  text,
  ranking,
  offered,
  alive,
  onGone,
}: {
  /** The words of the line. */
  text: string;
  ranking: Ranking;
  /** The server says that a ranking can be asked for. */
  offered: boolean;
  alive: boolean;
  /** Takes the focus when a button that had it goes. */
  onGone: () => void;
}) {
  const { view, unread, busy, error, ask, close } = ranking;
  const running = view?.ranking?.done === false;
  const working = view?.worker.alive ?? alive;
  const can = (view ? view.can_rank : offered) && working;
  const ranked =
    view?.ranking?.result?.decision === "ranked"
      ? (view.ranking.result.food_ids ?? [])
      : [];
  const gone = ranked.filter((id) => view?.unavailable[id]);
  if (!view && !can && !unread && !error) return null;
  return (
    <div className="grid justify-items-start gap-3">
      {unread && <p role="status">The ranking could not be loaded yet.</p>}
      {view?.ranking && <p role="status">{said(view)}</p>}
      {running && !working && (
        <p role="status">
          The part of Stockpot that asks the local AI is not running, so the
          ranking waits. You can still choose a food yourself.
        </p>
      )}
      {gone.map((id) => (
        <p key={id}>
          {view!.frozen.candidates.find((food) => food.food_id === id)?.name}{" "}
          cannot be chosen: {view!.unavailable[id]}
        </p>
      ))}
      {error && <Problem>{error}</Problem>}
      {can && (
        <>
          <p className="text-sm text-quiet">
            Ranking sends this line, its alternatives and the names of the foods
            above to the local AI queue on this computer, which may keep them.
          </p>
          <Leaves onGone={onGone}>
            <Button
              busy={busy && "Asking…"}
              aria-label={
                (view?.ranking ? "Retry ranking: " : "Rank with local AI: ") +
                text
              }
              onClick={ask}
            >
              {view?.ranking ? "Retry ranking" : "Rank with local AI"}
            </Button>
          </Leaves>
        </>
      )}
      {view && (
        <Leaves onGone={onGone}>
          <Button
            look="bare"
            disabled={busy}
            focusableWhenDisabled
            aria-label={"Keep unresolved: " + text}
            onClick={close}
          >
            Keep unresolved
          </Button>
        </Leaves>
      )}
    </div>
  );
}
