import { expect, type Locator, type Page } from "@playwright/test";

/** Sends one request as the signed-in cook. */
export async function send(page: Page, path: string, data: object) {
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const response = await page.request.post("/api" + path, {
    headers: { Authorization: "Bearer " + token },
    data: { operation_id: crypto.randomUUID(), ...data },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()) as { id: string };
}

export const bought = (food_id: string, amount: string, version = 0) => ({
  food_id,
  action: "add",
  version,
  amount,
  unit: "g",
  reason: "Bought",
});

/** Two scallions with 100 g and 150 g, and package sizes of 50 g and 75 g. */
export async function seed(page: Page) {
  const foods: string[] = [];
  for (const [name, amount, size] of [
    ["Garden scallions", "100", "50"],
    ["Market scallions", "150", "75"],
  ]) {
    const { id } = await send(page, "/catalog/foods", {
      name,
      form: "",
      category_id: "category:produce",
    });
    foods.push(id);
    await send(page, "/stock/change", bought(id, amount));
    await send(page, "/groceries/purchase-defaults", {
      food_id: id,
      unit: "g",
      state: "",
      basis: "",
      size,
      version: 0,
    });
  }
  return foods;
}

export const button = (page: Page | Locator, name: string) =>
  page.getByRole("button", { name, exact: true });

/** Focus stays where a key can find it, and it shows. */
export async function focused(control: Locator) {
  await expect(control).toBeFocused();
  expect(
    await control.evaluate((node) => getComputedStyle(node).outlineStyle),
  ).not.toBe("none");
}

export async function noSidewaysScroll(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
}

/** What the server has, as the signed-in cook reads it. */
export async function read<T>(page: Page, path: string) {
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const response = await page.request.get("/api" + path, {
    headers: { Authorization: "Bearer " + token },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()) as T;
}

/** Merges the two scallions, keeping the package size of the second. */
export async function merge(page: Page, [source_id, survivor_id]: string[]) {
  const ask = { source_id, survivor_id };
  const open = (await send(page, "/foods/merges/preview", {
    ...ask,
    decisions: {},
    operation_id: undefined,
  })) as unknown as { conflicts: Array<{ id: string }> };
  const decisions = Object.fromEntries(
    open.conflicts.map(({ id }) => [id, "keep"]),
  );
  const { preview_digest } = (await send(page, "/foods/merges/preview", {
    ...ask,
    decisions,
    operation_id: undefined,
  })) as unknown as { preview_digest: string };
  await send(page, "/foods/merges", { ...ask, decisions, preview_digest });
}

export const past = (page: Page) =>
  page.getByRole("region", { name: "Past merges" });
export const NAME = "Garden scallions into Market scallions";
