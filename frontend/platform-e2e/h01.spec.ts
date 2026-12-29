import { randomUUID } from "node:crypto";
import { expect, type Browser, type Page } from "@playwright/test";
import { button, call, fits, focusShows, make, mash, press } from "./cooking";
import { expectRevision, fromMenu, recipeLoaded } from "./loaded";
import {
  register,
  storedText,
  tabToken,
  test,
  openLibrary,
  place,
  signOut,
  settings,
} from "./fixtures";
import {
  fillExact,
  historyLine,
  openFood,
  openPart,
  saveChange,
} from "./pantry";

const shots = "shots/h01-";
const person = (name: string) =>
  name + "_" + randomUUID().replaceAll("-", "").slice(0, 12);
const codes = (page: Page) => page.getByRole("region", { name: "Join codes" });
const signedOut = (page: Page) => page.getByLabel("Username");
const library = (page: Page) => button(page, "New recipe");

async function open(page: Page) {
  await page.goto("/platform.html");
  await signedOut(page).waitFor();
}
async function identify(
  page: Page,
  username: string,
  password = "password123",
) {
  await signedOut(page).fill(username);
  await page.getByLabel("Password").fill(password);
}
async function signUp(page: Page, username: string) {
  await open(page);
  await identify(page, username);
  await page.getByLabel("Registration code").fill("p01-fixture");
  await button(page, "Register").click();
  await library(page).waitFor();
}
async function signIn(page: Page, username: string, password?: string) {
  await identify(page, username, password);
  await button(page, "Sign in").click();
}
async function makeCode(page: Page) {
  await settings(page).click();
  await button(page, "Make a join code").click();
  const shown = page.getByText(/^New join code/).getByRole("strong");
  return (await shown.textContent())!;
}
/** Alice and Bob, two people of one household, each on their own phone. */
async function couple(browser: Browser, page: Page) {
  const [alice, bob] = [person("alice"), person("bob")];
  await signUp(page, alice);
  const code = await makeCode(page);
  const other = await (await browser.newContext()).newPage();
  await open(other);
  await identify(other, bob);
  await other.getByLabel("Join code").fill(code);
  await button(other, "Register").click();
  await library(other).waitFor();
  return { alice, bob, code, other };
}
const openRecipe = async (page: Page, title: string) => {
  await page.reload();
  await openLibrary(page);
  await page.getByRole("button", { name: title, exact: true }).click();
  await recipeLoaded(page);
};
/** Leaves an unsaved new recipe in this tab. */
async function draftSoup(page: Page) {
  await openLibrary(page);
  await library(page).click();
  await page.getByLabel("Title").fill("Private soup");
  await expect.poll(() => storedText(page)).toContain("Private soup");
}

test("two people share one household", async ({ browser, page }) => {
  const { alice, bob, code, other } = await couple(browser, page);
  expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){3}[0-9A-HJKMNP-TV-Z]{4}$/);
  // A used code is no longer listed, also after a reload.
  await page.reload();
  await expect(page.getByText("No join code is open.")).toBeVisible();
  await expect(page.getByText(`Signed in as ${alice}.`)).toBeVisible();
  await button(page, "Make a join code").click();
  await expect(page.getByText(/^New join code/)).toBeVisible();
  await page.reload();
  await expect(codes(page).getByText(`Made by ${alice}`)).toBeVisible();
  await expect(page.getByText(/^New join code/)).toHaveCount(0);

  await settings(other).click();
  await expect(other.getByText(`Signed in as ${bob}.`)).toBeVisible();
  await button(other, new RegExp("^Cancel code made by " + alice)).click();
  await expect(other.getByText("Join code cancelled.")).toBeVisible();

  // What Alice saves is there for Bob.
  await make(page, mash);
  await openRecipe(other, "Mash");
  await expect(
    other.getByRole("heading", { name: "Mash" }).first(),
  ).toBeVisible();
  await call(page, "POST", "/stock/change", {
    food_id: "food:butter",
    action: "recalibrate",
    version: 0,
    amount: "600",
    unit: "g",
    reason: "Counted",
  });
  const stock = (from: Page) => call<object>(from, "GET", "/stock");
  expect(await stock(other)).toEqual(await stock(page));
});

