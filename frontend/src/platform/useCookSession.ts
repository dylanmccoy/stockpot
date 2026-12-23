import { useEffect, useRef, useState } from "react";
import {
  keysOf,
  type Progress,
  type ScopedAction,
  type StoredCookSession,
  type Timer,
} from "./cookSessionApi";
import { sameValue } from "./draftMerge";
import {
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
/** A change the server never answered. It may have been made. */
type Unanswered = { version: number; seen: unknown };

const requestKey = (path: string, fields: object) =>
  JSON.stringify([path, fields]);
const UNCHANGED: Record<string, boolean> = {};
const CLOSED = "This cook session was already abandoned.";
const NOT_SAVED = CLOSED + " Your last change was not saved.";

/**
 * One cook session as this device knows it, and every change made to it here.
 *
 * All writes share one `version`, so a change made anywhere refuses the next one from
 * here. A refused change is sent again by itself, unless what the cook acted on has
 * changed: the checks for a check, the timer for a timer, the pause for the pause. Only
 * then does the cook decide.
 *
 * - `session` is the newest progress any reply told. An older one replaces nothing.
 * - Unsaved checks are a recoverable draft, started from a `checks_version`. The draft
 *   follows newer progress by itself until another device changes the checks too.
 * - A change with no answer is repeated with its first key and version, which gets the
 *   original reply if it did arrive.
 */
export function useCookSession(id: string) {
  const url = "/cook-sessions/" + encodeURIComponent(id);
  const main = usePanelRequest();
  // Apart from `main`, so a line can be checked while an earlier check is on its way.
  const saver = usePanelRequest();
  const watcher = usePanelRequest();
  const [session, setSession] = useState<StoredCookSession | null>(null);
  // Ahead of `session` between a reply and its render.
  const known = useRef<StoredCookSession | null>(null);
  // The newest version that still has the checks of each `checks_version`.
  const versions = useRef(new Map<number, number>());
  const unanswered = useRef(new Map<string, Unanswered>());
  const [offset, setOffset] = useState(0);
  const [message, setMessage] = useState("");

  function learn(next: Omit<Progress, "id" | "state"> & Partial<Progress>) {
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
    });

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
            ? CLOSED + " Your last change may not have been saved."
            : NOT_SAVED,
        );
      if (Object.keys(changes).length) draft.start(session);
    } else if (String(session.checks_version) !== draft.revision) {
      if (!differing.length) draft.start(session);
      else if (!draft.unconfirmed && latest?.version !== session.version)
        draft.review(session);
    }
  }, [session, draft, saver.busy, differing.length, changes, latest]);

  /** Reads what the server has, and what time it is there. */
  async function reread(read: typeof main.read) {
    const asked = Date.now();
    const found = await read<StoredCookSession>(url);
    if (!found) return null;
    setOffset(Date.parse(found.read_at) - (asked + Date.now()) / 2);
    watcher.setError("");
    learn(found);
    return found;
  }
  /** Another device abandoned it, so nothing sent from here can be saved. */
  async function closed() {
    try {
      await reread(main.read);
    } finally {
      if (known.current!.state === "active")
        learn({ ...known.current!, state: "abandoned" });
    }
  }

  const load = () =>
    main.run(async () => {
      const found = await reread(main.read);
      if (!found) return;
      if (found.state !== "active") draft.start(found);
      // Only this tab's own check came between, so there is nothing to compare.
      else if (await draft.open(found)) draft.keep();
    });
  useEffect(() => {
    void load();
    const look = () => {
      if (document.visibilityState !== "visible") return;
      if (known.current?.state !== "active") return;
      void watcher.run(async () => void (await reread(watcher.read)));
    };
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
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
          await closed();
          return false;
        }
        if (why?.code !== "cook_session_changed") throw e;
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
      await flush();
    });
  function check(key: string, checked: boolean) {
    const lines = { ...changes, [key]: checked };
    // Undone before anything was sent.
    if (!draft.unconfirmed && saved.has(key) === checked) delete lines[key];
    draft.change({ lines });
    if (draft.unconfirmed || Object.keys(lines).length) void save();
  }

  /**
   * Makes one change of a timer or the pause. `about` picks what the cook acted on.
   * Resolves to whether it was made, and throws when that is not known.
   */
  async function change(
    path: string,
    fields: object,
    about: (now: StoredCookSession) => unknown,
    moved: string,
  ): Promise<boolean> {
    setMessage("");
    const key = requestKey(path, fields);
    const seen = about(known.current!);
    const earlier = unanswered.current.get(key);
    let version =
      earlier && sameValue(earlier.seen, seen)
        ? earlier.version
        : known.current!.version;
    for (;;) {
      unanswered.current.set(key, { version, seen });
      try {
        const body = { ...fields, version };
        const progress = await main.write<Progress>(url + path, "POST", body);
        if (!progress) return false;
        unanswered.current.delete(key);
        learn(progress);
        return true;
      } catch (e) {
        if (!isFinal(e)) throw e;
        unanswered.current.delete(key);
        const why = whyRefused(e);
        if (why?.code === "already_closed") {
          setMessage(NOT_SAVED);
          await closed();
          return false;
        }
        if (why?.code === "wrong_state") {
          setMessage(why.message);
          await reread(main.read);
          return false;
        }
        if (why?.code !== "cook_session_changed") throw e;
        learnRefusal(why);
        if (!sameValue(about(known.current!), seen)) {
          setMessage(moved);
          return false;
        }
        if (why.version! <= version) throw e;
        version = known.current!.version;
      }
    }
  }
  const startTimer = (timer: NewTimer) =>
    change("/timers", timer, () => null, "");
  /** Its timer is on screen, so starting the same one again is a new timer. */
  const forgetStart = (timer: NewTimer) =>
    void unanswered.current.delete(requestKey("/timers", timer));
  const changeTimer = (timer: Timer, action: TimerAction) =>
    change(
      `/timers/${encodeURIComponent(timer.id)}/${action}`,
      {},
      (now) => now.timers.find((t) => t.id === timer.id) ?? null,
      `“${timer.label}” had changed in the meantime, so your change was not made. The timers are shown as they are now.`,
    );
  const setPaused = (paused: boolean) =>
    change(
      paused ? "/pause" : "/resume",
      {},
      (now) => now.paused_at,
      "The pause had changed in the meantime, so your change was not made. It is shown as it is now.",
    );

  /** Never sent again by itself. The cook confirms after seeing what changed. */
  const abandon = (done: () => void) =>
    main.run(async () => {
      setMessage("");
      let before = known.current!;
      try {
        // A check with no answer may have been saved, which moves the version.
        const settled = !draft.unconfirmed || !!latest || (await flush());
        if (settled) {
          before = known.current!;
          const { version } = before;
          const progress = await main.write<Progress>(
            url + "/abandon",
            "POST",
            {
              version,
            },
          );
          if (!progress) return;
          draft.start({ ...before, ...progress });
          learn(progress);
          setMessage("Cook session abandoned. Nothing was taken from stock.");
        }
      } catch (e) {
        const why = whyRefused(e);
        if (why?.code === "already_closed") {
          setMessage(CLOSED);
          await closed();
        } else if (why?.code === "cook_session_changed") learnRefusal(why);
        else throw e;
      }
      const now = known.current!;
      const moved = [
        now.checks_version !== before.checks_version && "checks",
        !sameValue(now.timers, before.timers) && "timers",
        now.paused_at !== before.paused_at && "pause",
      ].filter(Boolean);
      if (now.state === "active")
        setMessage(
          `The ${moved.join(" and ") || "progress"} changed, so it was not abandoned. Abandon it again if you still want to.`,
        );
      done();
    });
  const refresh = () =>
    main.run(async () => {
      setMessage("");
      if (await reread(main.read)) setMessage("Progress is up to date.");
    });

  return {
    session,
    /** Add it to this device's clock to get the server's, in milliseconds. */
    offset,
    message,
    busy: main.busy,
    error: main.error,
    /** Why the progress on screen may be old. */
    behind: watcher.error,
    load,
    refresh,
    abandon,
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
    forgetStart,
    changeTimer,
    setPaused,
  };
}
