import { expect, type Page } from "@playwright/test";
import { curry, makeRecipe } from "./curry";
import { call } from "./dinners";
import { DEVICES, register, test } from "./fixtures";

// R01D-G4. The tones of a timer that was stopped never play with the next one. With the real sound of
// the browser: it listens to what reaches the speaker.

test.use({ viewport: DEVICES.phone, hasTouch: true, isMobile: true });

type Heard = {
  audio?: AudioContext;
  /** When each tone began, by the clock of the device. */
  tones: number[];
  /** Whether to stop the sound at the next first tone of a ring. */
  cut?: boolean;
};
const heardBy = (page: Page) =>
  page.evaluate(() => (window as unknown as { heard: Heard }).heard.tones);
function listen() {
  const heard: Heard = { tones: [] };
  Object.assign(window, { heard });
  const connect = AudioNode.prototype.connect as (to: AudioNode) => AudioNode;
  const ears = new WeakMap<BaseAudioContext, GainNode>();
  const earOf = (audio: AudioContext) => {
    const ear = audio.createGain();
    const meter = audio.createAnalyser();
    // It keeps the last 0.7 s of sound, so a page that is busy for a while misses no tone.
    meter.fftSize = 32768;
    connect.call(ear, meter);
    connect.call(ear, audio.destination);
    const wave = new Float32Array(meter.fftSize);
    let from = 0;
    let loud = -1;
    setInterval(() => {
      const to = audio.currentTime;
      const first = to - wave.length / audio.sampleRate;
      meter.getFloatTimeDomainData(wave);
      for (let i = 0; i < wave.length; i++) {
        const at = first + i / audio.sampleRate;
        if (at <= from || Math.abs(wave[i]) <= 0.02) continue;
        if (loud < 0 || at - loud > 0.05) {
          const began = Date.now() - (to - at) * 1000;
          // The tones of one ring are 0.3 s apart.
          if (heard.cut && !(began - heard.tones.at(-1)! < 500)) {
            void audio.suspend();
            heard.cut = false;
          }
          heard.tones.push(began);
        }
        loud = at;
      }
      from = Math.max(from, to);
      if (audio.state !== "running") {
        // Just after a pause the meter still shows what came before it.
        from = to + 0.03;
        // What comes after it is another tone, also when it was cut off in the middle of one.
        loud = -1;
      }
    }, 20);
    return ear;
  };
  AudioNode.prototype.connect = function (this: AudioNode, to: AudioNode) {
    if (!(to instanceof AudioDestinationNode)) return connect.call(this, to);
    const audio = this.context as AudioContext;
    heard.audio = audio;
    if (!ears.has(audio)) ears.set(audio, earOf(audio));
    connect.call(this, ears.get(audio)!);
    return to;
  } as typeof AudioNode.prototype.connect;
}

/** A cook on another page than its own, and a way to start its timers. */
async function cooking(page: Page) {
  await page.addInitScript(listen);
  await register(page, { chef: true });
  const { id: recipe_id, document } = await makeRecipe(page, curry());
  const { id } = await call<{ id: string }>(page, "POST", "/cook-sessions", {
    recipe_id,
    scale: "1",
  });
  const { cook_sessions } = await call<{
    cook_sessions: Array<{ parts: Array<{ scope_id: string }> }>;
  }>(page, "GET", "/cook-sessions");
  const { scope_id } = cook_sessions[0].parts[0];
  const step = { scope_id, step_id: document.steps[0].id };
  await page.goto("/recipes");
  const bar = page.getByRole("region", { name: "Cooking now" });
  await expect(bar).toBeVisible();
  return async (label: string, duration_seconds: number) => {
    await call(page, "POST", `/cook-sessions/${id}/timers`, {
      ...{ version: 1, label, duration_seconds, step },
    });
    await expect(bar).toContainText(label);
    await page.getByRole("heading", { level: 1 }).tap();
  };
}
const tones = (page: Page, count: number, timeout = 14_000) =>
  expect
    .poll(async () => (await heardBy(page)).length, {
      timeout,
      intervals: [20],
    })
    .toBeGreaterThanOrEqual(count);
const stop = (page: Page, label: string) =>
  page.getByRole("button", { name: "Stop " + label }).tap();
const pass = (page: Page, ms: number) =>
  // Time itself is under test: how long the sound stood still, and what comes after it.
  // eslint-disable-next-line no-restricted-syntax
  page.waitForTimeout(ms);
/** As when the phone is locked or another app is open: the browser stops the sound by itself. */
const cutOff = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { heard: Heard }).heard.audio!.suspend(),
  );
/**
 * The same at the first tone of a ring. The page does it, because a busy machine may tell the test
 * of that tone only after the last one.
 */
async function cutOffARing(page: Page) {
  await page.evaluate(() => {
    (window as unknown as { heard: Heard }).heard.cut = true;
  });
  await page.waitForFunction(
    () => !(window as unknown as { heard: Heard }).heard.cut,
  );
  const first = (await heardBy(page)).length;
  await pass(page, 1500);
  // It was cut off before the third tone, or nothing would be left of it.
  expect((await heardBy(page)).length - first).toBeLessThan(2);
}
/** Starts another timer. Nothing is heard before that one ends, and then it rings on time. */
async function onlyTheNext(
  page: Page,
  timer: (label: string, seconds: number) => Promise<void>,
) {
  await expect(page.getByText("Rice is done")).toHaveCount(0);
  await pass(page, 500);
  const before = (await heardBy(page)).length;
  const start = Date.now();
  await timer("Beans", 4);
  await tones(page, before + 3, 8000);
  const after = (await heardBy(page))[before] - start;
  expect(after).toBeGreaterThan(3900);
  expect(after).toBeLessThan(6000);
}

test("stopped in the middle of a ring", async ({ page }) => {
  const timer = await cooking(page);
  await timer("Rice", 2);
  await tones(page, 4);
  await stop(page, "Rice");
  // The button acted before the third tone of this ring, or nothing would be left of it.
  expect((await heardBy(page)).length).toBeLessThan(6);
  await onlyTheNext(page, timer);
});

test("cut off in the middle of a ring, and stopped on the return", async ({
  page,
}) => {
  const timer = await cooking(page);
  await timer("Rice", 2);
  await cutOffARing(page);
  await stop(page, "Rice");
  await onlyTheNext(page, timer);
});

test("cut off before the end, and stopped on the return", async ({ page }) => {
  const timer = await cooking(page);
  await timer("Oil", 1);
  await tones(page, 3);
  await stop(page, "Oil");
  await timer("Rice", 2);
  await cutOff(page);
  await expect(page.getByText("Rice is done")).toBeVisible();
  await pass(page, 1500);
  await stop(page, "Rice");
  await onlyTheNext(page, timer);
});

test("cut off in the middle of a ring, and any press on the return", async ({
  page,
}) => {
  const timer = await cooking(page);
  await timer("Rice", 2);
  await cutOffARing(page);
  const before = (await heardBy(page)).length;
  await page.getByRole("heading", { level: 1 }).tap();
  // It still rings, so it begins again and not where it was cut off.
  await tones(page, before + 3, 2500);
  await stop(page, "Rice");
  await onlyTheNext(page, timer);
});