test("each member keeps their own settings and drafts", async ({
  browser,
  page,
}) => {
  const { other } = await couple(browser, page);
  await make(page, mash);
  await call(page, "POST", "/preferences/display", { mode: "metric" });
  type Mode = { mode: string };
  expect((await call<Mode>(page, "GET", "/preferences/display")).mode).toBe(
    "metric",
  );
  expect(
    (await call<Mode>(other, "GET", "/preferences/display")).mode,
  ).not.toBe("metric");
  await openRecipe(page, "Mash");
  await fromMenu(page, "Edit recipe");
  await page.getByLabel("Title").fill("Secret mash");
  await openRecipe(other, "Mash");
  await fromMenu(other, "Edit recipe");
  await expect(other.getByLabel("Title")).toHaveValue("Mash");
  expect(await storedText(other)).not.toContain("Secret mash");
});

test("a closed browser stays signed in", async ({
  playwright,
  browserName,
  baseURL,
}, info) => {
  const folder = info.outputPath("browser");
  const start = () =>
    playwright[browserName].launchPersistentContext(folder, { baseURL });
  const alice = person("alice");
  let browser = await start();
  await signUp(browser.pages()[0], alice);
  await browser.close();
  browser = await start();
  const page = browser.pages()[0];
  await page.goto("/platform.html");
  await expect(library(page)).toBeVisible();
  await settings(page).click();
  await expect(page.getByText(`Signed in as ${alice}.`)).toBeVisible();
  await browser.close();
});

test("signing out clears every tab, also offline", async ({
  context,
  page,
}) => {
  const alice = person("alice");
  await signUp(page, alice);
  const second = await context.newPage();
  await second.goto("/platform.html");
  for (const offline of [false, true]) {
    await draftSoup(page);
    await draftSoup(second);
    await context.setOffline(offline);
    await signOut(page);
    await expect(signedOut(page)).toBeVisible();
    await expect(signedOut(second)).toBeVisible();
    for (const tab of [page, second]) {
      await expect(tab.getByLabel("Title")).toHaveCount(0);
      expect(await storedText(tab)).toBe("{}{}");
    }
    await context.setOffline(false);
    if (offline)
      await expect(page.getByRole("alert")).toContainText(
        "could not be confirmed",
      );
    else {
      await signIn(page, alice);
      await expect(place(second, "Recipes")).toBeVisible();
    }
  }
});

test("signing out does not wait for a server that never answers", async ({
  context,
  page,
}) => {
  await signUp(page, person("alice"));
  const second = await context.newPage();
  await second.goto("/platform.html");
  await draftSoup(page);
  await page.route("**/api/logout", () => {}); // Never answered.
  await signOut(page);
  for (const tab of [page, second]) {
    await expect(signedOut(tab)).toBeVisible();
    expect(await storedText(tab)).toBe("{}{}");
  }
});

test("a lost connection or a 5xx keeps the sign-in", async ({
  context,
  page,
}) => {
  await register(page);
  const mine = await tabToken(page);
  await context.setOffline(true);
  await page.reload().catch(() => {});
  await context.setOffline(false);
  await page.goto("/platform.html");
  for (const answer of ["abort", 500, 503] as const) {
    await page.route("**/api/recipe-{cards,summaries}", (route) =>
      answer === "abort"
        ? route.abort()
        : route.fulfill({ status: answer, body: "Internal Server Error" }),
    );
    await openLibrary(page);
    await expect(page.getByRole("alert")).toBeVisible();
    await page.unroute("**/api/recipe-{cards,summaries}");
    await page.reload();
    await expect(library(page)).toBeVisible();
    expect(await tabToken(page)).toBe(mine);
  }
});

test("signing in reaches every open tab", async ({ context, page }) => {
  const alice = person("alice");
  await signUp(page, alice);
  await signOut(page);
  await signedOut(page).waitFor();
  const second = await context.newPage();
  await open(second);
  await signIn(page, alice);
  await expect(library(second)).toBeVisible();
  await settings(second).click();
  await expect(second.getByText(`Signed in as ${alice}.`)).toBeVisible();
});

