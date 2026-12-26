import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { clearPrivateDrafts } from "../../draftStorage";
import { held, lost, refuse, sent } from "../../fakeServer";
import {
  answer,
  openSection,
  pasta,
  picked,
  PLAN,
  planOfWork,
  planServer,
  row,
  save,
} from "./plan.fixture";

const radio = (name: string | RegExp) => screen.getByRole("radio", { name });
const SAVED = "Saved as your cooking plan for this recipe";
const oil = { ...picked("oil"), explicit: true };
const chose = (fat: object, over = {}) =>
  planOfWork(
    {
      selections: {
        fat: { ...picked("butter"), ...fat },
        parsley: picked("parsley"),
      },
    },
    { version: 1, ...over },
  );
const saves = (calls: Parameters<typeof sent>[0]) =>
  sent(calls, "PUT " + PLAN).map(({ body }) => body);

afterEach(() => {
  vi.restoreAllMocks();
});

test("the answer comes first, and a row shows its settings after a press", async () => {
  planServer();
  const { user } = await openSection();
  expect(answer().getByText("You have everything")).toBeVisible();
  // Stock takes the oil by itself, because there is no butter.
  expect(row(/^olive oil 100 g/)).toHaveTextContent("On hand");
  expect(screen.queryByRole("radio")).toBeNull();
  await user.click(row(/^olive oil/));
  expect(row(/^olive oil/)).toHaveAttribute("aria-expanded", "true");
  expect(radio(/^Pick for me/)).toBeChecked();
  expect(radio(/^Pick for me/)).toHaveAccessibleName(
    "Pick for me · takes olive oil now",
  );
  expect(radio(/^butter/)).toHaveAccessibleName("butter · Missing");
  // Oil is named by the recipe, so stock adds only what the recipe does not name.
  expect(
    screen.getAllByRole("radio").map((r) => r.closest("label")!.textContent),
  ).toEqual([
    "Pick for me · takes olive oil now",
    "butter · Missing",
    "olive oil · On hand",
    "margarine · On hand, from your stock",
    "Something else",
  ]);
});

test("a choice changes the row and the answer at once, and only Save keeps it", async () => {
  const { calls } = planServer();
  const { user } = await openSection();
  await user.click(row(/^olive oil/));
  await user.click(radio(/^butter/));
  await waitFor(() =>
    expect(answer().getByText("Missing butter")).toBeVisible(),
  );
  expect(row(/^butter 100 g/)).toHaveTextContent("Missing");
  // The food that stock would take is still named.
  expect(await screen.findByText("· takes olive oil now")).toBeVisible();
  expect(
    screen.getByText("Not saved yet, so Cook does not use your changes."),
  ).toBeVisible();
  expect(saves(calls)).toEqual([]);
  await user.click(save());
  expect(await screen.findByText(SAVED)).toBeVisible();
  expect(saves(calls)).toMatchObject([
    {
      ...{ version: 0, base_revision: "rev1", scale: "1" },
      selections: { fat: { explicit: true, choice_id: "butter" } },
    },
  ]);
  await user.click(radio(/^Pick for me/));
  await waitFor(() => expect(row(/^olive oil 100 g/)).toBeVisible());
  await user.click(save());
  await waitFor(() => expect(saves(calls)).toHaveLength(2));
  expect(saves(calls)[1]).toMatchObject({
    selections: { fat: { explicit: false, choice_id: "butter" } },
  });
});

test("a food in stock that the recipe does not name can be used", async () => {
  const { calls } = planServer();
  const { user } = await openSection();
  await user.click(row(/^olive oil/));
  await user.click(radio(/^margarine/));
  await waitFor(() => expect(row(/^margarine 100 g/)).toBeVisible());
  expect(radio(/^margarine/)).toBeChecked();
  await user.click(save());
  await screen.findByText(SAVED);
  expect(saves(calls)[0]).toMatchObject({
    selections: {
      fat: {
        ...{ explicit: true, choice_id: "butter" },
        stock_food_id: "food:margarine",
      },
    },
  });
});

