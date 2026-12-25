import { useEffect } from "react";
import {
  startedAt,
  type Part,
  type StoredCookSession,
} from "../cookSessionApi";
import { SessionSchedule } from "../Timeline";
import { recordedIn, type useCookSession } from "../useCookSession";
import { usePanelRequest } from "../usePanelRequest";

/** Pausing, being led through the tasks, and the schedule itself, on the cook's own page. */
export function CookSchedule({
  cook,
  session,
  parts,
  onOpenRecipe,
}: {
  cook: ReturnType<typeof useCookSession>;
  session: StoredCookSession;
  parts: Part[];
  /** Leaves for a recipe, to record a missing time for future cooks. */
  onOpenRecipe: (recipeId: string) => void;
}) {
  const pause = usePanelRequest();
  const mode = usePanelRequest();
  // Whatever went wrong was about the pause as it was.
  const { setError: setPauseError } = pause;
  useEffect(() => {
    setPauseError("");
  }, [session.paused_at, setPauseError]);
  const { setError: setModeError } = mode;
  useEffect(() => {
    setModeError("");
  }, [session.guidance, setModeError]);
  const guided = session.guidance === "guided";
  return (
    <>
      {session.paused_at && (
        <p className="border-l-4 border-accent pl-2">
          <strong>Cooking is paused</strong> since{" "}
          {startedAt(session.paused_at)}. This does not pause timers.
        </p>
      )}
      <button
        type="button"
        aria-disabled={pause.busy}
        onClick={() => void pause.run(() => cook.setPaused(!session.paused_at))}
      >
        {session.paused_at ? "Resume cooking" : "Pause cooking"}
      </button>
      {pause.busy && <p role="status">Sending…</p>}
      {pause.error && <p role="alert">{pause.error}</p>}
      <button
        type="button"
        aria-pressed={guided}
        aria-disabled={mode.busy}
        onClick={() =>
          void mode.run(() =>
            cook.setGuidance(guided ? "self_paced" : "guided"),
          )
        }
      >
        Guided cooking
      </button>
      <p>
        {guided
          ? "Guided cooking is on. Mark each task of the schedule as you start and finish it, and the rest is planned again."
          : "Guided cooking is off. You cook at your own pace. Turn it on to mark the tasks of the schedule."}
      </p>
      {mode.busy && <p role="status">Switching…</p>}
      {mode.error && <p role="alert">{mode.error}</p>}
      <SessionSchedule
        schedule={session.schedule}
        behind={cook.scheduleBehind}
        parts={parts}
        recorded={recordedIn(session)}
        guidance={session.guidance}
        paused={!!session.paused_at}
        offset={cook.offset}
        progress={session.task_progress}
        changeTask={cook.changeTask}
        save={cook.saveSchedule}
        onReload={() => void cook.refresh()}
        onOpenRecipe={onOpenRecipe}
      />
    </>
  );
}
