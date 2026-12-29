import { expect, type Page, type Route } from "@playwright/test";
import { button, make, press } from "./cooking";
import {
  onEachDevice,
  place,
  register,
  SCREENS,
  settings,
  signOut,
  test,
} from "./fixtures";
import { fromMenu, recipeLoaded } from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";
import type { Reply } from "../src/platform/api";

type State = Reply<"Updates">;
const OFFER = "0f".repeat(16);
const nothing: State = {
  managed: true,
  updated_at: "2026-12-27T03:12:00+00:00",
  looks: true,
  looked_at: "2026-12-28T03:00:00+00:00",
  update: null,
  running: null,
  problem: null,
  whats_new: {
    came_at: "2026-12-27T03:12:00+00:00",
    lines: [
      "Settings now shows when the app was last updated and what is new, and lets you install an update that waits.",
    ],
  },
};
const waits: State = {
  ...nothing,
  update: { offer: OFFER, changes_database: true, can_install: true },
};
/** With `look` every update waits, also one that keeps the database. */
const looks: State = {
  ...waits,
  update: { ...waits.update!, changes_database: false },
};
const checking: State = {
  ...waits,
  running: {
    by: "request",
    state: "checking",
    started_at: "2026-12-28T10:02:00+00:00",
  },
};
const installing: State = {
  ...waits,
  running: { ...checking.running!, state: "installing" },
};
const done: State = { ...nothing, updated_at: "2026-12-28T10:14:00+00:00" };
const failed: State = {
  ...nothing,
  problem: { at: "2026-12-28T10:14:00+00:00", code: "did_not_work" },
};

/** An installation that keeps the app up to date, as the page meets it. */
async function installation(page: Page, state: State) {
  const pc = {
    state,
    away: false,
    /** An earlier release has no such route. */
    lacksRoute: false,
    /** What the page waits for when it asks which files the app has now. */
    files: Promise.resolve(),
    /** Whether the app has files that this page is not made of. */
    newer: false,
    asked: [] as Array<{ offer: string; cooks_digest: string | null }>,
    /** What it says to the next requests, in turn. */
    answers: [] as Array<{ status: number; json: object }>,
    opened: 0,
  };
  await page.route("**/api/updates", async (route) => {
    if (pc.away) return route.abort();
    if (pc.lacksRoute)
      return route.fulfill({
        status: 404,
        json: { detail: { code: "not_found", message: "Not found" } },
      });
    if (route.request().method() === "GET")
      return route.fulfill({ json: pc.state });
    pc.asked.push(route.request().postDataJSON());
    const answer = pc.answers.shift();
    if (answer) return route.fulfill(answer);
    pc.state = checking;
    return route.fulfill({
      status: 202,
      json: { accepted_at: checking.running!.started_at },
    });
  });
  const isPage = (url: URL) => url.pathname === "/";
  await page.route(isPage, async (route: Route) => {
    if (route.request().isNavigationRequest()) return route.fallback();
    if (pc.away) return route.abort();
    await pc.files;
    // The server may close an idle connection just as this one is sent on it.
    const response = await route.fetch({ maxRetries: 2 });
    const text = await response.text();
    return route.fulfill({
      response,
      body: pc.newer
        ? text.replace(/\/assets\/platform-/g, "/assets/platform-new-")
        : text,
    });
  });
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) pc.opened++;
  });
  return pc;
}

