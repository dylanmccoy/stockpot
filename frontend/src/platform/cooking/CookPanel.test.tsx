import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Document } from "../api";
import { lost } from "../fakeServer";
import { fakeAudio } from "./audio.fixture";
import { CookPanel } from "./CookPanel";
import {
  curryDocument,
  curryRecipe,
  listedCook,
  partAt,
  readCook,
  timerOf,
} from "./cooking.fixture";
import { partsOf, type StoredCookSession } from "../cookSessionApi";
import type { Cook } from "./cooks";
import { household, NOON, openPage, panel, pass } from "./household.fixture";

beforeEach(() => {
  vi.useFakeTimers({ now: NOON });
  fakeAudio();
});
afterEach(() => vi.useRealTimers());

const plain = (): Document => ({ ...curryDocument(), engineering: null });
const minutes = async (remaining_minutes: number | null) => {
  household({ cooks: [listedCook({ remaining_minutes })] });
  const { unmount } = await openPage();
  const found = panel()!.textContent;
  unmount();
  return found;
};

test("the current step with its words and amounts", async () => {
  household({ cooks: [listedCook()] });
  await openPage();
  expect(panel()).toHaveTextContent(
    "Step 4 of 8Cook the onion until soft, about 8 minutes.",
  );
  expect(panel()).toHaveTextContent(
    "While it cooks: mince the garlic, measure the spices",
  );
  const bars = within(panel()!).getAllByRole("listitem");
  expect(bars.map((bar) => bar.textContent)).toContain("Brown, 5 min, done");
  expect(bars.map((bar) => bar.textContent)).toContain(
    "Cook onion, 8 min, now",
  );
});

test("minutes in words, and null and 0 differ", async () => {
  expect(await minutes(35)).toContain("Dinner in about 35 min");
  expect(await minutes(95)).toContain("Dinner in about 1 h 35 min");
  expect(await minutes(0)).toContain("Dinner is about ready");
  expect(await minutes(null)).not.toContain("Dinner");
});

test("an old read tells no minutes", async () => {
  let offline = false;
  household({
    routes: {
      "GET /cook-sessions": () =>
        offline
          ? lost()
          : {
              cook_sessions: [listedCook()],
              read_at: new Date().toISOString(),
            },
    },
  });
  await openPage();
  offline = true;
  await pass(55);
  expect(panel()).toHaveTextContent("Dinner in about 35 min");
  await pass(10);
  expect(panel()).not.toHaveTextContent("Dinner");
  expect(panel()).toHaveTextContent("Cook the onion");
});

test("after the last step", async () => {
  household({
    cooks: [
      listedCook({ parts: [partAt(curryDocument(), 9)], remaining_minutes: 0 }),
    ],
  });
  await openPage();
  expect(panel()).toHaveTextContent("All steps are done");
  expect(panel()).not.toHaveTextContent("Dinner");
});

test("without a diagram it invents nothing", async () => {
  const cook = listedCook({ remaining_minutes: null });
  household({
    ...{ cooks: [cook], recipe: curryRecipe({ plain: true }) },
    pinned: (each) => readCook(each, { curry: plain() }),
  });
  await openPage(curryRecipe({ plain: true }));
  expect(within(panel()!).queryAllByRole("listitem")).toEqual([]);
  expect(panel()).not.toHaveTextContent(/While it cooks|Dinner|min\b/);
  expect(panel()).toHaveTextContent("Cook the onion");
});

/** The panel by itself, for a cook of several parts. */
const draw = (cook: Cook, documents: Record<string, Document> = {}) =>
  render(
    <MemoryRouter>
      <CookPanel
        cook={cook}
        recipeId="r1"
        pinned={partsOf(
          readCook(cook, documents) as unknown as StoredCookSession,
        )}
        written={null}
        onTimer={vi.fn()}
        onKitchen={null}
      />
    </MemoryRouter>,
  );

test("each part has its step, with its own name", () => {
  const document = curryDocument();
  const pasta = partAt(document, 2, {
    ...{ scope_id: "pasta", dish_id: "pasta", title: "Pasta" },
    recipe_id: "r2",
  });
  const sauce = partAt(document, 1, {
    ...{ scope_id: "sauce", dish_id: "pasta", batch_id: "sauce" },
    ...{ title: "Red sauce", recipe_id: "r3", scale: null },
  });
  const pot = (scope_id: string, step: number) =>
    partAt(document, step, { scope_id, dish_id: scope_id, title: "Soup" });
  draw(listedCook({ parts: [pasta, sauce, pot("a", 3), pot("b", 5)] }));
  const groups = within(panel()!).getAllByRole("group");
  // The recipe on the page comes first.
  expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual([
    ...["Soup, 1 of 2", "Soup, 2 of 2", "Pasta", "Red sauce for Pasta"],
  ]);
  expect(groups[0]).toHaveTextContent("Brown the chicken");
  expect(groups[1]).toHaveTextContent("Stir in 3 cloves garlic");
  expect(groups[3]).toHaveTextContent(
    "This batch could not be scaled, so amounts are as the recipe wrote them",
  );
  expect(groups[2]).not.toHaveTextContent("could not be scaled");
});

test("a dish that is recorded has no step any more", () => {
  const document = curryDocument();
  const left = partAt(document, 2, {
    ...{ scope_id: "pasta", dish_id: "pasta", title: "Pasta" },
    recipe_id: "r2",
  });
  draw(listedCook({ parts: [partAt(document, 9, { recorded: true }), left] }));
  expect(panel()).toHaveTextContent("Pasta");
  expect(panel()).not.toHaveTextContent("All steps are done");
});

test("no times to press", async () => {
  const document = plain();
  document.steps[3].text = "Leave it overnight.";
  const part = partAt(document, 4);
  draw(listedCook({ parts: [part] }), { curry: document });
  expect(screen.queryByRole("button")).toBeNull();
  expect(panel()).toHaveTextContent("Leave it overnight.");
});

test("the screen may sleep, and only a running timer needs to know", async () => {
  const words = "This device makes no sound while it sleeps";
  const { world } = household({ cooks: [listedCook()] });
  await openPage();
  expect(panel()).not.toHaveTextContent(words);
  world.cooks = [listedCook({ timers: [timerOf()] })];
  await pass(3.1);
  expect(panel()).toHaveTextContent(words);
});

test("the ways to the cook's own page", async () => {
  household({ cooks: [listedCook()] });
  await openPage();
  const link = (name: string) => within(panel()!).getByRole("link", { name });
  expect(link("Checks and timers")).toHaveAttribute("href", "/cooking/c1");
  expect(link("Finish together")).toHaveAttribute(
    "href",
    "/cooking/c1#schedule",
  );
});
