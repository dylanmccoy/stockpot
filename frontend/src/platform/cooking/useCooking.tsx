import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocation } from "react-router-dom";
import type { Reply } from "../api";
import { sameValue } from "../draftMerge";
import { useLoad } from "../pages/useLoad";
import { useVisible } from "../pages/useOnline";
import { useVisit } from "../pages/visit";
import type { PlanShown } from "../recipe/plan/choices";
import { useKept } from "../recipes/useKept";
import {
  isFinal,
  usePanelRequest,
  whyRefused,
  type Refusal,
} from "../usePanelRequest";
import { inTime, POLL_MS, usePoll } from "../usePoll";
import { useAlarm, type Due, type Sound } from "./alarm";
import { cookOf, partOf, type Cook, type CookTimer } from "./cooks";
import { planFrom, saidOf, type Plan } from "./planned";
import {
  planOfPress,
  saidOfCook,
  saidOfMeal,
  settled,
  timerIsOver,
  START,
  urlOf,
  type NewTimer,
  type Press,
  type Step,
} from "./presses";
import {
  HAS_ENDED,
  sentence,
  stepTaps,
  type StepTaps,
  type Tap,
} from "./stepTaps";

/** With nothing on the stove nobody waits for a change, so the browser suite need not hurry either. */
const IDLE_MS = Math.max(POLL_MS, 3000);
/** A longer round trip says too little about when the server read its clock. */
const SLOW_MS = 5000;
/** Two taps this close are one press. */
const DOUBLE_MS = 1000;
/**
 * The second tap of a double tap comes within this time. After a refusal the page loads what was
 * changed only then, or that tap would cook something nobody has looked at.
 */
const SECOND_TAP_MS = 500;
/** The clock went on for this long without a tick, so the device slept. */
const SLEPT_MS = 5000;

export type TimerAction = "pause" | "resume" | "cancel" | "acknowledge";