/** Whether somebody sees the page, as after a while in the background. */
const seen = (page: Page, visible: boolean) =>
  page.evaluate((visible) => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: visible ? "visible" : "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }, visible);

const updates = (page: Page) => page.getByRole("region", { name: "Updates" });
const install = (page: Page) => button(page, "Install the update");
const yes = (page: Page) =>
  page.getByRole("button", { name: "Install", exact: true });
const bar = (page: Page) => button(page, "Load the new version");

const somebodyCooks = (digest: string, others_cook: boolean) => ({
  status: 409,
  json: {
    detail: {
      code: "somebody_cooks",
      message: "Somebody is cooking.",
      cooks: [{ started_by: "sam", dish_titles: ["Tomato soup"] }],
      others_cook,
      cooks_digest: digest,
    },
  },
});

/** From the offer to the new release, on one page that stays open. */
async function journey(
  page: Page,
  offer: State,
  act: (name: string) => Promise<void>,
) {
  await register(page, { chef: true });
  const pc = await installation(page, offer);
  const [why, loses] = offer.update!.changes_database
    ? [
        "because it changes how the app stores your data",
        "lose everything saved after the update",
      ]
    : ["because the app installs nothing by itself", "would lose nothing"];
  await settings(page).click();
  await expect(install(page)).toBeVisible();
  await expect(updates(page)).toContainText("It needs your OK, " + why);
  await act("Install the update");
  await expect(page.getByRole("dialog")).toContainText("about 10 minutes");
  await expect(page.getByRole("dialog")).toContainText(loses);
  await act("Not now");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(pc.asked).toEqual([]);
  pc.answers.push(somebodyCooks("d", true));
  await act("Install the update");
  await act("Install");
  await expect(page.getByRole("dialog")).toContainText(
    "sam is cooking Tomato soup.",
  );
  await expect(page.getByRole("dialog")).toContainText(
    "Somebody else who uses this app is cooking.",
  );
  await act("Install anyway");
  await expect(updates(page)).toContainText("The update is being checked");
  expect(pc.asked.map((each) => each.cooks_digest)).toEqual([null, "d"]);
  // Somebody opens the page again while it runs.
  await page.reload();
  await expect(updates(page)).toContainText("The update is being checked");
  pc.state = installing;
  await expect(updates(page)).toContainText("The update is being installed");
  pc.away = true;
  await expect(updates(page)).toContainText("This page goes on by itself");
  await expect(updates(page)).toContainText("The app is restarting");
  pc.state = done;
  pc.newer = true;
  const before = pc.opened;
  pc.away = false;
  await expect.poll(() => pc.opened).toBe(before + 1);
  await expect(updates(page)).toContainText("The update is installed.");
  await expect(updates(page)).toContainText(/Last updated on .*28/);
  // It still looks like the old one here. It asks and does not load again.
  await seen(page, false);
  await seen(page, true);
  await expect(bar(page)).toBeVisible();
  expect(pc.opened).toBe(before + 1);
}

test("a keyboard user installs an update that waits", async ({ page }) => {
  await journey(page, waits, (name) =>
    press(page, page.getByRole("button", { name, exact: true })),
  );
  await press(page, bar(page));
});

test.describe("on a phone", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });
  for (const [kind, offer] of [
    ["a new database", waits],
    ["the same database", looks],
  ] as const)
    test(`a phone user installs an update with ${kind} by touch`, async ({
      page,
    }) => {
      await journey(page, offer, (name) =>
        page.getByRole("button", { name, exact: true }).tap(),
      );
      await bar(page).tap();
    });
});

test("a failed update says so, and the page stays", async ({ page }) => {
  await register(page, { chef: true });
  const pc = await installation(page, installing);
  await settings(page).click();
  await expect(updates(page)).toContainText("The update is being installed");
  const { opened } = pc;
  pc.away = true;
  await expect(updates(page)).toContainText("The app is restarting");
  pc.state = failed;
  pc.away = false;
  await expect(updates(page)).toContainText("didn’t work");
  await expect(updates(page)).toContainText(
    "Everything you saved is still there.",
  );
  await expect(install(page)).toHaveCount(0);
  await expect(bar(page)).toHaveCount(0);
  expect(pc.opened).toBe(opened);
});

