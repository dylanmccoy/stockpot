import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  minutesOf,
  startedAt,
  type Part,
  type Schedule,
  type ScheduledTask,
  type StoredCookSession,
} from "../cookSessionApi";
import { Equipment, useEquipmentAnswers } from "../Equipment";
import { listOf } from "../finish/words";
import { useOnline } from "../pages/useOnline";
import { Button } from "../parts/Button";
import { Card } from "../parts/Card";
import { Checkbox } from "../parts/Checkbox";
import { More } from "../parts/More";
import { Problem, Section } from "../parts/Section";
import { ScheduleForm } from "../ScheduleForm";
import { useTaskMemory } from "../TaskActions";
import { Timeline } from "../Timeline";
import { recordedIn, type Place, type useCookSession } from "../useCookSession";
import { focusInPlace, focusInView } from "../steadyPage";
import { useFocusLost } from "../useFocusLost";
import { usePanelRequest } from "../usePanelRequest";
import { clockOf, placeOf } from "./planClock";
import { isWhole, lacksTime, leftOf } from "./planFacts";
import { PlanOutcome } from "./PlanOutcome";
import { saidOfCook } from "./presses";
import { duration } from "./time";
import { useCooking } from "./useCooking";

type Cooked = ReturnType<typeof useCookSession>;

/** Pausing, and what a pause does to the plan. */
function Pause({
  cook,
  pausedAt,
  planned,
}: {
  cook: Cooked;
  pausedAt: string | null;
  /** There is a plan. */
  planned: boolean;
}) {
  const { run, busy, error, setError } = usePanelRequest();
  // Whatever went wrong was about the pause as it was.
  useEffect(() => {
    setError("");
  }, [pausedAt, setError]);
  return (
    <>
      {pausedAt && (
        <Card tone="notice" className="w-full p-4">
          <strong>Cooking is paused</strong> since {startedAt(pausedAt)}. Timers
          go on.
          {planned &&
            " The times are planned again when you press “Resume cooking”."}
        </Card>
      )}
      <Button
        look={pausedAt ? "main" : "plain"}
        busy={busy && (pausedAt ? "Resuming…" : "Pausing…")}
        onClick={() => void run(() => cook.setPaused(!pausedAt))}
      >
        {pausedAt ? "Resume cooking" : "Pause cooking"}
      </Button>
      <Words cook={cook} at="pause" />
      {error && <Problem>{error}</Problem>}
    </>
  );
}

/** What a change came to, beside its control. The box stays, so that a screen reader hears it. */
const Words = ({ cook, at }: { cook: Cooked; at: Place }) => (
  <p role="status" className="empty:hidden">
    {cook.said?.at === at && cook.said.words}
  </p>
);

/** Whether each task has buttons to mark it. */
function Guided({
  cook,
  guided,
  planned,
}: {
  cook: Cooked;
  guided: boolean;
  planned: boolean;
}) {
  const { run, busy, error, setError } = usePanelRequest();
  // It shows what was pressed at once, and goes back if that was not saved.
  const [wanted, setWanted] = useState<boolean | null>(null);
  useEffect(() => {
    setError("");
  }, [guided, setError]);
  const turn = () =>
    void run(async () => {
      setWanted(!guided);
      try {
        await cook.setGuidance(guided ? "self_paced" : "guided");
      } finally {
        setWanted(null);
      }
    });
  return (
    <div className="grid justify-items-start gap-1">
      <Checkbox checked={wanted ?? guided} aria-busy={busy} onChange={turn}>
        Guided cooking
      </Checkbox>
      <p>
        {!planned
          ? "Save a plan first to be guided through its tasks."
          : guided
            ? "Mark each task as you start and finish it. The rest is planned again each time."
            : "Turn it on to mark each task as you start and finish it. You can cook without."}
      </p>
      <p role="status" className="empty:hidden">
        {busy && "Switching…"}
      </p>
      <Words cook={cook} at="guidance" />
      {error && <Problem>{error}</Problem>}
    </div>
  );
}