const NOBODY = {
  /** What the household cooks, newest first. Null until the first answer. */
  cooks: [] as Cook[] | null,
  /** The last request got no answer, so this may be out of date. */
  old: false,
  /** Whether a timer can be heard here. Null while none runs. */
  sound: null as Sound | null,
  /** The server's clock, in milliseconds. */
  now: () => Date.now(),
  /** How long ago the server answered last, in milliseconds. */
  sinceRead: () => Infinity,
  /** Presses that may not have arrived. */
  presses: [] as Press[],
  /** What the last press on the page of a recipe came to, if that is worth saying, by its ID. */
  said: {} as Record<string, string>,
  /** The step that this is about, by the ID of the recipe. The words then stand beside it. */
  saidAt: {} as Record<string, string | undefined>,
  say: (() => undefined) as (recipeId: string, words: string) => void,
  /** The steps that were tapped and are not saved yet. */
  taps: [] as Tap[],
  /** The names of the presses on their way. */
  sending: [] as string[],
  /** The cooks that this device dropped. */
  dropped: new Set<string>() as ReadonlySet<string>,
  /** Whether a cook keeps the screen awake here. False after a refusal, until the app reloads. */
  keepAwake: true,
  setKeepAwake: (() => undefined) as (keep: boolean) => void,
  /** Asks the server now. Null when it gave no answer. */
  look: async () => null as Cook[] | null,
  /** Hands over how far a cook is, as its page read it. */
  heard: (() => undefined) as StepTaps["heard"],
  /** The page of a recipe was left. A step that is on its way goes on. */
  left: (() => undefined) as (recipeId: string) => void,
  /** Cooks a recipe, or goes on with the cook of it that someone has started. */
  start: (async () => null) as (
    recipeId: string,
    scale: string,
    /** What the page shows. Without it the recipe cooks as written. */
    page?: {
      /** The cooking plan. Nothing starts if another one is saved by now. */
      plan: PlanShown;
      /** Reads again what was changed meanwhile, so that nothing started. */
      onOld: (changed: "plan" | "recipe") => void;
      /** Nothing started, for whatever reason. */
      onRefused?: () => void;
    },
    timer?: NewTimer,
  ) => Promise<{ cook: Cook; reused: boolean } | null>,
  /** Cooks a plan of the week as it was planned, or goes on with its cook. Null when nothing came of it. */
  startPlan: (async () => null) as (
    plan: Plan,
    /** Names the dish of a saved meal that was refused. */
    dishTitle?: (dishId: string) => string | undefined,
  ) => Promise<{
    cookId: string;
    /** Whether the page of its recipe follows this cook, and not a newer one. */
    onRecipe: boolean;
    /** Who had started it before, if anyone. */
    startedBy: string | null;
  } | null>,
  /** What the open address says it was opened from, for `planFrom`. */
  opened: null as unknown,
  /** Settles each lost Cook of a plan that these say is cooking or cooked. */
  settlePlans: (() => undefined) as (plans: Plan[]) => void,
  /**
   * Cooks a saved meal as it was saved, or goes on with the cook of it that someone has started.
   * The ID of that cook, or null when none came of it.
   */
  startMeal: (async () => null) as (
    mealId: string,
    /** Names the dish that was refused. */
    dishTitle: (dishId: string) => string | undefined,
  ) => Promise<string | null>,
  /**
   * Starts a timer. `step` is null for one that the cook does not have. `before` is as for `move`.
   * A refusal stands beside the step if the time was pressed there, `inList`.
   */
  startTimer: (async () => undefined) as (
    recipeId: string,
    cookId: string,
    timer: NewTimer,
    step: Step | null,
    before?: string[] | null,
    inList?: boolean,
  ) => Promise<void>,
  /**
   * Makes a step the current one, unless someone else has moved meanwhile. `before` are the steps
   * before it in the recipe that is cooked, or null while that is not known.
   */
  move: (() => undefined) as StepTaps["go"],
  /** Rings no more for this timer on this device. */
  silence: (() => undefined) as (timerId: string) => void,
  /** False when nobody knows whether it arrived. A refusal says that somebody else was first. */
  changeTimer: (async () => true) as (
    cook: Cook,
    timer: CookTimer,
    action: TimerAction,
  ) => Promise<boolean>,
  /** Throws what to say beside the button. */
  stillCooking: (async () => undefined) as (cook: Cook) => Promise<void>,
  drop: (async () => undefined) as (cook: Cook) => Promise<void>,
};
type Cooking = typeof NOBODY;
/** Only tests give it something else. */
export const CookingContext = createContext<Cooking>(NOBODY);

/** What the household cooks, on every page. A page without the provider has nobody cooking. */
export const useCooking = () => useContext(CookingContext);

/** The refusals of a Start for what the page showed. */
const OLD: Record<string, "plan" | "recipe" | undefined> = {
  cooking_plan_changed: "plan",
  recipe_changed: "recipe",
};
export const NOW_SHOWN = {
  plan: "Your saved choices had changed. This page loads them as they are now. Look, and press Cook again.",
  recipe:
    "Someone changed the recipe. This page loads it as it is now. Look, and press Cook again.",
};
export const NO_TIMER = HAS_ENDED + ". No timer started.";
/** Why a plan of the week cannot be cooked any more. The recipe then cooks without it. */
const WITHOUT_WEEK: Array<string | undefined> = [
  "not_found",
  "wrong_state",
  "invalid_request",
];
const dueOf = (cooks: Cook[], silenced: ReadonlySet<string>): Due[] =>
  cooks.flatMap(({ timers }) =>
    timers.flatMap(({ id, deadline_at }) =>
      deadline_at && !silenced.has(id)
        ? [{ id, at: Date.parse(deadline_at) }]
        : [],
    ),
  );

/** The cook that a plan has by now, "" once the plan is gone, or undefined while nobody knows. */
async function cookOfPlan(
  read: ReturnType<typeof usePanelRequest>["read"],
  id: string,
) {
  try {
    const plan = await read<Plan>("/planned-meals/" + encodeURIComponent(id));
    return !plan || plan.status === "planned"
      ? undefined
      : (plan.cook_session_id ?? "");
  } catch (e) {
    return isFinal(e) ? "" : undefined;
  }
}

/**
 * Follows what the household cooks, above every page, and sends each press about it. It asks every
 * few seconds while the page can be seen, on each page change, and at once when the device wakes.
 *
 * - Every time goes by the server's clock. A device can have any other.
 * - A press without an answer waits in `presses`. Only the same press sends it again, with the same
 *   key. A timer sent by itself would start too late.
 */
