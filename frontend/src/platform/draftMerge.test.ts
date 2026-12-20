import { expect, test } from "vitest";
import { mergeValue, mergeChecks, type DraftConflict } from "./draftMerge";

test("three-way merge retains independent changes and reports competing edits", () => {
  const conflicts: DraftConflict[] = [];
  expect(mergeValue("1", "1", "2", "Scale", conflicts)).toBe("2");
  expect(mergeValue("1", "3", "1", "Amount", conflicts)).toBe("3");
  expect(mergeValue("1", "3", "2", "Choice", conflicts)).toBe("3");
  expect(conflicts).toEqual([{ label: "Choice", local: "3", remote: "2" }]);
  expect(mergeChecks(["a"], ["b"], ["a", "c"])).toEqual(["b", "c"]);
});
