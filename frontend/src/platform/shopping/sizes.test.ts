import { expect, test } from "vitest";
import units from "../../../../backend/tests/fixtures/stock_units.json";
import { written } from "../recipe/exact";
import { counted } from "./lines";

test("the page counts each unit as stock does", () => {
  const said = units.units.map(({ typed }) => {
    const one = counted("1", typed);
    return {
      typed,
      value: one && written(one.value),
      unit: one && one.unit,
    };
  });
  expect(said).toEqual(units.units);
});
