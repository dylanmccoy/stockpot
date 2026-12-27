import { randomUUID } from "node:crypto";
import {
  expect,
  type Browser,
  type BrowserContextOptions,
  type Page,
} from "@playwright/test";
import { button, call } from "./dinners";
import { place } from "./fixtures";

export type Listed = {
  id: string;
  version: number;
  name: string;
  amount: string | null;
  unit: string | null;
  packages: number | null;
  package_size: string | null;
  ticked_by: string | null;
  received_purchase_id: string | null;
};

/** The list as the server has it. */
export const listed = (page: Page) =>
  call<{ items: Listed[]; bought_items: Listed[] }>(
    page,
    "GET",
    "/shopping-list",
  );
/** Puts things on the list as if they were typed. */
export const typed = async (page: Page, ...names: string[]) =>
  (
    await call<{ items: Listed[] }>(page, "POST", "/shopping-list/items", {
      items: names.map((name) => ({ name })),
    })
  ).items;

/** The box that ticks a line, by its title in the middle of a sentence. */
export const tick = (page: Page, title: string) =>
  page.getByRole("checkbox", { name: "Tick " + title, exact: true });
export const details = (page: Page, title: string) =>
  button(page, "Details of " + title);
export const inStock = (page: Page) =>
  page.getByRole("button", { name: /^Put \d+ things? in stock$/ });
/** What the page says at its bottom for a moment. */
export const said = (page: Page, words: string | RegExp) =>
  page.getByRole("dialog").filter({ hasText: words });

/** Opens the list from the menu. */
export async function openShopping(
  page: Page,
  press = (control: ReturnType<typeof place>) => control.click(),
) {
  await press(place(page, "Shopping"));
  await expect(
    page.getByRole("heading", { name: "Shopping", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Loading your shopping list…")).toHaveCount(0);
}

/** Someone else of this household, on a device of their own. */
export async function housemate(
  browser: Browser,
  page: Page,
  options?: BrowserContextOptions,
) {
  const code = randomUUID().replaceAll("-", "").slice(0, 16).toUpperCase();
  await call(page, "POST", "/join-codes", { code });
  const other = await (await browser.newContext(options)).newPage();
  await other.goto("/");
  await other.getByLabel("Username").fill("bob_" + randomUUID());
  await other.getByLabel("Password").fill("password123");
  await other.getByLabel("Join code").fill(code);
  await button(other, "Register").click();
  await expect(button(other, "New recipe")).toBeVisible();
  return other;
}

/** What the household has of a food, in what stock counts it in. */
export async function inStockNow(page: Page, food: string) {
  const { foods } = await call<{
    foods: Array<{ id: string; balances: Array<{ value: string }> }>;
  }>(page, "GET", "/stock");
  return foods.find(({ id }) => id === food)?.balances[0]?.value;
}
