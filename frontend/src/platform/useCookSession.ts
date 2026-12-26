import { useEffect, useRef, useState } from "react";
import {
  checkInWords,
  keysOf,
  minutesOf,
  partsOf,
  sameMinutes,
  type Guidance,
  type Progress,
  type Schedule,
  type ScheduledTask,
  type ScheduleRequest,
  type ScopedAction,
  type StoredCookSession,
  type TaskDelay,
  type TaskProgress,
  type Timer,
} from "./cookSessionApi";
import { sameValue } from "./draftMerge";
import { useVisible } from "./pages/useOnline";
import {
  errorText,
  isFinal,
  usePanelRequest,
  whyRefused,
  type Refusal,
} from "./usePanelRequest";
import { inTime, usePoll } from "./usePoll";
import { useRecoverableDraft } from "./useRecoverableDraft";

/** The checks this device wants to change, by line, and the version a save of them names. */
type Changes = { lines: Record<string, boolean>; version?: number };
export type NewTimer = {
  label: string;
  duration_seconds: number;
  action: ScopedAction | null;
};
export type TimerAction = "pause" | "resume" | "cancel" | "acknowledge";
/** What the cook reports about a task, or takes back. */
export type TaskAction =
  | { what: "start" | "complete" }
  | { what: "delay"; fields: TaskDelay }
  | { what: "undo"; fields: { action: "start" | "complete" | "delay" } };
/** Whether what an action reported, as its reply said, is still so by now. */
function stillSo(
  action: TaskAction,
  then: TaskProgress | undefined,
  now: TaskProgress | undefined,
) {
  const amounts = [
    "delay_minutes",
    "added_active_minutes",
    "added_passive_minutes",
  ] as const;
  if (!("fields" in action))
    return !!(
      now?.completed_at ?? (action.what === "start" ? now?.started_at : null)
    );
  if (action.what === "delay")
    return amounts.every(
      (name) => minutesOf(now?.[name] ?? "0") >= minutesOf(then?.[name] ?? "0"),
    );
  const undone = action.fields.action;
  if (undone === "start") return !now?.started_at;
  if (undone === "complete") return !now?.completed_at;
  return amounts.every((name) => (now?.[name] ?? "0") === "0");
}
/** The reply to a change. A start also names its timer, and a new schedule comes whole. */
type Made = Progress &
  Partial<Pick<StoredCookSession, "schedule">> & { timer_id?: string };
/** A change to repeat. It may have been made, unless the server was `busy` each time. */
export type Unanswered = {
  /** With another one the server takes it for a new change, and with another version for a mistake. */
  operation_id: string;
  version: number;
  seen: unknown;
  busy?: boolean;
};
/** Where a change without an answer is kept, so that doing it again repeats the same request. */
export type Attempts = {
  get: () => Unanswered | undefined;
  /** Before each request goes out, so that not even a reload forgets it. */
  keep: (attempt: Unanswered) => void;
  /** The server refused it, or made it. The page may have been left by then. */
  settle: (made: boolean) => void;
};

/** Why it failed, for a cook. The server has a word of its own for a cook. */
const because = (e: unknown) => errorText(e).replace(/(cook) session/gi, "$1");
/** Runs it, and says why it failed in those words. */
async function plainly<T>(action: () => Promise<T>) {
  try {
    return await action();
  } catch (e) {
    throw new Error(because(e));
  }
}

/** The change may have been made. Doing it again repeats the same request. */
export class NoAnswer extends Error {
  constructor(cause: unknown, busy = false) {
    super(
      (busy
        ? ""
        : "No answer came, so it may or may not have been done. Do it again to make sure. ") +
        because(cause),
    );
  }
}
/** The server says itself what a busy database did to this change. Only an earlier try is unknown. */
const onlyBusy = (e: unknown, earlier?: Unanswered) =>
  whyRefused(e)?.code === "busy" && (!earlier || !!earlier.busy);
const requestKey = (path: string, fields: object) =>
  JSON.stringify([path, fields]);
const UNCHANGED: Record<string, boolean> = {};
/** What a write is told once the cook session, or a recipe in it, was removed. */
const GONE: string[] = ["not_found", "removed"];
const closedText = (state?: string) =>
  `This cook was already ${state === "completed" ? "recorded" : "dropped"}.`;
