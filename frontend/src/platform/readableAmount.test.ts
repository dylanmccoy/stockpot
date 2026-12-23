import { expect, test } from "vitest";
import {
  exact,
  readable,
  readableFraction,
  readableAdjustment,
  readableDetail,
  readableText,
  typedAmount,
} from "./readableAmount";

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

test.each([
  ["59147/250", "ml", "237"],
  ["59147/250", undefined, "237"],
  ["100/3", "g", "33.3"],
  ["4/3", "cup", "4/3"],
  ["1/3", "g", "1/3"],
  ["1/1000", "g", "1/1000"],
  ["250", "g", "250"],
  ["Unknown quantity", undefined, "Unknown quantity"],
])("a recipe amount of %s %s reads as %s", (raw, unit, shown) => {
  expect(readableFraction(raw, unit)).toBe(shown);
});

test.each([
  ["59147/250 ml", "237 ml"],
  ["100/3–200/3 g", "33.3–66.7 g"],
  ["21/80 cup + 1/2 tsp", "0.263 cup + 1/2 tsp"],
  ["33/20 fl oz", "1.65 fl oz"],
  ["33/20 cloves", "1.65 cloves"],
  ["2-3/4 g", "2-3/4 g"],
  ["About 59147/250 ml", "About 237 ml"],
  ["unspecified 16/20", "unspecified 16/20"],
  ["3/2 16/20 bag", "3/2 16/20 bag"],
  ["33/20 16/20 bag", "1.65 16/20 bag"],
  ["4/3 cups", "4/3 cups"],
  ["2 3/4 g", "2 3/4 g"],
  ["to taste", "to taste"],
])("%s reads as %s", (text, shown) => {
  expect(readableText(text)).toBe(shown);
});

test.each([
  ["59147/125", "", "473.176"],
  ["1/40", "", "0.025"],
  ["1/2", "", "1/2"],
  ["1/2", "tsp", "1/2"],
  ["1/2", "g", "0.5"],
  ["5/2", "", "2.5"],
  ["9/8", "tsp", "1.125"],
  ["1234567/10000000", "g", "0.1234567"],
  ["999999999999999999/1000000000", "g", "999999999.999999999"],
  ["100/33", "g", "100/33"],
  ["4/3", "cup", "4/3"],
  ["1/3", "g", "1/3"],
  ["250", "g", "250"],
  ["236.588", "g", "236.588"],
  ["", "g", ""],
])("a typed %s %s fills its box as %s", (raw, unit, shown) => {
  expect(typedAmount(raw, unit)).toBe(shown);
});

test.each([
  ["Use 16/20 shrimp · 500/3 g", "Use 16/20 shrimp · 167 g"],
  ["Use egg · 650617/2500", "Use egg · 260"],
  ["Omit 80/20 beef · 100/120", "Omit 80/20 beef · 100/120"],
])("the adjustment %s reads as %s", (text, shown) => {
  expect(readableAdjustment(text)).toBe(shown);
});

test.each([
  ["Package contents: 45359237/100000 g", "Package contents: 454 g"],
  ["Equivalent: 33/20 fl oz · author", "Equivalent: 1.65 fl oz · author"],
  ["size: 200/300", "size: 200/300"],
  [
    "Equivalent: Approximately 33/20 clove · author",
    "Equivalent: Approximately 1.65 clove · author",
  ],
  [
    "Package contents: 33/20 can × 45359237/100000 g",
    "Package contents: 1.65 can × 454 g",
  ],
  ["Additional 100/3 g for 16/20 shrimp", "Additional 33.3 g for 16/20 shrimp"],
  ["size: 21/25 g", "size: 21/25 g"],
  ["Per item: 100/3 g · Best by 10/2026", "Per item: 33.3 g · Best by 10/2026"],
])("the detail %s reads as %s", (text, shown) => {
  expect(readableDetail(text)).toBe(shown);
});
