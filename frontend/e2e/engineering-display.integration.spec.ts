import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("engineering table keeps its ingredient column pinned and tints action cells", async ({
  page,
  request,
}) => {
  const tag = Math.random().toString(36).slice(2, 10);
  const credentials = {
    username: `display_${tag}`,
    password: "correct-horse-battery",
  };
  await request.post("/api/auth/register", {
    data: { ...credentials, code: E2E_REGISTRATION_CODE },
  });
  const { token } = await (
    await request.post("/api/auth/login", { data: credentials })
  ).json();
  const created = await request.post("/api/recipes", {
    headers: { authorization: `Bearer ${token}` },
    data: {
      title: `Display ${tag}`,
      ingredients: [
        { item: "flour", quantity: 200, unit: "g" },
        { item: "milk", quantity: 300, unit: "ml" },
      ],
      steps: [
        {
          text: "Whisk dry.",
          action: {
            label: "Whisk dry",
            ingredient_positions: [0],
            output_name: "Dry",
            active_minutes: 2,
          },
        },
        {
          text: "Whisk wet.",
          action: {
            label: "Whisk wet",
            ingredient_positions: [1],
            output_name: "Wet",
          },
        },
        {
          text: "Combine.",
          action: {
            label: "Combine",
            input_step_positions: [0, 1],
            passive_minutes: 10,
          },
        },
      ],
    },
  });
  const recipe = await created.json();
  await page.addInitScript(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/recipes/${recipe.id}`);
  await page.getByRole("button", { name: "Engineering", exact: true }).click();
  const table = page.getByRole("table", { name: /engineering table/i });
  await expect(table.getByText("Passive 10 min")).toBeVisible();
  const styles = await table.evaluate((root) => {
    const firstColumn = [...root.querySelectorAll("tbody th")];
    const cells = [...root.querySelectorAll("tbody td")];
    return {
      pinned: firstColumn.map((cell) => getComputedStyle(cell).position),
      backgrounds: [
        ...new Set(cells.map((cell) => getComputedStyle(cell).backgroundColor)),
      ],
    };
  });
  expect(styles.pinned.length).toBeGreaterThan(0);
  expect(styles.pinned.every((position) => position === "sticky")).toBe(true);
  expect(styles.backgrounds.length).toBeGreaterThan(1);
});
