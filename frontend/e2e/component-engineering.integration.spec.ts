import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("lasagna groups linked batches and keeps scaled assembly after reopening", async ({
  page,
  request,
}) => {
  const tag = Math.random().toString(36).slice(2, 10);
  const auth = await request.post("/api/auth/register", {
    data: {
      username: "components_" + tag,
      password: "correct-horse-battery",
      code: E2E_REGISTRATION_CODE,
    },
  });
  expect(auth.status()).toBe(201);
  const { token } = await auth.json();
  const headers = { authorization: "Bearer " + token };
  await page.addInitScript(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
  const create = async (title: string, item: string) => {
    const response = await request.post("/api/recipes", {
      headers,
      data: {
        title,
        servings: 4,
        yield_quantity: 400,
        yield_unit: "g",
        ingredients: [{ item, quantity: 200, unit: "g" }],
        steps: [
          {
            text: "Prepare " + title,
            action: {
              label: "Prepare " + title,
              ingredient_positions: [0],
              output_name: title,
            },
          },
        ],
      },
    });
    expect(response.status()).toBe(201);
    return response.json();
  };
  const components = await Promise.all([
    create("Ragù", "Tomatoes"),
    create("Béchamel", "Milk"),
    create("Pasta", "Flour"),
  ]);
  const links = components.map((c) => ({
    recipe_id: c.id,
    recipe_created_at: c.created_at,
    amount: 200,
    unit: "g",
    batch: c.title,
  }));
  // Two uses of the same batch should appear only once.
  links.push({ ...links[0], amount: 100 });
  const response = await request.post("/api/recipes", {
    headers,
    data: {
      title: "Lasagna",
      servings: 1,
      ingredients: [{ item: "Cheese", quantity: 50, unit: "g" }],
      steps: [
        { text: "Prepare the pan", action: { label: "Prepare" } },
        {
          text: "Assemble lasagna",
          action: {
            label: "Assemble",
            ingredient_positions: [0],
            output_name: "Assembled lasagna",
          },
        },
        { text: "Rest lasagna", action: { label: "Rest" } },
      ],
      components: links,
    },
  });
  expect(response.status()).toBe(201);
  const parent = await response.json();
  await page.goto("/recipes/" + parent.id);
  await page.getByRole("button", { name: "Engineering", exact: true }).click();
  const view = page.getByRole("region", { name: "Component engineering view" });
  await expect(
    view.getByRole("button", { name: "Group components" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    view
      .getByRole("list", { name: "Component handoffs" })
      .getByRole("listitem"),
  ).toHaveCount(3);
  const assembly = view.getByRole("region", { name: "Final assembly" });
  await expect(assembly).toBeVisible();
  await assembly
    .locator("details")
    .filter({ hasText: "Assemble lasagna" })
    .locator("summary")
    .click();
  await expect(assembly.getByText("Assemble lasagna")).toBeVisible();
  await page.getByRole("button", { name: "2", exact: true }).click();
  await expect(
    view.getByRole("list", { name: "Component handoffs" }),
  ).toContainText("600 g");
  await view.getByRole("button", { name: "Unified diagram" }).click();
  const table = view.getByRole("table", {
    name: "Unified component engineering diagram",
  });
  await expect(table).toBeVisible();
  await expect(table).toContainText("Assemble lasagna");
  await expect(table).toContainText("Ragù");
  await page.setViewportSize({ width: 640, height: 800 });
  await expect(
    view.getByRole("list", { name: "Component handoffs" }),
  ).toContainText("Ragù");
  for (const format of ["Engineering", "Traditional"]) {
    await page.getByRole("button", { name: format, exact: true }).click();
    await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
    await page.emulateMedia({ media: "print" });
    const sheet = page.locator("[data-print-sheet]");
    await expect(sheet).toBeVisible();
    for (const text of [
      "Prepare Ragù",
      "Prepare Béchamel",
      "Prepare Pasta",
      "Assemble lasagna",
    ]) {
      await expect(sheet).toContainText(text);
    }
    await expect(sheet).toContainText("Servings 6");
    await expect(sheet).toContainText("300 g");
    if (format === "Engineering") {
      for (const reference of ["[C1-1]", "[C2-1]", "[A-2]"]) {
        await expect(sheet).toContainText(reference);
      }
      const pdf = await page.pdf({ preferCSSPageSize: true });
      const text = pdf.toString("latin1");
      expect((text.match(/\/Type\s*\/Page\b/g) ?? []).length).toBeGreaterThan(
        1,
      );
      const box = text.match(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/);
      expect(box).not.toBeNull();
      expect(Number(box![1])).toBeGreaterThan(Number(box![2]));
    }
    await page.emulateMedia({ media: "screen" });
    await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  }
  const meal = await request.post("/api/meals", {
    headers,
    data: {
      name: "Lasagna dinner",
      dishes: [
        {
          recipe_id: parent.id,
          recipe_created_at: parent.created_at,
          portions: 2,
        },
      ],
    },
  });
  expect(meal.status()).toBe(201);
  await page.goto("/meals");
  await page
    .getByRole("button", { name: "Lasagna dinner", exact: true })
    .click();
  await page
    .getByRole("button", { name: "View meal engineering table" })
    .click();
  await expect(
    page.getByRole("button", { name: "Print or save meal PDF" }).first(),
  ).toBeEnabled();
  for (const format of ["Engineering", "Traditional"]) {
    await page.getByLabel("Print format").selectOption(format.toLowerCase());
    await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
    await page.emulateMedia({ media: "print" });
    const sheet = page.locator("[data-print-sheet]");
    for (const text of [
      "Prepare Ragù",
      "Prepare Béchamel",
      "Prepare Pasta",
      "Assemble lasagna",
      "Servings 6",
    ]) {
      await expect(sheet).toContainText(text);
    }
    if (format === "Engineering") {
      for (const reference of ["[C1-1]", "[C2-1]", "[D1-2]"]) {
        await expect(sheet).toContainText(reference);
      }
    }
    await page.emulateMedia({ media: "screen" });
    await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  }
  const stock = await request.post("/api/prepared-stock/yield", {
    headers,
    data: {
      request_key: "lasagna-stock-" + tag,
      recipe_id: components[0].id,
      recipe_created_at: components[0].created_at,
      actual: 600,
      used_now: 0,
      retained: 600,
      unit: "g",
    },
  });
  expect(stock.status()).toBe(201);
  await page.goto("/meals");
  await page
    .getByRole("button", { name: "Lasagna dinner", exact: true })
    .click();
  await page.getByRole("button", { name: "Check availability" }).click();
  await page.getByLabel("Source for Béchamel").selectOption("buy_balance");
  await expect(
    page.getByText(/Need 400 g · Use 0 · Make 0 · Buy 400/),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "View meal engineering table" })
    .click();
  await expect(
    page.getByRole("button", { name: "Print or save meal PDF" }).first(),
  ).toBeEnabled();
  await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
  await page.emulateMedia({ media: "print" });
  const sourced = page.locator("[data-print-sheet]");
  await expect(sourced).toContainText(
    "Ragù · Required 600 g · Use 600 g · Make 0 g · Buy 0 g",
  );
  await expect(sourced).toContainText(
    "Béchamel · Required 400 g · Use 0 g · Make 0 g · Buy 400 g",
  );
  await expect(sourced).not.toContainText("Prepare Ragù");
  await expect(sourced).not.toContainText("Prepare Béchamel");
  await expect(sourced).toContainText("Prepare Pasta");
  await page.emulateMedia({ media: "screen" });
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  await page.goto("/recipes/" + parent.id);
  await page.getByRole("button", { name: "Engineering", exact: true }).click();
  await page.getByRole("button", { name: "2", exact: true }).click();
  await view.getByRole("link", { name: "Open linked method" }).first().click();
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === "/recipes/" + components[0].id &&
      url.searchParams.get("multiplier") === "1.5",
  );
  await page.reload();
  await expect(page.getByText("Prepare Ragù").first()).toBeVisible();
  const simple = await request.post("/api/recipes", {
    headers,
    data: {
      title: "Pasta with sauce",
      components: [links[0]],
      steps: [
        { text: "Combine pasta and sauce", action: { label: "Combine" } },
      ],
    },
  });
  expect(simple.status()).toBe(201);
  const { id } = await simple.json();
  await page.goto("/recipes/" + id);
  await page.getByRole("button", { name: "Engineering", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Unified diagram" }),
  ).toHaveAttribute("aria-pressed", "true");
});
