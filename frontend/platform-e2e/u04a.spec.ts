import { readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { SCREENS, test } from "./fixtures";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";

const open = async (page: Page, name: string) => {
  await page.goto(`/parts.html?page=${name}`);
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.evaluate(() => document.fonts.ready);
};
const DISHES = "svg[viewBox='0 0 300 300']";

/** The words of the backend, which alone decides them. */
const python = readFileSync(
  "../backend/platform_app/recipe_pictures.py",
  "utf8",
);
const listed = (name: string) =>
  [
    ...python
      .split(`\n${name} = Literal[`)[1]
      .split("]")[0]
      .matchAll(/"(\w+)"/g),
  ].map(([, word]) => word.replace(/_/g, " "));

test("shows every word with its name and drawing", async ({ page }) => {
  await open(page, "words");
  const lists = [
    ["Dish types", listed("DishType"), 36],
    ["Colors", listed("Color"), 12],
    ["Ingredients", listed("Ingredient"), 69],
  ] as const;
  for (const [title, words, count] of lists) {
    const items = page
      .getByRole("region", { name: title })
      .getByRole("listitem");
    expect(words).toHaveLength(count);
    await expect(items).toHaveText([...words]);
    const drawings = await items.evaluateAll((all) =>
      all.map((item) => {
        const svg = item.querySelector("svg")!;
        const { width, height } = svg.getBoundingClientRect();
        // No word has a stand-in: each has shapes or a color of its own.
        return {
          drawing: svg.innerHTML && svg.innerHTML + svg.style.cssText,
          size: Math.min(width, height),
        };
      }),
    );
    expect(new Set(drawings.map(({ drawing }) => drawing)).size).toBe(count);
    for (const { drawing, size } of drawings) {
      expect(drawing).toContain("<path");
      expect(size).toBeGreaterThan(90);
    }
  }
  const links = await page.getByRole("link").all();
  expect(links.length).toBeGreaterThan(0);
  for (const link of links) await expect(link).toHaveAccessibleName(/\w/);
});

/** Pieces of these cover the most. */
const LARGE = "salmon chicken pork beef broccoli cauliflower".split(" ");

test("each ingredient can be seen on a crowded dish", async ({ page }) => {
  const small = listed("Ingredient")
    .map((word) => word.replace(/ /g, "_"))
    .filter((word) => !LARGE.includes(word) && word !== "butter");
  const crowded = listed("DishType").flatMap((type, t) =>
    Array.from({ length: 8 }, (_, i) => {
      // Two dishes with syrup, then every other small ingredient in turn.
      const word = i < 2 ? "syrup" : small[(t * 6 + i) % small.length];
      const large = [...LARGE.slice(i % 6), ...LARGE.slice(0, i % 6)];
      const words = [word, ...large.slice(0, i % 2 ? 3 : 5)];
      return [type.replace(/ /g, "_"), "brown", ...words].join("+");
    }),
  );
  const seen: string[] = [];
  while (seen.length < crowded.length) {
    const some = crowded.slice(seen.length, seen.length + 72);
    await open(page, ["named", ...some].join("&dish="));
    seen.push(
      ...(await page.locator(DISHES).evaluateAll((all) =>
        all.map((svg) => {
          svg.scrollIntoView({ block: "center" });
          // What lies on top at 64 points of each piece.
          const words = [...svg.querySelectorAll<SVGElement>("[data-word]")]
            .filter((piece) => {
              const { x, y, width, height } = piece.getBoundingClientRect();
              return Array.from({ length: 64 }, (_, i) =>
                document.elementFromPoint(
                  x + (((i % 8) + 0.5) * width) / 8,
                  y + ((Math.floor(i / 8) + 0.5) * height) / 8,
                ),
              ).some((top) => piece.contains(top));
            })
            .map((piece) => piece.dataset.word);
          return [...new Set(words)].sort().join(" ");
        }),
      )),
    );
  }
  crowded.forEach((dish, i) => {
    const words = dish.split("+").slice(2);
    expect(seen[i], dish).toBe(words.sort().join(" "));
  });
});

test("drawings are hidden from screen readers", async ({ page }) => {
  for (const [name, count] of [
    ["words", 117],
    ["recipes", 8],
    ["recipe", 1],
  ] as const) {
    await open(page, name);
    const drawings = page.locator("svg.aspect-square");
    await expect(drawings).toHaveCount(count);
    const seen = await drawings.evaluateAll(
      (all) => all.filter((svg) => !svg.closest('[aria-hidden="true"]')).length,
    );
    expect(seen).toBe(0);
    await expect(page.getByRole("img")).toHaveCount(0);
  }
});

/** The colors a drawing has on the screen now, and those around it. */
const colors = (page: Page) =>
  page.evaluate((dishes) => {
    const paths = [...document.querySelectorAll("svg.aspect-square path")];
    return {
      page: getComputedStyle(document.body).backgroundColor,
      cards: [...document.querySelectorAll(dishes)].map(
        (svg) => getComputedStyle(svg.closest("li > *") ?? svg).backgroundColor,
      ),
      rims: paths
        .filter((path) => path.outerHTML.includes("pan-rim"))
        .map((path) => getComputedStyle(path))
        .map(({ fill, stroke }) => (fill === "none" ? stroke : fill)),
      rest: paths
        .filter((path) => !path.outerHTML.includes("pan-rim"))
        .map((path) => getComputedStyle(path))
        .map(({ fill, stroke }) => `${fill} ${stroke}`),
    };
  }, DISHES);

test("follows the device, and the dish keeps its colors", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  await open(page, "words");
  const light = await colors(page);
  await page.emulateMedia({ colorScheme: "dark" });
  const dark = await colors(page);
  expect(dark.page).not.toBe(light.page);
  expect(light.cards).toHaveLength(48);
  light.cards.forEach((card, i) => expect(dark.cards[i]).not.toBe(card));
  // Curry, stir fry and eggs lie in a pan.
  expect(light.rims).toHaveLength(6);
  expect(new Set(light.rims)).toEqual(new Set(["rgb(47, 49, 50)"]));
  light.rims.forEach((rim, i) => expect(dark.rims[i]).not.toBe(rim));
  expect(light.rest.length).toBeGreaterThan(600);
  expect(dark.rest).toEqual(light.rest);
  // Every paint is found in the theme. One that is not would be black or nothing.
  expect(light.rest).not.toContain("rgb(0, 0, 0) none");
  expect(light.rest).not.toContain("none none");
});