export function CookingProvider({ children }: { children: ReactNode }) {
  const { read, write } = usePanelRequest();
  const { key, state: opened } = useLocation();
  const from = useRef(opened);
  from.current = opened;
  const { looks, keepAwake, update } = useVisit();
  const visible = useVisible();
  const [cooks, setCooks] = useState<Cook[] | null>(null);
  const [old, setOld] = useState(false);
  const [said, setSaid] = useState<Record<string, string>>({});
  const [saidAt, setSaidAt] = useState<Record<string, string | undefined>>({});
  const say = useCallback((recipeId: string, words: string, step?: string) => {
    setSaid((all) =>
      (all[recipeId] ?? "") === words ? all : { ...all, [recipeId]: words },
    );
    setSaidAt((all) =>
      all[recipeId] === step ? all : { ...all, [recipeId]: step },
    );
  }, []);
  const [sending, setSending] = useState<string[]>([]);
  const [silenced, setSilenced] = useState<ReadonlySet<string>>(new Set());
  const [dropped, setDropped] = useState<ReadonlySet<string>>(new Set());
  const [wakes, setWakes] = useState(0);
  const { shown: presses, latest, change } = useKept<Press[]>("cooking", []);

  const latestCooks = useRef<Cook[]>([]);
  /** The presses that are on their way. Their own answer settles them, and not a read. */
  const inFlight = useRef(new Set<string>());
  const clock = useRef({ offset: 0, known: false, readAt: -Infinity });
  const now = useCallback(() => Date.now() + clock.current.offset, []);
  const sinceRead = useCallback(() => Date.now() - clock.current.readAt, []);

  const [taps, setTaps] = useState<Tap[]>([]);
  const lastLook = useRef<Promise<Cook[] | null>>(undefined);
  const lookNow = useRef<() => Promise<Cook[] | null>>(async () => null);
  const droppedHere = useRef(dropped);
  droppedHere.current = dropped;
  const writeNow = useRef(write);
  writeNow.current = write;
  const [steps] = useState(() =>
    stepTaps({
      write: (path, body) =>
        writeNow.current<Reply<"SavedCook">>(path, "POST", body),
      look: () => lookNow.current(),
      cooks: () => latestCooks.current,
      presses: latest,
      dropped: (id) => droppedHere.current.has(id),
      show: setTaps,
      ...{ change, say },
    }),
  );
  useEffect(() => () => steps.close(), [steps]);

  // Each request has a number. A reply to one from before the last change here is dropped.
  const turns = useRef({ asked: 0, least: 0, shown: 0 });
  const ask = useCallback(
    async (by: typeof read) => {
      const turn = ++turns.current.asked;
      const asked = Date.now();
      let reply;
      try {
        // It is asked again anyway, and a press waits for it.
        reply = await inTime((signal) =>
          by<Reply<"CookList">>(START, undefined, signal),
        );
      } catch (e) {
        if (turn >= turns.current.least) setOld(true);
        throw e;
      }
      if (!reply || turn < turns.current.least) return null;
      turns.current.least = turn;
      turns.current.shown = turn;
      const took = Date.now() - asked;
      const time = Date.parse(reply.read_at);
      if (time && (took <= SLOW_MS || !clock.current.known)) {
        clock.current.offset = time - asked - took / 2;
        clock.current.known = true;
      }
      clock.current.readAt = Date.now();
      const found = reply.cook_sessions;
      latestCooks.current = found;
      setOld(false);
      setCooks((before) =>
        before && sameValue(before, found) ? before : found,
      );
      // Drawn together, so that no older place shows in between.
      steps.read(found);
      const isSending = ({ name }: Press) =>
        inFlight.current.has(name) || steps.isSending(name);
      const planned = new Map<string, string>();
      for (const press of latest()) {
        const plan = planOfPress(press);
        if (!plan || press.arrived || isSending(press)) continue;
        const cook = await cookOfPlan(by, plan);
        if (cook !== undefined) planned.set(press.name, cook);
      }
      // This was asked after the answer to a press that arrived, so what became of it shows now.
      const answers = latest()
        .filter((press) => press.arrived || !isSending(press))
        .map(
          (press) =>
            [
              press,
              press.arrived ||
                settled(press, found, planned.get(press.name)) ||
                timerIsOver(press),
            ] as const,
        )
        .filter(([, answer]) => answer);
      if (answers.length) {
        const names = answers.map(([{ name }]) => name);
        change((all) => all.filter(({ name }) => !names.includes(name)));
        const without = answers.find(([, answer]) => answer === "no timer");
        if (without)
          setSaid((all) => ({
            ...all,
            [without[0].recipe]:
              `“${without[0].timer}” is not running. Tap the time again to start it.`,
          }));
      }
      return found;
    },
    [latest, change, steps],
  );
  /** What the household cooks after a change here. Null when it could not be read. */
  const look = useCallback((): Promise<Cook[] | null> => {
    const turn = turns.current.asked + 1;
    turns.current.least = turn;
    const looking: Promise<Cook[] | null> = ask(read)
      .catch(() => null)
      .then((found) => {
        if (found) return found;
        // A later read has overtaken this one, and it counts for both.
        if (turns.current.shown >= turn) return latestCooks.current;
        return lastLook.current === looking ? null : (lastLook.current ?? null);
      });
    lastLook.current = looking;
    return looking;
  }, [ask, read]);
  lookNow.current = look;

  // "Retry connection" and each page change ask as the page itself does.
  useLoad(ask, { key: key + " " + looks });
  usePoll({
    watch: visible ? "cooks " + wakes : null,
    now: wakes > 0,
    ask: () => ask(read),
    show: () => undefined,
    every: cooks?.length ? POLL_MS : IDLE_MS,
  });
  const wasVisible = useRef(visible);
  useEffect(() => {
    if (visible && !wasVisible.current) setWakes((n) => n + 1);
    wasVisible.current = visible;
  }, [visible]);
  const cooking = !!cooks?.length;
  useEffect(() => {
    if (!cooking || !visible) return;
    let last = Date.now();
    const every = setInterval(() => {
      if (Date.now() - last > SLEPT_MS) setWakes((n) => n + 1);
      last = Date.now();
    }, 1000);
    return () => clearInterval(every);
  }, [cooking, visible]);

  const due = useMemo(() => dueOf(cooks ?? [], silenced), [cooks, silenced]);
  const sound = useAlarm({
    due,
    now,
    wakes,
    ask: async () => {
      const found = await look();
      return found && dueOf(found, silenced);
    },
  });

  const settlePlans = useCallback(
    (plans: Plan[]) => {
      const cooked = new Set(
        plans.flatMap(({ id, status }) => (status === "planned" ? [] : [id])),
      );
      const isOver = (press: Press) =>
        cooked.has(planOfPress(press) ?? "") &&
        !press.body.timer &&
        !inFlight.current.has(press.name);
      if (latest().some(isOver))
        change((all) => all.filter((press) => !isOver(press)));
    },
    [latest, change],
  );

  const actions = useMemo(() => {
    /** When each press was made last. */
    const pressed = new Map<string, number>();

    /**
     * Sends a press and keeps it until it is settled. Null when it was not made, which it then
     * says, or when it is no press of its own.
     */
    async function send<T extends Reply<"SavedCook">>(
      press: Omit<Press, "body" | "before"> & {
        fields: object;
        /** Two quick taps on this are one, whatever the first one has changed by then. */
        tap?: string;
        /** The step that it makes the current one, with those before it. */
        at?: {
          cookId: string;
          step: Step;
          before: string[] | null;
          inList: boolean;
        };
      },
      refused: (
        code: string | undefined,
        message: string,
        why: Refusal | null,
      ) => string,
      /** What to send instead after a refusal of `body`, if anything. */
      again?: (e: unknown, body: Press["body"]) => object | null,
    ): Promise<{ reply: T; cooks: Cook[] | null; repeated: boolean } | null> {
      const { name, recipe, kind, fields, tap = name, at } = press;
      const since = Date.now() - (pressed.get(tap) ?? -Infinity);
      const twice = since >= 0 && since < DOUBLE_MS;
      if (inFlight.current.has(name) || twice) return null;
      pressed.set(tap, Date.now());
      const showSending = () => setSending([...inFlight.current]);
      let settling = true;
      /** Once, because the same press can be on its way again by the end of this one. */
      const ended = () => {
        if (!settling) return;
        settling = false;
        inFlight.current.delete(name);
        showSending();
      };
      inFlight.current.add(name);
      showSending();
      say(recipe, "");
      const step =
        at &&
        steps.time(recipe, at.cookId, at.step, at.before, name, at.inList);
      const waiting = latest().find((each) => each.name === name);
      let made: Press = {
        ...(waiting ?? {
          ...{ name, recipe, kind, path: press.path, timer: press.timer },
          body: { ...fields, operation_id: crypto.randomUUID() },
          before: latestCooks.current.flatMap((cook) =>
            cook.timers.map((timer) => timer.id),
          ),
        }),
        pressedAt: Date.now(),
      };
      try {
        for (;;) {
          try {
            // Before it goes, because the page can close while it is on its way.
            change((all) => [
              ...all.filter((each) => each.name !== name),
              made,
            ]);
            const reply = await write<T>(made.path, "POST", made.body);
            if (!reply) return null;
            if (step) step.saved(reply);
            else steps.heard(reply.id, reply);
            // It stays until the next read, so that a second press before that sends the same again.
            change((all) =>
              all.map((each) =>
                each.name === name ? { ...each, arrived: true } : each,
              ),
            );
            const cooks = await look();
            if (!cooks) step?.unread();
            return { reply, cooks, repeated: !!waiting };
          } catch (e) {
            pressed.delete(tap);
            if (!isFinal(e)) {
              // It asks its question now. A read may settle it at once.
              ended();
              step?.lost();
              void look();
              return null;
            }
            change((all) => all.filter((each) => each.name !== name));
            const next = again?.(e, made.body);
            if (!next) throw e;
            made = {
              ...made,
              body: { ...next, operation_id: crypto.randomUUID() },
            };
          }
        }
      } catch (e) {
        const why = whyRefused(e);
        const words = refused(why?.code, sentence(why?.message ?? ""), why);
        say(recipe, words, at?.inList ? at.step.step_id : undefined);
        step?.refused();
        // It has its answer, so the next press counts while the cooks are read again.
        ended();
        await look();
        return null;
      } finally {
        ended();
      }
    }
    /** In one order, because the name of a press is made of it. */
    const toldOf = ({ label, duration_seconds }: NewTimer) => ({
      ...{ label, duration_seconds },
    });
    const goneSince = (label: string) =>
      `“${label}” had started, and has ended since.`;
    const nameOf = (...parts: unknown[]) => JSON.stringify(parts);
    /** The label is not in it, because it can get the name of its part between two taps. */
    const tapOf = (recipeId: string, step: string, seconds: number) =>
      nameOf("time", recipeId, step, seconds);

    const start: Cooking["start"] = async (recipeId, scale, page, timer) => {
      const week = planFrom(from.current, recipeId);
      const pressedAt = Date.now();
      const asked = {
        ...{ recipe_id: recipeId, scale },
        ...(week && { planned_meal_id: week.id }),
        ...(timer && {
          timer: { ...toldOf(timer), step: { step_id: timer.step_id } },
        }),
      };
      const plan = page?.plan;
      const fields = { ...asked, ...(plan && { plan }) };
      const made = await send<Reply<"StartedCook">>(
        {
          // The plan is not in it, so that a press without an answer goes out as it was. One for the
          // recipe as written is another press than one on a page that shows choices.
          name: nameOf("start", page ? asked : { ...asked, written: true }),
          recipe: recipeId,
          ...{ kind: "start", path: START, timer: timer?.label, fields },
          tap: timer && tapOf(recipeId, timer.step_id, timer.duration_seconds),
        },
        (code, message) => {
          page?.onRefused?.();
          const changed = OLD[code ?? ""];
          if (!changed) return "Nothing started. " + message;
          if (page) {
            const left = SECOND_TAP_MS - (Date.now() - pressedAt);
            // A clock that was set back must not make it wait.
            setTimeout(
              () => page.onOld(changed),
              Math.min(left, SECOND_TAP_MS),
            );
          }
          return "Nothing started. " + NOW_SHOWN[changed];
        },
        (e, { operation_id: _, ...body }) => {
          const code = whyRefused(e)?.code;
          // That one never arrived, and was about a plan that this page shows no more.
          if (OLD[code ?? ""])
            return sameValue(body.plan, plan) ? null : fields;
          const { planned_meal_id, ...bare } = body;
          return planned_meal_id && WITHOUT_WEEK.includes(code) ? bare : null;
        },
      );
      if (!made) return null;
      const { reply, cooks, repeated } = made;
      const cook = cooks?.find(({ id }) => id === reply.id);
      if (repeated && cooks && !cook)
        say(recipeId, "That cook had started, and has ended since.");
      if (
        timer &&
        cook &&
        repeated &&
        !cook.timers.some(({ id }) => id === reply.timer_id)
      )
        say(recipeId, goneSince(timer.label));
      return cook ? { cook, reused: !!reply.reused } : null;
    };

    /**
     * Cooks what the household has saved, or goes on with the cook of it. No scale goes along,
     * because it would replace the one that was saved.
     */
    const startSaved = async (
      about: string,
      fields: object,
      {
        dishTitle,
        gone,
        hint = "",
      }: {
        dishTitle?: (dishId: string) => string | undefined;
        /** What to say when it is no longer there, if the server says too little. */
        gone?: string;
        /** What to do once its cook has ended. */
        hint?: string;
      },
    ) => {
      const made = await send<Reply<"StartedCook">>(
        {
          ...{ name: nameOf("start", fields), recipe: about, fields },
          ...{ kind: "start", path: START },
        },
        (code, message, why) => {
          if (gone && code === "not_found") return "Nothing started. " + gone;
          const dish = why?.dish_id && dishTitle?.(why.dish_id);
          return `Nothing started. ${dish ? dish + ": " : ""}${message}`;
        },
      );
      if (!made) return null;
      const { reply, cooks } = made;
      const cook = cooks?.find(({ id }) => id === reply.id);
      // A cook that is not in the list has ended. A repeated press gets its first answer all the same.
      if (cooks && !cook) {
        say(about, "That cook had started, and has ended since." + hint);
        return null;
      }
      const startedBy = (reply.reused && cook?.started_by) || null;
      return { reply, cooks, startedBy };
    };

    const startPlan: Cooking["startPlan"] = async (plan, dishTitle) => {
      const { id, recipe_id, meal_id } = plan;
      const fields = {
        planned_meal_id: id,
        ...(recipe_id ? { recipe_id } : { meal_id }),
      };
      const made = await startSaved(saidOf(plan), fields, { dishTitle });
      if (!made) return null;
      const { reply, cooks, startedBy } = made;
      return {
        cookId: reply.id,
        onRecipe:
          !!recipe_id && (!cooks || cookOf(cooks, recipe_id)?.id === reply.id),
        startedBy,
      };
    };

    const startMeal: Cooking["startMeal"] = async (mealId, dishTitle) => {
      const made = await startSaved(
        saidOfMeal(mealId),
        { meal_id: mealId },
        {
          dishTitle,
          gone: "The meal or a recipe in it was removed.",
          hint: " Press “Finish together” again to start a new one.",
        },
      );
      if (!made) return null;
      const { reply, startedBy } = made;
      if (startedBy)
        say(saidOfCook(reply.id), `Already cooking, started by ${startedBy}`);
      return reply.id;
    };

    const startTimer: Cooking["startTimer"] = async (
      recipeId,
      cookId,
      timer,
      step,
      before = null,
      inList = false,
    ) => {
      const fields = {
        ...toldOf(timer),
        step: step && { scope_id: step.scope_id, step_id: step.step_id },
      };
      const on = latestCooks.current.find(({ id }) => id === cookId);
      const pot = on && partOf(on, recipeId)?.scope_id;
      // Another part can have the same steps.
      const other = step && step.scope_id !== pot ? step.scope_id + " " : "";
      const tap = tapOf(
        recipeId,
        other + timer.step_id,
        timer.duration_seconds,
      );
      const made = await send<Reply<"StartedTimer">>(
        {
          ...{ name: nameOf("timer", cookId, fields), recipe: recipeId },
          ...{ kind: "timer", path: urlOf(cookId) + "/timers" },
          ...{ timer: timer.label, tap },
          at: step ? { cookId, step, before, inList } : undefined,
          // Its own state decides about a timer, so any version will do.
          fields: { ...fields, version: 1 },
        },
        (code, message) =>
          code === "already_closed" ? NO_TIMER : "No timer started. " + message,
      );
      if (!made?.repeated || !made.cooks) return;
      const cook = made.cooks.find(({ id }) => id === cookId);
      if (!cook) say(recipeId, HAS_ENDED + ", and its timers with it.");
      else if (!cook.timers.some(({ id }) => id === made.reply.timer_id))
        say(recipeId, goneSince(timer.label));
    };

    const silence = (timerId: string) =>
      setSilenced((all) => new Set(all).add(timerId));

    const changeTimer: Cooking["changeTimer"] = async (cook, timer, action) => {
      if (action === "acknowledge") silence(timer.id);
      const stopped =
        action === "acknowledge" && timer.step
          ? steps.stop(cook.id, timer.id, timer.step)
          : undefined;
      try {
        const reply = await write<Reply<"SavedCook">>(
          `${urlOf(cook.id)}/timers/${encodeURIComponent(timer.id)}/${action}`,
          "POST",
          { version: cook.version },
        );
        if (reply && stopped) stopped.saved(reply);
        else if (reply) steps.heard(cook.id, reply);
      } catch (e) {
        if (isFinal(e)) stopped?.refused();
        else stopped?.lost();
        void look();
        // Somebody else was first, or the cook has ended.
        return isFinal(e);
      }
      await look();
      return true;
    };
    async function tell(cook: Cook, path: string, fields: object) {
      try {
        await write(urlOf(cook.id) + path, "POST", fields);
      } finally {
        await look();
      }
    }
    return {
      ...{
        say,
        start,
        startPlan,
        startMeal,
        startTimer,
        ...{ move: steps.go, heard: steps.heard, left: steps.left },
        changeTimer,
        silence,
      },
      stillCooking: (cook: Cook) =>
        tell(cook, "/still-cooking", {
          // A new one each time, or a much later answer would be taken for this one.
          operation_id: crypto.randomUUID(),
        }),
      drop: async (cook: Cook) => {
        // Before the answer, or the page would say that somebody else dropped it.
        setDropped((all) => new Set(all).add(cook.id));
        try {
          await tell(cook, "/abandon", { version: cook.version });
        } catch (e) {
          setDropped((all) => new Set([...all].filter((id) => id !== cook.id)));
          throw e;
        }
      },
    };
  }, [write, look, latest, change, say, steps]);

  const value = useMemo<Cooking>(
    () => ({
      ...{ cooks, old, now, sinceRead, look, said, saidAt, dropped },
      ...{ settlePlans, opened, taps },
      sending: [
        ...sending,
        ...taps.flatMap(({ name, phase }) => (phase === "asks" ? [] : [name])),
      ],
      ...{ presses, sound: due.length ? sound : null, keepAwake },
      setKeepAwake: (keep) => update({ keepAwake: keep }),
      ...actions,
    }),
    [
      cooks,
      old,
      now,
      sinceRead,
      look,
      said,
      saidAt,
      sending,
      taps,
      dropped,
      settlePlans,
      opened,
      presses,
      due.length,
      sound,
      keepAwake,
      update,
      actions,
    ],
  );
  return (
    <CookingContext.Provider value={value}>{children}</CookingContext.Provider>
  );
}

/** The cook that the page of a recipe follows, or null. */
export function useCookOf(recipeId: string) {
  const { cooks } = useCooking();
  return useMemo(() => cookOf(cooks ?? [], recipeId), [cooks, recipeId]);
}

/** Draws again every second while `counting`, and at once when the device wakes. */
export function useSeconds(counting: boolean) {
  const [, tick] = useState(0);
  const visible = useVisible();
  useEffect(() => {
    if (!counting || !visible) return;
    const every = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(every);
  }, [counting, visible]);
}
