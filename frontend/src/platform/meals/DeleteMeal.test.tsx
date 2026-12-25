import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { DeleteMeal } from "../DeleteMeal";
import { renderPanel, serve } from "../fakeServer";

const meal = {
  id: "m1",
  version: 3,
  name: "Feast",
  multiplier: "1",
  dishes: [],
};

test.each([
  [2, "“Feast” was deleted, and 2 planned meals with it."],
  [1, "“Feast” was deleted, and 1 planned meal with it."],
  [0, "“Feast” was deleted."],
])("how many dinners of the week went with it: %d", async (count, says) => {
  const deleted = { id: "m1", deleted: true, planned_meal_count: count };
  serve({ "DELETE /meals/m1": deleted });
  const onDeleted = vi.fn();
  renderPanel(
    <DeleteMeal
      {...{ meal, edited: false, onDeleted }}
      onStale={async () => undefined}
    />,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Delete meal" }));
  expect(
    screen.getByRole("group", { name: "Delete “Feast”?" }),
  ).toHaveTextContent("Its planned meals go too.");
  await user.click(screen.getByRole("button", { name: "Confirm delete meal" }));
  expect(onDeleted).toHaveBeenCalledWith(says);
});
