import type { Body, Reply } from "../api";
import { dayName, onDay } from "./days";
import { isLast, SLOTS, titled, type Plan, type Slot } from "./planWords";

export type NewPlan = Body<"platform_app__planned_meals__Add">;
type Fields = Omit<Body<"platform_app__planned_meals__Change">, "version">;
export type RemovedPlan = Reply<"RemovedPlan">;

/** One request. It keeps its key until the server has answered, so sending it again does nothing twice. */
export type Step =
  | {
      kind: "add";
      key: string;
      title: string;
      body: NewPlan;
      /** The plan that Undo brings back, as it was. It gets a new ID. */
      was?: Plan;
    }
  | { kind: "change"; key: string; plan: Plan; body: Fields; place: number }
  /** `place` is where it stood among the plans of its meal, for Undo. */
  | { kind: "remove"; key: string; plan: Plan; place: number };
/** What a request came to. `gone` was removed by someone else first, and `kept` was changed by them. */
export type Done =
  | { kind: "added"; plan: Plan }
  /** `place` is where it stood, or null when only its amount changed. */
  | { kind: "changed"; before: Plan; plan: Plan; place: number | null }
  | { kind: "removed"; plan: Plan; place: number }
  | { kind: "gone" | "kept"; plan: Plan };

/** What was picked in the sheet, all of it as it was typed. It outlives a refusal and a reload. */
export type Choice = {
  id: string;
  /** `swap` puts another dish in the place of `plan`, and `edit` moves it or changes its amount. */
  mode: "add" | "edit" | "swap";
  day: string;
  slot: Slot;
  kind: "recipe" | "meal" | "leftovers";
  pick: Picked | null;
  /** Servings, a scale or portions, whichever this dish has. */
  amount: string;
  /** The plan that is changed, as it was when this was opened. */
  plan: Plan | null;
  problem?: Problem;
};
export type Picked = {
  recipe_id: string | null;
  meal_id: string | null;
  title: string;
  servings: number | null;
  /** The plan that leftovers come from. */
  from?: string;
};
export type Problem = {
  code: string;
  words: string;
  /** The plan as somebody else left it. Null once it is gone. */
  now?: Plan | null;
};

/** Something this tab asked of the plans and that is not over yet. */
export type Job = {
  id: string;
  act: "pick" | "save" | "add" | "change" | "remove" | "swap" | "undo";
  /** Where the page says how it is going. */
  day: string;
  steps: Step[];
  done: Done[];
  /** What to say once it is done. */
  said: string;
  state: "sending" | "unanswered" | "refused";
  /** It cannot be taken back. */
  final?: boolean;
  /** The request never got through, so the next read that works sends it again. */
  cut?: boolean;
  /** It was without an answer before, so its day has a line about it. */
  late?: boolean;
  /** For an Undo that brings a plan back: the same dishes that its meal had already. */
  had?: string[];
  /** Why it was refused. */
  problem?: Problem;
  /** What was in the sheet that asked for it. */
  choice?: Choice;
};

export const OFFLINE = "You are offline, so this waits for a connection.";
const newKey = () => crypto.randomUUID();
export const newChoice = (
  day: string,
  fields: Partial<Choice> = {},
): Choice => ({
  ...{ id: newKey(), mode: "add", day, slot: "dinner" },
  ...{ kind: "recipe", pick: null, amount: "", plan: null },
  ...fields,
});
export const adding = (title: string, body: NewPlan, was?: Plan): Step => ({
  ...{ kind: "add", key: newKey(), title, body, was },
});
/** An idea for dinner, as the recipe is written. */
export const cookingFor = (
  day: string,
  { id, title }: { id: string; title: string },
) =>
  adding(title, {
    ...{ planned_on: day, slot: "dinner", kind: "cook" },
    ...{ recipe_id: id, scale: "1" },
  });
export const changing = (plan: Plan, body: Fields, place: number): Step => ({
  ...{ kind: "change", key: newKey(), plan, body, place },
});
export const removing = (plan: Plan, place = 0): Step => ({
  ...{ kind: "remove", key: newKey(), plan, place },
});
export const newJob = (
  job: Pick<Job, "act" | "day" | "steps" | "said" | "choice" | "final">,
): Job => ({ ...job, id: newKey(), done: [], state: "sending" });

/** Where a plan stands among those of its meal. */
export const placeOf = (plans: Plan[], plan: Plan) =>
  Math.max(
    0,
    plans
      .filter((each) => isBeside(each, plan))
      .findIndex(({ id }) => id === plan.id),
  );
export const isBeside = (
  a: Pick<Plan, "planned_on" | "slot">,
  b: Pick<Plan, "planned_on" | "slot">,
) => a.planned_on === b.planned_on && a.slot === b.slot;