test("a page with a typed password does not load by itself", async ({
  page,
}) => {
  await register(page, { chef: true });
  const pc = await installation(page, installing);
  await settings(page).click();
  await expect(updates(page)).toContainText("The update is being installed");
  await page.getByLabel("Current password").fill("typed before");
  const { opened } = pc;
  pc.newer = true;
  pc.state = done;
  await expect(updates(page)).toContainText("The update is installed.");
  await expect(bar(page)).toBeVisible();
  await expect(page.getByLabel("Current password")).toHaveValue("typed before");
  expect(pc.opened).toBe(opened);
});

test("a page that was frozen during the update catches up", async ({
  page,
}) => {
  await register(page, { chef: true });
  const pc = await installation(page, checking);
  await settings(page).click();
  await expect(updates(page)).toContainText("The update is being checked");
  await seen(page, false);
  pc.newer = true;
  pc.state = done;
  const { opened } = pc;
  await seen(page, true);
  await expect.poll(() => pc.opened).toBe(opened + 1);
  await expect(updates(page)).toContainText("The update is installed.");
});

test("a page that was left meanwhile does not load by itself", async ({
  page,
}) => {
  await register(page, { chef: true });
  const pc = await installation(page, installing);
  await settings(page).click();
  await expect(updates(page)).toContainText("The update is being installed");
  let answer = () => {};
  pc.files = new Promise((resolve) => (answer = resolve));
  pc.newer = true;
  pc.state = done;
  await expect(updates(page)).toContainText("The update is installed.");
  await place(page, "Recipes").click();
  await button(page, "New recipe").click();
  const title = page.getByRole("textbox", { name: "Title", exact: true });
  await title.fill("Half a soup");
  const after = pc.opened;
  answer();
  await expect(bar(page)).toBeVisible();
  await expect(title).toHaveValue("Half a soup");
  expect(pc.opened).toBe(after);
});

test("after a rollback to a release without updates the bar still comes", async ({
  page,
}) => {
  await register(page, { chef: true });
  const pc = await installation(page, installing);
  await settings(page).click();
  await expect(updates(page)).toContainText("The update is being installed");
  pc.lacksRoute = true;
  pc.newer = true;
  await expect(updates(page)).toHaveCount(0);
  await seen(page, false);
  await seen(page, true);
  await expect(bar(page)).toBeVisible();
});

test("another page keeps its text and offers the new version", async ({
  signedInPage: page,
}) => {
  const pc = await installation(page, nothing);
  await button(page, "New recipe").click();
  const title = page.getByRole("textbox", { name: "Title", exact: true });
  await title.fill("Half a soup");
  const { opened } = pc;
  await seen(page, false);
  pc.newer = true;
  await seen(page, true);
  await expect(bar(page)).toBeVisible();
  await expect(page.locator("[data-stays]")).toContainText(
    "unsaved text can be lost",
  );
  await expect(title).toHaveValue("Half a soup");
  expect(pc.opened).toBe(opened);
  await bar(page).click();
  await expect.poll(() => pc.opened).toBe(opened + 1);
  // The draft of this tab brings it back.
  await expect(title).toHaveValue("Half a soup");
});

test("what is saved before the update is confirmed is sent again", async ({
  signedInPage: page,
}) => {
  const keys: string[] = [];
  await page.route("**/api/recipes", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    keys.push(route.request().postDataJSON().operation_id);
    if (keys.length > 2) return route.fallback();
    return route.fulfill({
      status: 503,
      json: { detail: { code: "busy", message: "Starting.", starting: true } },
    });
  });
  await button(page, "New recipe").click();
  await page
    .getByRole("textbox", { name: "Title", exact: true })
    .fill("Half a soup");
  await button(page, "Save recipe").click();
  await expect(
    page.getByRole("heading", { name: "Half a soup", exact: true }),
  ).toBeVisible();
  expect(keys).toHaveLength(3);
  expect(new Set(keys).size).toBe(1);
});