test("something else needs a name, a share that is a number, and says it takes nothing from stock", async () => {
  const { calls } = planServer();
  const { user } = await openSection();
  await user.click(row(/^olive oil/));
  await user.click(radio("Something else"));
  // Without a name nothing has changed.
  expect(row(/^olive oil/)).toHaveTextContent("On hand");
  await user.type(
    screen.getByLabelText("What you use instead of butter"),
    "ghee",
  );
  expect(
    screen.getByText("Nothing is taken from stock for ghee."),
  ).toBeVisible();
  const share = screen.getByLabelText("How much ghee, as a share");
  await user.clear(share);
  await user.type(share, "0");
  expect(save()).toBeDisabled();
  expect(save()).toHaveAccessibleDescription("A number is not complete yet.");
  expect(share).toHaveAccessibleDescription(/Type a number above 0\./);
  await user.clear(share);
  await user.type(share, "3/4");
  await waitFor(() => expect(row(/^ghee/)).toHaveTextContent("Not sure"));
  await user.click(save());
  await screen.findByText(SAVED);
  expect(saves(calls)[0]).toMatchObject({
    selections: {
      fat: { substitute: "ghee", substitution_factor: "3/4", explicit: true },
    },
  });
  // Another choice drops it.
  await user.click(radio(/^olive oil/));
  await user.click(save());
  await waitFor(() => expect(saves(calls)).toHaveLength(2));
  expect(saves(calls)[1]).toMatchObject({
    selections: {
      fat: { substitute: null, substitution_factor: "1", choice_id: "oil" },
    },
  });
});

test("an optional ingredient can be left out, and an amount kept or multiplied", async () => {
  const { calls } = planServer();
  const { user } = await openSection({ at: "2" });
  await waitFor(() => expect(row(/^olive oil 200 g/)).toBeVisible());
  await user.click(row(/^parsley/));
  await user.click(screen.getByRole("checkbox", { name: "Leave out parsley" }));
  await waitFor(() => expect(row(/^parsley/)).toHaveTextContent("Left out"));
  await user.click(row(/^olive oil/));
  await user.selectOptions(
    screen.getByLabelText("Amount of butter"),
    "Keep the original amount",
  );
  await waitFor(() => expect(row(/^olive oil 100 g/)).toBeVisible());
  await user.click(save());
  await screen.findByText(SAVED);
  // The save keeps the servings of the page.
  expect(saves(calls)[0]).toMatchObject({
    scale: "2",
    selections: {
      fat: { scale_mode: "fixed" },
      parsley: { included: false, inclusion_explicit: true },
    },
  });
  await user.selectOptions(
    screen.getByLabelText("Amount of butter"),
    "Multiply the original amount",
  );
  const by = screen.getByLabelText("Multiply butter by");
  await user.clear(by);
  await user.type(by, "1001");
  expect(by).toHaveAccessibleDescription("Type a number up to 1000.");
  expect(save()).toBeDisabled();
});

test("an exact multiplier is refused in words, or changes the page", async () => {
  planServer();
  const { user } = await openSection();
  await user.click(screen.getByText("More"));
  const box = screen.getByLabelText("Exact multiplier");
  const use = screen.getByRole("button", { name: "Use this multiplier" });
  for (const [typed, why] of [
    ["0", "Type a number above 0."],
    ["1001", "Type a number up to 1000."],
    ["abc", "Type a number, such as 1.1 or 3/4."],
  ]) {
    await user.clear(box);
    await user.type(box, typed);
    await user.click(use);
    expect(box).toHaveAccessibleDescription(new RegExp(why));
    expect(screen.getByLabelText("Servings on the page")).toHaveTextContent(
      /^1$/,
    );
  }
  await user.clear(box);
  await user.type(box, "1.1{Enter}");
  expect(screen.getByLabelText("Servings on the page")).toHaveTextContent(
    "1.1",
  );
});

test.each([true, false])(
  "a save that cannot say what is missing is still a save (read again: %s)",
  async (readable) => {
    let unknown = true;
    const saying = (plan: object) => plan as never;
    const server = planServer({
      routes: {
        ["PUT " + PLAN]: (body) => {
          server.now = saying(planOfWork(body as never, { version: 1 }));
          const { summary: _, ...plan } = server.now;
          return plan;
        },
        ["GET " + PLAN]: () =>
          server.now.version && unknown && !readable
            ? refuse(503, { code: "busy", message: "Too busy." })
            : server.now,
      },
    });
    const { user } = await openSection();
    await user.click(row(/^olive oil/));
    await user.click(radio(/^butter/));
    await user.click(save());
    expect(await screen.findByText(SAVED)).toBeVisible();
    expect(screen.queryByText(/may not be saved/)).toBeNull();
    if (!readable) {
      expect(
        screen.getByText(
          "Your choices are saved. What you have for them could not be checked.",
        ),
      ).toBeVisible();
      unknown = false;
      await user.click(screen.getByRole("button", { name: "Try again" }));
    }
    await waitFor(() => expect(row(/^butter/)).toHaveTextContent("Missing"));
    expect(screen.queryByText(/could not be checked/)).toBeNull();
    expect(saves(server.calls)).toHaveLength(1);
  },
);