test("a tab that shows the previous person sends nothing", async ({
  context,
  page,
}) => {
  // This tab hears nothing from the others, as if it were frozen.
  await page.addInitScript(() => {
    for (const target of [window, document]) {
      const listen = target.addEventListener.bind(target);
      const missed = ["storage", "pageshow", "focus", "visibilitychange"];
      target.addEventListener = (type: string, ...rest: [() => void]) => {
        if (!missed.includes(type)) listen(type, ...rest);
      };
    }
    // Nobody sees a frozen tab, so it asks nothing by itself either.
    Object.defineProperty(document, "visibilityState", { value: "hidden" });
  });
  await signUp(page, person("alice"));
  await draftSoup(page);
  const bob = person("bob");
  const second = await context.newPage();
  await second.goto("/platform.html");
  await signOut(second);
  await signedOut(second).waitFor();
  await signUp(second, bob);
  const mine = await tabToken(second);
  expect(await tabToken(page)).not.toBe(mine);

  const sent: string[] = [];
  page.on("request", (request) => sent.push(request.url()));
  await button(page, "Save recipe").click();
  // The address stays, so the next person gets a new recipe of their own.
  await expect(page.getByLabel("Title")).toHaveValue("");
  expect(sent.filter((url) => /\/api\/recipes/.test(url))).toEqual([]);
  expect(await tabToken(page)).toBe(mine);
  expect(await storedText(page)).not.toContain("Private soup");
  await openLibrary(page);
  await expect(page.getByText("No recipes yet")).toBeVisible();
  const { recipes } = await call<{ recipes: object[] }>(
    page,
    "GET",
    "/recipes",
  );
  expect(recipes).toEqual([]);
});

test("a password change keeps this tab and its edits", async ({
  browser,
  context,
  page,
}) => {
  const alice = person("alice");
  await signUp(page, alice);
  const phone = await (await browser.newContext()).newPage();
  await open(phone);
  await signIn(phone, alice);
  await library(phone).waitFor();
  // The phone sleeps, or it would find out while it asks what cooks.
  await phone.route("**/api/cook-sessions", (route) => route.abort());
  await draftSoup(page);
  const second = await context.newPage();
  await second.goto("/platform.html");
  await settings(second).click();
  const form = second.getByRole("form", { name: "Change password" });
  const change = async (current: string) => {
    await form.getByLabel("Current password").fill(current);
    await form.getByLabel(/^New password/).fill("password456");
    await button(second, "Change password").click();
  };
  await change("short");
  await expect(form.getByRole("alert")).toBeVisible();
  await expect(form.getByLabel(/^New password/)).toHaveValue("password456");
  await change("password123");
  await expect(form.getByText(/^Password changed/)).toBeVisible();
  // The other tab goes on with its edits.
  await button(page, "Save recipe").click();
  await expect(
    page.getByRole("heading", { name: "Private soup", level: 1 }),
  ).toBeVisible();
  // The phone has to sign in again.
  await phone.reload();
  await expect(phone.getByRole("alert")).toHaveText("Sign in required");
  await signIn(phone, alice);
  await expect(phone.getByRole("alert")).toBeVisible();
  await signIn(phone, alice, "password456");
  await expect(library(phone)).toBeVisible();
});

test("a busy save keeps the edits and is sent again", async ({ page }) => {
  await register(page);
  const message =
    "The database is busy. This attempt saved nothing, and trying again is safe.";
  const keys: string[] = [];
  const busyOnce = async (path: string) => {
    let first = true;
    await page.route("**/api" + path, async (route) => {
      if (route.request().method() === "GET") return route.continue();
      keys.push(route.request().postDataJSON().operation_id);
      if (!first) return route.continue();
      first = false;
      await route.fulfill({
        status: 503,
        json: { detail: { code: "busy", message } },
      });
    });
  };
  await busyOnce("/recipes");
  await draftSoup(page);
  await button(page, "Save recipe").click();
  await expect(page.getByRole("alert")).toHaveText(message);
  await expect(page.getByLabel("Title")).toHaveValue("Private soup");
  await button(page, "Save recipe").click();
  await expectRevision(page, 1);
  expect(new Set(keys).size).toBe(1);

  // A stock change that was refused never shows as done.
  await page.reload();
  const butter = await openFood(page, "Butter");
  await openPart(page, "History");
  const count = async (amount: string) => {
    await fillExact(page, "Counted", amount, "Counted " + amount);
    await saveChange(page).click();
  };
  await count("600");
  await expect(
    page.getByText("Butter was set to 600 g.", { exact: true }),
  ).toBeVisible();
  await expect(historyLine(page, "Counted 600")).toBeVisible();
  await busyOnce("/stock/change");
  await count("450");
  await expect(page.getByRole("alert")).toHaveText(message);
  await expect(
    page.getByText("Butter was set to 450 g.", { exact: true }),
  ).toHaveCount(0);
  await expect(butter).toContainText("600 g");
  await expect(historyLine(page, "Counted 450")).toHaveCount(0);
  await expect(page.getByLabel("Amount", { exact: true })).toHaveValue("450");
  await page.screenshot({ path: shots + "busy.png", fullPage: true });
  await button(page, "Try again").click();
  await expect(
    page.getByText("Butter was set to 450 g.", { exact: true }),
  ).toBeVisible();
  await expect(butter).toContainText("450 g");
});

