import { describe, expect, it } from "vitest";
import { amountText, exactDecimal, plannedText } from "./amountText";

describe("amountText", () => {
  it.each([
    ["473176473/1000000", "about 473.18"], // P17-G1: two cups of flour in ml
    ["45359237/50000", "about 907.18"],
    ["500", "500"],
    ["0", "0"],
    ["3/2", "1.5"],
    ["1/3", "1/3"],
    ["4/3", "about 1.33"],
    ["1/40", "0.025"],
    ["1/3000", "under 0.001"],
    ["2.5", "2.5"],
    ["unknown", "unknown"],
    ["100000000000000000000000/7", "100000000000000000000000/7"],
  ])("shows %s as %s", (value, shown) => {
    expect(amountText(value)).toBe(shown);
  });
});

describe("exactDecimal", () => {
  it.each([
    ["473176473/1000000", "473.176473"],
    ["1000001/1000000", "1.000001"],
    ["1/40", "0.025"],
    ["100/3", "100/3"],
    ["100/30", "100/30"],
    ["1/2", "1/2"],
    ["250", "250"],
    ["", ""],
  ])("fills %s as %s without changing it", (value, filled) => {
    expect(exactDecimal(value)).toBe(filled);
  });
});

describe("plannedText", () => {
  it.each([
    ["59147/250 ml", false, "about 236.59 ml"],
    ["59147/250 ml", true, "Approximately 236.59 ml"],
    ["59147/250–59147/125 ml", false, "about 236.59–about 473.18 ml"],
    ["4/3 cups + 1/8 tsp", false, "4/3 cups + 1/8 tsp"],
    ["to taste", false, "to taste"],
  ])("shows %s (estimated: %s) as %s", (display, estimated, shown) => {
    expect(plannedText({ display, estimated })).toBe(shown);
  });
});