const notSaved = (state?: string) =>
  closedText(state) + " Your last change was not saved.";
/** Every dish and batch that is in a cook record. */
export const recordedIn = (session: Pick<Progress, "cook_records">) =>
  new Set(session.cook_records.flatMap((made) => made.scope_ids));
/** Beside which control something is said: the plan, its tools, the pause, being guided or one task. */
export type Place =
  | "plan"
  | "again"
  | "tools"
  | "pause"
  | "guidance"
  | `task:${ScheduledTask["id"]}`;
export type Said = { at: Place; words: string };
const PLAN_SAVED = "The plan is saved.";
/** Whether two plans were asked for alike. The server writes a time in its own way too. */
function sameRequest(one: ScheduleRequest, other: ScheduleRequest) {
  const asked = (plan: ScheduleRequest) => [
    plan.mode,
    plan.ready_by_at && Date.parse(plan.ready_by_at),
    plan.time_zone,
    plan.equipment_answers
      .map(({ task_ids, use, temperature }) =>
        JSON.stringify([[...task_ids].sort(), use, temperature]),
      )
      .sort(),
  ];
  return (
    sameMinutes(one.plating_minutes, other.plating_minutes) &&
    sameValue(asked(one), asked(other))
  );
}
/** Why the plan on screen is another one than before, although nobody here changed it. */
function planNews(
  before: Schedule | null,
  /** What was marked when that plan was made. */
  marks: StoredCookSession["task_progress"],
  now: StoredCookSession,
) {
  if (!before) return "Someone saved this plan.";
  if (!now.schedule || !sameRequest(before, now.schedule))
    return "The plan changed. Someone saved another one.";
  return sameValue(marks, now.task_progress)
    ? "The plan changed. Someone had the rest planned again."
    : "The times changed, because of what someone marked on a task.";
}
/** What differs between two states of one cook session, in words. */
function differences(
  before: StoredCookSession,
  now: StoredCookSession,
  checksVersion = before.checks_version,
) {
  return [
    now.checks_version !== checksVersion && "checks",
    !sameValue(now.timers, before.timers) && "timers",
    now.paused_at !== before.paused_at && "pause",
    !sameValue(now.cook_records, before.cook_records) && "recorded parts",
    !sameValue(now.task_progress, before.task_progress) && "task progress",
    now.schedule_version !== before.schedule_version && "schedule",
    now.guidance !== before.guidance && "guidance",
  ].filter(Boolean);
}
/** A longer round trip says too little about when the server read its clock. */
const SLOW_MS = 5000;

/**
 * One cook session as this device knows it, and every change made to it here.
 *
 * All writes share one `version`, so a change made anywhere refuses the next one from
 * here. A refused change is sent again by itself, unless what the cook acted on has
 * changed: the checks for a check, the timer for a timer, the pause for the pause, the
 * schedule for a schedule, the task for a task. Only then does the cook decide.
 *
 * - `session` is the newest progress any reply told. An older one replaces nothing.
 * - Unsaved checks are a recoverable draft, started from a `checks_version`. The draft
 *   follows newer progress by itself until another device changes the checks too.
 * - A change with no answer is repeated with its first key and version, which gets the
 *   original reply if it did arrive. A plan is settled without that, once a read shows it.
 */
