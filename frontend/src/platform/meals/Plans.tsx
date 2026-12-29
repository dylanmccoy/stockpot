import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useOnline, useVisible } from "../pages/useOnline";
import { say } from "../parts/Toast";
import { useKept } from "../recipes/useKept";
import { RequestError } from "../api";
import { drawInPlace, forgetUsed } from "../steadyPage";
import { isFinal, usePanelRequest, whyRefused } from "../usePanelRequest";
import { onto } from "./amounts";
import { dayOf } from "./days";
import {
  alike,
  mixedText,
  placeOf,
  problemOf,
  undoOf,
  waitingText,
  withKnown,
  type Choice,
  type Done,
  type Job,
  type Known,
  type RemovedPlan,
  type Step,
} from "./jobs";
import type { Plan } from "./planWords";

const PATH = "/planned-meals";
const urlOf = (id: string) => PATH + "/" + encodeURIComponent(id);

type Plans = {
  /** What has no answer yet, or was refused, in the order it was asked. */
  jobs: Job[];
  /** What this tab knows better than the last read, by the number of the read it came after. */
  known: Known[];
  /** The plan that “Save for …” made of each idea, by recipe. */
  saved: Record<string, string>;
  /** Starts a read of the plans. Pass the result to `readEnded` once it worked. */
  readBegins: () => number;
  readEnded: (read: number, plans: Plan[]) => void;
  /** What a row of the week is known by. It outlives the new ID that Undo gives a plan. */
  keyOf: (id: string) => string;
  /** The line under a dish when it last said what it lacks. It keeps that room while nobody knows. */
  rooms: RefObject<Map<string, string>>;
  ask: (job: Job) => void;
  /** Sends again what has no answer. */
  resend: (id?: string) => void;
  /** Takes away a refusal that was read. */
  forget: (id: string) => void;
  /** What is being picked in the sheet, or null while it is closed. */
  choice: Choice | null;
  setChoice: (next: Choice | null | ((now: Choice) => Choice)) => void;
  /** Reads what the tab asked, also before it is drawn. */
  latest: () => Job[];
  /** `room` is for `drawInPlace`, while a page shows the plans. */
  follow: (room: RefObject<HTMLElement | null>) => () => void;
  /** The recipes that this tab planned since a moment, whether or not the server has answered. */
  chosenSince: (moment: number) => Set<string>;
};
const PlansContext = createContext<Plans | null>(null);
export function usePlans() {
  const plans = useContext(PlansContext);
  if (!plans) throw new Error("Plans need a PlansProvider");
  return plans;
}

/** The heading of a day, which has its plans and its refusals below it, while the page shows it. */
export const headingOf = (day: string) => document.getElementById("day-" + day);
/** Each day of the week, as a whole. */
const DAYS = "[data-day]";

/**
 * Before an Undo is drawn: whoever pressed it by keyboard, or had the focus in a row that it moves or
 * replaces, goes on at the heading of its day.
 */
function keepFocus({ day, steps }: Job) {
  const now = document.activeElement;
  const heading = headingOf(day);
  const message = now?.closest("[data-own]");
  // The next message can have it, and that one stays.
  const goes = message
    ? now !== message
    : !!now?.closest("[data-pick]") && !!heading?.closest(DAYS)?.contains(now);
  const moves = steps.some(
    (step) =>
      step.kind !== "add" &&
      document.getElementById("plan-" + step.plan.id)?.contains(now),
  );
  if (goes || moves) heading?.focus({ preventScroll: true });
}

const NO_JOBS: Job[] = [];
type Kept = { choice: Choice | null };
const CLOSED: Kept = { choice: null };

/**
 * Sends what this tab asks of the planned meals, above every page, so that a message about one can
 * still take it back once Meals was left.
 *
 * - A job is one press: one request, or two for another dish on the same day. Each request has a key
 *   of its own and is kept in this tab until the server has answered it.
 * - One without an answer is sent again on “Try again”, once the page is seen or connected again,
 *   with the next read that works if it never got through, and after a reload.
 * - What is in the sheet is kept too. It closes once its job is done and stays open for a refusal.
 */
