import { expect, type Locator, type Page } from "@playwright/test";
import { call, seed } from "./dinners";
import { place } from "./fixtures";

type Balance = { unit: string; version: number; value: string };
export type Kept = { id: string; name: string; balances: Balance[] };

/** A food as the server has it. */
export const kept = async (page: Page, food: string) =>
  (await call<{ foods: Kept[] }>(page, "GET", "/stock?view=all")).foods.find(
    ({ id }) => id === food,
  )!;

export async function track(page: Page, food: string, mode: string) {
  const asked = { scope: "food", target: food, mode };
  const { preview_digest } = await call<{ preview_digest: string }>(
    page,
    "POST",
    "/stock/settings/preview",
    asked,
  );
  await call(page, "POST", "/stock/settings", { ...asked, preview_digest });
}

/** Changes a balance as someone else would, from what it is now. */
export async function change(
  page: Page,
  food: string,
  body: { action: string; unit?: string; [field: string]: unknown },
) {
  const unit = "presence" in body ? "presence" : (body.unit ?? "g");
  const held = (await kept(page, food)).balances.find(
    (each) => each.unit === unit,
  );
  return call<{ id: string; version: number }>(page, "POST", "/stock/change", {
    food_id: food,
    version: held?.version ?? 0,
    ...body,
  });
}

/** Tracks a food by level and says how much there is. */
export async function level(page: Page, food: string, presence: string) {
  await track(page, food, "presence");
  await change(page, food, { action: "recalibrate", presence });
}

/** Tracks a food by amount and counts it. */
export async function counted(
  page: Page,
  food: string,
  amount: string,
  unit = "g",
) {
  await track(page, food, "quantity");
  await change(page, food, { action: "recalibrate", amount, unit });
}

/** The day this many days from now, as the browser on this device says it. */
export function dayFromNow(days: number) {
  const day = new Date();
  day.setDate(day.getDate() + days);
  return [
    day.getFullYear(),
    String(day.getMonth() + 1).padStart(2, "0"),
    String(day.getDate()).padStart(2, "0"),
  ].join("-");
}

/** Plans a recipe that needs these amounts for dinner, and returns its ID. */
export async function dinner(
  page: Page,
  title: string,
  days: number,
  ...needs: Array<[food: string, name: string, value: string, unit: string]>
) {
  const { id } = await seed(page, {
    title,
    ingredients: needs.map(([food_id, food, value, unit], i) => ({
      id: "temp:" + i,
      text: `${value} ${unit === "unit" ? "" : unit + " "}${food}`,
      interpretation: {
        requirements: [
          { choices: [{ food, food_id, amount: { value, unit } }] },
        ],
      },
    })),
    steps: [{ id: "temp:step", text: "Cook it." }],
  });
  await call(page, "POST", "/planned-meals", {
    kind: "cook",
    recipe_id: id,
    planned_on: dayFromNow(days),
    slot: "dinner",
  });
  return id;
}

/** Cooks a recipe as someone else would, and says at the end that these foods ran out. */
export async function cookedUp(
  page: Page,
  recipe_id: string,
  ...foods: string[]
) {
  const session = await call<{ id: string; version: number }>(
    page,
    "POST",
    "/cook-sessions",
    { recipe_id },
  );
  await finished(page, session, ...foods);
}

/** Ends a cook as someone else would. */
export async function finished(
  page: Page,
  { id, version }: { id: string; version: number },
  ...foods: string[]
) {
  const path = "/cook-sessions/" + id;
  const review = await call(page, "POST", path + "/cook-reviews", { version });
  await call(page, "POST", path + "/complete", {
    version,
    review_id: review.id,
    deduct: true,
    edits: [],
    ran_out: foods,
  });
}

type Press = (control: Locator) => Promise<void>;
const click: Press = (control) => control.click();

/** Finds a food on the Stock page, whether or not there is any, and opens it. */
export async function openFood(page: Page, name: string, press = click) {
  await press(place(page, "Stock"));
  await page.getByRole("searchbox").fill(name);
  const row = page
    .getByRole("main")
    .getByRole("button", { name: new RegExp(`^${name} `) });
  if ((await row.getAttribute("aria-expanded")) === "false") await press(row);
  await expect(row).toHaveAttribute("aria-expanded", "true");
  return row;
}
/** A part of the open food that stays closed until it is pressed. */
export async function openPart(
  page: Page,
  name: "Exact change" | "History" | "How it is tracked",
  press = click,
) {
  const summary = page.locator("summary").filter({ hasText: name });
  if (
    !(await summary.evaluate(
      (node) => (node.parentElement as HTMLDetailsElement).open,
    ))
  )
    await press(summary);
}
export const saveChange = (page: Page) =>
  page.getByRole("button", { name: "Save change" });
/** Fills in “Exact change” of the open food. */
export async function fillExact(
  page: Page,
  did: "Counted" | "Added" | "Removed",
  amount: string,
  reason: string,
  press = click,
) {
  await openPart(page, "Exact change", press);
  await page.getByLabel("What happened").selectOption(did);
  await page.getByLabel("Amount", { exact: true }).fill(amount);
  // A food that was never counted has no unit yet.
  await page.getByLabel("Unit", { exact: true }).last().selectOption("g");
  await page.getByLabel("Reason").fill(reason);
}
/** The lines of “History” with these words. */
export const historyLine = (page: Page, words: string | RegExp) =>
  page
    .getByRole("list", { name: /^History of/ })
    .getByRole("listitem")
    .filter({ hasText: words });
