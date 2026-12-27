import { randomUUID } from "node:crypto";
import { expect, type PlaywrightTestArgs } from "@playwright/test";
import { token } from "./cooking";
import {
  devMode,
  SCREENS,
  test,
  openLibrary,
  place,
  signOut,
  settings,
  storedText,
} from "./fixtures";
import { pressEnter } from "./keyboard";
import { expectRevision, fromMenu } from "./loaded";

const keepApart = async ({ page }: PlaywrightTestArgs) => {
  await page.goto("/platform.html");
  const register = async (name: string) => {
    await page.getByLabel("Username").fill(name);
    await page.getByLabel("Password").fill("password123");
    await page.getByLabel("Registration code").fill("p01-fixture");
    await page.getByRole("button", { name: "Register" }).click();
    await expect(place(page, "Recipes")).toBeVisible();
    await devMode(page);
  };
  await register("alice_" + randomUUID());
  const headers = { Authorization: "Bearer " + (await token(page)) };
  const create = async (title: string, operation_id: string) =>
    (
      await page.request.post("/api/recipes", {
        headers,
        data: { operation_id, document: { title } },
      })
    ).json();
  const first = await create("Private A", "a");
  await create("Private B", "b");
  await page.reload();
  await openLibrary(page);
  await page.getByRole("button", { name: "Private A" }).click();
  await fromMenu(page, "Edit recipe", pressEnter);
  await page.getByLabel("Title").fill("Local A");
  const changed = await page.request.put("/api/recipes/" + first.id, {
    headers,
    data: {
      operation_id: "other",
      base_revision: first.revision_id,
      document: {
        ...first.document,
        title: "Remote A",
        ingredients: [],
        steps: [],
      },
    },
  });
  expect(changed.ok()).toBeTruthy();
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(page.getByText("Remote A")).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await place(page, "Recipes").click();
  await page.getByRole("button", { name: "Private B" }).click();
  await fromMenu(page, "Edit recipe");
  await expect(page.getByText("Remote A")).toHaveCount(0);
  await page.getByRole("button", { name: "Paste ingredients" }).click();
  await page.getByLabel("One item per line").fill("Private paste");
  const privateB = page.url();
  expect(await storedText(page)).toContain("Private paste");
  await signOut(page);
  await expect(page.getByLabel("Username")).toBeVisible();
  // No unsaved word is left for whoever signs in next on this tab.
  expect(await storedText(page)).toBe("{}{}");
  // The browser forgets the sign-in before the server confirms.
  await expect
    .poll(async () =>
      (await page.request.get("/api/recipes", { headers })).status(),
    )
    .toBe(401);
  await register("bob_" + randomUUID());
  // An address says nothing about someone else's recipe.
  await page.goto(privateB);
  await expect(
    page.getByRole("heading", { name: "Page not found" }),
  ).toBeVisible();
  await expect(page.getByText("Private")).toHaveCount(0);
  await openLibrary(page);
  await expect(page.getByText("Private A")).toHaveCount(0);
  await expect(page.getByText("Private B")).toHaveCount(0);
  const reply = await page.request.get("/api/recipes/" + first.id, {
    headers: { Authorization: "Bearer " + (await token(page)) },
  });
  expect(reply.status()).toBe(404);
  await page.getByRole("button", { name: "New recipe" }).click();
  await page.getByLabel("Title").fill("Title only");
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expectRevision(page, 1);
};
for (const [screen, viewport] of Object.entries(SCREENS))
  test.describe(screen, () => {
    test.use({ viewport, hasTouch: screen === "phone" });
    test(
      "private drafts and conflicts clear on cancel and sign out",
      keepApart,
    );
  });

test("while it saves, nothing can take the save back or send it twice", async ({
  page,
}) => {
  await page.setViewportSize(SCREENS.phone);
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("delay_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).click();
  await devMode(page);
  await page.getByRole("button", { name: "New recipe" }).click();
  await page.getByLabel("Title").fill("Delayed");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/recipes", async (route) => {
    if (route.request().method() === "POST") await gate;
    await route.continue();
  });
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(page.getByRole("button", { name: "Saving…" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Cancel" })).toBeDisabled();
  // The way to Settings, and so to signing out, stays open.
  await expect(settings(page)).toBeVisible();
  release();
  await expectRevision(page, 1);
});
