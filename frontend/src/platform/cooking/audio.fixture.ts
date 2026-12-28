import { vi } from "vitest";

type Node = {
  to: Node | null;
  connect: (next: Node) => Node;
  disconnect: () => void;
};
type Tone = Node & { at: number; heard: boolean };

/**
 * Stands in for Web Audio, which jsdom lacks, and counts the tones. Its clock goes by `Date.now()`
 * and stands still while it is suspended, as that of a browser does.
 */
export function fakeAudio() {
  const count = { tones: 0, opened: 0, closed: 0 };
  let allowed = true;
  const speaker = { to: null } as Node;
  const planned: Tone[] = [];
  let own: Audio | undefined;
  const isHeard = (node: Node | null): boolean =>
    node === speaker || (!!node && isHeard(node.to));
  /** Plays what its clock has come to by now. */
  const play = () => {
    for (const tone of planned)
      if (tone.at < own!.currentTime) {
        tone.heard ||= !Number.isNaN(tone.at) && isHeard(tone);
        tone.at = NaN;
      }
  };
  const node = () => {
    const tone: Tone = {
      to: null,
      at: NaN,
      heard: false,
      connect: (next) => (tone.to = next),
      disconnect: () => {
        play();
        tone.to = null;
      },
    };
    return Object.assign(tone, {
      frequency: { value: 0 },
      gain: {
        setValueAtTime: () => undefined,
        exponentialRampToValueAtTime: () => undefined,
      },
      start: (at: number) => {
        count.tones++;
        planned.push(Object.assign(tone, { at }));
      },
      stop: () => undefined,
    });
  };
  class Audio extends EventTarget {
    state = allowed ? "running" : "suspended";
    destination = speaker;
    createOscillator = node;
    createGain = node;
    /** What its clock showed when it last began or stopped, and when that was. */
    private from = 0;
    private since = Date.now();
    constructor() {
      super();
      count.opened++;
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      own = this;
    }
    get currentTime() {
      const runs = this.state === "running";
      return this.from + (runs ? (Date.now() - this.since) / 1000 : 0);
    }
    set(state: string) {
      play();
      this.from = this.currentTime;
      this.since = Date.now();
      this.state = state;
      this.dispatchEvent(new Event("statechange"));
    }
    async resume() {
      // A browser that waits for a press leaves this open.
      if (!allowed) return new Promise<void>(() => undefined);
      this.set("running");
    }
    async suspend() {
      this.set("suspended");
    }
    async close() {
      count.closed++;
    }
  }
  vi.stubGlobal("AudioContext", Audio);
  return {
    /** How many were asked for. */
    tones: () => count.tones,
    /** How many came out of the speaker. */
    heard: () => {
      play();
      return planned.filter(({ heard }) => heard).length;
    },
    opened: () => count.opened,
    closed: () => count.closed,
    /** The phone is locked or another app is open, so the browser stops the sound by itself. */
    cutOff: () => own!.set("suspended"),
    /** From now on it waits for a press, until `allow`. */
    block: () => void (allowed = false),
    allow: () => void (allowed = true),
  };
}
export type FakeAudio = ReturnType<typeof fakeAudio>;