test("a save without an answer is sent again as it was, also after a reload", async () => {
  let lose = true;
  const server = planServer({
    routes: {
      ["PUT " + PLAN]: (body) => {
        server.now = planOfWork(body as never, { version: 1 }) as never;
        return lose ? lost() : server.now;
      },
    },
  });
  const { user, unmount } = await openSection();
  await user.click(row(/^olive oil/));
  await user.click(radio(/^butter/));
  await user.click(save());
  expect(await screen.findByText(/may not be saved/)).toBeVisible();
  unmount();
  lose = false;
  const again = await openSection();
  await waitFor(() => expect(saves(server.calls)).toHaveLength(2));
  expect(saves(server.calls)[1]).toEqual(saves(server.calls)[0]);
  await waitFor(() =>
    expect(screen.queryByText(/may not be saved/)).toBeNull(),
  );
  expect(row(/^butter/)).toHaveTextContent("Missing");
  again.unmount();
});

test.each([
  ["says that it is saved", false],
  ["can be removed, and is no choice of another device", true],
])("a repeated save that a preview finds first %s", async (_, removes) => {
  let arrives = false;
  let refusePreview = () => {};
  const readAgain = new Promise<void>((resolve) => (refusePreview = resolve));
  const server = planServer({
    routes: {
      ["PUT " + PLAN]: (body) => {
        if (!arrives) return lost();
        server.now = planOfWork(body as never, { version: 1 }) as never;
        return server.now;
      },
      // The read after the repeated save is on its way when the preview is refused.
      ["GET " + PLAN]: async () => {
        if (!server.now.version) return server.now;
        refusePreview();
        await new Promise((resolve) => setTimeout(resolve, 50));
        return server.now;
      },
      ["POST " + PLAN + "/preview"]: async (body) => {
        if (!arrives) return planOfWork(body as never);
        await readAgain;
        return refuse(409, { code: "cooking_plan_changed", version: 1 });
      },
    },
  });
  const first = await openSection();
  await first.user.click(row(/^olive oil/));
  await first.user.click(radio(/^butter/));
  await first.user.click(save());
  expect(await screen.findByText(/may not be saved/)).toBeVisible();
  first.unmount();
  arrives = true;
  const page = await openSection();
  await waitFor(() =>
    expect(
      server.calls.filter(({ path }) => path.endsWith("/preview")).length,
    ).toBeGreaterThan(1),
  );
  if (removes) {
    await goBack(page);
    await screen.findByText("Cook follows the recipe as it is written.");
    return expect(sent(server.calls, "DELETE " + PLAN)).toHaveLength(1);
  }
  await page.user.click(save());
  expect(await screen.findByText(SAVED)).toBeVisible();
  expect(saves(server.calls)).toHaveLength(2);
});

test("a repeated save shows what is there now, and not when it was first sent", async () => {
  let first: unknown = null;
  const server = planServer({
    routes: {
      ["PUT " + PLAN]: (body) => {
        if (first) return first;
        first = planOfWork(body as never, { version: 1 });
        // Butter is bought before Save is pressed again.
        const { summary } = planOfWork(
          { selections: { ...body.selections!, fat: picked("oil") } } as never,
          {},
        );
        server.now = { ...(first as typeof server.now), summary };
        return lost();
      },
      ["POST " + PLAN + "/preview"]: (body) => planOfWork(body as never),
    },
  });
  const { user } = await openSection();
  await user.click(row(/^olive oil/));
  await user.click(radio(/^butter/));
  await user.click(save());
  expect(await screen.findByText(/may not be saved/)).toBeVisible();
  expect(await answer().findByText("Missing butter")).toBeVisible();
  await user.click(save());
  expect(await screen.findByText(SAVED)).toBeVisible();
  expect(answer().getByText("You have everything")).toBeVisible();
});

test.each(["Save", "Remove my choices"])(
  "a save that arrived, and that a read finds while “%s” sends it again",
  async (name) => {
    let arrived: unknown = null;
    let reading = false;
    let answerRead = () => {};
    const sentAgain = new Promise<void>((resolve) => (answerRead = resolve));
    const server = planServer({
      routes: {
        ["PUT " + PLAN]: async (body) => {
          const before = arrived;
          if (body.operation_id !== before) {
            const version = server.now.version + 1;
            server.now = planOfWork(body as never, { version }) as never;
          }
          if (!before) {
            arrived = body.operation_id;
            return lost();
          }
          // The read that the preview began is answered before this is.
          const reply = server.now;
          answerRead();
          await new Promise((resolve) => setTimeout(resolve, 50));
          return reply;
        },
        ["GET " + PLAN]: async () => {
          const found = server.now;
          if (arrived && !reading) {
            reading = true;
            await sentAgain;
          }
          return found;
        },
      },
    });
    const { user } = await openSection();
    await user.click(row(/^olive oil/));
    await user.click(radio(/^butter/));
    await user.click(save());
    expect(await screen.findByText(/may not be saved/)).toBeVisible();
    if (name === "Save") await user.click(radio(/^margarine/));
    else {
      await user.click(screen.getByText("More"));
      await user.click(
        screen.getByRole("button", { name: "Go back to the recipe" }),
      );
    }
    await waitFor(() => expect(reading).toBe(true));
    await user.click(screen.getByRole("button", { name }));
    expect(
      await screen.findByText(
        name === "Save" ? SAVED : "Cook follows the recipe as it is written.",
      ),
    ).toBeVisible();
    expect(server.now.version).toBe(name === "Save" ? 2 : 0);
  },
);