/** The same plan anew, for Undo. */
const again = (plan: Plan, position: number): NewPlan => ({
  ...{ planned_on: plan.planned_on, slot: plan.slot, kind: plan.kind },
  ...{ recipe_id: plan.recipe_id, meal_id: plan.meal_id, position },
  ...(plan.kind === "cook"
    ? { scale: plan.scale! }
    : { portions: plan.portions, leftover_of_id: plan.leftover_of_id }),
});

/** “on Thursday”, and “for lunch on Thursday” for what is no dinner. */
export const whenText = (
  { planned_on, slot }: Pick<Plan, "planned_on" | "slot">,
  today: string,
) => (slot === "dinner" ? "" : `for ${slot} `) + onDay(planned_on, today);

/**
 * What takes back what was done, in the opposite order, or null when nothing was. A dish that the
 * server would not plan again has no Undo, or the new one would go and the day would be empty.
 */
export function undoOf(job: Job, today: string): Job | null {
  if (job.done.some(({ kind, plan }) => kind === "removed" && isLast(plan)))
    return null;
  const steps: Step[] = [];
  let said = "";
  let day = job.day;
  for (const done of job.done) {
    if (done.kind === "added") {
      steps.push(removing(done.plan));
      said ||= `Took ${titled(done.plan)} off ${dayName(done.plan.planned_on, today)} again`;
      day = done.plan.planned_on;
    } else if (done.kind === "changed") {
      const { before, plan, place } = done;
      // Someone else can have moved its neighbours since, so an amount alone moves nothing.
      const moved = place !== null && {
        ...{ planned_on: before.planned_on, slot: before.slot },
        position: place,
      };
      const amount =
        before.kind === "cook"
          ? before.scale !== plan.scale && { scale: before.scale! }
          : before.portions !== plan.portions && { portions: before.portions! };
      steps.push(changing(plan, { ...moved, ...amount }, 0));
      said = `${before.title} is as it was before`;
      day = before.planned_on;
    } else if (done.kind === "removed") {
      const { plan, place } = done;
      steps.push(adding(titled(plan), again(plan, place), plan));
      said = `${titled(plan)} is back ${whenText(plan, today)}`;
      day = plan.planned_on;
    }
  }
  // The new dish goes first, and the old one comes back in its place.
  return steps.length ? newJob({ act: "undo", day, steps, said }) : null;
}

const what = (step: Step) =>
  step.kind === "add" ? step.title : titled(step.plan);

/** What the day says while a job has no answer. */
export function waitingText({ act, steps, done, state }: Job) {
  const [step] = steps;
  const end = state === "sending" ? "Saving" : "Not saved yet";
  if (!step) return end;
  if (act === "swap" && step.kind === "remove")
    return state === "sending"
      ? `${what(step)} is being removed`
      : `${what(step)} is not removed yet`;
  if (act === "undo" && done.length && step.kind === "add")
    return `${what(step)} is not back yet`;
  const verb =
    act === "undo"
      ? "Undo for " + what(step)
      : step.kind === "remove"
        ? "Remove " + what(step)
        : what(step);
  return `${verb}: ${end[0].toLowerCase() + end.slice(1)}`;
}

/** What a swap or an Undo came to when someone else was there meanwhile, or nothing. */
export function mixedText({ act, done }: Job, today: string) {
  const kept = done.find(({ kind }) => kind === "kept");
  if (!kept) return "";
  const stays = `${titled(kept.plan)} stays ${whenText(kept.plan, today)}, because someone changed it or began to cook it since`;
  const added = done.find(({ kind }) => kind === "added");
  return act === "swap" && added
    ? `Added ${titled(added.plan)}. ${stays}`
    : stays;
}

/**
 * The dish itself was deleted, so only another one can be planned. A reply that was erased with its
 * plan is a `gone` instead, and that dish can be planned anew.
 */
export const NO_DISH = "no_dish";
/** Why the server refused a request, in the words of this page. */
export function problemOf(
  code: string,
  message: string,
  step: Step,
  now?: Plan | null,
): Problem {
  const name = what(step);
  if (code === "planned_meal_changed")
    return {
      ...{ code, now },
      words:
        step.kind === "remove"
          ? `${name} was changed meanwhile. Look at it, and remove it again if you still want to.`
          : `${name} was changed meanwhile.`,
    };
  if (code === "not_found" && step.kind === "add")
    return { code: NO_DISH, words: `${name} is no longer there.` };
  if (code === "not_found" || code === "removed")
    return {
      ...{ code: "gone", now: null },
      words: `${name} was removed meanwhile.`,
    };
  return { code, words: message };
}

