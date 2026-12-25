import { vi } from "vitest";

/** Stands in for Web Audio, which jsdom lacks, and counts the tones. */
export function fakeAudio() {
  const count = { tones: 0, opened: 0, closed: 0 };
  let allowed = true;
  const node = () => ({
    connect: (next: unknown) => next,
    frequency: { value: 0 },
    gain: {
      setValueAtTime: () => undefined,
      exponentialRampToValueAtTime: () => undefined,
    },
    start: () => void count.tones++,
    stop: () => undefined,
  });
  class Audio extends EventTarget {
    state = allowed ? "running" : "suspended";
    currentTime = 0;
    destination = {};
    createOscillator = node;
    createGain = node;
    constructor() {
      super();
      count.opened++;
    }
    async resume() {
      // A browser that waits for a press leaves this open.
      if (!allowed) return new Promise<void>(() => undefined);
      this.state = "running";
      this.dispatchEvent(new Event("statechange"));
    }
    async suspend() {
      this.state = "suspended";
    }
    async close() {
      count.closed++;
    }
  }
  vi.stubGlobal("AudioContext", Audio);
  return {
    tones: () => count.tones,
    opened: () => count.opened,
    closed: () => count.closed,
    /** From now on it waits for a press, until `allow`. */
    block: () => void (allowed = false),
    allow: () => void (allowed = true),
  };
}
export type FakeAudio = ReturnType<typeof fakeAudio>;
