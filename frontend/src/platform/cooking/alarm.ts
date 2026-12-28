import { useCallback, useEffect, useRef, useState } from "react";

/** The tones sound at the end of a timer and every 10 seconds after it, six times in all. */
export const EVERY_MS = 10_000;
const TIMES = 6;
/** How long the three tones of a turn take. */
const TONES_MS = 800;
/** How long a hidden tab waits for the server before it rings by itself. */
const ANSWER_MS = 5000;

/** `blocked` waits for a press, as browsers want it. `none` cannot make a sound at all. */
export type Sound = "on" | "blocked" | "none";
/** A timer that runs, with its end by the server's clock in milliseconds. */
export type Due = { id: string; at: number };

/** The turn that a timer is in, counted from 0, or null before it and after the last. */
export function turnOf(at: number, now: number) {
  const turn = Math.floor((now - at) / EVERY_MS);
  return turn >= 0 && turn < TIMES ? turn : null;
}
/** How long until the next turn of any of them, or null once all are over. */
function untilNext(due: Due[], now: number) {
  const waits = due.flatMap(({ at }) => {
    if (now < at) return [at - now];
    const turn = turnOf(at, now);
    return turn === null || turn === TIMES - 1
      ? []
      : [at + (turn + 1) * EVERY_MS - now];
  });
  return waits.length ? Math.min(...waits) : null;
}

/** Three tones of some timers, which wait in the sound until its own clock, `until`, is past them. */
type Ring = { timers: string[]; until: number; cut: () => void };
function threeTones(audio: AudioContext): Omit<Ring, "timers"> {
  const from = audio.currentTime;
  const out = audio.createGain();
  out.connect(audio.destination);
  for (let tone = 0; tone < 3; tone++) {
    const start = from + tone * 0.3;
    const wave = audio.createOscillator();
    const volume = audio.createGain();
    wave.frequency.value = 880;
    // A sudden start or end clicks.
    volume.gain.setValueAtTime(0.0001, start);
    volume.gain.exponentialRampToValueAtTime(0.4, start + 0.02);
    volume.gain.exponentialRampToValueAtTime(0.0001, start + 0.2);
    wave.connect(volume).connect(out);
    wave.start(start);
    wave.stop(start + 0.2);
  }
  return { until: from + TONES_MS / 1000, cut: () => out.disconnect() };
}

type WithSession = Navigator & { audioSession?: { type: string } };
/**
 * An iPhone on silent plays a page only while its audio is of the type “playback”, which also
 * quiets the music of other apps. So it is that only while a timer rings.
 */
function overSilence() {
  const session = (navigator as WithSession).audioSession;
  /** What it was before, while it is ours. */
  let before: string | undefined;
  const set = (type: string) => {
    try {
      session!.type = type;
    } catch {
      // It rings like in any other browser.
    }
  };
  return {
    start() {
      if (!session || before !== undefined) return;
      before = session.type;
      set("playback");
    },
    stop() {
      if (before !== undefined) set(before);
      before = undefined;
    },
  };
}

type WithAudio = Window & { webkitAudioContext?: typeof AudioContext };
function openAudio() {
  const Audio = window.AudioContext ?? (window as WithAudio).webkitAudioContext;
  try {
    return Audio ? new Audio() : null;
  } catch {
    return null;
  }
}
const PRESSES = ["pointerup", "click", "keydown"];

/**
 * Rings for each of these timers that has ended. It goes by the server's clock, so every device
 * rings together, and one that notices late joins for the rest of the minute. A hidden tab may be
 * behind, so it asks the server first.
 */
