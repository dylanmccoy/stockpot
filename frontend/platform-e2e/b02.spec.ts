import { expect, type Page } from "@playwright/test";
import { button, call, fits, focusShows, press } from "./cooking";
import { register, SCREENS, test, openLibrary, tap } from "./fixtures";
import { fromMenu, recipeLoaded } from "./loaded";

const shots = "shots/b02-";
const servings = (page: Page) => page.getByLabel("Servings", { exact: true });
const minutes = (page: Page) =>
  page.getByLabel("Total time (minutes)", { exact: true });

/** Saves a soup and opens it from the library. */
async function soup(page: Page, numbers: object = {}) {
  const saved = await call(page, "POST", "/recipes", {
    document: {
      title: "Soup",
      ingredients: [{ text: "1 onion" }],
      steps: [{ text: "Simmer" }],
      ...numbers,
    },
  });
  await openSoup(page);
  return saved;
}
async function openSoup(page: Page) {
  await page.reload();
  await openLibrary(page);
  await page.getByRole("button", { name: "Soup", exact: true }).click();
  await recipeLoaded(page);
}
const stored = async (page: Page, id: string) => {
  const { document } = await call<{
    document: { servings: number | null; total_minutes: number | null };
  }>(page, "GET", "/recipes/" + id);
  return [document.servings, document.total_minutes];
};

test("fills and saves both numbers by keyboard, and history names the change", async ({
  signedInPage: page,
}) => {
  const { id } = await soup(page);
  await fromMenu(page, "Edit recipe", (control) => press(page, control));
  await expect(servings(page)).toHaveValue("");
  await page.getByLabel("Title").focus();
  await page.keyboard.press("Tab");
  await expect(servings(page)).toBeFocused();
  expect(await focusShows(page)).toBe(true);
  await page.keyboard.type("4");
  await page.keyboard.press("Tab");
  await expect(minutes(page)).toBeFocused();
  expect(await focusShows(page)).toBe(true);
  await page.keyboard.type("90");
  await page.screenshot({ path: shots + "desktop.png" });
  await press(page, button(page, "Save recipe"));
  await recipeLoaded(page);
  expect(await stored(page, id)).toEqual([4, 90]);

  await openSoup(page);
  await fromMenu(page, "Edit recipe");
  await expect(servings(page)).toHaveValue("4");
  await expect(minutes(page)).toHaveValue("90");
  await button(page, "Cancel").click();
  await recipeLoaded(page);
  await fromMenu(page, "History");
  await expect(page.getByText("Servings: 4, new")).toBeVisible();
  await expect(page.getByText("Total time: 90 min, new")).toBeVisible();
  await page.screenshot({ path: shots + "history.png" });
});

test("a conflict shows the other cook's numbers and keeps the typed one", async ({
  signedInPage: page,
}) => {
  const saved = await soup(page, { servings: 4, total_minutes: 30 });
  await fromMenu(page, "Edit recipe");
  await servings(page).fill("6");
  await call(page, "PUT", "/recipes/" + saved.id, {
    base_revision: saved.revision_id,
    document: { ...saved.document, servings: 8, total_minutes: 60 },
  });
  await button(page, "Save recipe").click();
  await expect(
    page.getByRole("region", { name: "Latest saved revision" }),
  ).toContainText("Servings: 8 · Total time: 60 min");
  await expect(servings(page)).toHaveValue("6");
  await page.screenshot({ path: shots + "conflict.png", fullPage: true });
  await button(page, "Keep my draft against this revision").click();
  await expect(minutes(page)).toHaveValue("60");
  await button(page, "Save recipe").click();
  await recipeLoaded(page);
  expect(await stored(page, saved.id)).toEqual([6, 60]);
});

