import type { ShownItem } from "./lines";

let made = 0;
/** An item of the list. `of` names its food, or is null for a thing without one. */
export function item(
  name: string,
  wanted: Partial<ShownItem> & { of?: string | null } = {},
): ShownItem {
  const { of = "food:" + name.toLowerCase(), ...rest } = wanted;
  const id = `item-${++made}`;
  return {
    ...{ id, version: 1, name, amount: null, unit: null, state: "" },
    food: of ? { id: of, name, category: null } : null,
    ...{ basis: "", package_size: null, packages: null, recipe: null },
    ...{ amount_edited: false, food_edited: false, uncertain: false },
    ...{ optional: false, added_from: "typed", added_by: "alice" },
    ...{ added_at: "2026-12-24T10:00:00Z", ticked_by: null, ticked_at: null },
    ...{ received_purchase_id: null, received_by: null, received_at: null },
    ...{ received_amount: null, received_unit: null, ticked: false },
    ...rest,
  };
}
