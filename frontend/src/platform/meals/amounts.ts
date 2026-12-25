import { exact, over, same, times, written } from "../recipe/exact";
import { AMOUNT } from "../shopping/lines";
import { NO_DISH, type Choice, type NewPlan, type Problem } from "./jobs";
import type { Plan } from "./planWords";

/** The most that the server takes of any of them. */
const MOST = 1000n;
export type AmountOf = "servings" | "times" | "portions";

/** What the amount in the sheet counts. */
export const countedIn = ({
  kind,
  pick,
}: Pick<Choice, "kind" | "pick">): AmountOf =>
  kind === "leftovers" ? "portions" : pick?.servings ? "servings" : "times";
export const AMOUNT_NAMES: Record<AmountOf, string> = {
  servings: "Servings",
  times: "How many times the recipe",
  portions: "Portions",
};

/** Why an amount cannot be planned, or nothing. */
export function badAmount(typed: string, of: AmountOf) {
  const text = typed.trim();
  const whole = of === "portions";
  if (whole ? !/^\d+$/.test(text) : !AMOUNT.test(text))
    return whole
      ? "Type a whole number, such as 2."
      : "Type a number, such as 2 or 1/2.";
  const [n, d] = exact(text);
  if (n === 0n) return "Type more than 0.";
  return n > MOST * d ? `Type at most ${MOST}.` : "";
}

/** The amount in the sheet as the server takes it. */
export function sentAmount({
  kind,
  pick,
  amount,
}: Pick<Choice, "kind" | "pick" | "amount">) {
  if (kind === "leftovers") return { portions: Number(amount) };
  const typed = exact(amount.trim());
  return {
    scale: written(
      pick?.servings ? over(typed, [BigInt(pick.servings), 1n]) : typed,
    ),
  };
}

/** The amount of a plan as the sheet shows it. */
export const typedAmount = (
  { kind, scale, portions }: Pick<Plan, "kind" | "scale" | "portions">,
  servings: number | null,
) =>
  kind === "leftovers"
    ? String(portions)
    : written(times(exact(scale ?? "1"), [BigInt(servings || 1), 1n]));
/** What a new one starts with. */
export const firstAmount = (kind: Choice["kind"], servings: number | null) =>
  kind === "leftovers" ? "2" : String(servings || 1);

const sameAmount = (a: string, b: string) =>
  a === b ||
  (AMOUNT.test(a.trim()) &&
    AMOUNT.test(b.trim()) &&
    same(exact(a.trim()), exact(b.trim())));

/**
 * A choice whose recipe was read since, with the servings that it has now. An amount that the cook
 * did not touch follows them. One that was typed stays as it is and keeps what it counts.
 */
export function inServings(choice: Choice, servings: number): Choice {
  const { kind, plan, pick, amount } = choice;
  if (kind !== "recipe" || !pick || pick.servings === servings) return choice;
  const start = (of: number | null) =>
    plan ? typedAmount(plan, of) : firstAmount(kind, of);
  const touched = amount !== start(pick.servings);
  if (touched && !pick.servings) return choice;
  return {
    ...choice,
    pick: { ...pick, servings },
    amount: touched ? amount : start(servings),
  };
}

/** What is different from the plan that was opened. */
export function changesOf(choice: Choice): Partial<NewPlan> {
  const { plan, day, slot, amount, pick } = choice;
  if (!plan) return {};
  return {
    ...(day !== plan.planned_on && { planned_on: day }),
    ...(slot !== plan.slot && { slot }),
    ...(!sameAmount(amount, typedAmount(plan, pick?.servings ?? null)) &&
      sentAmount(choice)),
  };
}

/**
 * What was picked on top of the plan as somebody else left it. What the cook did not touch follows
 * the plan, so the next press takes nothing back that nobody saw.
 */
export function onto(choice: Choice, problem: Problem): Choice {
  const { plan, mode, pick } = choice;
  if (problem.code === NO_DISH) return { ...choice, problem, pick: null };
  // Its plan is gone, so what was picked can only be planned anew.
  if (problem.code === "gone" && mode === "edit")
    return { ...choice, problem, mode: "add", plan: null };
  const now = problem.now;
  if (mode !== "edit" || !plan || !now) return { ...choice, problem };
  const servings = pick?.servings ?? null;
  const touched = changesOf(choice);
  return {
    ...choice,
    problem,
    plan: now,
    day: touched.planned_on ?? now.planned_on,
    slot: touched.slot ?? now.slot,
    amount:
      "scale" in touched || "portions" in touched
        ? choice.amount
        : typedAmount(now, servings),
  };
}