test("a diagram, output and link that someone else saved stay with a draft of the title", async ({
  signedInPage: page,
}) => {
  const sauce = await call<{
    id: string;
    revision_id: string;
    document: { outputs: Array<{ id: string }> };
  }>(page, "POST", "/recipes", {
    document: {
      title: "Sauce",
      ingredients: [],
      steps: [],
      outputs: [{ label: "Sauce", yield: { amount: "1", unit: "l" } }],
    },
  });
  type Saved = {
    id: string;
    revision_id: string;
    document: {
      ingredients: Array<{ id: string; text: string }>;
      steps: Array<{ id: string; text: string }>;
    };
  };
  const saved = (await soup(page, {
    steps: [{ text: "Simmer" }, { text: "Serve" }],
  })) as Saved;
  const { ingredients, steps } = saved.document;
  const theirs = (serve: string) => ({
    ...saved.document,
    outputs: [{ label: "Soup" }],
    components: [
      {
        ...{ label: "Sauce", recipe_id: sauce.id, amount: "1", unit: "l" },
        revision_id: sauce.revision_id,
        output_id: sauce.document.outputs[0].id,
        action_id: "simmer",
      },
    ],
    engineering: {
      complete: true,
      totals: [],
      actions: [
        {
          ...{ id: "simmer", label: "Simmer", step_id: steps[0].id },
          inputs: [{ source: "ingredient", source_id: ingredients[0].id }],
          outputs: [{ id: "hot", label: "Hot soup" }],
        },
        {
          ...{ id: "serve", label: serve, step_id: steps[1].id },
          inputs: [{ source: "output", source_id: "hot" }],
        },
      ],
    },
  });
  const read = () =>
    call<{ revision_id: string; document: ReturnType<typeof theirs> }>(
      page,
      "GET",
      "/recipes/" + saved.id,
    );
  const conflict = async (change: () => Promise<void>, serve: string) => {
    await fromMenu(page, "Edit recipe");
    await change();
    const { revision_id, document } = await read();
    await call(page, "PUT", "/recipes/" + saved.id, {
      base_revision: revision_id,
      document: {
        ...document,
        engineering: theirs(serve).engineering,
        ...(document.outputs?.length ? {} : theirs(serve)),
      },
    });
    const other = await read();
    await button(page, "Save recipe").click();
    const keeping = page.getByRole("list", { name: "If you keep your draft" });
    await expect(keeping).toBeVisible();
    return { other: other.document, keeping };
  };

  const title = page.getByLabel("Title", { exact: true });
  const first = await conflict(() => title.fill("Onion soup"), "Serve");
  await expect(first.keeping).toContainText("The saved diagram stays.");
  await expect(first.keeping).toContainText("“Sauce”");
  await page.screenshot({ path: shots + "keep-diagram.png", fullPage: true });
  await button(page, "Keep my draft against this revision").click();
  await button(page, "Save recipe").click();
  await recipeLoaded(page);
  expect((await read()).document).toMatchObject({
    title: "Onion soup",
    engineering: first.other.engineering,
    outputs: first.other.outputs,
    components: first.other.components,
  });

  // Without the last step that diagram is not finished any more, which it says before the press.
  const second = await conflict(async () => {
    await button(page, "Details of Serve").click();
    await button(page, "Remove: Serve").click();
  }, "Serve hot");
  await expect(second.keeping).toContainText(
    "is unfinished then, so the recipe shows as text: your draft lacks “Serve”",
  );
  await page.screenshot({
    path: shots + "keep-unfinished.png",
    fullPage: true,
  });
  await button(page, "Keep my draft against this revision").click();
  await button(page, "Save recipe").click();
  await recipeLoaded(page);
  expect((await read()).document.engineering).toEqual({
    ...second.other.engineering,
    complete: false,
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });

  test("fills and saves both by touch at 390 px", async ({ page }) => {
    await register(page);
    const { id } = await soup(page);
    await fromMenu(page, "Edit recipe", tap);
    await servings(page).tap();
    // A value that cannot be saved is refused where it was typed.
    await page.keyboard.type("0");
    await button(page, "Save recipe").tap();
    await expect(servings(page)).toBeFocused();
    expect(
      await servings(page).evaluate((input: HTMLInputElement) =>
        input.checkValidity(),
      ),
    ).toBe(false);
    expect(await stored(page, id)).toEqual([null, null]);
    await servings(page).fill("4");
    await minutes(page).tap();
    await page.keyboard.type("90");
    await fits(page);
    await page.screenshot({ path: shots + "phone.png" });
    await button(page, "Save recipe").tap();
    await recipeLoaded(page);
    expect(await stored(page, id)).toEqual([4, 90]);
    await openSoup(page);
    await fromMenu(page, "Edit recipe", tap);
    await expect(servings(page)).toHaveValue("4");
    await expect(minutes(page)).toHaveValue("90");
  });
});