test("a page that stays in view offers it within 5 minutes", async ({
  signedInPage: page,
}) => {
  await page.clock.install();
  await page.reload();
  const pc = await installation(page, nothing);
  await expect(place(page, "Recipes")).toBeVisible();
  pc.newer = true;
  await page.clock.runFor("05:00");
  await expect(bar(page)).toBeVisible();
});

test("a page that has its connection back offers it", async ({
  signedInPage: page,
  context,
}) => {
  const pc = await installation(page, nothing);
  await context.setOffline(true);
  pc.newer = true;
  await context.setOffline(false);
  await expect(bar(page)).toBeVisible();
});

test("the bar goes again if the app went back to the version before", async ({
  signedInPage: page,
}) => {
  const pc = await installation(page, nothing);
  pc.newer = true;
  await seen(page, false);
  await seen(page, true);
  await expect(bar(page)).toBeVisible();
  pc.newer = false;
  await seen(page, false);
  await seen(page, true);
  await expect(bar(page)).toHaveCount(0);
});

test("in kitchen view the bar waits", async ({ signedInPage: page }) => {
  const soup = await make(page, {
    title: "Soup",
    steps: [{ text: "Simmer" }],
  });
  await page.goto("/recipes/" + soup.id);
  await recipeLoaded(page);
  const pc = await installation(page, nothing);
  await fromMenu(page, "Kitchen view");
  await expect(button(page, "Exit kitchen view")).toBeVisible();
  pc.newer = true;
  const looked = page.waitForResponse(
    (reply) => new URL(reply.url()).pathname === "/",
  );
  await seen(page, false);
  await seen(page, true);
  await looked;
  await expect(bar(page)).toHaveCount(0);
  await button(page, "Exit kitchen view").click();
  await expect(bar(page)).toBeVisible();
});

test("a late answer shows nothing to the next person", async ({ page }) => {
  await register(page, { chef: true });
  let answer = () => {};
  const asked = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/api/updates", async (route) => {
    await asked;
    await route.fulfill({ json: waits }).catch(() => undefined);
  });
  await settings(page).click();
  await signOut(page);
  answer();
  await page.getByLabel("Username").waitFor();
  await expect(page.getByText("An update is ready.")).toHaveCount(0);
});

const STATES: Array<[string, State]> = [
  ["nothing", nothing],
  ["waits", waits],
  ["checking", checking],
  ["failed", failed],
];

onEachDevice(() => {
  test("each state is readable and reachable", async ({ page }) => {
    await register(page, { chef: true });
    const pc = await installation(page, nothing);
    pc.newer = true;
    await settings(page).click();
    for (const [name, state] of STATES) {
      pc.state = state;
      await seen(page, false);
      await seen(page, true);
      await expect(updates(page)).toContainText(
        {
          nothing: "Looked for updates",
          waits: "An update is ready.",
          checking: "The update is being checked",
          failed: "didn’t work",
        }[name]!,
      );
      await expectNoSideways(page);
      await expectTouchable(page);
      // At the end of the page nothing lies behind the bar, which axe could not tell from its color.
      await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
      await expectReadable(page);
      if (name !== "waits") continue;
      await install(page).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await expectReadable(page);
      await expectTouchable(page);
      await button(page, "Not now").click();
    }
  });
});

test("with 200% text on a phone nothing scrolls sideways", async ({ page }) => {
  await page.setViewportSize(SCREENS.phone);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await register(page, { chef: true });
  const pc = await installation(page, waits);
  await settings(page).click();
  pc.newer = true;
  await seen(page, false);
  await seen(page, true);
  await expect(bar(page)).toBeVisible();
  await page.addStyleTag({ content: "html { font-size: 200%; }" });
  await expectNoSideways(page);
  await install(page).click();
  await expect(yes(page)).toBeVisible();
  await expectNoSideways(page);
  await yes(page).click();
  await expect(updates(page)).toContainText("The update is being checked");
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
});
