import { fireEvent, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import {
  address,
  follow,
  kitchen,
  mealOf,
  open,
  pass,
  press,
} from "./household.fixture";

test("saved meals and a meal that is not saved", async () => {
  kitchen({ meals: [mealOf("Feast", [{}])] });
  await open();
  expect(screen.queryByRole("region", { name: "Not saved yet" })).toBeNull();
  await follow("Saved meals");
  expect(address()).toBe("/meals/saved");
  expect(screen.getByRole("button", { name: /^Feast/ })).toBeVisible();
  await press("New meal");
  expect(address()).toBe("/meals/new");
  fireEvent.change(screen.getByLabelText("Meal name"), {
    target: { value: "Picnic" },
  });
  await press("All meals");
  expect(address()).toBe("/meals/saved");
});

test("Meals opens on the week, also with a meal that is not saved", async () => {
  kitchen();
  const view = await open("/meals/new");
  fireEvent.change(screen.getByLabelText("Meal name"), {
    target: { value: "Picnic" },
  });
  view.unmount();
  await open();
  await pass(1);
  expect(address()).toBe("/meals");
  const line = within(screen.getByRole("region", { name: "Not saved yet" }));
  expect(line.getByText("“Picnic” is not saved yet.")).toBeVisible();
  await follow("Go on with Picnic");
  expect(address()).toBe("/meals/new");
  expect(screen.getByLabelText("Meal name")).toHaveValue("Picnic");
});
