import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";
import { apiUrl } from "./api-url";
import { register, test } from "./fixtures";
import { pressEnter } from "./keyboard";
import { recipeLoaded } from "./loaded";

const MOVE = "Move Pasta water from Loosen yolks";

function carbonara() {
  const act = (id: string, label: string, step: string, extra: object) => ({
    id,
    label,
    step_id: "temp:" + step,
    prerequisites: [],
    inputs: [],
    outputs: [],
    ...extra,
  });
  return {
    title: "Carbonara",
    ingredients: [
      { id: "temp:spaghetti", text: "200 g spaghetti" },
      { id: "temp:yolks", text: "80 g egg yolks" },
      { id: "temp:pepper", text: "Black pepper" },
    ],
    steps: [
      { id: "temp:s1", text: "Boil the spaghetti. Reserve pasta water [A]." },
      { id: "temp:s2", text: "Loosen the yolks with [A]." },
      { id: "temp:s3", text: "Toss the spaghetti with the sauce." },
      { id: "temp:s4", text: "Finish over low heat." },
    ],
    engineering: {
      complete: true,
      totals: [
        { ingredient_id: "temp:spaghetti", quantity: "200", unit: "g" },
        { ingredient_id: "temp:yolks", quantity: "80", unit: "g" },
      ],
      actions: [
        act("boil", "Boil spaghetti", "s1", {
          inputs: [
            {
              source: "ingredient",
              source_id: "temp:spaghetti",
              quantity: "200",
            },
          ],
          outputs: [
            { id: "drained", label: "Drained spaghetti" },
            {
              id: "water",
              label: "Pasta water",
              quantity: "150",
              unit: "ml",
              reference: "A",
            },
          ],
        }),
        act("loosen", "Loosen yolks", "s2", {
          inputs: [
            { source: "ingredient", source_id: "temp:yolks", quantity: "80" },
            {
              source: "output",
              source_id: "water",
              quantity: "150",
              reference: "A",
            },
          ],
          outputs: [{ id: "sauce", label: "Sauce" }],
        }),
        act("toss", "Toss spaghetti", "s3", {
          inputs: [
            { source: "output", source_id: "drained" },
            { source: "output", source_id: "sauce" },
          ],
          outputs: [{ id: "tossed", label: "Tossed spaghetti" }],
        }),
        act("finish", "Finish pasta", "s4", {
          inputs: [{ source: "output", source_id: "tossed" }],
        }),
      ],
    },
  };
}

type Saved = {
  id: string;
  revision_id: string;
  document: {
    steps: Array<{ text: string }>;
    engineering: {
      actions: Array<{ id: string; inputs: Array<{ source_id: string }> }>;
    };
  };
};

async function seed(page: Page, request: APIRequestContext) {
  await register(page);
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const headers = { Authorization: "Bearer " + token };
  const created = await request.post(apiUrl + "/api/recipes", {
    headers,
    data: { operation_id: "e02b1", document: carbonara() },
  });
  expect(created.status()).toBe(201);
  const recipe: Saved = await created.json();
  const read = async (): Promise<Saved> =>
    (
      await request.get(apiUrl + "/api/recipes/" + recipe.id, { headers })
    ).json();
  const revisions = async () =>
    (
      await (
        await request.get(apiUrl + "/api/recipes/" + recipe.id + "/history", {
          headers,
        })
      ).json()
    ).revisions.length;
  return { recipe, headers, read, revisions };
}

async function open(page: Page) {
  await page.reload();
  await pressEnter(page.getByRole("button", { name: "Load library" }));
  await pressEnter(page.getByRole("button", { name: "Carbonara" }));
  await expect(page.getByRole("button", { name: "Edit recipe" })).toBeEnabled();
  await recipeLoaded(page);
}

const panel = (page: Page) =>
  page.getByRole("region", { name: "Edit connections" });
const card = (page: Page, name: string) =>
  panel(page).getByRole("group", { name, exact: true });
