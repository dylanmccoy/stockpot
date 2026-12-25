import { expect, it } from "vitest";
import {
  cookedOn,
  dayOf,
  dishIn,
  placeWords,
  questionOf,
  wentTo,
} from "./words";

const FRIDAY = "2026-12-25";

it.each([
  ["Weeknight chicken curry", "How was the curry?"],
  ["Blueberry pancakes", "How were the pancakes?"],
  ["Pasta with lemon", "How was Pasta with lemon?"],
  ["Fish Tacos", "How were the tacos?"],
  ["Vanilla ice cream", "How was the ice cream?"],
  ["Chicken stir-fry", "How was the stir-fry?"],
  ["Curry (Sam's)", "How was Curry (Sam's)?"],
  ["Lentil soup", "How was the soup?"],
  ["Party plate", "How was Party plate?"],
])("the title of one dish: %s", (title, question) => {
  expect(questionOf([title], ["Lamb stew"])).toBe(question);
});

it("shows the whole title while another cook ends in the same word", () => {
  expect(questionOf(["Weeknight chicken curry"], ["Red Curry"])).toBe(
    "How was Weeknight chicken curry?",
  );
});

it("asks about a meal of several dishes as one", () => {
  expect(questionOf(["Curry", "Rice"], [])).toBe("How was the meal?");
  expect(dishIn("")).toBe("");
});

it("says a day of the next week by its name, and any other by its date", () => {
  const words = (planned_on: string, slot = "lunch") =>
    placeWords({ planned_on, slot }, FRIDAY);
  expect(words("2026-12-26")).toBe("Saturday lunch");
  expect(words("2026-12-31")).toBe("Thursday lunch");
  expect(words("2027-01-01")).toBe("lunch on 1 January");
  expect(words("2027-01-03", "dinner")).toBe("dinner on 3 January");
  expect(words("2028-01-03", "dinner")).toBe("dinner on 3 January 2028");
  expect(
    placeWords({ planned_on: "2026-12-26", slot: "lunch" }, "2026-12-27"),
  ).toBe("Saturday lunch");
  // By its name it could be the next one.
  expect(
    wentTo({ planned_on: "2026-12-26", slot: "lunch" }, "2026-12-27"),
  ).toBe("lunch on 26 December");
});

it("goes by the day of this device", () => {
  const late = new Date(2026, 11, 25, 23, 59).getTime();
  expect(dayOf(late)).toBe(FRIDAY);
  expect(cookedOn(new Date(late).toISOString(), FRIDAY)).toBe(
    "Friday 25 December",
  );
});