export function useCookSession(id: string, onMissing: () => void) {
  const url = "/cook-sessions/" + encodeURIComponent(id);
  const main = usePanelRequest();
  // Apart from `main`, so a line can be checked while an earlier check is on its way.
  const saver = usePanelRequest();
  const [session, setSession] = useState<StoredCookSession | null>(null);
  // Ahead of `session` between a reply and its render.
  const known = useRef<StoredCookSession | null>(null);
  // The newest version that still has the checks of each `checks_version`.
  const versions = useRef(new Map<number, number>());
  const unanswered = useRef(new Map<string, Unanswered>());
  const [offset, setOffset] = useState(0);
  const [message, setMessage] = useState("");
  // Stands beside the control that it is about, which can be far from the top of the page.
  const [said, setSaid] = useState<Said | null>(null);
  const tell = (at: Place | undefined, words: string) =>
    at ? setSaid({ at, words }) : setMessage(words);
  /** Another device's plan came. `ours` are the versions that this one saved. */
  const [news, setNews] = useState<{ version: number; words: string } | null>(
    null,
  );
  const ours = useRef(new Set<number>());
  /** What was marked when the plan on screen was made. A reply can tell of a mark before its plan. */
  const marks = useRef<StoredCookSession["task_progress"]>([]);
  /** The last plan sent from here, until its answer. `lost` once there will be none. */
  const sentPlan = useRef<{
    fields: ScheduleRequest;
    at: Place;
    seen: number | null;
    lost: boolean;
  } | null>(null);
  /** Whether the plan on screen is what was sent from here, or as good as that. */
  function arrived() {
    const sent = sentPlan.current;
    const plan = known.current?.schedule;
    return (
      !!sent &&
      !!plan &&
      plan.version !== sent.seen &&
      sameRequest(plan, sent.fields)
    );
  }
  function settlePlan({ fields, at }: { fields: ScheduleRequest; at: Place }) {
    unanswered.current.delete(requestKey("/schedule", fields));
    sentPlan.current = null;
    setSaid({ at, words: PLAN_SAVED });
  }
  const [behind, setBehind] = useState("");
  const looks = useRef(0);
  // Whether `offset` came from a reply yet.
  const timed = useRef(false);

  function learn(
    next: Omit<Progress, "id" | "state"> & Partial<StoredCookSession>,
  ) {
    const { checks_version, version } = next;
    versions.current.set(
      checks_version,
      Math.max(version, versions.current.get(checks_version) ?? 0),
    );
    const before = known.current;
    if (before && version < before.version) return;
    known.current = { ...before!, ...next };
    setSession(known.current);
    const { schedule } = known.current;
    if (schedule?.version === before?.schedule?.version) {
      if (!before) marks.current = known.current.task_progress;
      return;
    }
    if (before && schedule) {
      // A mark makes a plan of its own, also right after the one that was sent.
      if (arrived() && sameValue(marks.current, known.current.task_progress))
        ours.current.add(schedule.version);
      if (ours.current.has(schedule.version)) setNews(null);
      else {
        const words = planNews(before.schedule, marks.current, known.current);
        setNews({ version: schedule.version, words });
        // It is no longer the plan on screen.
        setSaid((now) => (now?.words === PLAN_SAVED ? null : now));
      }
      const sent = sentPlan.current;
      if (sent?.lost && arrived()) settlePlan(sent);
    }
    marks.current = known.current.task_progress;
  }
  const learnRefusal = (why: Refusal) =>
    learn({
      version: why.version!,
      checks: why.checks!,
      checks_version: why.checks_version!,
      paused_at: why.paused_at!,
      timers: why.timers!,
      cook_records: why.cook_records!,
      schedule_version: why.schedule_version!,
      guidance: why.guidance!,
      task_progress: why.task_progress!,
    });

  /** Only a read and the writes that save a schedule return it, so any other reply can name a newer one. */
  const scheduleBehind =
    !!session &&
    session.schedule_version !== (session.schedule?.version ?? null);
  useEffect(() => {
    if (scheduleBehind) void look();
  }, [scheduleBehind, session?.schedule_version]); // eslint-disable-line react-hooks/exhaustive-deps

  /** What the draft was sent with last. */
  const attempt = useRef({ revision: "", version: 0 });
  const draft = useRecoverableDraft<StoredCookSession, Changes>({
    scope: () => "cook-session:" + id,
    revision: (saved) => String(saved.checks_version),
    value: () => ({ lines: {} }),
    prepare: ({ lines }, revision) => ({
      lines,
      version: versions.current.get(Number(revision)),
    }),
    adopt: ({ lines }, sent) => ({
      lines: Object.fromEntries(
        Object.entries(lines).filter(([key, want]) => sent.lines[key] !== want),
      ),
    }),
    merge: ({ lines }) => ({ lines }),
    send: async ({ id: operation_id, revision, value }, saved) => {
      attempt.current = { revision, version: value.version! };
      const progress = await saver.write<Progress>(url, "PATCH", {
        operation_id,
        version: value.version,
        checks: Object.entries(value.lines).map(([key, checked]) => {
          const [scope_id, kind, line_id] = JSON.parse(key) as string[];
          return { scope_id, kind, line_id, checked };
        }),
      });
      if (progress) learn(progress);
      return progress && { ...saved, ...progress };
    },
  });
  const { latest, settling } = draft;
  const changes = (draft.value ?? settling)?.lines ?? UNCHANGED;
  const saved = keysOf(session?.checks ?? []);
  const differing = Object.keys(changes).filter(
    (key) => saved.has(key) !== changes[key],
  );
  // An unconfirmed save may have arrived, so even a line set back is not settled.
  const unconfirmed = draft.unconfirmed || !!settling;
  const pending = unconfirmed ? Object.keys(changes) : differing;
  const conflict = !!latest && !!pending.length;

  /** Names the checks that this tab would give up on if the cook ended now. */
  let unsaved = "";
  if (session && differing.length) {
    const parts = partsOf(session);
    const lines = differing.map((key) =>
      checkInWords(parts, key, changes[key]),
    );
    const how = unconfirmed ? "may not have been" : "was not";
    unsaved = `This ${how} saved: ${lines.join("; ")}.`;
  }
  const unsavedNow = useRef(unsaved);
  unsavedNow.current = unsaved;

  // Keeps the unsaved checks on the newest progress, whatever told it. A save on its way
  // settles itself.
  useEffect(() => {
    if (!session || !draft.record || saver.busy) return;
    if (session.state !== "active") {
      if (unsaved) setMessage(closedText(session.state) + " " + unsaved);
      if (Object.keys(changes).length) draft.start(session);
    } else if (String(session.checks_version) !== draft.revision) {
      if (!differing.length) draft.start(session);
      else if (!draft.unconfirmed && latest?.version !== session.version)
        draft.review(session);
    }
  }, [session, draft, saver.busy, differing, unsaved, changes, latest]);

  /** Reads what the server has, and what time it is there. Null when there is nothing new to show. */
  async function reread() {
    const first = !timed.current;
    let slow: StoredCookSession | null = null;
    let overtaken = false;
    for (;;) {
      const asked = Date.now();
      let found: StoredCookSession | null;
      try {
        const ask = (signal?: AbortSignal) =>
          main.read<StoredCookSession>(url, undefined, signal);
        // Once it is on screen it is read again anyway, so a server that hangs must not stop that.
        found = await (known.current ? inTime(ask) : ask());
      } catch (e) {
        if (!known.current || whyRefused(e)?.code !== "not_found") {
          if (!slow || !first) throw e;
          // Enough to open it with.
          setBehind(because(e));
          return slow;
        }
        // Only an abandoned one can go, with a recipe that was removed.
        learn({ ...known.current, state: "abandoned" });
        setMessage(closedText("abandoned") + " It has since been removed.");
        return null;
      }
      if (!found) return null;
      setBehind("");
      // Only a read says what a timer has come to. Writes do not, so leave it out to compare them.
      const timers = found.timers.map(({ status: _, ...timer }) => timer);
      learn({ ...found, timers });
      // The reply to a later change came first, and only a read tells the whole of what is newer.
      if (!overtaken && found.version < known.current!.version) {
        overtaken = true;
        continue;
      }
      const took = Date.now() - asked;
      // The device may have slept while it waited, so ask once more before trusting the time.
      const trusted = took <= SLOW_MS || !!slow;
      if (trusted || !timed.current)
        setOffset(Date.parse(found.read_at) - asked - took / 2);
      timed.current = true;
      if (trusted) return found;
      slow = found;
    }
  }
  /** Reads it again beside whatever else goes on. A failure only says that this screen may be old. */
  async function look() {
    if (known.current?.state !== "active") return;
    const turn = ++looks.current;
    try {
      await reread();
    } catch (e) {
      if (turn === looks.current) setBehind(because(e));
    }
  }
  /** Another device abandoned or recorded it, so nothing sent from here can be saved. */
  async function closed(state: Refusal["state"]) {
    await look();
    if (known.current!.state === "active")
      learn({
        ...known.current!,
        state: state === "completed" ? "completed" : "abandoned",
      });
  }

  const load = () =>
    main.run(async () => {
      let found: Awaited<ReturnType<typeof reread>>;
      try {
        found = await reread();
      } catch (e) {
        if (known.current || whyRefused(e)?.code !== "not_found")
          throw new Error(because(e));
        return onMissing();
      }
      if (!found) return;
      // Also for a cook that has ended, because this tab can hold a check that was never saved.
      try {
        // If only this tab's own check came between, there is nothing to compare.
        if (await draft.open(found)) draft.keep();
      } catch (e) {
        // The page is there, so this belongs beside the check.
        saver.setError(because(e));
      }
    });
  useEffect(() => {
    void load();
    const onVisible = () => {
      if (document.visibilityState === "visible") void look();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** Sends every check made here. False when that is no longer this screen's to do. */
  async function flush(): Promise<boolean> {
    for (;;) {
      try {
        const outcome = await draft.save();
        if (!outcome?.edited) return !!outcome;
        // A line checked while another was on its way is sent straight after it.
        draft.keep();
      } catch (e) {
        const why = whyRefused(e);
        if (why?.code === "already_closed") {
          await closed(why.state);
          return false;
        }
        if (why?.code !== "cook_session_changed") {
          if (why && GONE.includes(why.code)) await look();
          throw e;
        }
        const { revision, version } = attempt.current;
        learnRefusal(why);
        if (String(why.checks_version) !== revision) {
          draft.review(known.current!);
          return false;
        }
        // Only a timer or the pause changed, so the same checks go out again.
        if (why.version! <= version) throw e;
      }
    }
  }
  const save = () =>
    saver.run(async () => {
      setMessage("");
      const repeated = draft.unconfirmed;
      await plainly(flush);
      // A repeated save gets its first reply, however much has changed since.
      if (repeated) await look();
    });
  function check(key: string, checked: boolean) {
    if (settling) return;
    const lines = { ...changes, [key]: checked };
    // Undone before anything was sent.
    if (!draft.unconfirmed && saved.has(key) === checked) delete lines[key];
    draft.change({ lines });
    if (draft.unconfirmed || Object.keys(lines).length) void save();
  }

  /**
   * Makes one change of a timer, a task, the pause, the guidance or the schedule. `about` picks what the cook acted on.
   * Resolves to its reply, or null when it was not made. Throws what to tell the cook beside the control.
   */
  async function change(
    path: string,
    fields: object,
    about: (now: StoredCookSession) => unknown,
    moved: string,
    {
      method = "POST",
      adds = false,
      at,
      attempts,
    }: {
      method?: string;
      adds?: boolean;
      at?: Place;
      /** Kept elsewhere than in this page. */
      attempts?: Attempts;
    } = {},
  ): Promise<Made | null> {
    setMessage("");
    setSaid(null);
    if (!navigator.onLine)
      throw new Error("There is no connection, so nothing was sent.");
    const key = requestKey(path, fields);
    const seen = about(known.current!);
    const { get, keep, settle }: Attempts = attempts ?? {
      get: () => unanswered.current.get(key),
      keep: (attempt) => void unanswered.current.set(key, attempt),
      settle: () => void unanswered.current.delete(key),
    };
    const earlier = get();
    // What `adds` to an earlier one would count twice, so its first request is repeated whatever is on screen by now.
    let version =
      earlier && (adds || sameValue(earlier.seen, seen))
        ? earlier.version
        : known.current!.version;
    for (;;) {
      const operation_id =
        version === earlier?.version
          ? earlier.operation_id
          : crypto.randomUUID();
      keep({ operation_id, version, seen });
      try {
        const body = { operation_id, ...fields, version };
        const progress = await main.write<Made>(url + path, method, body, () =>
          settle(true),
        );
        if (!progress) return null;
        if (progress.schedule) ours.current.add(progress.schedule.version);
        learn(progress);
        // A read can have told of it before this reply did.
        setNews((now) => (now && ours.current.has(now.version) ? null : now));
        // A repeated change gets its first reply, however much has changed since.
        if (version === earlier?.version) await look();
        return progress;
      } catch (e) {
        if (!isFinal(e)) {
          const busy = onlyBusy(e, earlier);
          keep({ operation_id, version, seen, busy });
          throw new NoAnswer(e, busy);
        }
        const why = whyRefused(e);
        // One that goes out once more stays kept, because that request can be lost too.
        if (why?.code !== "cook_session_changed") settle(false);
        if (why?.code === "already_closed") {
          setMessage(notSaved(why.state));
          await closed(why.state);
          return null;
        }
        if (why?.code === "wrong_state") {
          tell(at, why.message);
          await look();
          return null;
        }
        if (why?.code !== "cook_session_changed") {
          if (why && GONE.includes(why.code)) await look();
          throw new Error("It was not done. " + because(e));
        }
        learnRefusal(why);
        if (!sameValue(about(known.current!), seen)) {
          settle(false);
          tell(at, moved);
          return null;
        }
        if (why.version! <= version) {
          settle(false);
          throw new Error("It was not done. " + because(e));
        }
        version = known.current!.version;
      }
    }
  }
  /** Whether it started. A repeated start can find that its timer has ended since. */
  function started(timer: NewTimer, made: Made | null) {
    const { state, timers } = known.current!;
    if (
      made &&
      state === "active" &&
      !timers.some((t) => t.id === made.timer_id)
    )
      setMessage(`“${timer.label}” had started, and has ended since.`);
    return !!made;
  }
  /** It is never sent again by itself. A cook who pressed long ago may not want it any more. */
  const startTimer = async (timer: NewTimer, attempts: Attempts) =>
    started(
      timer,
      await change("/timers", timer, () => null, "", { attempts }),
    );
  const changeTimer = async (timer: Timer, action: TimerAction) =>
    void (await change(
      `/timers/${encodeURIComponent(timer.id)}/${action}`,
      {},
      (now) => now.timers.find((t) => t.id === timer.id) ?? null,
      `“${timer.label}” had changed in the meantime, so your change was not made. The timers are shown as they are now.`,
    ));
  async function setPaused(paused: boolean) {
    const made = await change(
      paused ? "/pause" : "/resume",
      {},
      (now) => now.paused_at,
      "The pause had changed in the meantime, so your change was not made. It is shown as it is now.",
      { at: "pause" },
    );
    // A repeated one can find that another device has changed it back.
    const { state, paused_at } = known.current!;
    if (made && state === "active" && !!paused_at !== paused)
      tell(
        "pause",
        paused
          ? "Cooking had been paused, and was resumed since."
          : "Cooking had been resumed, and was paused since.",
      );
  }

  /** Whether it was saved. The cook decides again only if another schedule was saved meanwhile. */
  async function saveSchedule(asked: ScheduleRequest, at: Place = "plan") {
    const seen = known.current!.schedule_version;
    const sent = { fields: asked, at, seen, lost: false };
    sentPlan.current = sent;
    let made: Made | null;
    try {
      made = await change(
        "/schedule",
        asked,
        (now) => now.schedule_version,
        "The plan changed in the meantime, so yours was not saved. Look at the newer one, and press again if you still want yours.",
        { method: "PUT", at },
      );
    } catch (e) {
      if (!(e instanceof NoAnswer)) sentPlan.current = null;
      else if (arrived()) {
        settlePlan(sent);
        return true;
      } else sent.lost = true;
      throw e;
    }
    sentPlan.current = null;
    const { state, schedule_version } = known.current!;
    if (made && state === "active")
      tell(
        at,
        schedule_version === made.schedule_version
          ? PLAN_SAVED
          : "Your plan had been saved, and another one replaced it since.",
      );
    return !!made;
  }

  /** Only shows or hides what guides the cook. It plans nothing again. */
  async function setGuidance(guidance: Guidance) {
    const made = await change(
      "",
      { guidance },
      (now) => now.guidance,
      "Guided cooking had been switched in the meantime. It is shown as it is now.",
      { method: "PATCH", at: "guidance" },
    );
    if (made && known.current!.guidance !== guidance)
      tell("guidance", "Guided cooking was switched back since.");
  }

  /**
   * Reports one task, or takes that back. Whether it was saved. A delay counts from the plan on
   * screen, so the cook decides again when that changed.
   */
  async function changeTask(
    { id: taskId, label }: ScheduledTask,
    action: TaskAction,
  ) {
    const delays = action.what === "delay";
    const at: Place = `task:${taskId}`;
    const path = `/tasks/${encodeURIComponent(taskId)}/${action.what}`;
    const fields = "fields" in action ? action.fields : {};
    const about = (now: Pick<Progress, "task_progress">) =>
      now.task_progress.find((said) => said.task_id === taskId);
    const repeated = unanswered.current.has(requestKey(path, fields));
    const made = await change(
      path,
      fields,
      (now) => [about(now) ?? null, delays && now.schedule_version],
      delays
        ? `The plan changed in the meantime, so the delay of “${label}” was not saved. Look at the newer plan and save it again if you still want it.`
        : `“${label}” had changed in the meantime, so your change was not made. It is shown as it is now.`,
      { adds: delays, at },
    );
    if (!made || known.current!.state !== "active") return !!made;
    // A repeated one gets its first reply, and can find that it was taken back or done again since.
    if (!stillSo(action, about(made), about(known.current!))) {
      tell(
        at,
        `Your change to “${label}” had been saved, and was changed again since. It is shown as it is now. Make it again if you still want it.`,
      );
      return false;
    }
    if (delays && repeated)
      tell(at, `The delay of “${label}” is saved. It counts once.`);
    return true;
  }

  // Someone answers the question from what was on screen when it was asked.
  const seen = useRef<StoredCookSession | null>(null);
  const seenBeforeDrop = () => {
    seen.current = known.current;
  };
  /**
   * Never sent again by itself. The cook confirms after hearing what changed. Throws why it was not
   * dropped, or that nobody knows.
   */
  async function abandon() {
    setMessage("");
    const before = seen.current ?? known.current!;
    let asked = false;
    let checksVersion = before.checks_version;
    /** What differs from the screen the cook confirmed, apart from checks saved here. */
    const moved = () => differences(before, known.current!, checksVersion);
    try {
      // A check with no answer may have been saved, which moves the version.
      let settled = true;
      if (draft.unconfirmed) {
        settled = await flush();
        if (settled) checksVersion = known.current!.checks_version;
      }
      if (settled && !moved().length) {
        const { version } = known.current!;
        const body = { version };
        asked = true;
        const progress = await main.write<Progress>(
          url + "/abandon",
          "POST",
          body,
        );
        if (!progress) return;
        // Also a line that was checked while this was on its way.
        const lost = unsavedNow.current;
        draft.start({ ...before, ...progress });
        learn(progress);
        // The page itself says that it was dropped.
        setMessage(
          `${progress.cook_records.length ? "Nothing else" : "Nothing"} was taken from stock. ${lost}`.trim(),
        );
      }
    } catch (e) {
      const why = whyRefused(e);
      if (why?.code === "already_closed") {
        setMessage(closedText(why.state));
        await closed(why.state);
      } else if (why?.code === "cook_session_changed") learnRefusal(why);
      else
        throw new Error(
          (asked && !isFinal(e)
            ? "No answer came, so it may or may not have been dropped. Press “Yes, drop it” again to make sure. "
            : "It was not dropped. ") + because(e),
        );
    }
    if (known.current!.state !== "active") return;
    const what = moved().join(" and ") || "progress";
    seenBeforeDrop();
    throw new Error(
      `The ${what} changed, so it was not dropped. Drop it again if you still want to.`,
    );
  }
  const refresh = () =>
    main.run(async () => {
      setMessage("");
      await plainly(reread);
    });
  // After a failed read nothing else would ask again before the next change.
  const visible = useVisible();
  usePoll({
    watch: behind && visible && session?.state === "active" ? id : null,
    ask: async () => {
      await look();
      return null;
    },
    show: () => undefined,
  });

  return {
    session,
    /** Add it to this device's clock to get the server's, in milliseconds. */
    offset,
    message,
    /** What a change came to that says so beside its own control. */
    said,
    /** Something else is typed or chosen there by now, so it is no longer said. */
    unsay: (at: Place) => setSaid((now) => (now?.at === at ? null : now)),
    /** Why the plan on screen changed without a press here. */
    news: news?.words ?? "",
    busy: main.busy,
    error: main.error,
    /** Why the progress on screen may be old. */
    behind: session?.state === "active" ? behind : "",
    load,
    refresh,
    look,
    abandon,
    /** Call it when the question whether to drop the cook opens. */
    seenBeforeDrop,
    checks: {
      saved,
      changes,
      pending,
      /** Another device changed the checks too, so the cook decides. */
      conflict,
      /** A tap would replace what is still being settled, or what the cook has to choose about. */
      held: conflict || !!settling,
      saving: saver.busy || !!settling,
      error: saver.error,
      /** False when this tab could not keep the newest changes. */
      stored: draft.stored,
      check,
      save: () => void save(),
      apply: () => {
        draft.keep();
        void save();
      },
      drop: () => draft.start(known.current!),
    },
    startTimer,
    changeTimer,
    setPaused,
    setGuidance,
    changeTask,
    saveSchedule,
    /** The schedule on hand is not the newest one, which is on its way or could not be read. */
    scheduleBehind,
  };
}