test("the rim of the pan can be seen in dark", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await open(page, "words");
  const contrasts = await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("i"));
    const light = (name: string) => {
      probe.style.color = `var(--color-${name})`;
      const [r, g, b] = getComputedStyle(probe)
        .color.match(/[\d.]+/g)!
        .map((part) => Number(part) / 255)
        .map((part) =>
          part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4,
        );
      return 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05;
    };
    const tints = "peach yellow rose blue green sand pink amber".split(" ");
    return ["page", "band", ...tints.map((tint) => `tint-${tint}`)].map(
      (behind) => [behind, light("dish-pan-rim") / light(behind)] as const,
    );
  });
  expect(contrasts).toHaveLength(10);
  for (const [behind, contrast] of contrasts)
    expect(contrast, behind).toBeGreaterThanOrEqual(3);
});

test("nothing moves with reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const name of ["words", "recipes", "recipe"]) {
    await open(page, name);
    // On a card, its link lies over the drawing.
    await page.locator("svg.aspect-square").first().hover({ force: true });
    const moving = await page.evaluate(
      () =>
        document.getAnimations().length +
        document.querySelectorAll("animate, animateTransform, animateMotion")
          .length,
    );
    expect(moving, name).toBe(0);
  }
});

test("a reload changes no drawing", async ({ page }) => {
  const drawings = () =>
    page.locator(DISHES).evaluateAll((all) => all.map((svg) => svg.outerHTML));
  await open(page, "recipes");
  const before = await drawings();
  await page.reload();
  await page.getByRole("heading", { level: 1 }).waitFor();
  expect(before).toHaveLength(8);
  expect(await drawings()).toEqual(before);
});

test("the sample pages show the new drawings", async ({ page }) => {
  await open(page, "recipes");
  const words = await page
    .locator(DISHES)
    .evaluateAll((all) =>
      all.map((svg) =>
        [
          ...new Set(
            [...svg.querySelectorAll<SVGElement>("[data-word]")].map(
              (piece) => piece.dataset.word,
            ),
          ),
        ].sort(),
      ),
    );
  expect(words).toEqual([
    ["chicken", "cream", "herbs"],
    ["herbs", "lemon"],
    ["bread", "cream", "herbs"],
    ["blueberry", "butter"],
    ["cheese", "cucumber", "olives", "tomato"],
    ["herbs", "mushroom", "peas"],
    ["raspberry"],
    ["carrot", "egg", "peas"],
  ]);
  await expect(page.locator("main img")).toHaveCount(0);
  await open(page, "recipe");
  await expect(page.locator(DISHES)).toHaveCount(1);
  await expect(page.locator("main img")).toHaveCount(0);
});

test("the page of words can be read and does not scroll sideways", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of [390, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await open(page, "words");
    await expectNoSideways(page);
    await expectReadable(page);
    await expectTouchable(page);
  }
  await page.setViewportSize(SCREENS.phone);
  await page.addStyleTag({ content: "html { font-size: 200%; }" });
  await expectNoSideways(page);
  await expect(page.getByText("sweet potato")).toBeVisible();
});
