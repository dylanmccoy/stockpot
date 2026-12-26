import { expect, test } from "vitest";
import { lacksOf, missing, planOf } from "./household.fixture";
import { planWords, titled, type Lacks } from "./planWords";

const plan = planOf();
const says = (lacks: Partial<Lacks>, more = {}) =>
  planWords(plan, { lacks: lacksOf(plan, lacks), ...more });

test("what a plan says", () => {
  expect(says(missing("Egg"), { minutes: 15 })).toBe("15 min. Missing egg");
  const six = missing("A", "B", "C", "D", "E", "F");
  expect(says({ ...six, food_count: 8 })).toBe("Missing 6 of 8");
  expect(says({ ...missing("Egg"), unsure_count: 1 })).toBe(
    "Missing egg, not sure about 1 food",
  );
  expect(says({ status: "unsure", unsure_count: 2 })).toBe(
    "Not sure about 2 foods",
  );
  expect(says({})).toBe("You have everything");
  expect(says({ status: "not_worked_out", reason: "No steps yet" })).toBe(
    "No steps yet",
  );
  expect(says({}, { minutes: 15, dishes: 3 })).toBe(
    "3 dishes. You have everything",
  );
  // Another week, or the offers failed.
  expect(planWords(plan, { minutes: 15 })).toBe("15 min");
});

test("what a plan is now", () => {
  expect(titled({ ...plan, scale: "2" })).toBe("Soup × 2");
  expect(titled(plan)).toBe("Soup");
  const lacks = lacksOf(plan, missing("Egg"));
  const now = (over: Parameters<typeof planOf>[0]) =>
    planWords(planOf(over), { lacks, minutes: 15 });
  expect(now({ archived: true })).toBe("15 min. Archived");
  expect(now({ status: "cooking" })).toBe("Cooking now");
  expect(now({ status: "cooked" })).toBe("Cooked");
  const leftovers = { kind: "leftovers", scale: null } as const;
  expect(now({ ...leftovers, portions: 2 })).toBe("Leftovers, 2 portions");
  expect(now({ ...leftovers, portions: 1 })).toBe("Leftovers, 1 portion");
});