test.each([
  ["only that save", ""],
  ["a change since that save", "margarine"],
  ["what another device saved after it", "others"],
])(
  "a tab that keeps nothing reads the plan after a lost answer: %s",
  async (_, then) => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    let first: { id: unknown; reply: unknown } | null = null;
    const server = planServer({
      routes: {
        ["PUT " + PLAN]: (body) => {
          if (first?.id === body.operation_id) return first?.reply;
          if (body.version !== server.now.version)
            return refuse(409, { code: "cooking_plan_changed" });
          const version = server.now.version + 1;
          server.now = planOfWork(body as never, { version }) as never;
          if (first) return server.now;
          first = { id: body.operation_id, reply: server.now };
          if (then === "others")
            server.now = chose(oil, { version: 2 }) as never;
          return lost();
        },
      },
    });
    const { user } = await openSection();
    await user.click(row(/^olive oil/));
    await user.click(radio(/^butter/));
    await user.click(save());
    expect(await screen.findByText(/may not be saved/)).toBeVisible();
    const reads = () => sent(server.calls, "GET " + PLAN).length;
    const before = reads();
    // Working out this change is refused, because the save had arrived. So the page reads the plan.
    await user.click(radio(/^margarine/));
    await waitFor(() => expect(reads()).toBe(before + 1));
    if (then !== "margarine") await user.click(radio(/^butter/));
    expect(await screen.findByText(/may not be saved/)).toBeVisible();
    expect(screen.queryByText(/another device/)).toBeNull();
    await user.click(save());
    if (then === "others")
      return expect(await screen.findByRole("alert")).toHaveTextContent(
        "butter: olive oil there, butter here",
      );
    expect(await screen.findByText(SAVED)).toBeVisible();
    expect(server.now.version).toBe(then ? 2 : 1);
    expect(row(then ? /^margarine/ : /^butter/)).toBeVisible();
  },
);

test("the same goes for what was changed before the second press", async () => {
  let arrives = false;
  let version = 0;
  let refusePreview = () => {};
  const savedAgain = new Promise<void>((resolve) => (refusePreview = resolve));
  let wasRefused = () => {};
  const refused = new Promise<void>((resolve) => (wasRefused = resolve));
  const server = planServer({
    routes: {
      ["PUT " + PLAN]: async (body) => {
        if (!arrives) return lost();
        server.now = planOfWork(body as never, { version: ++version }) as never;
        if (version === 1) return server.now;
        // The save that follows is made, and its answer is on its way when the preview is refused.
        refusePreview();
        await refused;
        await new Promise((resolve) => setTimeout(resolve, 50));
        return server.now;
      },
      ["POST " + PLAN + "/preview"]: async (body) => {
        if (!arrives) return planOfWork(body as never);
        await savedAgain;
        // The page dropped the one from before the first save was made.
        if ((body as { version: number }).version === 1) wasRefused();
        return refuse(409, { code: "cooking_plan_changed", version: 2 });
      },
    },
  });
  const { user } = await openSection();
  await user.click(row(/^olive oil/));
  await user.click(radio(/^butter/));
  await user.click(save());
  expect(await screen.findByText(/may not be saved/)).toBeVisible();
  arrives = true;
  await user.click(radio(/^margarine/));
  // An open row asks for a preview of its own.
  await user.click(row(/ 100 g/));
  await user.click(save());
  expect(await screen.findByText(SAVED)).toBeVisible();
  expect(saves(server.calls)).toHaveLength(3);
});

test("a save whose second answer is lost too is known by what is saved", async () => {
  const server = planServer({
    routes: {
      ["PUT " + PLAN]: (body) => {
        server.now = planOfWork(body as never, { version: 1 }) as never;
        return lost();
      },
    },
  });
  const { user, unmount } = await openSection();
  await user.click(row(/^olive oil/));
  await user.click(radio(/^butter/));
  await user.click(save());
  expect(await screen.findByText(/may not be saved/)).toBeVisible();
  unmount();
  await openSection();
  await waitFor(() => expect(saves(server.calls)).toHaveLength(2));
  expect(saves(server.calls)[1]).toEqual(saves(server.calls)[0]);
  expect(await screen.findByRole("button", { name: "Save" })).toBeVisible();
  expect(row(/^butter/)).toHaveTextContent("Missing");
  expect(screen.queryByText(/changed on another device/)).toBeNull();
  expect(screen.queryByText(/may not be saved/)).toBeNull();
});

