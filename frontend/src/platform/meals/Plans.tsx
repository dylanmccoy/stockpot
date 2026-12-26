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
import { drawInPlace } from "../steadyPage";
import { isFinal, usePanelRequest, whyRefused } from "../usePanelRequest";
import { onto } from "./amounts";
import { dayOf } from "./days";
import {
  mixedText,
  problemOf,
  undoOf,
  waitingText,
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
  readEnded: (read: number) => void;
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
  const running = useRef(new Set<string>());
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
  /** Shows all that changed at once, without moving what is under a finger. */
  const draw = useCallback(() => {
    const show = () => {
      showJobs();
      showSheet();
      setKnown(newest.current);
    };
    if (room.current) drawInPlace(show, room.current.current);
    else show();
  }, [showJobs, showSheet]);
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
  const readEnded = useCallback((mine: number) => {
    if (!newest.current.some(({ at }) => at < mine)) return;
    newest.current = newest.current.filter(({ at }) => at >= mine);
    setKnown(newest.current);
  }, []);
  const follow = useCallback((where: RefObject<HTMLElement | null>) => {
    room.current = where;
    return () => {
      room.current = null;
    };
  }, []);

  const askAgain = useRef<(job: Job) => void>(() => undefined);
  const actions = useMemo(() => {
    /** Sends one request. Null when the person changed meanwhile. */
    async function send(step: Step, act: Job["act"]): Promise<Done | null> {
      if (step.kind === "add") {
        const plan = await write<Plan>(PATH, "POST", {
          operation_id: step.key,
          ...step.body,
        });
        if (!plan) return null;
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
      draw();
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
      draw();
      if (!open && !headingOf(job.day)) say(problem.words);
    }

    async function run(id: string) {
      if (running.current.has(id)) return;
      running.current.add(id);
      // An effect that sends again cannot draw yet.
      await null;
      try {
        for (;;) {
          const job = latest().find((each) => each.id === id);
          if (!job || job.state === "refused") return;
          const [step, ...left] = job.steps;
          if (!step) return finish(job);
          if (job.state !== "sending") {
            patch(id, { state: "sending" });
            draw();
          }
          try {
            const done = await send(step, job.act);
            if (!done) return;
            patch(id, { steps: left, done: [...job.done, done] });
          } catch (e) {
            if (!isFinal(e)) {
              // A sheet in front would hide that its day now says so.
              keepSheet((now) =>
                now.choice && now.choice.id === job.choice?.id ? CLOSED : now,
              );
              patch(id, {
                state: "unanswered",
                cut: !(e instanceof RequestError),
              });
              draw();
              if (job.state !== "unanswered" && !headingOf(job.day))
                say(
                  waitingText({ ...job, state: "unanswered" }) +
                    ". It is sent again by itself.",
                );
              return;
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
      } finally {
        running.current.delete(id);
      }
    }
    return {
      ask: (job: Job) => {
        for (const step of job.steps)
          if (step.kind !== "add") {
            messages.current.get(step.plan.id)?.();
            messages.current.delete(step.plan.id);
          }
        keep((all) => [...all, job]);
        showJobs();
        void run(job.id);
      },
      resend: (id?: string) => {
        for (const job of latest())
          if (id ? job.id === id : job.state !== "refused") void run(job.id);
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
        ...actions,
      },
      readBegins,
      readEnded: (mine) => {
        readEnded(mine);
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
      actions,
      readBegins,
      readEnded,
    ],
  );
  return (
    <PlansContext.Provider value={value}>{children}</PlansContext.Provider>
  );
}