export function useAlarm({
  due,
  now,
  wakes,
  ask,
}: {
  due: Due[];
  /** The server's clock. */
  now: () => number;
  /** Goes up when the device slept, because its own waits stood still meanwhile. */
  wakes: number;
  /** Asks the server for the timers as they are. Null when it gave no answer. */
  ask: () => Promise<Due[] | null>;
}): Sound {
  const audio = useRef<AudioContext | null | undefined>(undefined);
  const [sound, setSound] = useState<Sound>("on");
  const latest = useRef({ due, now, ask });
  latest.current = { due, now, ask };
  /** The last turn that each timer had here. */
  const had = useRef(new Map<string, number>());
  const [silence] = useState(overSilence);
  const ending = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** When the last tones that began here are over. */
  const quiet = useRef(0);
  /** Gives the type of the audio back, now or once the last of those that rang here is over. */
  const settle = useCallback(() => {
    clearTimeout(ending.current);
    const { due, now } = latest.current;
    const waits = due.map(({ id, at }) => {
      const turn = had.current.get(id + at);
      if (turn === undefined) return 0;
      const over = turn < TIMES - 1 ? at + TIMES * EVERY_MS : quiet.current;
      return over - now();
    });
    const wait = Math.max(0, ...waits);
    if (!wait || audio.current?.state !== "running") silence.stop();
    else ending.current = setTimeout(settle, wait);
  }, [silence]);
  const waiting = !!due.length;
  const key = JSON.stringify(due);
  const rings = useRef<Ring[]>([]);
  /** Takes back tones that have not sounded yet, and tells of which timers. */
  const takeBack = useCallback((which: (ring: Ring) => boolean) => {
    const at = audio.current?.currentTime ?? 0;
    const waits = rings.current.filter(({ until }) => at < until);
    const gone = waits.filter(which);
    for (const { cut } of gone) cut();
    rings.current = waits.filter((ring) => !gone.includes(ring));
    return gone.flatMap(({ timers }) => timers);
  }, []);
  /** The last resume that was asked for. */
  const resuming = useRef<Promise<void>>(undefined);

  // Tones stand still while the sound does, and would come with the next timer.
  useEffect(() => {
    const { due, now } = latest.current;
    const ringing = due
      .filter(({ at }) => now() - at < TIMES * EVERY_MS)
      .map(({ id, at }) => id + at);
    takeBack(({ timers }) => !timers.some((each) => ringing.includes(each)));
  }, [key, sound, wakes, takeBack]);

  // Opened with the first timer, because a browser warns about one that nobody needs.
  useEffect(() => {
    if (!waiting) {
      // Chromium says “running” but makes no sound any more when both are under way at once.
      const rest = async () => {
        // A resume can stay without an answer when the sound comes back by itself.
        if (audio.current?.state !== "running") await resuming.current;
        if (!latest.current.due.length) await audio.current?.suspend();
      };
      void rest().catch(() => undefined);
      return;
    }
    if (audio.current === undefined) audio.current = openAudio();
    const own = audio.current;
    if (!own) {
      setSound("none");
      return;
    }
    const tell = () => setSound(own.state === "running" ? "on" : "blocked");
    const resume = () => {
      if (own.state === "running") return;
      // A timer still in this turn rings anew.
      for (const each of takeBack(() => true)) had.current.delete(each);
      resuming.current = own.resume().then(tell, tell);
    };
    own.addEventListener("statechange", tell);
    for (const press of PRESSES) window.addEventListener(press, resume, true);
    tell();
    // Without a press before it, this does nothing.
    resume();
    return () => {
      own.removeEventListener("statechange", tell);
      for (const press of PRESSES)
        window.removeEventListener(press, resume, true);
    };
  }, [waiting, takeBack]);
  useEffect(
    () => () => {
      clearTimeout(ending.current);
      silence.stop();
      void audio.current?.close().catch(() => undefined);
      audio.current = undefined;
    },
    [silence],
  );
  useEffect(settle, [settle, key, sound, wakes]);

  useEffect(() => {
    if (sound !== "on") return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** Those that have a turn now which was not had yet. */
    const turns = (now: number, due = latest.current.due) =>
      due.flatMap(({ id, at }) => {
        const turn = turnOf(at, now);
        return turn === null || (had.current.get(id + at) ?? -1) >= turn
          ? []
          : [{ key: id + at, turn }];
      });
    const ring = async () => {
      // Tones for one that waits would all come at its first press.
      if (audio.current?.state !== "running") {
        // The sound can come on before a render shows that it was off, and then none follows.
        const again = () => active && void ring();
        audio.current?.addEventListener("statechange", again, { once: true });
        return;
      }
      let known: Due[] | null = null;
      // One look decides what rings and how long to wait. A turn that began between two looks would
      // be left out, or ring in a hidden tab that did not ask.
      let looked = latest.current.now();
      if (turns(looked).length && document.visibilityState === "hidden") {
        let late: ReturnType<typeof setTimeout> | undefined;
        known = await Promise.race([
          latest.current.ask().catch(() => null),
          new Promise<null>((resolve) => {
            late = setTimeout(() => resolve(null), ANSWER_MS);
          }),
        ]);
        clearTimeout(late);
        if (!active) return;
        looked = latest.current.now();
      }
      const now = turns(looked, known ?? undefined);
      for (const { key, turn } of now) had.current.set(key, turn);
      if (now.length) {
        silence.start();
        rings.current.push({
          timers: now.map(({ key }) => key),
          ...threeTones(audio.current),
        });
        quiet.current = latest.current.now() + TONES_MS;
      }
      settle();
      const wait = untilNext(latest.current.due, looked);
      if (wait !== null) timer = setTimeout(() => void ring(), wait);
    };
    void ring();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [key, sound, wakes, settle, silence]);
  return sound;
}