test("offline, Save says so and sends nothing", async () => {
  const { calls } = planServer();
  const { user } = await openSection();
  await user.click(row(/^olive oil/));
  await user.click(radio(/^butter/));
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await user.click(save());
  expect(await screen.findByText(/There is no connection/)).toBeVisible();
  expect(saves(calls)).toEqual([]);
  expect(radio(/^butter/)).toBeChecked();
  vi.restoreAllMocks();
});

test.each(["Keep mine and save", "Take the others"])(
  "choices that another device saved first are named by food: %s",
  async (press) => {
    const server = planServer();
    const { user } = await openSection();
    await user.click(row(/^olive oil/));
    await user.click(radio("Something else"));
    await user.type(
      screen.getByLabelText("What you use instead of butter"),
      "ghee",
    );
    // They also left the parsley out, which does not clash with the ghee here.
    server.now = planOfWork(
      {
        selections: {
          fat: oil,
          parsley: { ...picked("parsley"), included: false },
        },
      },
      { version: 1 },
    ) as never;
    await user.click(save());
    const both = await screen.findByRole("alert");
    expect(both).toHaveTextContent(
      "Your choices were changed on another device",
    );
    expect(within(both).getByRole("listitem")).toHaveTextContent(
      "butter: olive oil there, ghee here",
    );
    expect(save()).toBeDisabled();
    expect(save()).toHaveAccessibleDescription(
      "First choose which of the two to keep, above.",
    );
    await user.click(within(both).getByRole("button", { name: press }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    if (press.startsWith("Keep")) {
      expect(await screen.findByText(SAVED)).toBeVisible();
      expect(saves(server.calls)[1]).toMatchObject({
        version: 1,
        selections: {
          fat: { substitute: "ghee" },
          parsley: { included: false },
        },
      });
    } else {
      expect(saves(server.calls)).toHaveLength(1);
      expect(row(/^olive oil/)).toHaveTextContent("On hand");
    }
  },
);

test("a conflict and its choices are there after a reload", async () => {
  const server = planServer();
  const { user, unmount } = await openSection();
  await user.click(row(/^olive oil/));
  await user.click(radio(/^butter/));
  unmount();
  server.now = chose(oil) as never;
  await openSection();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "butter: olive oil there, butter here",
  );
});

test("only a tick here, before anything was saved, and choices on the phone", async () => {
  const server = planServer();
  const { user, unmount } = await openSection();
  await user.click(screen.getByText("More"));
  await user.click(screen.getByText("Checklist"));
  await user.click(screen.getByRole("checkbox", { name: "Fry it" }));
  unmount();
  server.now = chose(oil);
  await openSection();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "No food that you changed is different there. Every other food is as it is there.",
  );
});

test("going back to the recipe asks once more", async () => {
  const server = planServer({ now: chose(oil) as never });
  const { user } = await openSection();
  await user.click(screen.getByText("More"));
  const back = () =>
    screen.getByRole("button", { name: "Go back to the recipe" });
  await user.click(back());
  await user.click(screen.getByRole("button", { name: "Keep my choices" }));
  expect(sent(server.calls, "DELETE " + PLAN)).toEqual([]);
  await user.click(back());
  await user.click(screen.getByRole("button", { name: "Remove my choices" }));
  expect(
    await screen.findByText("Cook follows the recipe as it is written."),
  ).toBeVisible();
  expect(sent(server.calls, "DELETE " + PLAN)).toHaveLength(1);
});

