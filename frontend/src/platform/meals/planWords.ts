import type { Reply } from "../api";
import type { Plan } from "../cooking/planned";
import { capital } from "../shopping/lines";
import { timesText } from "../shopping/waiting";
import { foodLine, minutesText } from "../recipes/words";

export type { Plan };
export type Lacks = Reply<"PlanLacks">;
export type Slot = Plan["slot"];
export const SLOTS: Slot[] = ["breakfast", "lunch", "dinner", "snack"];
export const slotName = (slot: Slot) => capital(slot);

export const count = (many: number, one: string, more = one + "s") =>
  `${many} ${many === 1 ? one : more}`;

/** What a plan lacks. Only `ready` may say that everything is there. */
export function lacksText(lacks: Lacks) {
  const { status, unsure_count, food_count, missing_count } = lacks;
  if (status === "not_worked_out") return lacks.reason ?? "";
  if (status === "nothing_needed") return "";
  const line = foodLine({
    ...{ status, missing: lacks.missing },
    ...{ food_count: food_count ?? 0, missing_count: missing_count ?? 0 },
    unsure_count: unsure_count ?? 0,
  });
  return status === "missing" && unsure_count
    ? `${line}, not sure about ${count(unsure_count, "food")}`
    : line;
}

/**
 * Whether the server would refuse to plan this again. `archived` on a saved meal is about one of its
 * dishes, and such a meal can be planned.
 */
export const isLast = ({ archived, recipe_id }: Plan) =>
  archived && !!recipe_id;

/** The title with its scale, as in “Soup × 2”. */
export const titled = ({ title, scale }: Pick<Plan, "title" | "scale">) =>
  title + (scale === null ? "" : timesText(scale));

/** What is known of a plan, for the line under its title. */
export function planWords(
  plan: Plan,
  {
    lacks,
    minutes = null,
    dishes = null,
  }: {
    lacks?: Lacks;
    minutes?: number | null;
    /** How many dishes its saved meal has. */
    dishes?: number | null;
  } = {},
) {
  if (plan.kind === "leftovers")
    return `Leftovers, ${count(plan.portions ?? 1, "portion")}`;
  if (plan.status !== "planned")
    return plan.status === "cooked" ? "Cooked" : "Cooking now";
  return [
    dishes === null ? minutesText(minutes) : count(dishes, "dish", "dishes"),
    plan.archived ? "Archived" : lacks && lacksText(lacks),
  ]
    .filter(Boolean)
    .join(". ");
}