test("by keyboard", async ({ browser, page }) => {
  const { alice, other } = await couple(browser, page);
  await openLibrary(page, (link) => press(page, link));
  await press(page, settings(page));
  await press(page, button(page, "Make a join code"));
  await expect(page.getByText(/^New join code/)).toBeVisible();
  const cancel = button(page, new RegExp("^Cancel code made by " + alice));
  await press(page, cancel);
  await expect(page.getByText("Join code cancelled.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Join codes" })).toBeFocused();
  const code = await (async () => {
    await press(page, button(page, "Make a join code"));
    const shown = page.getByText(/^New join code/).getByRole("strong");
    return (await shown.textContent())!;
  })();
  await page.screenshot({ path: shots + "account.png", fullPage: true });
  const type = async (label: string | RegExp, text: string, on = page) => {
    const field = on.getByLabel(label);
    for (let i = 0; i < 60; i++) {
      if (await field.evaluate((node) => node === document.activeElement))
        break;
      await on.keyboard.press("Tab");
    }
    await expect(field).toBeFocused();
    expect(await focusShows(on)).toBe(true);
    await on.keyboard.type(text);
  };
  await type("Current password", "password123");
  await type(/^New password/, "password456");
  await press(page, button(page, "Change password"));
  await expect(page.getByText(/^Password changed/)).toBeVisible();

  const guest = await (await browser.newContext()).newPage();
  await open(guest);
  await type("Username", person("dave"), guest);
  await type("Password", "password123", guest);
  await type("Join code", code, guest);
  await guest.keyboard.press("Enter");
  await expect(library(guest)).toBeVisible();
  await expect(library(other)).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("by touch at 390 px", async ({ browser, page }) => {
    const alice = person("alice");
    await signUp(page, alice);
    await settings(page).tap();
    await button(page, "Make a join code").tap();
    const shown = page.getByText(/^New join code/).getByRole("strong");
    const code = (await shown.textContent())!;
    await expect(page.getByText(/^Expires .* Write it down/)).toBeVisible();
    await expect(codes(page).getByText(`Made by ${alice}`)).toBeVisible();
    await fits(page);
    await page.screenshot({ path: shots + "account-390.png", fullPage: true });

    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    const other = await context.newPage();
    await open(other);
    await identify(other, person("bob"));
    await other.getByLabel("Join code").fill("0000-0000-0000-0000");
    await button(other, "Register").tap();
    await expect(other.getByRole("alert")).toBeVisible();
    await expect(other.getByLabel("Join code")).toHaveValue(
      "0000-0000-0000-0000",
    );
    await fits(other);
    await other.screenshot({ path: shots + "join-390.png", fullPage: true });
    await other
      .getByLabel("Join code")
      .fill(code.toLowerCase().replaceAll("-", ""));
    await button(other, "Register").tap();
    await expect(library(other)).toBeVisible();

    await button(page, "Make a join code").tap();
    await button(page, new RegExp("^Cancel code made by " + alice)).tap();
    await expect(page.getByText("Join code cancelled.")).toBeVisible();
    await page.getByLabel("Current password").fill("password124");
    await page.getByLabel(/^New password/).fill("password456");
    await button(page, "Change password").tap();
    await expect(page.getByRole("alert")).toBeVisible();
    await page.screenshot({ path: shots + "refused-390.png", fullPage: true });
    await page.getByLabel("Current password").fill("password123");
    await button(page, "Change password").tap();
    await expect(page.getByText(/^Password changed/)).toBeVisible();
  });
});