const newer = {
  ...{ version: 0, revision_id: "rev2", current_revision: "rev2" },
};
test.each([
  {
    now: chose(oil, newer),
    title: "The recipe changed since you chose these",
    says: "butter: olive oil in the recipe now, butter here",
    other: "Start from the recipe",
  },
  {
    now: chose(oil, { ...newer, version: 5 }),
    title:
      "The recipe changed, and choices for it were saved on another device",
    says: "butter: olive oil there, butter here",
    other: "Take the others",
  },
])("unsaved choices, then: $title", async ({ now, title, says, other }) => {
  const server = planServer();
  const { user, unmount } = await openSection();
  await user.click(row(/^olive oil/));
  await user.click(radio(/^butter/));
  unmount();
  server.now = now;
  await openSection({ recipe: { ...pasta, revision_id: "rev2" } });
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(title);
  expect(alert).toHaveTextContent(says);
  expect(
    within(alert)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Keep what still fits", other]);
});

test("choices for an earlier recipe move to the one of now, without those that no longer fit", async () => {
  const now = pasta.document;
  const server = planServer({
    now: planOfWork(
      {
        selections: {
          fat: { ...picked("butter"), scale_mode: "fixed" },
          parsley: { ...picked("chives"), explicit: true },
        },
      },
      { version: 3, current_revision: "rev2" },
    ) as never,
    routes: {
      ["DELETE " + PLAN]: () => {
        server.now = planOfWork({}, newer) as never;
        return {};
      },
      ["POST " + PLAN + "/preview"]: (body) => planOfWork(body as never, newer),
    },
  });
  const { user } = await openSection({
    recipe: { ...pasta, revision_id: "rev2", document: now },
  });
  expect(
    screen.getByText(/The recipe changed after you saved your cooking plan/),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  await user.click(
    screen.getByRole("button", {
      name: "Use them with the recipe as it is now",
    }),
  );
  expect(
    await screen.findByText(/Your choice for parsley does not fit/),
  ).toBeVisible();
  await user.click(row(/^olive oil/));
  expect(screen.getByLabelText("Amount of butter")).toHaveValue("fixed");
  expect(save()).toBeEnabled();
  expect(
    screen.getByText("Not saved yet, so Cook does not use your changes."),
  ).toBeVisible();
});

/** The choices that a server saved, without telling this page. */
const savedElsewhere = (server: ReturnType<typeof planServer>, fat: object) => {
  server.now = chose(fat, { version: server.now.version + 1 });
};
async function goBack({ user }: Awaited<ReturnType<typeof openSection>>) {
  await user.click(screen.getByText("More"));
  await user.click(
    screen.getByRole("button", { name: "Go back to the recipe" }),
  );
  await user.click(screen.getByRole("button", { name: "Remove my choices" }));
}

test("going back also removes a save whose answer was lost", async () => {
  let answers = false;
  const server = planServer({
    routes: {
      ["PUT " + PLAN]: () => {
        if (!answers) savedElsewhere(server, oil);
        return answers ? server.now : lost();
      },
    },
  });
  const page = await openSection();
  await page.user.click(row(/^olive oil/));
  await page.user.click(radio(/^olive oil/));
  await page.user.click(save());
  await screen.findByText(/may not be saved/);
  answers = true;
  await goBack(page);
  await screen.findByText("Cook follows the recipe as it is written.");
  expect(sent(server.calls, "DELETE " + PLAN)).toHaveLength(1);
  expect(server.now.version).toBe(0);
});

test("going back leaves choices of another device that were never shown", async () => {
  const server = planServer();
  const page = await openSection();
  await page.user.click(row(/^olive oil/));
  await page.user.click(radio(/^butter/));
  savedElsewhere(server, oil);
  await goBack(page);
  expect(
    await screen.findByText(/^Your choices were changed on another device$/),
  ).toBeVisible();
  expect(screen.queryByText(/^Cook follows the recipe as/)).toBeNull();
  expect(sent(server.calls, "DELETE " + PLAN)).toHaveLength(0);
});

test("a change made while a save is on its way is not saved with it", async () => {
  const slow = held();
  const { calls } = planServer({ routes: { ["PUT " + PLAN]: slow.route } });
  const { user } = await openSection();
  await user.click(row(/^olive oil/));
  await user.click(radio(/^butter/));
  await user.click(save());
  await user.click(radio("Something else"));
  await user.type(
    screen.getByLabelText("What you use instead of butter"),
    "gh",
  );
  await act(async () =>
    slow.answer(chose({ choice_id: "butter", explicit: true })),
  );
  expect(await screen.findByText(/^Not saved yet/)).toBeVisible();
  expect(saves(calls)).toHaveLength(1);
  expect(screen.getByLabelText("What you use instead of butter")).toHaveValue(
    "gh",
  );
  expect(screen.queryByText(SAVED)).toBeNull();
});

test("something else takes its share of what the recipe asks for first", async () => {
  const { calls } = planServer({ now: chose(oil) });
  const { user } = await openSection();
  await user.click(row(/^olive oil/));
  await user.click(radio("Something else"));
  await user.type(
    screen.getByLabelText("What you use instead of butter"),
    "ghee",
  );
  await user.click(save());
  await screen.findByText(SAVED);
  expect(saves(calls)[0].selections).toMatchObject({
    fat: { choice_id: "butter", substitute: "ghee", explicit: true },
  });
});

test("a choice whose food left the recipe is named", async () => {
  const server = planServer();
  const first = await openSection();
  await first.user.click(row(/^olive oil/));
  await first.user.click(radio(/^butter/));
  first.unmount();
  const next = planOfWork(
    { selections: { fat: picked("oil"), parsley: picked("parsley") } },
    { revision_id: "rev2", current_revision: "rev2" },
  );
  next.requirements[0].choices = [next.requirements[0].choices[1]];
  server.now = next;
  await openSection({ recipe: { ...pasta, revision_id: "rev2" } });
  const card = await screen.findByRole("alert");
  expect(card).toHaveTextContent(
    "Your choice for “100 g fat” does not fit the recipe any more",
  );
  expect(card).not.toHaveTextContent("Nothing that you chose");
});

test("moving old choices meets what another device saved since", async () => {
  const server = planServer({
    now: chose(
      { choice_id: "butter", explicit: true },
      { version: 3, current_revision: "rev2" },
    ),
    routes: { ["DELETE " + PLAN]: () => lost() },
  });
  const recipe = { ...pasta, revision_id: "rev2" };
  const first = await openSection({ recipe });
  await first.user.click(
    screen.getByRole("button", {
      name: "Use them with the recipe as it is now",
    }),
  );
  await waitFor(() =>
    expect(sent(server.calls, "DELETE " + PLAN)).toHaveLength(1),
  );
  first.unmount();
  server.now = chose(oil, { ...newer, version: 9 });
  const again = await openSection({ recipe });
  const card = await screen.findByRole("alert");
  expect(card).toHaveTextContent("Your choices were changed on another device");
  expect(card).toHaveTextContent("butter: olive oil there, butter here");
  expect(save()).toBeDisabled();
  await again.user.click(
    screen.getByRole("button", { name: "Take the others" }),
  );
  expect(row(/^olive oil 100 g/)).toBeVisible();
  expect(saves(server.calls)).toEqual([]);
});

test("what could not be worked out goes on no list", async () => {
  planServer({
    routes: { ["POST " + PLAN + "/preview"]: () => refuse(500, "Broke") },
  });
  const { user } = await openSection();
  await user.click(row(/^olive oil/));
  await user.click(radio(/^butter/));
  await screen.findByText(/This could not be worked out/);
  await user.click(screen.getByText("More"));
  expect(
    screen.getByRole("button", { name: "Add to shopping list" }),
  ).toBeDisabled();
  expect(
    screen.getByText(
      "Your last change is not worked out yet. Press Try again above.",
    ),
  ).toBeVisible();
});

test("while it cooks, the section says what a change is for", async () => {
  planServer();
  await openSection({ cooking: true });
  expect(
    screen.getByText(
      /This cook keeps its choices\. Amounts can be changed at Finish/,
    ),
  ).toHaveTextContent("What you change here is for the next cook.");
  expect(save()).toBeEnabled();
});

test("an archived recipe shows the choices, and none can be changed", async () => {
  planServer({ now: chose(oil) as never });
  await openSection({ recipe: { ...pasta, archived: true } as never });
  expect(screen.getByText(/Unarchive the recipe first/)).toBeVisible();
  expect(screen.getByText("olive oil")).toBeVisible();
  expect(screen.queryByRole("button", { name: /olive oil/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
});

test("ticks of the checklist are saved with the choices, and undoing one leaves nothing to save", async () => {
  const { calls } = planServer();
  const { user } = await openSection();
  await user.click(screen.getByText("More"));
  await user.click(screen.getByText("Checklist"));
  const fry = screen.getByRole("checkbox", { name: "Fry it" });
  await user.click(fry);
  expect(screen.getByText(/^Not saved yet/)).toBeVisible();
  await user.click(fry);
  expect(screen.queryByText(/^Not saved yet/)).toBeNull();
  await user.click(fry);
  await user.click(save());
  await screen.findByText(SAVED);
  expect(saves(calls)[0]).toMatchObject({ checked: ["step:fry"] });
});

test("the shown choices go on the shopping list without a save", async () => {
  planServer();
  const { user, shopping } = await openSection({ at: "3/2" });
  await user.click(row(/^olive oil/));
  await user.click(radio(/^butter/));
  await waitFor(() => expect(row(/^butter 150 g/)).toBeVisible());
  await user.click(screen.getByText("More"));
  await user.click(
    screen.getByRole("button", { name: "Add to shopping list" }),
  );
  expect(shopping.addRecipes).toHaveBeenCalledWith(
    "plan:pasta",
    [
      {
        ...{ title: "Pasta", left: [] },
        sent: expect.objectContaining({
          ...{ recipe_id: "pasta", scale: "3/2" },
          selections: expect.objectContaining({
            fat: expect.objectContaining({
              explicit: true,
              choice_id: "butter",
            }),
          }),
        }),
      },
    ],
    expect.any(Function),
  );
  const [, , refused] = vi.mocked(shopping.addRecipes).mock.calls[0];
  act(() => void refused!("Pasta: Unarchive the recipe."));
  expect(screen.getByRole("alert")).toHaveTextContent("Unarchive the recipe.");
});

test("words that nobody could read are named when the choices go on the list", async () => {
  const { summary } = planOfWork();
  const unsure = [{ name: "", text: "stock", remarks: ["with broth"] }];
  planServer({ over: { summary: { ...summary, unsure, unsure_count: 1 } } });
  const { user, shopping } = await openSection();
  await user.click(screen.getByText("More"));
  await user.click(
    screen.getByRole("button", { name: "Add to shopping list" }),
  );
  const [, dishes] = vi.mocked(shopping.addRecipes).mock.calls[0];
  expect(dishes[0].left).toEqual(["with broth"]);
});

test("a choice that cannot be worked out keeps the rows of before, and can be tried again", async () => {
  let fail = true;
  const server = planServer({
    routes: {
      ["POST " + PLAN + "/preview"]: (body) =>
        fail ? refuse(500, "Server is busy") : planOfWork(body as never),
    },
  });
  const { user } = await openSection();
  await user.click(row(/^olive oil/));
  await user.click(radio(/^butter/));
  expect(await screen.findByText(/could not be worked out/)).toHaveTextContent(
    "Server is busy",
  );
  expect(radio(/^butter/)).toBeChecked();
  expect(row(/^olive oil 100 g/)).toBeVisible();
  fail = false;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(row(/^butter/)).toHaveTextContent("Missing"));
  expect(server.now.version).toBe(0);
});

test("choices that could not load can be tried again, and signing out clears them", async () => {
  let fail = true;
  const server = planServer({
    routes: { ["GET " + PLAN]: () => (fail ? refuse(500) : planOfWork()) },
  });
  const opening = openSection();
  expect(await screen.findByText("Your choices could not load")).toBeVisible();
  fail = false;
  act(() => screen.getByRole("button", { name: "Try again" }).click());
  const { user } = await opening;
  await user.click(row(/^olive oil/));
  await user.click(radio(/^butter/));
  const kept = () =>
    Object.keys(sessionStorage).filter((key) => key.includes("private-draft"));
  await waitFor(() => expect(kept()).toHaveLength(1));
  clearPrivateDrafts();
  expect(kept()).toEqual([]);
  expect(server.calls.length).toBeGreaterThan(1);
});

test.each(["another recipe", "the next person"])(
  "a late reply to Save changes nothing for %s",
  async (next) => {
    const slow = held();
    const server = planServer({
      routes: {
        ["PUT " + PLAN]: slow.route,
        "GET /recipes/soup/cooking-plan": () => planOfWork(),
      },
    });
    sessionStorage.setItem("platform-token", "alice");
    const { user, unmount } = await openSection();
    await user.click(row(/^olive oil/));
    await user.click(radio(/^butter/));
    await user.click(save());
    expect(saves(server.calls)).toHaveLength(1);
    unmount();
    if (next === "the next person") {
      clearPrivateDrafts();
      sessionStorage.setItem("platform-token", "bob");
      await openSection();
    } else await openSection({ recipe: { ...pasta, id: "soup" } });
    await act(async () =>
      slow.answer(chose({ choice_id: "butter", explicit: true })),
    );
    expect(row(/^olive oil 100 g/)).toHaveTextContent("On hand");
    expect(screen.queryByText(SAVED)).toBeNull();
    expect(
      screen.getByText("Nothing is saved, so Cook follows the recipe."),
    ).toBeVisible();
    sessionStorage.removeItem("platform-token");
  },
);

test("dev mode adds how it is worked out", async () => {
  planServer({
    over: {
      adjustments: ["Butter follows the servings"],
      steps: [
        {
          ...{ id: "fry", text: "Fry", planned_text: "Fry 100 g" },
          adjustments: [],
        },
      ],
      engineering_inputs: [
        {
          ...{ action_id: "a", action_label: "Toast", source: "ingredient" },
          ...{ source_id: "w", source_label: "walnuts", omitted: true },
        },
      ],
    },
  });
  const { user } = await openSection({ mode: "dev" });
  await user.click(screen.getByText("How this is worked out"));
  expect(screen.getByText("Toast · walnuts left out")).toBeVisible();
  expect(screen.getByText("Fry 100 g")).toBeVisible();
  expect(screen.getByText("Butter follows the servings")).toBeVisible();
  await user.click(row(/^olive oil/));
  expect(screen.getByText("Stock details")).toBeVisible();
});

test("the servings of now are saved after a save without an answer", async () => {
  let lose = true;
  const server = planServer({
    routes: {
      ["PUT " + PLAN]: (body) => {
        server.now = planOfWork(body as never, {
          version: server.now.version + 1,
        }) as never;
        return lose ? lost() : server.now;
      },
    },
  });
  const { user } = await openSection();
  await user.click(row(/^olive oil/));
  await user.click(radio(/^butter/));
  await user.click(save());
  await screen.findByText(/may not be saved/);
  lose = false;
  await user.click(screen.getByRole("button", { name: "Twice as much" }));
  await user.click(save());
  expect(await screen.findByText(SAVED)).toBeVisible();
  const [first, again, last] = saves(server.calls);
  expect(again).toEqual(first);
  expect(last).toMatchObject({ scale: "2" });
});
