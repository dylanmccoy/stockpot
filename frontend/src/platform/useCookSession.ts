import { useEffect, useRef, useState } from "react";
import {
  keysOf,
  minutesOf,
  type CookEdit,
  type CookRecord,
  type CookReview,
  type Guidance,
  type Progress,
  type ScheduledTask,
  type ScheduleRequest,
  type ScopedAction,
  type SentOutput,
  type StoredCookSession,
  type TaskDelay,
  type TaskProgress,
  type Timer,
} from "./cookSessionApi";
import { sameValue } from "./draftMerge";
import {
  errorText,
  isFinal,
  usePanelRequest,
  whyRefused,
  type Refusal,
} from "./usePanelRequest";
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
type Unanswered = { version: number; seen: unknown; busy?: boolean };

/** The change may have been made. Doing it again repeats the same request. */
export class NoAnswer extends Error {
  constructor(cause: unknown, busy = false) {
    super(
      (busy
        ? ""
        : "No answer came, so it may or may not have been done. Do it again to make sure. ") +
        errorText(cause),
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
  `This cook session was already ${state === "completed" ? "recorded" : "abandoned"}.`;
const notSaved = (state?: string) =>
  closedText(state) + " Your last change was not saved.";
/** Why this request recorded nothing. */
export type NotRecorded =
  | { because: "progress"; moved: string }
  | { because: "stock" | "review" }
  /** These parts are recorded already, perhaps by an earlier try that got no answer. */
  | { because: "recorded"; scopes: string[] }
  /** A food cannot take what was kept, or a new one of this name cannot be made. */
  | { because: "food"; food_id?: string; name?: string; message: string };
/** Every dish and batch that is in a cook record. */
export const recordedIn = (session: Pick<Progress, "cook_records">) =>
  new Set(session.cook_records.flatMap((made) => made.scope_ids));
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
 *   original reply if it did arrive.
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
  const [behind, setBehind] = useState("");
  // What this device recorded, so it need not be asked for again.
  const [records, setRecords] = useState<Record<string, CookRecord>>({});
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
  const { latest } = draft;
  const changes = draft.value?.lines ?? UNCHANGED;
  const saved = keysOf(session?.checks ?? []);
  const differing = Object.keys(changes).filter(
    (key) => saved.has(key) !== changes[key],
  );
  // An unconfirmed save may have arrived, so even a line set back is not settled.
  const pending = draft.unconfirmed ? Object.keys(changes) : differing;

  // Keeps the unsaved checks on the newest progress, whatever told it. A save on its way
  // settles itself.
  useEffect(() => {
    if (!session || !draft.record || saver.busy) return;
    if (session.state !== "active") {
      if (differing.length)
        setMessage(
          draft.unconfirmed
            ? closedText(session.state) +
                " Your last change may not have been saved."
            : notSaved(session.state),
        );
      if (Object.keys(changes).length) draft.start(session);
    } else if (String(session.checks_version) !== draft.revision) {
      if (!differing.length) draft.start(session);
      else if (!draft.unconfirmed && latest?.version !== session.version)
        draft.review(session);
    }
  }, [session, draft, saver.busy, differing.length, changes, latest]);

  /** Reads what the server has, and what time it is there. Null when there is nothing new to show. */
  async function reread() {
    const first = !timed.current;
    let slow: StoredCookSession | null = null;
    let overtaken = false;
    for (;;) {
      const asked = Date.now();
      let found: StoredCookSession | null;
      try {
        found = await main.read<StoredCookSession>(url);
      } catch (e) {
        if (!known.current || whyRefused(e)?.code !== "not_found") {
          if (!slow || !first) throw e;
          // Enough to open it with.
          setBehind(errorText(e));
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
      if (turn === looks.current) setBehind(errorText(e));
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
        if (known.current || whyRefused(e)?.code !== "not_found") throw e;
        return onMissing();
      }
      if (!found) return;
      if (found.state !== "active") draft.start(found);
      // Only this tab's own check came between, so there is nothing to compare.
      else if (await draft.open(found)) draft.keep();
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
      await flush();
      // A repeated save gets its first reply, however much has changed since.
      if (repeated) await look();
    });
  function check(key: string, checked: boolean) {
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
    { method = "POST", adds = false }: { method?: string; adds?: boolean } = {},
  ): Promise<Made | null> {
    setMessage("");
    const key = requestKey(path, fields);
    const seen = about(known.current!);
    const earlier = unanswered.current.get(key);
    // What `adds` to an earlier one would count twice, so its first request is repeated whatever is on screen by now.
    let version =
      earlier && (adds || sameValue(earlier.seen, seen))
        ? earlier.version
        : known.current!.version;
    for (;;) {
      unanswered.current.set(key, { version, seen });
      try {
        const body = { ...fields, version };
        const progress = await main.write<Made>(url + path, method, body);
        if (!progress) return null;
        unanswered.current.delete(key);
        learn(progress);
        // A repeated change gets its first reply, however much has changed since.
        if (version === earlier?.version) await look();
        return progress;
      } catch (e) {
        if (!isFinal(e)) {
          const busy = onlyBusy(e, earlier);
          unanswered.current.set(key, { version, seen, busy });
          throw new NoAnswer(e, busy);
        }
        unanswered.current.delete(key);
        const why = whyRefused(e);
        if (why?.code === "already_closed") {
          setMessage(notSaved(why.state));
          await closed(why.state);
          return null;
        }
        if (why?.code === "wrong_state") {
          setMessage(why.message);
          await look();
          return null;
        }
        if (why?.code !== "cook_session_changed") {
          if (why && GONE.includes(why.code)) await look();
          throw new Error("It was not done. " + errorText(e));
        }
        learnRefusal(why);
        if (!sameValue(about(known.current!), seen)) {
          setMessage(moved);
          return null;
        }
        if (why.version! <= version)
          throw new Error("It was not done. " + errorText(e));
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
  const startTimer = async (timer: NewTimer) =>
    started(timer, await change("/timers", timer, () => null, ""));
  /**
   * Finds out whether an unanswered start was made, once a timer like it is on screen.
   * Repeating the request gets its first reply, or a refusal when another change was saved
   * instead. It never starts a second one.
   */
  async function confirmStart(timer: NewTimer): Promise<boolean> {
    const key = requestKey("/timers", timer);
    const { version } = unanswered.current.get(key)!;
    try {
      const body = { ...timer, version };
      const progress = await main.write<Made>(url + "/timers", "POST", body);
      if (!progress) return false;
      unanswered.current.delete(key);
      learn(progress);
      return started(timer, progress);
    } catch (e) {
      if (!isFinal(e)) throw new NoAnswer(e);
      unanswered.current.delete(key);
      throw new Error(
        "It did not start. The timer like it was started elsewhere. Start yours again if you still want it.",
      );
    }
  }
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
    );
    // A repeated one can find that another device has changed it back.
    const { state, paused_at } = known.current!;
    if (made && state === "active" && !!paused_at !== paused)
      setMessage(
        paused
          ? "Cooking had been paused, and was resumed since."
          : "Cooking had been resumed, and was paused since.",
      );
  }

  /** Whether it was saved. The cook decides again only if another schedule was saved meanwhile. */
  async function saveSchedule(asked: ScheduleRequest) {
    const made = await change(
      "/schedule",
      asked,
      (now) => now.schedule_version,
      "The schedule changed in the meantime, from here or another device, so this one was not saved. Save it again if you still want it.",
      { method: "PUT" },
    );
    const { state, schedule_version } = known.current!;
    if (made && state === "active")
      setMessage(
        schedule_version === made.schedule_version
          ? "The schedule is saved."
          : "Your schedule had been saved, and another one replaced it since.",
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
      { method: "PATCH" },
    );
    if (made && known.current!.guidance !== guidance)
      setMessage("Guided cooking was switched back since.");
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
      { adds: delays },
    );
    if (!made || known.current!.state !== "active") return !!made;
    // A repeated one gets its first reply, and can find that it was taken back or done again since.
    if (!stillSo(action, about(made), about(known.current!))) {
      setMessage(
        `Your change to “${label}” had been saved, and was changed again since. It is shown as it is now. Make it again if you still want it.`,
      );
      return false;
    }
    if (delays && repeated)
      setMessage(`The delay of “${label}” is saved. It counts once.`);
    return true;
  }

  /** Never sent again by itself. The cook confirms after seeing what changed. */
  const abandon = (done: () => void) =>
    main.run(async () => {
      setMessage("");
      const before = known.current!;
      let checksVersion = before.checks_version;
      /** What differs from the screen the cook confirmed, apart from checks saved here. */
      const moved = () => differences(before, known.current!, checksVersion);
      try {
        // A check with no answer may have been saved, which moves the version.
        const settled = !draft.unconfirmed || !!latest || (await flush());
        if (settled) checksVersion = known.current!.checks_version;
        if (settled && !moved().length) {
          const { version } = known.current!;
          const body = { version };
          const progress = await main.write<Progress>(
            url + "/abandon",
            "POST",
            body,
          );
          if (!progress) return;
          draft.start({ ...before, ...progress });
          learn(progress);
          setMessage(
            progress.cook_records.length
              ? "Cook session abandoned. What was recorded stays recorded, and nothing else was taken from stock."
              : "Cook session abandoned. Nothing was taken from stock.",
          );
        }
      } catch (e) {
        const why = whyRefused(e);
        if (why?.code === "already_closed") {
          setMessage(closedText(why.state));
          await closed(why.state);
        } else if (why?.code === "cook_session_changed") learnRefusal(why);
        else throw e;
      }
      if (known.current!.state === "active")
        setMessage(
          `The ${moved().join(" and ") || "progress"} changed, so it was not abandoned. Abandon it again if you still want to.`,
        );
      done();
    });
  /** Null once it is closed, which the screen then shows. */
  async function whileOpen<T>(send: () => Promise<T>): Promise<T | null> {
    setMessage("");
    try {
      return await send();
    } catch (e) {
      const why = whyRefused(e);
      if (why?.code !== "already_closed") throw e;
      setMessage(closedText(why.state));
      await closed(why.state);
      return null;
    }
  }
  /** The reviews nobody has confirmed yet, from anyone in the household. */
  const readReviews = async () =>
    (await main.read<{ cook_reviews: CookReview[] }>(url + "/cook-reviews"))
      ?.cook_reviews ?? null;
  /**
   * Saves what recording these parts would take now, without any that is recorded since.
   * It changes nothing else, so newer progress never stops it. Null when none is left.
   */
  const review = (parts: string[]) =>
    whileOpen(async () => {
      for (;;) {
        const { version } = known.current!;
        const recorded = recordedIn(known.current!);
        const scope_ids = parts.filter((scope) => !recorded.has(scope));
        if (!scope_ids.length) return null;
        try {
          const body = { version, scope_ids };
          return await main.write<CookReview>(
            url + "/cook-reviews",
            "POST",
            body,
          );
        } catch (e) {
          const why = whyRefused(e);
          if (why?.code !== "cook_session_changed") throw e;
          learnRefusal(why);
          if (known.current!.version <= version) throw e;
        }
      }
    });
  /** This route takes no key. Discarding twice is the same as once. */
  const discardReview = (reviewId: string) =>
    whileOpen(() =>
      main.write(
        url + "/cook-reviews/" + encodeURIComponent(reviewId),
        "DELETE",
        { operation_id: undefined },
      ),
    );
  /**
   * Records the parts of one review. Never sent again by itself, because it takes from stock.
   * The same fields after no answer repeat the first request, which gets its reply if it did arrive.
   * Resolves to why nothing was recorded, or null when it was or the screen now says how it ended.
   */
  const complete = (
    parts: string[],
    fields: {
      review_id: string;
      deduct: boolean;
      edits: CookEdit[];
      outputs: SentOutput[];
    },
  ) =>
    whileOpen<NotRecorded | null>(async () => {
      const before = known.current!;
      const key = requestKey("/complete", fields);
      const earlier = unanswered.current.get(key);
      const { version } = earlier ?? before;
      /** What this review holds that is recorded by now, whoever did it. */
      const taken = () => {
        const recorded = recordedIn(known.current!);
        return parts.filter((scope) => recorded.has(scope));
      };
      try {
        const made = await main.write<Progress & { cook_record: CookRecord }>(
          url + "/complete",
          "POST",
          { ...fields, version },
        );
        if (!made) return null;
        unanswered.current.delete(key);
        const { cook_record, ...progress } = made;
        setRecords((all) => ({ ...all, [cook_record.id]: cook_record }));
        const whole = progress.state === "completed";
        learn({
          ...progress,
          ...(whole && { cook_record_id: cook_record.id }),
        });
        // A repeated one gets its first reply, however much has changed since.
        if (earlier) await look();
        const credited = cook_record.scopes.some((each) => each.output?.credit);
        setMessage(
          (whole ? "The meal is recorded" : "What you selected is recorded") +
            (cook_record.deducted
              ? ", and its stock is updated."
              : ". Nothing was taken from stock." +
                (credited ? " What you kept was added to it." : "")) +
            (known.current!.state === "active"
              ? " The rest can be recorded later."
              : ""),
        );
        return null;
      } catch (e) {
        if (!isFinal(e)) {
          const busy = onlyBusy(e, earlier);
          unanswered.current.set(key, { version, seen: null, busy });
          throw new NoAnswer(e, busy);
        }
        unanswered.current.delete(key);
        const why = whyRefused(e);
        if (
          why?.code === "other_unit" ||
          why?.code === "already_exists" ||
          (why?.code === "stock_changed" && why.food_id)
        )
          return {
            because: "food",
            food_id: why.food_id,
            name: why.name,
            message:
              why.code === "already_exists"
                ? `A food called “${why.name}” already exists, so it cannot be made again. Pick that food if the list has it, or choose another name.`
                : why.message,
          };
        if (why?.code === "stock_changed") return { because: "stock" };
        if (why?.code === "cook_session_changed") {
          learnRefusal(why);
          if (taken().length) return { because: "recorded", scopes: taken() };
          const moved = differences(before, known.current!).join(" and ");
          return { because: "progress", moved: moved || "progress" };
        }
        if (why?.code !== "not_found") throw e;
        // The review may be gone, or the whole cook session.
        await look();
        if (known.current!.state !== "active") return null;
        return taken().length
          ? { because: "recorded", scopes: taken() }
          : { because: "review" };
      }
    });
  const refresh = () =>
    main.run(async () => {
      setMessage("");
      if (await reread()) setMessage("Progress is up to date.");
    });

  return {
    session,
    /** Add it to this device's clock to get the server's, in milliseconds. */
    offset,
    message,
    busy: main.busy,
    error: main.error,
    /** Why the progress on screen may be old. */
    behind,
    load,
    refresh,
    abandon,
    records,
    readReviews,
    review,
    discardReview,
    complete,
    checks: {
      saved,
      changes,
      pending,
      /** Another device changed the checks too, so the cook decides. */
      conflict: !!latest && !!pending.length,
      saving: saver.busy,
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
    confirmStart,
    changeTimer,
    setPaused,
    setGuidance,
    changeTask,
    saveSchedule,
    /** The schedule on hand is not the newest one, which is on its way or could not be read. */
    scheduleBehind,
  };
}