const proposed = (page: Page) =>
  page.getByRole("group", { name: "Proposed connection" });
const waterEdges = (recipe: Saved) =>
  recipe.document.engineering.actions.flatMap((a) =>
    a.inputs.filter((i) => i.source_id === "water").map(() => a.id),
  );

/** Tab forward until the control has focus, and check that the focus shows. */
async function tabTo(page: Page, control: Locator) {
  for (let i = 0; i < 200; i++) {
    if (await control.evaluate((el) => el === document.activeElement)) {
      expect(
        await control.evaluate((el) => getComputedStyle(el).outlineStyle),
      ).not.toBe("none");
      return;
    }
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab never reached the control");
}

test("drag and keyboard move the reserve to the same links", async ({
  page,
  request,
}) => {
  const { recipe, headers, read, revisions } = await seed(page, request);
  await open(page);
  await expect(panel(page)).toHaveCount(0);
  await expect(page.getByLabel("Connection source")).toHaveCount(0);
  await pressEnter(page.getByRole("button", { name: "Edit recipe" }));

  const reserve = card(page, "Loosen yolks").getByText("Pasta water (150 ml)");
  await reserve.dragTo(card(page, "Finish pasta"));
  await expect(proposed(page)).toContainText(
    "Removes: Pasta water → Loosen yolks",
  );
  await expect(proposed(page)).toContainText(
    "Adds: Pasta water (150 ml) → Finish pasta",
  );
  await expect(proposed(page)).toBeFocused();
  await page.screenshot({
    path: "shots/e02b1-desktop-preview.png",
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await expect(proposed(page)).toHaveCount(0);
  await expect(card(page, "Loosen yolks")).toContainText(
    "Pasta water (150 ml)",
  );
  expect(await revisions()).toBe(1);

  await reserve.dragTo(card(page, "Finish pasta"));
  await pressEnter(page.getByRole("button", { name: "Apply connection" }));
  await expect(card(page, "Loosen yolks")).not.toContainText("Pasta water");
  await expect(
    page
      .getByRole("group", { name: "Finish pasta" })
      .last()
      .getByLabel("Linked source")
      .last(),
  ).toHaveValue("output:" + "water");

  // The save commits and its reply is lost. Saving again must add no second edge.
  await page.route(
    "**/api/recipes/" + recipe.id,
    async (route) => {
      if (route.request().method() !== "PUT") return route.continue();
      expect((await route.fetch()).status()).toBe(200);
      await route.abort("failed");
    },
    { times: 1 },
  );
  await pressEnter(page.getByRole("button", { name: "Save recipe" }));
  await expect(page.getByRole("alert")).toBeVisible();
  await pressEnter(page.getByRole("button", { name: "Save recipe" }));
  await expect(page.getByRole("button", { name: "Edit recipe" })).toBeEnabled();
  const dragged = await read();
  expect(waterEdges(dragged)).toEqual(["finish"]);
  expect(dragged.document.steps.map((s) => s.text)).toEqual(
    carbonara().steps.map((s) => s.text),
  );
  expect(await revisions()).toBe(2);

  await open(page);
  await pressEnter(page.getByRole("button", { name: "Edit recipe" }));
  await expect(card(page, "Finish pasta")).toContainText(
    "Pasta water (150 ml)",
  );
  await expect(card(page, "Loosen yolks")).not.toContainText("Pasta water");

  // The same move from the same starting graph, by keyboard only.
  const restored = await request.post(
    apiUrl + "/api/recipes/" + recipe.id + "/restore",
    {
      headers,
      data: {
        operation_id: "restore",
        base_revision: dragged.revision_id,
        revision_id: recipe.revision_id,
      },
    },
  );
  expect(restored.status()).toBe(200);
  await open(page);
  await pressEnter(page.getByRole("button", { name: "Edit recipe" }));
  const source = page.getByLabel("Connection source");
  await tabTo(page, source);
  await page.keyboard.type(MOVE);
  await expect(source.locator("option:checked")).toHaveText(MOVE);
  await tabTo(page, page.getByLabel("Connection target"));
  await page.keyboard.type("Finish pasta");
  await tabTo(page, page.getByRole("button", { name: "Cancel connection" }));
  await pressEnter(page.getByRole("button", { name: "Cancel connection" }));
  await expect(proposed(page)).toHaveCount(0);
  await expect(source).toBeFocused();
  await page.keyboard.type(MOVE);
  await tabTo(page, page.getByLabel("Connection target"));
  await page.keyboard.type("Finish pasta");
  await tabTo(page, page.getByRole("button", { name: "Apply connection" }));
  await pressEnter(page.getByRole("button", { name: "Apply connection" }));
  await pressEnter(page.getByRole("button", { name: "Save recipe" }));
  await expect(page.getByRole("button", { name: "Edit recipe" })).toBeEnabled();
  expect((await read()).document.engineering).toEqual(
    dragged.document.engineering,
  );
});

test("relinking a marked input in the form can be saved", async ({
  page,
  request,
}) => {
  const { read } = await seed(page, request);
  await open(page);
  await pressEnter(page.getByRole("button", { name: "Edit recipe" }));
  // The new link gives a share of a result that has no total, so this is a draft.
  await page.getByLabel("Complete graph").uncheck();
  await page
    .getByRole("group", { name: "Loosen yolks" })
    .last()
    .getByLabel("Linked source")
    .last()
    .selectOption("output:drained");
  await pressEnter(page.getByRole("button", { name: "Save recipe" }));
  await expect(page.getByRole("button", { name: "Edit recipe" })).toBeEnabled();
  const saved = await read();
  expect(
    saved.document.engineering.actions.find((a) => a.id === "loosen")!
      .inputs[1],
  ).toMatchObject({ source_id: "drained", quantity: "150" });
  expect(saved.document.steps[1].text).toBe("Loosen the yolks with [A].");
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("moves the reserve by touch and reads refusals as words", async ({
    page,
    request,
  }) => {
    const { read, revisions } = await seed(page, request);
    await open(page);
    await page.getByRole("button", { name: "Edit recipe" }).tap();
    await page
      .getByLabel("Connection source")
      .selectOption({ label: "Tossed spaghetti" });
    await page
      .getByLabel("Connection target")
      .selectOption({ label: "Boil spaghetti" });
    await expect(proposed(page).getByRole("alert")).toContainText(
      "Toss spaghetti already depends on Boil spaghetti.",
    );
    await expect(card(page, "Boil spaghetti")).toContainText("Cannot connect");
    await page.screenshot({
      path: "shots/e02b1-phone-refused.png",
      fullPage: true,
    });
    await page.getByRole("button", { name: "Cancel connection" }).tap();

    await page.getByLabel("Connection source").selectOption({ label: MOVE });
    await page
      .getByLabel("Connection target")
      .selectOption({ label: "Finish pasta" });
    await expect(card(page, "Finish pasta")).toContainText("Can connect");
    await expect(proposed(page)).toContainText(
      "Step 2 still mentions [A]. Its wording is unchanged.",
    );
    await page.screenshot({
      path: "shots/e02b1-phone-preview.png",
      fullPage: true,
    });
    expect(await revisions()).toBe(1);
    await page.getByRole("button", { name: "Apply connection" }).tap();
    await page.getByRole("button", { name: "Save recipe" }).tap();
    await expect(
      page.getByRole("button", { name: "Edit recipe" }),
    ).toBeEnabled();
    expect(waterEdges(await read())).toEqual(["finish"]);
    await open(page);
    await page.getByRole("button", { name: "Edit recipe" }).tap();
    await expect(card(page, "Finish pasta")).toContainText(
      "Pasta water (150 ml)",
    );
  });
});
