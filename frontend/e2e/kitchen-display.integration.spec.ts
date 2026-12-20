import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("kitchen reference switches to dark and compact density in place", async ({
  page,
  request,
}) => {
  const tag = Math.random().toString(36).slice(2, 10);
  const credentials = {
    username: `kdisplay_${tag}`,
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
      title: `Kitchen ${tag}`,
      ingredients: [{ item: "flour", quantity: 200, unit: "g" }],
      steps: [
        {
          text: "Whisk.",
          action: {
            label: "Whisk",
            ingredient_positions: [0],
            output_name: "Dry",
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
  await page.getByRole("button", { name: "Kitchen reference" }).click();
  const kitchen = page.getByRole("dialog", { name: recipe.title });
  await expect(kitchen).toBeVisible();

  const luminance = () =>
    kitchen.evaluate((root) => {
      const [r, g, b] = (
        getComputedStyle(root).backgroundColor.match(/\d+/g) ?? []
      ).map(Number);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    });
  const rowHeight = () =>
    kitchen
      .getByRole("table", { name: /engineering table/i })
      .evaluate(
        (table) =>
          table.querySelector("tbody tr")!.getBoundingClientRect().height,
      );
  const lightBackground = await luminance();
  const comfortableRow = await rowHeight();

  await kitchen.getByLabel("Appearance").selectOption("dark");
  await kitchen.getByLabel("Density").selectOption("compact");
  expect(await luminance()).toBeLessThan(lightBackground);
  expect(await rowHeight()).toBeLessThan(comfortableRow);
  await expect(kitchen.getByText("Whisk.")).toBeVisible();
});
