import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("lasagna groups linked batches and keeps scaled assembly after reopening", async ({ page, request }) => {
  const tag = Math.random().toString(36).slice(2, 10);
  const auth = await request.post("/api/auth/register", {
    data: { username: "components_" + tag, password: "correct-horse-battery", code: E2E_REGISTRATION_CODE },
  });
  expect(auth.status()).toBe(201);
  const { token } = await auth.json();
  const headers = { authorization: "Bearer " + token };
  await page.addInitScript((value) => localStorage.setItem("recipe.token", value), token);
  const create = async (title: string, item: string) => {
    const response = await request.post("/api/recipes", { headers, data: {
      title, yield_quantity: 400, yield_unit: "g",
      ingredients: [{ item, quantity: 200, unit: "g" }],
      steps: [{ text: "Prepare " + title, action: { label: "Prepare " + title, ingredient_positions: [0], output_name: title } }],
    } });
    expect(response.status()).toBe(201);
    return response.json();
  };
  const components = await Promise.all([
    create("Ragù", "Tomatoes"), create("Béchamel", "Milk"), create("Pasta", "Flour"),
  ]);
  const links = components.map((c) => ({
    recipe_id: c.id, recipe_created_at: c.created_at, amount: 200, unit: "g", batch: c.title,
  }));
  // Two uses of the same batch should appear only once.
  links.push({ ...links[0], amount: 100 });
  const response = await request.post("/api/recipes", { headers, data: {
    title: "Lasagna", ingredients: [{ item: "Cheese", quantity: 50, unit: "g" }],
    steps: [{ text: "Assemble lasagna", action: { label: "Assemble", ingredient_positions: [0] } }],
    components: links,
  } });
  expect(response.status()).toBe(201);
  const parent = await response.json();
  await page.goto("/recipes/" + parent.id);
  await page.getByRole("button", { name: "Engineering", exact: true }).click();
  const view = page.getByRole("region", { name: "Component engineering view" });
  await expect(view.getByRole("button", { name: "Group components" })).toHaveAttribute("aria-pressed", "true");
  await expect(view.getByRole("list", { name: "Component handoffs" }).getByRole("listitem")).toHaveCount(3);
  const assembly = view.getByRole("region", { name: "Final assembly" });
  await expect(assembly).toBeVisible();
  await assembly.getByText("Full instruction").click();
  await expect(assembly.getByText("Assemble lasagna")).toBeVisible();
  await page.getByRole("button", { name: "2", exact: true }).click();
  await expect(view.getByRole("list", { name: "Component handoffs" })).toContainText("600 g");
  await view.getByRole("button", { name: "Unified diagram" }).click();
  const table = view.getByRole("table", { name: "Unified component engineering diagram" });
  await expect(table).toBeVisible();
  await expect(table).toContainText("Assemble lasagna");
  await expect(table).toContainText("Ragù");
  await view.getByRole("link", { name: "Open linked method" }).first().click();
  await expect(page).toHaveURL((url) => url.pathname === "/recipes/" + components[0].id && url.searchParams.get("multiplier") === "1.5");
  await page.reload();
  await expect(page.getByText("Prepare Ragù").first()).toBeVisible();
  const simple = await request.post("/api/recipes", { headers, data: {
    title: "Pasta with sauce", components: [links[0]],
    steps: [{ text: "Combine pasta and sauce", action: { label: "Combine" } }],
  } });
  expect(simple.status()).toBe(201);
  const { id } = await simple.json();
  await page.goto("/recipes/" + id);
  await page.getByRole("button", { name: "Engineering", exact: true }).click();
  await expect(page.getByRole("button", { name: "Unified diagram" })).toHaveAttribute("aria-pressed", "true");
});