/** Puts one in its place among those of its meal, or after them. The meals of a day keep their order. */
function putIn<T>(
  all: T[],
  one: T,
  planOf: (each: T) => Plan,
  place?: number,
): T[] {
  const plan = planOf(one);
  const later = (each: T) => {
    const { planned_on, slot } = planOf(each);
    return (
      planned_on === plan.planned_on &&
      SLOTS.indexOf(slot) > SLOTS.indexOf(plan.slot)
    );
  };
  const beside = all.filter((each) => isBeside(planOf(each), plan));
  const next =
    (place === undefined ? undefined : beside[place]) ?? all.find(later);
  const at = next ? all.indexOf(next) : all.length;
  return [...all.slice(0, at), one, ...all.slice(at)];
}

/** The plans of the server with what this tab knows better on top. */
export type Known = {
  at: number;
  id: string;
  plan: Plan | null;
  place?: number;
};
export function withKnown(plans: Plan[], known: Known[]): Plan[] {
  let shown = plans;
  for (const { id, plan, place } of known) {
    const now = shown.find((each) => each.id === id);
    if (plan && now && now.version > plan.version) continue;
    if (plan && now && isBeside(plan, now) && place === undefined) {
      shown = shown.map((each) => (each.id === id ? plan : each));
      continue;
    }
    shown = shown.filter((each) => each.id !== id);
    if (plan) shown = putIn(shown, plan, (each) => each, place);
  }
  return shown;
}

/** A plan as the week shows it. */
export type Row = {
  /** The same before and after the server has answered an Undo, which gives the plan another ID. */
  key: string;
  plan: Plan;
  /** What it says while an Undo about it has no answer. `leaves` if that takes it off. */
  undo?: { words: string; leaves: boolean };
};
const isUndoing = ({ act, state }: Job) =>
  act === "undo" && state !== "refused";

/** The plans that are the same dish, at the same meal and as much, as one that this Undo brings back. */
export const alike = (plans: Plan[], { steps }: Job) => {
  const back = steps.flatMap((step) =>
    step.kind === "add" && step.was ? [step.was] : [],
  );
  return plans.filter((plan) =>
    back.some(
      (was) =>
        isBeside(plan, was) &&
        plan.kind === was.kind &&
        plan.recipe_id === was.recipe_id &&
        plan.meal_id === was.meal_id &&
        plan.scale === was.scale &&
        plan.portions === was.portions,
    ),
  );
};

/**
 * The week as it is once each Undo is saved, but with a plan that one takes off until then. A read can
 * have what an Undo did before its answer comes. So a plan is not shown twice, and does not go early.
 */
export function withUndo(
  plans: Plan[],
  jobs: Job[],
  keyOf: (id: string) => string,
): Row[] {
  let rows: Row[] = plans.map((plan) => ({ key: keyOf(plan.id), plan }));
  const planOf = (row: Row) => row.plan;
  for (const job of jobs.filter(isUndoing)) {
    const waits = job.state === "unanswered";
    const undo = { words: waits ? "Not saved yet" : "Saving…", leaves: false };
    const off = job.steps.find((step) => step.kind === "remove");
    const back = job.steps.find((step) => step.kind !== "remove");
    const isOff = ({ plan }: Row) => plan.id === off?.plan.id;
    if (!back) {
      if (!off) continue;
      const words = waits ? "Not taken off yet" : "Taking it off…";
      const now = rows.find(isOff);
      const row = { key: keyOf(off.plan.id), plan: now?.plan ?? off.plan };
      const leaving = { ...row, undo: { words, leaves: true } };
      rows = now
        ? rows.map((each) => (each === now ? leaving : each))
        : putIn(rows, leaving, planOf, off.place);
    } else if (back.kind === "change") {
      const { position, planned_on, slot, scale, portions } = back.body;
      const now = rows.find(({ plan }) => plan.id === back.plan.id);
      const before = now?.plan ?? back.plan;
      const plan: Plan = {
        ...before,
        planned_on: planned_on ?? before.planned_on,
        slot: slot ?? before.slot,
        scale: scale ?? before.scale,
        portions: portions ?? before.portions,
      };
      const row = { key: keyOf(plan.id), plan, undo };
      rows =
        now && typeof position !== "number"
          ? rows.map((each) => (each === now ? row : each))
          : putIn(
              rows.filter((each) => each !== now),
              row,
              planOf,
              position ?? undefined,
            );
    } else if (back.kind === "add" && back.was) {
      const same = new Set(alike(plans, job));
      const own = rows.find(
        ({ plan, undo }) =>
          !undo && same.has(plan) && !job.had?.includes(plan.id),
      );
      rows = putIn(
        rows.filter((row) => row !== own && !isOff(row)),
        { key: job.id, plan: own?.plan ?? back.was, undo },
        planOf,
        back.body.position ?? undefined,
      );
    }
  }
  return rows;
}
