import { expect, test } from "vitest";
import { mergeValue, mergeChecks, type DraftConflict } from "./draftMerge";
import { reconcileDraftWithLatest, type Document } from "./api";

test("three-way merge retains independent changes and reports competing edits", () => {
  const conflicts: DraftConflict[] = [];
  expect(mergeValue("1", "1", "2", "Scale", conflicts)).toBe("2");
  expect(mergeValue("1", "3", "1", "Amount", conflicts)).toBe("3");
  expect(mergeValue("1", "3", "2", "Choice", conflicts)).toBe("3");
  expect(conflicts).toEqual([{ label: "Choice", local: "3", remote: "2" }]);
  expect(mergeChecks(["a"], ["b"], ["a", "c"])).toEqual(["b", "c"]);
});

test("conflict recovery keeps draft outputs and links under identities the latest revision accepts", () => {
  const link = { label: "Sauce", recipe_id: "sauce", revision_id: "s1", output_id: "o", amount: "1", unit: "g" };
  const latest: Document = { version: 1, title: "Lasagna", ingredients: [], steps: [],
    outputs: [{ id: "kept", label: "Tray" }], components: [{ ...link, id: "used" }] };
  const draft: Document = { ...latest,
    outputs: [{ id: "kept", label: "Big tray" }, { id: "gone", label: "Extra" }],
    components: [{ ...link, id: "used", amount: "2" }, { ...link, id: "temp:new" }, { ...link, id: "removed-elsewhere" }] };
  const merged = reconcileDraftWithLatest(draft, latest);
  expect(merged.outputs).toEqual([{ id: "kept", label: "Big tray" }, { id: "temp:gone", label: "Extra" }]);
  expect(merged.components!.map(c => [c.id, c.amount])).toEqual(
    [["used", "2"], ["temp:new", "1"], ["temp:removed-elsewhere", "1"]]);
});
