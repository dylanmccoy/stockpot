import { expect, test } from "vitest";
import { exact, readable } from "./readableAmount";

test.each([
  ["473176473/1000000", "ml", "473"],
  ["1234567/1000", "g", "1235"],
  ["45359237/1600000", "g", "28.3"],
  ["4928921594/1000000000", "ml", "4.93"],
  ["123223039841/1000000000000", "ml", "0.123"],
  ["1999/20", "g", "99.95"],
  ["500", "g", "500"],
  ["25/2", "g", "12.5"],
  ["1/2", "g", "0.5"],
  ["1/2", "clove", "1/2"],
  ["2/3", "can", "2/3"],
  ["3/2", "clove", "1.5"],
  ["4/3", "can", "1.33"],
  ["1/3000000", "g", "1/3000000"],
  ["0", "g", "0"],
  ["unspecified", null, "unspecified"],
  ["", "g", ""],
])("%s %s reads as %s", (raw, unit, shown) => {
  expect(readable(raw, unit)).toBe(shown);
});

test("only a box left as filled in stands for the exact amount", () => {
  const cups = "473176473/1000000";
  expect(exact("473", cups, "ml")).toBe(cups);
  expect(exact("470", cups, "ml")).toBe("470");
  expect(exact("", cups, "ml")).toBe("");
  expect(exact("473", null, "ml")).toBe("473");
});