/** Plans what is left again, as it was asked for. */
function Again({ cook, needed }: { cook: Cooked; needed: boolean }) {
  const { run, busy, error, setError } = usePanelRequest();
  const version = cook.session?.schedule?.version;
  // Whatever went wrong was about the plan as it was.
  useEffect(() => {
    setError("");
  }, [version, setError]);
  const press = () =>
    void run(async () => {
      const {
        mode,
        ready_by_at,
        time_zone,
        plating_minutes,
        equipment_answers,
      } = cook.session!.schedule!;
      const asked = { mode, ready_by_at, time_zone };
      await cook.saveSchedule(
        { ...asked, plating_minutes, equipment_answers },
        "again",
      );
    });
  return (
    <div className="grid justify-items-start gap-2">
      <Button
        look={needed ? "main" : "plain"}
        busy={busy && "Planning…"}
        onClick={press}
      >
        Plan the rest again
      </Button>
      <p>
        This leaves out only the tasks that are marked and the dishes that are
        finished. What is checked but not marked is planned again.
      </p>
      <Words cook={cook} at="again" />
      {error && <Problem>{error}</Problem>}
    </div>
  );
}

/** What shows a plan, and leaves the page while a newer one is on its way. */
function PlanShown({
  onGone,
  children,
}: {
  /** Something in it had the focus. */
  onGone: () => void;
  children: ReactNode;
}) {
  const box = useFocusLost<HTMLDivElement>(onGone);
  return (
    <div ref={box} className="grid w-full justify-items-start gap-4">
      {children}
    </div>
  );
}

type Shown = {
  cook: Cooked;
  session: StoredCookSession;
  parts: Part[];
  /** The dish or batch of that ID, as the cooking panel names it. */
  nameOf: (scopeId: string) => string;
  /** The task with its dish. */
  fullName: (task: ScheduledTask) => string;
};

/** What the plan comes to, by the server's clock, and the press that makes it anew. */
function Outcome({
  cook,
  session,
  schedule,
  nameOf,
  fullName,
}: Shown & { schedule: Schedule }) {
  const clock = clockOf(schedule);
  // Nothing is called late while cooking is paused.
  const delayed = (session.paused_at ? [] : schedule.dishes).flatMap(
    ({ dish_id, behind_minutes }) =>
      behind_minutes && behind_minutes !== "0"
        ? [{ dish_id, late: duration(behind_minutes) }]
        : [],
  );
  return (
    <>
      <PlanOutcome
        {...{ schedule, clock, nameOf, fullName }}
        recorded={recordedIn(session)}
        paused={!!session.paused_at}
        offset={cook.offset}
        again={(needed) => <Again cook={cook} needed={needed} />}
      />
      {!!delayed.length && (
        <ul aria-label="Delayed dishes">
          {delayed.map(({ dish_id, late }) => (
            <li key={dish_id}>
              <strong>{nameOf(dish_id)}</strong> · {late} later than you
              planned.
            </li>
          ))}
        </ul>
      )}
      <p>
        For {clock.day}. Saved at {clock.minute(schedule.saved_at)}.
        {clock.place && ` The times are those of ${clock.place}.`}
      </p>
    </>
  );
}

/** What the plan stands on: tools, one person's hands and the recipes as they are written. */
function Tasks({
  cook,
  session,
  schedule,
  parts,
  nameOf,
  fullName,
  answers,
  memory,
  onOpenRecipe,
}: Shown & {
  schedule: Schedule;
  answers: ReturnType<typeof useEquipmentAnswers>;
  memory: ReturnType<typeof useTaskMemory>;
  onOpenRecipe: (recipeId: string) => void;
}) {
  const clock = clockOf(schedule);
  const recorded = recordedIn(session);
  const planned = new Set(schedule.tasks.map(({ scope_id }) => scope_id));
  const scaled = parts.filter(
    ({ scope, plan }) =>
      planned.has(scope.scope_id) &&
      plan.scale !== null &&
      minutesOf(plan.scale) !== 1,
  );
  const guided = session.guidance === "guided";
  return (
    <>
      <Equipment
        {...{ schedule, parts, recorded, answers, nameOf, fullName }}
        left={leftOf(schedule, recorded)}
        said={cook.said}
        time={clock.time}
      />
      <h3 className="text-lg leading-snug font-bold">Tasks</h3>
      <p>
        Hands-on work is planned for one person. Checks and timers change
        nothing in this plan. Only what is marked as started or done
        {!guided && " in guided cooking"} does.
      </p>
      {!!scaled.length && (
        <p>
          {listOf(scaled.map(({ scope }) => nameOf(scope.scope_id)))}{" "}
          {scaled.length === 1 ? "is" : "are"} cooked at another size than{" "}
          {scaled.length === 1 ? "its recipe" : "their recipes"}. The minutes
          are those of the recipe as written.
        </p>
      )}
      {schedule.tasks.some(lacksTime) && (
        <p>
          You can cook what has no clock time at your own pace. This cook keeps
          its recipes as they were, so a change to a recipe helps only the next
          cooks.
        </p>
      )}
      <Timeline
        {...{ schedule, clock, parts, recorded, memory, guided }}
        {...{ nameOf, fullName, onOpenRecipe }}
        paused={!!session.paused_at}
        offset={cook.offset}
        progress={session.task_progress}
        said={cook.said}
        changeTask={cook.changeTask}
      />
    </>
  );
}

