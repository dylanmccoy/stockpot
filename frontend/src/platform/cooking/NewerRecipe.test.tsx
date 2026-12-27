import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Recipe } from "../api";
import { held, refuse, serve } from "../fakeServer";
import { useLoad } from "../pages/useLoad";
import { useChoices } from "../recipe/plan/useChoices";
import { recipePage, savedPlan, summaryOf } from "../recipePage.fixture";
import { fakeAudio } from "./audio.fixture";
import {
  curryDocument,
  curryRecipe,
  listedCook,
  partAt,
  readCook,
} from "./cooking.fixture";
import { around, household, NOON, pass } from "./household.fixture";

beforeEach(() => {
  vi.useFakeTimers({ now: NOON });
  fakeAudio();
});
afterEach(() => {
  vi.useRealTimers();
});

/** The page as `Recipe` and `ViewRecipe` have it: a reload really brings the recipe of now. */
function Swapping({ first }: { first: Recipe }) {
  const { data, error, again } = useLoad(
    (read) => read<Recipe>("/recipes/" + first.id),
    { initial: first },
  );
  return (
    <>
      {error && <p role="alert">{error}</p>}
      {recipePage({ recipe: data!, onReload: () => void again() })}
    </>
  );
}
const rev2 = () => {
  const recipe = curryRecipe({ revision_id: "rev2" });
  return { ...recipe, document: { ...recipe.document, title: "Better curry" } };
};
const press = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await pass(0.1);
};
const page = () => screen.getByRole("article");
const EARLIER = "This page still shows the earlier one";

/** A plan for 8 servings here. Then a phone changes the recipe and the plan. */
async function changedElsewhere(routes: Record<string, unknown> = {}) {
  const reload = held();
  const made: ReturnType<typeof household> = household({
    plan: { version: 1, revision_id: "rev1", scale: "2" },
    routes: {
      "GET /recipes/r1": reload.route,
      "POST /cook-sessions": (body: {
        scale: string;
        plan: { version: number; base_revision: string };
      }) => {
        if (body.plan.version !== 2)
          return refuse(409, { code: "cooking_plan_changed" });
        if (body.plan.base_revision !== "rev2")
          return refuse(409, { code: "recipe_changed" });
        const cook = listedCook({
          parts: [
            partAt(curryDocument(), 1, {
              scale: body.scale,
              revision_id: "rev2",
            }),
          ],
        });
        made.world.cooks = [cook];
        return { ...readCook(cook), reused: false, timer_id: null };
      },
      ...routes,
    },
  });
  render(around(<Swapping first={curryRecipe()} />));
  await pass(0.1);
  await pass(0.1);
  expect(page()).toHaveTextContent("8 servings");
  made.world.recipe = rev2();
  made.world.plan = {
    version: 2,
    revision_id: "rev2",
    current_revision: "rev2",
    scale: "2",
  };
  const arrive = async (reply: unknown = rev2()) => {
    await reload.answer(reply);
    await pass(0.1);
    await pass(0.1);
  };
  return { ...made, arrive };
}
const last = (sent: Array<{ body: Record<string, unknown> }>) =>
  sent[sent.length - 1].body;

test("the recipe comes after the amounts", async () => {
  const { sent, arrive } = await changedElsewhere();
  await press("Cook");
  await pass(0.5);
  expect(page()).toHaveTextContent(EARLIER);
  await arrive();
  expect(page()).toHaveTextContent("Better curry");
  expect(page()).not.toHaveTextContent(EARLIER);
  await pass(1);
  await press("Cook");
  expect(last(sent())).toMatchObject({
    scale: "2",
    plan: { version: 2, base_revision: "rev2" },
  });
});

test("the recipe comes before the amounts, and the servings stay", async () => {
  const slow = held();
  const { sent, arrive } = await changedElsewhere({
    "GET /recipe-summaries/r1?scale=2": slow.route,
    "GET /recipe-summaries/r1?scale=1": slow.route,
  });
  await press("Cook");
  await pass(0.5);
  await arrive();
  await slow.answer(summaryOf({ scale: "2", revision_id: "rev1" }));
  await pass(1);
  expect(page()).toHaveTextContent("Better curry");
  expect(page()).toHaveTextContent("8 servings");
  expect(page()).not.toHaveTextContent(EARLIER);
  await press("Cook");
  expect(last(sent())).toMatchObject({
    scale: "2",
    plan: { version: 2, base_revision: "rev2" },
  });
});

test("the recipe cannot be loaded at first", async () => {
  const { arrive } = await changedElsewhere();
  await press("Cook");
  await pass(0.5);
  await arrive(refuse(503, "Too busy."));
  expect(page()).toHaveTextContent(EARLIER);
  await press("Load the latest recipe");
  await pass(0.1);
  expect(page()).toHaveTextContent(EARLIER);
  await arrive();
  expect(page()).toHaveTextContent("Better curry");
  expect(page()).not.toHaveTextContent(EARLIER);
});

test("Cook is refused after the recipe came", async () => {
  const start = held();
  const { sent, arrive, calls } = await changedElsewhere({
    "POST /cook-sessions": start.route,
    "GET /recipe-summaries/r1?scale=9%2F4&plan=true": () =>
      summaryOf({
        scale: "9/4",
        revision_id: "rev2",
        plan_version: 2,
      } as never),
  });
  await press("Cook");
  // Before the answer, a summary finds out that both changed.
  await press("More servings");
  await pass(0.1);
  await arrive();
  await start.answer(refuse(409, { code: "cooking_plan_changed" }));
  await pass(0.1);
  const reloads = calls.filter(({ path }) => path === "/recipes/r1").length;
  expect(reloads).toBe(1);
  await pass(1);
  await press("Cook");
  expect(last(sent())).toMatchObject({
    plan: { version: 2, base_revision: "rev2" },
  });
});

test("a save that is answered after the recipe changed", async () => {
  const put = held();
  let reading: ReturnType<typeof held> | null = null;
  let now: object = savedPlan({
    version: 1,
    revision_id: "rev1",
    current_revision: "rev1",
  });
  serve({
    "GET /recipes/r1/cooking-plan": () => (reading ? reading.route({}) : now),
    "PUT /recipes/r1/cooking-plan": put.route,
  });
  const { result, rerender } = renderHook(
    ({ recipe }) => useChoices(recipe, () => undefined),
    { initialProps: { recipe: curryRecipe() } },
  );
  await pass(0.1);
  expect(result.current.loading).toBe(false);
  let saving: Promise<unknown>;
  act(() => {
    saving = result.current.save("2");
  });
  await pass(0.1);
  now = savedPlan({
    version: 2,
    revision_id: "rev1",
    current_revision: "rev2",
    scale: "2",
  });
  reading = held();
  rerender({ recipe: rev2() });
  await pass(0.1);
  // Every read from here on is answered at once.
  const first = reading;
  reading = null;
  await put.answer(
    savedPlan({
      version: 2,
      revision_id: "rev1",
      current_revision: "rev1",
      scale: "2",
    }),
  );
  await act(async () => void (await saving));
  await first.answer(now);
  await pass(0.1);
  expect(result.current.loading).toBe(false);
  expect(result.current.old).toBe(true);
});
