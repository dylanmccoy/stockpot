import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("move a diagram input, repair instructions and reopen the saved recipe", async ({
  page,
  request,
}) => {
  const auth = await request.post("/api/auth/register", {
    data: {
      username: "diagram_" + Math.random().toString(36).slice(2, 12),
      password: "correct-horse-battery",
      code: E2E_REGISTRATION_CODE,
    },
  });
  expect(auth.status()).toBe(201);
  const { token } = await auth.json();
  const created = await request.post("/api/recipes", {
    headers: { authorization: "Bearer " + token },
    data: {
      title: "Diagram cake",
      ingredients: [{ item: "Flour", quantity: 100, unit: "g" }],
      steps: [
        {
          text: "Mix flour",
          action: {
            label: "Mix",
            ingredient_positions: [0],
            output_name: "Batter",
          },
        },
        {
          text: "Cook batter",
          action: {
            label: "Cook",
            input_step_positions: [0],
            output_name: "Cake",
          },
        },
      ],
    },
  });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  await page.addInitScript(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
  await page.goto("/recipes/" + id + "/edit");
  const editor = page.getByRole("region", { name: "Visual connection editor" });
  const table = editor.getByRole("table", { name: "Inputs and actions" });
  const flour = table.getByRole("row").filter({
    has: page.getByRole("rowheader", { name: /Ingredient 1 — Flour/ }),
  });
  await expect(flour.getByRole("cell").first()).toContainText("Connected");
  await flour.getByRole("cell").first().dragTo(flour.getByRole("cell").nth(1));
  const dialog = page.getByRole("dialog", { name: "Review moved connection" });
  await expect(dialog).toContainText("Mix flour");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(flour.getByRole("cell").first()).toContainText("Connected");
  await flour.getByRole("cell").first().dragTo(flour.getByRole("cell").nth(1));
  await dialog.getByRole("button", { name: "Move connection" }).click();
  await expect(flour.getByRole("cell").nth(1)).toContainText("Connected");
  const cake = table.getByRole("row").filter({
    has: page.getByRole("rowheader", { name: /Result from step 2 — Cake/ }),
  });
  await cake.getByRole("rowheader").dragTo(cake.getByRole("cell").first());
  await expect(cake.getByRole("cell").first()).not.toContainText("Connected");
  await page
    .getByRole("textbox", { name: "Step 1", exact: true })
    .fill("Prepare the bowl");
  await page
    .getByRole("textbox", { name: "Step 2", exact: true })
    .fill("Cook the flour into batter");
  while (
    await page.getByRole("button", { name: "Mark repair resolved" }).count()
  ) {
    await page
      .getByRole("button", { name: "Mark repair resolved" })
      .first()
      .click();
  }
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page).toHaveURL(new RegExp("/recipes/" + id + "$"));
  await page.getByRole("button", { name: "Traditional", exact: true }).click();
  await expect(page.getByText("Prepare the bowl").first()).toBeVisible();
  await expect(
    page.getByText("Cook the flour into batter").first(),
  ).toBeVisible();
  await page.goto("/recipes/" + id + "/edit");
  await expect(
    page
      .getByRole("region", { name: "Visual connection editor" })
      .getByRole("row")
      .filter({
        has: page.getByRole("rowheader", { name: /Ingredient 1 — Flour/ }),
      })
      .getByRole("cell")
      .nth(1),
  ).toContainText("Connected");
});