export function PlansProvider({ children }: { children: ReactNode }) {
  const { read, write } = usePanelRequest();
  const online = useOnline();
  const visible = useVisible();
  const {
    shown: jobs,
    latest,
    keep,
    refresh: showJobs,
  } = useKept("plans", NO_JOBS);
  const {
    shown: { choice },
    change: changeSheet,
    keep: keepSheet,
    refresh: showSheet,
  } = useKept<Kept>("plan-sheet", CLOSED);
  const [known, setKnown] = useState<Known[]>([]);
  const newest = useRef(known);
  const room = useRef<RefObject<HTMLElement | null> | null>(null);
  const [saved, setSaved] = useState<Record<string, string>>({});
  const reads = useRef(0);
  const lastRead = useRef<Plan[]>([]);
  const running = useRef(new Map<string, Promise<void>>());
  const keys = useRef(new Map<string, string>());
  const rooms = useRef(new Map<string, string>());
  /** The messages that can take a plan back, by its ID. Another change of it settles them. */
  const messages = useRef(new Map<string, () => void>());
  const chosen = useRef<Array<{ at: number; recipe: string }>>([]);

  const setChoice = useCallback<Plans["setChoice"]>(
    (next) =>
      changeSheet(({ choice }) => ({
        choice:
          typeof next === "function" ? (choice ? next(choice) : null) : next,
      })),
    [changeSheet],
  );
  /**
   * Shows all that changed at once, without moving what is under a finger. After an Undo that is the
   * message, so the days above its own stay where they are.
   */
  const draw = useCallback(
    (act?: Job["act"]) => {
      const show = () => {
        showJobs();
        showSheet();
        setKnown(newest.current);
      };
      const whole = act === "undo" ? DAYS : undefined;
      if (room.current) drawInPlace(show, room.current.current, whole);
      else show();
    },
    [showJobs, showSheet],
  );
  const patch = useCallback(
    (id: string, fields: Partial<Job>) =>
      keep((all) =>
        all.map((job) => (job.id === id ? { ...job, ...fields } : job)),
      ),
    [keep],
  );
  const drop = useCallback(
    (id: string) => keep((all) => all.filter((job) => job.id !== id)),
    [keep],
  );
  const forget = useCallback(
    (id: string) => {
      drop(id);
      showJobs();
    },
    [drop, showJobs],
  );
  const learn = useCallback((id: string, plan: Plan | null, place?: number) => {
    newest.current = [
      ...newest.current.filter((each) => each.id !== id),
      { at: reads.current, id, plan, place },
    ];
  }, []);
  const readBegins = useCallback(() => ++reads.current, []);
  const readEnded = useCallback((mine: number, plans: Plan[]) => {
    lastRead.current = plans;
    if (!newest.current.some(({ at }) => at < mine)) return;
    newest.current = newest.current.filter(({ at }) => at >= mine);
    setKnown(newest.current);
  }, []);
  const keyOf = useCallback((id: string) => keys.current.get(id) ?? id, []);
  const follow = useCallback((where: RefObject<HTMLElement | null>) => {
    room.current = where;
    return () => {
      room.current = null;
    };
  }, []);

  const askAgain = useRef<(job: Job) => void>(() => undefined);
  const actions = useMemo(() => {
    /** Sends one request. Null when the person changed meanwhile. */
    async function send(step: Step, { act, id }: Job): Promise<Done | null> {
      if (step.kind === "add") {
        const plan = await write<Plan>(PATH, "POST", {
          operation_id: step.key,
          ...step.body,
        });
        if (!plan) return null;
        if (act === "undo") keys.current.set(plan.id, id);
        // So that no other Undo of the same dish takes this plan for its own.
        keep((all) =>
          all.map((job) =>
            job.had && job.id !== id
              ? { ...job, had: [...job.had, plan.id] }
              : job,
          ),
        );
        learn(plan.id, plan, step.body.position ?? undefined);
        if (plan.recipe_id && act === "save")
          setSaved((all) => ({ ...all, [plan.recipe_id!]: plan.id }));
        if (plan.recipe_id)
          chosen.current.push({ at: Date.now(), recipe: plan.recipe_id });
        return { kind: "added", plan };
      }
      const { plan: before, place } = step;
      const { version } = before;
      if (step.kind === "change") {
        const plan = await write<Plan>(urlOf(before.id), "PATCH", {
          ...{ operation_id: step.key, version },
          ...step.body,
        });
        if (!plan) return null;
        learn(plan.id, plan, step.body.position ?? undefined);
        const { planned_on, slot, position } = step.body;
        const moves = planned_on ?? slot ?? position;
        return {
          ...{ kind: "changed", before, plan },
          place: moves === undefined ? null : place,
        };
      }
      const gone = await write<RemovedPlan>(urlOf(before.id), "DELETE", {
        ...{ operation_id: step.key, version },
      });
      if (!gone) return null;
      learn(before.id, null);
      return { kind: "removed", plan: before, place };
    }

    /** What a refusal means for a job: something that is done all the same, another request, or neither. */
    function instead(job: Job, step: Step, code: string): Done | Step | null {
      if (step.kind === "add") {
        const { leftover_of_id, ...body } = step.body;
        // The plan that they come from is gone. They are still leftovers.
        return code === "not_found" && leftover_of_id
          ? { ...step, key: crypto.randomUUID(), body }
          : null;
      }
      if (step.kind !== "remove") return null;
      if (code === "not_found" || code === "removed") {
        learn(step.plan.id, null);
        return { kind: "gone", plan: step.plan };
      }
      return code === "planned_meal_changed" && job.act !== "remove"
        ? { kind: "kept", plan: step.plan }
        : null;
    }

    /** Says what a job came to, with Undo. */
    function finish(job: Job) {
      drop(job.id);
      keepSheet((now) =>
        now.choice && now.choice.id === job.choice?.id ? CLOSED : now,
      );
      draw(job.act);
      const today = dayOf(new Date());
      const undo = job.act === "undo" || job.final ? null : undoOf(job, today);
      const close = say(
        mixedText(job, today) || job.said,
        undo ? () => askAgain.current(undo) : undefined,
      );
      if (undo)
        for (const done of job.done) messages.current.set(done.plan.id, close);
    }

    async function refuse(job: Job, step: Step, e: unknown) {
      const { code, message } = whyRefused(e)!;
      let now: Plan | null | undefined;
      if (code === "planned_meal_changed" && step.kind !== "add") {
        try {
          now = await read<Plan>(urlOf(step.plan.id));
          if (now) learn(now.id, now);
        } catch (e) {
          if (isFinal(e)) now = null;
        }
      }
      const problem =
        now === null
          ? problemOf("removed", message, step)
          : problemOf(code, message, step, now);
      if (problem.now === null && step.kind !== "add")
        learn(step.plan.id, null);
      const { choice } = job;
      let open = false;
      keepSheet((now) => {
        open = !!choice && now.choice?.id === choice.id;
        return open ? { choice: onto(now.choice!, problem) } : now;
      });
      if (open) drop(job.id);
      else patch(job.id, { state: "refused", problem });
      draw(job.act);
      if (!open && !headingOf(job.day)) say(problem.words);
    }

    /** Keeps a job that has no answer. Says so if its day is not on the page, unless it did before. */
    function unanswered(job: Job, cut?: boolean) {
      const { id, state, day } = job;
      patch(id, { state: "unanswered", late: true, cut });
      draw(job.act);
      if (state !== "unanswered" && !headingOf(day))
        say(
          waitingText({ ...job, state: "unanswered" }) +
            ". It is sent again by itself.",
        );
    }

    /**
     * Two plans of one meal come back one after the other, because each place was counted without
     * what was removed later. So one waits for those before it, and sends them again if need be. The
     * result is one that still has no answer.
     */
    async function earlierUndos(id: string) {
      const all = latest();
      const mine = all.findIndex((job) => job.id === id);
      const { act, day } = all[mine] ?? {};
      if (act !== "undo") return;
      for (const job of all.slice(0, mine))
        if (job.act === act && job.day === day) {
          run(job.id);
          await running.current.get(job.id);
          const now = latest().find((each) => each.id === job.id);
          if (now?.state === "unanswered") return now;
        }
    }

    function run(id: string) {
      if (running.current.has(id)) return;
      const over = () => void running.current.delete(id);
      running.current.set(id, sendAll(id).finally(over));
    }

    async function sendAll(id: string) {
      // An effect that sends again cannot draw yet.
      await null;
      const before = await earlierUndos(id);
      const own = latest().find((each) => each.id === id);
      if (before && own) return unanswered(own, before.cut);
      for (;;) {
        const job = latest().find((each) => each.id === id);
        if (!job || job.state === "refused") return;
        const [step, ...left] = job.steps;
        if (!step) return finish(job);
        if (job.state !== "sending") {
          patch(id, { state: "sending" });
          draw(job.act);
        }
        try {
          const done = await send(step, job);
          if (!done) return;
          patch(id, { steps: left, done: [...job.done, done] });
        } catch (e) {
          if (!isFinal(e)) {
            // A sheet in front would hide that its day now says so.
            keepSheet((now) =>
              now.choice && now.choice.id === job.choice?.id ? CLOSED : now,
            );
            return unanswered(job, !(e instanceof RequestError));
          }
          const other = instead(job, step, whyRefused(e)!.code);
          if (!other) return await refuse(job, step, e);
          if ("key" in other) patch(id, { steps: [other, ...left] });
          // Undo leaves everything as it is once someone changed the new dish.
          else if (other.kind === "kept" && job.act === "undo")
            patch(id, { steps: [], done: [...job.done, other] });
          else patch(id, { steps: left, done: [...job.done, other] });
        }
      }
    }
    return {
      ask: (job: Job) => {
        for (const step of job.steps)
          if (step.kind !== "add") {
            messages.current.get(step.plan.id)?.();
            messages.current.delete(step.plan.id);
          }
        if (job.act === "undo") {
          const plans = withKnown(lastRead.current, newest.current);
          const had = alike(plans, job).map(({ id }) => id);
          const steps = job.steps.map((step) =>
            step.kind === "remove"
              ? { ...step, place: placeOf(plans, step.plan) }
              : step,
          );
          keep((all) => [...all, { ...job, steps, had }]);
          if (room.current) {
            keepFocus(job);
            // The finger is on the message, which stays where it is.
            forgetUsed();
          }
          draw(job.act);
        } else {
          keep((all) => [...all, job]);
          showJobs();
        }
        run(job.id);
      },
      resend: (id?: string) => {
        for (const job of latest())
          if (id ? job.id === id : job.state !== "refused") run(job.id);
      },
    };
  }, [
    read,
    write,
    latest,
    keep,
    keepSheet,
    patch,
    drop,
    learn,
    draw,
    showJobs,
  ]);
  askAgain.current = actions.ask;

  const { resend } = actions;
  useEffect(() => {
    if (online && visible) resend();
  }, [online, visible, resend]);

  const value = useMemo<Plans>(
    () => ({
      ...{
        jobs,
        known,
        saved,
        latest,
        choice,
        setChoice,
        forget,
        follow,
        ...{ keyOf, rooms },
        ...actions,
      },
      readBegins,
      readEnded: (mine, plans) => {
        readEnded(mine, plans);
        for (const job of latest())
          if (job.state === "unanswered" && job.cut) actions.resend(job.id);
      },
      chosenSince: (moment) =>
        new Set([
          ...chosen.current.flatMap(({ at, recipe }) =>
            at >= moment ? [recipe] : [],
          ),
          ...latest().flatMap(({ state, steps }) =>
            steps.flatMap((step) =>
              state !== "refused" && step.kind === "add" && step.body.recipe_id
                ? [step.body.recipe_id]
                : [],
            ),
          ),
        ]),
    }),
    [
      jobs,
      known,
      saved,
      latest,
      choice,
      setChoice,
      forget,
      follow,
      keyOf,
      actions,
      readBegins,
      readEnded,
    ],
  );
  return (
    <PlansContext.Provider value={value}>{children}</PlansContext.Provider>
  );
}
