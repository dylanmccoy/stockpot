import { expect, test } from "vitest";
import type { Document, EngineeringAction } from "../api";
import type { ScaledInput } from "../EngineeringTable";
import { branchesOf, inSentence, meanwhile } from "./branches";
import { curryDocument, partAt, timerOf } from "./cooking.fixture";
import { agoInWords, clockTime, dinnerIn, inWords } from "./time";

const at = (step: number) => partAt(curryDocument(), step);
const labels = (over: Partial<Parameters<typeof meanwhile>[0]> = {}) => {
  const part = over.part ?? at(4);
  return meanwhile({
    ...{ part, parts: [part], timers: [], uses: [] },
    plan: { document: curryDocument() },
    ...over,
  });
};
/** The curry with a change to its actions. */
const changed = (
  change: (action: EngineeringAction) => Partial<EngineeringAction>,
): Document => {
  const document = curryDocument();
  return {
    ...document,
    engineering: {
      ...document.engineering!,
      actions: document.engineering!.actions.map((action) => ({
        ...action,
        ...change(action),
      })),
    },
  };
};

test("each branch has its own row, and what joins them spans both", () => {
  const { bars, waits, rows, timed } = branchesOf(curryDocument(), at(4))!;
  const bar = (label: string) => bars.find((each) => each.label === label)!;
  expect(timed).toBe(true);
  // Season and heat, the onion, and the two things to prepare.
  expect(rows).toBe(5);
  expect(bar("Brown").rows).toEqual([0, 1]);
  expect(bar("Cook onion").rows).toEqual([2, 2]);
  expect(bar("Stir in").rows).toEqual([2, 4]);
  expect(bar("Together").rows).toEqual([0, 4]);
  // The onion waits for the pan, and starts once the chicken is brown.
  expect(bar("Cook onion").start).toBe(bar("Brown").end);
  expect(Math.max(...bars.map(({ end }) => end))).toBe(1);
  expect(waits).toContainEqual({
    ...{ row: 0.5, start: bar("Brown").end, end: bar("Together").start },
  });
  expect(bars.map(({ state }) => state)).toEqual([
    ...["done", "done", "done", "now"],
    ...["later", "later", "later", "later", "later", "later"],
  ]);
});

test("without a diagram, or with one that is not complete, there are no bars", () => {
  const { engineering, ...plain } = curryDocument();
  expect(branchesOf({ ...plain, engineering: null }, at(4))).toBeNull();
  const document = {
    engineering: { ...engineering!, complete: false },
  };
  expect(branchesOf(document, at(4))).toBeNull();
  expect(labels({ plan: { document: { ...plain, ...document } } })).toEqual([]);
});

test("an action without minutes keeps the bars and leaves out every minute", () => {
  const document = changed(({ id }) =>
    id === "mince" ? { active_minutes: undefined } : {},
  );
  const found = branchesOf(document, at(4))!;
  expect(found.timed).toBe(false);
  expect(found.bars.every(({ minutes }) => minutes === null)).toBe(true);
  expect(found.bars).toHaveLength(10);
  const [first] = found.bars;
  expect(first.end).toBeGreaterThan(0);
});

test("what can start meanwhile", () => {
  expect(labels()).toEqual(["Mince the garlic", "Measure the spices"]);
  // Everything that is left waits for the current step.
  expect(labels({ part: at(6) })).toEqual([]);
  // Nobody has begun, so only what needs nothing is named.
  expect(labels({ part: at(1) })).toEqual([
    ...["Heat oil", "Mince the garlic", "Measure the spices"],
  ]);
});

test("what has to wait is not named", () => {
  const part = at(5);
  // Nothing else is needed to go on after the onion.
  const document = changed(({ id }) =>
    id === "simmer" ? { prerequisites: ["onion"], inputs: [] } : {},
  );
  const waiting = (over: Parameters<typeof labels>[0]) =>
    labels({ part, plan: { document }, ...over });
  expect(waiting({})).toEqual(["Simmer sauce"]);
  const running = timerOf({ step: { scope_id: "curry", step_id: "step4" } });
  expect(waiting({ timers: [running] })).toEqual([]);
  expect(
    waiting({ timers: [{ ...running, status: "paused", state: "paused" }] }),
  ).toEqual([]);
  expect(waiting({ timers: [{ ...running, status: "overdue" }] })).toEqual([
    "Simmer sauce",
  ]);
  // A timer of another pot says nothing about this one.
  const other = { scope_id: "other", step_id: "step4" };
  expect(waiting({ timers: [timerOf({ step: other })] })).toHaveLength(1);
});

test("a batch that is not made and what the cook left out are not named", () => {
  const document = {
    ...curryDocument(),
    components: [
      { id: "use", label: "Stock", amount: "1", unit: "l", action_id: "mince" },
    ],
  };
  const uses = [{ path: ["use"], batch_id: "batch" }];
  const batch = (done: boolean) => ({
    ...at(1),
    ...{ scope_id: "batch", batch_id: "batch" },
    ...(done ? { current_step: null } : {}),
  });
  const plan = { document };
  expect(labels({ plan, uses, parts: [at(4), batch(false)] })).toEqual([
    "Measure the spices",
  ]);
  expect(labels({ plan, uses, parts: [at(4), batch(true)] })).toHaveLength(2);
  const engineering_inputs = [
    { action_id: "mince", omitted: true } as ScaledInput,
  ];
  expect(labels({ plan: { document, engineering_inputs } })).toEqual([
    "Measure the spices",
  ]);
});

test("words of times", () => {
  expect([0, 59, 420, 3600, 604800].map(clockTime)).toEqual([
    ...["0:00", "0:59", "7:00", "1:00:00", "168:00:00"],
  ]);
  expect([0, 1, 120, 3661].map(inWords)).toEqual([
    ...["0 seconds", "1 second", "2 minutes", "1 hour 1 minute 1 second"],
  ]);
  expect([0, 40, 125, 3700].map(agoInWords)).toEqual([
    ...["just now", "40 s ago", "2 min ago", "1 h 1 min ago"],
  ]);
  expect([null, 0, 35, 60, 95].map(dinnerIn)).toEqual([
    null,
    "Dinner is about ready",
    "Dinner in about 35 min",
    "Dinner in about 1 h",
    "Dinner in about 1 h 35 min",
  ]);
  expect(["Mince it", "BBQ the ribs"].map(inSentence)).toEqual([
    "mince it",
    "BBQ the ribs",
  ]);
});