/**
 * “Finish together” on the cook's own page: when to start each task, so that everything is ready at
 * one time. Cooking goes on without it.
 */
export function CookSchedule({
  headingRef,
  onOpenRecipe,
  onGone,
  ...shown
}: Omit<Shown, "nameOf" | "fullName"> & {
  /** Each dish and batch by its ID. */
  names: Record<string, string>;
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** Leaves for a recipe, to record a missing time for future cooks. */
  onOpenRecipe: (recipeId: string) => void;
  /** The cook ended while something in it had the focus. */
  onGone: () => void;
}) {
  const { cook, session, parts, names } = shown;
  const box = useFocusLost<HTMLDivElement>(onGone);
  const { said, old } = useCooking();
  const online = useOnline();
  const { schedule } = session;
  const { scheduleBehind: behind, saveSchedule: save } = cook;
  // Kept here, so a choice outlives a wait for a newer plan.
  const answers = useEquipmentAnswers(schedule, save, () =>
    cook.unsay("tools"),
  );
  const memory = useTaskMemory();
  const [open, setOpen] = useState(!schedule);
  const form = useRef<HTMLDivElement>(null);

  const several = parts.length > 1;
  const nameOf = (scopeId: string) => names[scopeId] ?? "A dish";
  const told = {
    ...{ ...shown, nameOf },
    fullName: (task: ScheduledTask) => {
      const { scope_id } = task;
      // A step that is in no diagram is its whole text.
      const label =
        task.kind === "step"
          ? `“${task.label.replace(/\.$/, "")}”`
          : task.label;
      if (!several || !scope_id) return label;
      const dish = nameOf(scope_id);
      return isWhole(task) ? dish : `${label} for ${dish}`;
    },
  };
  const plan = !behind && schedule;
  const unsure = !online || old || cook.behind;
  return (
    <div ref={box} className="px-4 py-3 md:px-6">
      <Section title="Finish together" headingRef={headingRef}>
        <p>
          {several
            ? "This plans when to start each dish, so that all are ready at the same time."
            : "This plans when to start each task, so that the food is ready on time."}{" "}
          It does not end the cook, and you can cook without it.
        </p>
        <p role="status" className="font-semibold empty:hidden">
          {said[saidOfCook(session.id)]}
        </p>
        {unsure && (
          <p role="alert" className="font-semibold">
            {online ? "The server gave no answer" : "There is no connection"}
            {schedule
              ? ", so this plan may be old."
              : ", so what you see here may be old."}
          </p>
        )}
        <p role="status" className="font-semibold empty:hidden">
          {behind
            ? "The plan changed, and the newest one is not on this page yet."
            : plan && cook.news}
        </p>
        {behind && (
          <Button onClick={() => void cook.refresh()}>Load the plan</Button>
        )}
        {plan && (
          <PlanShown onGone={() => focusInPlace(headingRef.current)}>
            <Outcome {...told} schedule={plan} />
          </PlanShown>
        )}
        <div ref={form} className="w-full">
          <More
            title={schedule ? "Change the plan" : "Plan the times"}
            open={open}
            onToggle={(e) => setOpen(e.currentTarget.open)}
          >
            <ScheduleForm
              schedule={schedule}
              behind={behind}
              zone={
                schedule && clockOf(schedule).place
                  ? placeOf(Intl.DateTimeFormat().resolvedOptions().timeZone)
                  : null
              }
              save={save}
              onType={() => cook.unsay("plan")}
              onSaved={(by) => {
                // The plan stands above, so the focus stays close to it.
                const summary = form.current?.querySelector("summary");
                if (form.current?.contains(document.activeElement)) {
                  if (by === "reply") focusInView(summary);
                  else focusInPlace(summary);
                }
                setOpen(false);
              }}
            />
          </More>
          <Words cook={cook} at="plan" />
        </div>
        <Pause cook={cook} pausedAt={session.paused_at} planned={!!schedule} />
        <Guided
          cook={cook}
          guided={session.guidance === "guided"}
          planned={!!schedule}
        />
        {plan && (
          <PlanShown onGone={() => focusInPlace(headingRef.current)}>
            <Tasks
              {...{ ...told, answers, memory, onOpenRecipe }}
              schedule={plan}
            />
          </PlanShown>
        )}
      </Section>
    </div>
  );
}
