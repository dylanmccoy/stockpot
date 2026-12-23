import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { CookSession } from "./CookSession";
import { CookSessionList } from "./CookSessionList";
import type { Checked, Progress, Timer } from "./cookSessionApi";
import { clearPrivateDrafts } from "./draftStorage";
import { inTurn, lost, refuse, renderPanel, sent, serve } from "./fakeServer";

const chosen = {
  choice_id: "c",
  included: true,
  inclusion_explicit: false,
  explicit: false,
  substitute: null,
  substitution_factor: "1",
  scale_mode: "normal" as const,
  custom_factor: "1",
};
/** 50 g of butter at 2×, with no graph. */
const mash = {
  title: "Mash",
  scale: "2",
  document: {
    version: 1,
    title: "Mash",
    ingredients: [{ id: "i1", text: "50 g butter" }],
    steps: [
      { id: "s1", text: "Melt it" },
      { id: "s2", text: "Rest it" },
    ],
  },
  requirements: [
    {
      id: "r1",
      ingredient_id: "i1",
      food: "butter",
      display: "100 g",
      estimated: false,
      included: true,
      explicit: false,
      scale_factor: "2",
      selection: chosen,
      choices: [{ id: "c", food: "butter" }],
    },
  ],
  steps: [
    { id: "s1", text: "Melt it", adjustments: ["Use butter · 100 g"] },
    { id: "s2", text: "Rest it", adjustments: [] },
  ],
};
const graph = {
  complete: true,
  totals: [],
  actions: [
    {
      id: "melt",
      step_id: "s1",
      label: "Melt",
      equipment: "Small pan",
      active_minutes: "5",
      prerequisites: [],
      inputs: [{ source: "ingredient", source_id: "i1" }],
      outputs: [{ id: "melted", label: "Melted butter" }],
    },
    {
      id: "rest",
      step_id: "s2",
      label: "Rest",
      prerequisites: [],
      inputs: [{ source: "output", source_id: "melted" }],
      outputs: [],
    },
  ],
};
const dish = (dish_id: string, part: object = mash, over: object = {}) => ({
  dish_id,
  uses: [],
  batches: [],
  ...part,
  ...over,
});
const scope = (scope_id: string, title = "Mash", over: object = {}) => ({
  scope_id,
  dish_id: scope_id,
  batch_id: null,
  title,
  ...over,
});
const session = (
  over: Partial<Progress> & { read_at?: string } = {},
  snapshot: object = {},
) => ({
  id: "k",
  version: 1,
  checks_version: over.version ?? 1,
  state: "active",
  paused_at: null,
  timers: [] as Timer[],
  read_at: new Date().toISOString(),
  started_at: "2026-12-23T10:00:00+00:00",
  started_by: "alice",
  checks: [] as Checked[],
  snapshot: {
    meal: null,
    scopes: [scope("one"), scope("two")],
    dishes: [dish("one"), dish("two")],
    warnings: [],
    expansion: { complete: true, problem: null },
    ...snapshot,
  },
  ...over,
});
const step = (line_id: string, scope_id = "one"): Checked => ({
  scope_id,
  kind: "step",
  line_id,
});
/** What a saved check returns. */
const progress = (version: number, ...checks: Checked[]) => ({
  id: "k",
  version,
  state: "active",
  checks,
  checks_version: version,
  paused_at: null,
  timers: [] as Timer[],
});
/** A refusal after someone changed the checks, or what `over` says. */
const changed = (version: number, ...checks: Checked[]) =>
  moved(progress(version, ...checks));
const moved = ({ id, state, ...now }: ReturnType<typeof progress> | Progress) =>
  refuse(409, {
    code: "cook_session_changed",
    message: "Moved " + id + state,
    ...now,
  });

const READ = "GET /cook-sessions/k";
const CHECK = "PATCH /cook-sessions/k";
const ABANDON = "POST /cook-sessions/k/abandon";
const melt = "Step 1 of Dish 1: Mash: Melt it";
const rest = "Step 2 of Dish 1: Mash: Rest it";
const box = (name: string) =>
  screen.getByRole("checkbox", { name: new RegExp("^" + name) });

async function open(routes: Record<string, unknown>) {
  const calls = serve({ [READ]: session(), ...routes });
  const props = {
    keepAwake: true,
    onKeepAwake: vi.fn(),
    onList: vi.fn(),
    onClose: vi.fn(),
  };
  const view = renderPanel(<CookSession id="k" {...props} />);
  await screen.findByText(/^Started /);
  return { calls, props, user: userEvent.setup(), ...view };
}

test("a dish without a graph shows its scaled amount beside the pinned line", async () => {
  await open({});
  expect(screen.getByText(/^Amounts for scale 2×/)).toBeVisible();
  const line = box("Ingredient 1 of Dish 1: Mash: 50 g butter").closest("li")!;
  expect(line).toHaveTextContent("Plan: 100 g butter");
  expect(screen.queryByRole("group", { name: "Format" })).toBeNull();
  expect(box(melt).closest("li")).toHaveTextContent("Plan: Use butter · 100 g");
});

test("a check is saved at once and belongs to one dish", async () => {
  const { calls, user } = await open({ [CHECK]: progress(2, step("s1")) });
  await user.click(box(melt));
  await screen.findByRole("button", { name: "Dish 1: Mash · 1 of 3 checked" });
  expect(sent(calls, CHECK).map((c) => c.body)).toEqual([
    {
      operation_id: expect.any(String),
      version: 1,
      checks: [{ ...step("s1"), checked: true }],
    },
  ]);
  expect(box(melt)).toBeChecked();
  expect(screen.queryByText(/Not saved/)).toBeNull();
  await user.click(
    screen.getByRole("button", { name: "Dish 2: Mash · 0 of 3 checked" }),
  );
  expect(box("Step 1 of Dish 2: Mash: Melt it")).not.toBeChecked();
  expect(screen.queryByRole("checkbox", { name: melt })).toBeNull();
});

test("lines checked while one is on its way are sent after it, against its version", async () => {
  let answer!: (reply: object) => void;
  const { calls, user } = await open({
    [CHECK]: inTurn(
      () => new Promise((resolve) => (answer = resolve)),
      progress(3, step("s1"), step("s2")),
    ),
  });
  await user.click(box(melt));
  await user.click(box(rest));
  expect(box(rest)).toBeChecked();
  expect(box(rest).closest("label")).toHaveTextContent("Not saved yet");
  await act(async () => answer(progress(2, step("s1"))));
  await screen.findByRole("button", { name: "Dish 1: Mash · 2 of 3 checked" });
  expect(
    sent(calls, CHECK).map((c) => [c.body.version, c.body.checks]),
  ).toEqual([
    [1, [{ ...step("s1"), checked: true }]],
    [2, [{ ...step("s2"), checked: true }]],
  ]);
});

test("an unsaved check survives a reload and is sent only when applied", async () => {
  const { calls, user, unmount, props } = await open({
    [CHECK]: inTurn(
      changed(2, step("s1", "two")),
      progress(4, step("s1"), step("s1", "two")),
    ),
  });
  await user.click(box(melt));
  const conflict = () =>
    screen.findByRole("region", { name: "Changed on another device" });
  expect(await conflict()).toHaveTextContent("Check “Melt it” in Dish 1: Mash");
  expect(box(melt)).not.toBeChecked();
  expect(box(melt).closest("label")).toHaveTextContent(
    "Your change is not saved: check",
  );
  expect(
    screen.getByRole("button", { name: "Dish 2: Mash · 1 of 3 checked" }),
  ).toBeVisible();
  unmount();
  const reads = serve({
    [READ]: session({ version: 3, checks: [step("s1", "two")] }),
    [CHECK]: progress(4, step("s1"), step("s1", "two")),
  });
  renderPanel(<CookSession id="k" {...props} />);
  expect(await conflict()).toHaveTextContent("Check “Melt it” in Dish 1: Mash");
  expect(sent(calls, CHECK)).toHaveLength(1);
  expect(sent(reads, CHECK)).toEqual([]);
  await user.click(
    screen.getByRole("button", { name: "Apply my changes again" }),
  );
  await waitFor(() => expect(box(melt)).toBeChecked());
  expect(sent(reads, CHECK)[0].body).toMatchObject({
    version: 3,
    checks: [{ ...step("s1"), checked: true }],
  });
  expect(sessionStorage).toHaveLength(1);
});

test("dropping the change, or finding it already made, leaves nothing pending", async () => {
  const { calls, user } = await open({
    [CHECK]: inTurn(changed(2, step("s2")), changed(3, step("s1"), step("s2"))),
  });
  await user.click(box(melt));
  await user.click(
    await screen.findByRole("button", { name: "Drop my changes" }),
  );
  expect(box(melt)).not.toBeChecked();
  expect(box(rest)).toBeChecked();
  await user.click(box(melt));
  await waitFor(() => expect(box(melt)).toBeChecked());
  expect(sent(calls, CHECK).map((c) => c.body.version)).toEqual([1, 2]);
  await waitFor(() => expect(box(melt)).toBeEnabled());
  expect(screen.queryByText(/not saved|Not saved/)).toBeNull();
});

test("a check with no answer says so and is sent again unchanged", async () => {
  const { calls, user } = await open({
    [CHECK]: inTurn(lost, progress(2, step("s1"))),
  });
  await user.click(box(melt));
  const retry = await screen.findByRole("button", {
    name: "Save checks again",
  });
  expect(screen.getByText(/Not saved yet: Check “Melt it”/)).toBeVisible();
  await user.click(retry);
  await waitFor(() => expect(screen.queryByText(/Not saved yet/)).toBeNull());
  const [first, second] = sent(calls, CHECK).map((c) => c.body);
  expect(second).toEqual(first);
});

test("setting a line back after a lost reply still settles with the server", async () => {
  const { calls, user } = await open({
    [CHECK]: inTurn(lost, progress(2, step("s1")), progress(3)),
  });
  await user.click(box(melt));
  await screen.findByRole("button", { name: "Save checks again" });
  await user.click(box(melt));
  await waitFor(() => expect(screen.queryByText(/Not saved yet/)).toBeNull());
  expect(box(melt)).not.toBeChecked();
  expect(sent(calls, CHECK).map((c) => (c.body.checks as object[])[0])).toEqual(
    [
      { ...step("s1"), checked: true },
      { ...step("s1"), checked: true },
      { ...step("s1"), checked: false },
    ],
  );
});

test("signing out clears an unsaved check from the tab", async () => {
  const { user, unmount } = await open({ [CHECK]: changed(2) });
  await user.click(box(melt));
  await screen.findByRole("button", { name: "Drop my changes" });
  expect(JSON.stringify(sessionStorage)).toContain("cook-session");
  unmount();
  clearPrivateDrafts();
  expect(JSON.stringify(sessionStorage)).not.toContain("cook-session");
});

test("a late reply reaches no other account or cook session", async () => {
  let answer!: (reply: object) => void;
  const { user, unmount, props } = await open({
    [CHECK]: () => new Promise((resolve) => (answer = resolve)),
  });
  await user.click(box(melt));
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => answer(progress(2, step("s1"), step("s2"))));
  expect(box(rest)).not.toBeChecked();
  unmount();
  serve({ "GET /cook-sessions/other": session({ id: "other" }) });
  renderPanel(<CookSession id="other" {...props} />);
  await screen.findByText(/^Started /);
  expect(box(melt)).not.toBeChecked();
});

test("abandoning asks first, then offers no checks", async () => {
  const { calls, user } = await open({
    [READ]: session({ version: 2, checks: [step("s1")] }),
    [ABANDON]: { ...progress(3, step("s1")), state: "abandoned" },
  });
  await user.click(
    screen.getByRole("button", { name: "Abandon cook session" }),
  );
  expect(sent(calls, ABANDON)).toEqual([]);
  expect(
    screen.getByRole("group", { name: "Abandon this cook session?" }),
  ).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "Keep cooking" }));
  const again = screen.getByRole("button", { name: "Abandon cook session" });
  expect(again).toHaveFocus();
  await user.click(again);
  await user.click(screen.getByRole("button", { name: "Confirm abandon" }));
  expect(await screen.findByText("Abandoned.")).toBeVisible();
  expect(sent(calls, ABANDON)[0].body).toMatchObject({ version: 2 });
  expect(screen.queryAllByRole("checkbox")).toEqual([]);
  expect(screen.getByText("Melt it · Checked")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Abandon|Refresh/ })).toBeNull();
  expect(screen.getByRole("heading", { level: 2 })).toHaveFocus();
});

test("abandoning after another device's check shows it and asks again", async () => {
  const { user } = await open({ [ABANDON]: changed(2, step("s1")) });
  await user.click(
    screen.getByRole("button", { name: "Abandon cook session" }),
  );
  await user.click(screen.getByRole("button", { name: "Confirm abandon" }));
  expect(await screen.findByText(/so it was not abandoned/)).toBeVisible();
  expect(box(melt)).toBeChecked();
  expect(
    screen.getByRole("button", { name: "Abandon cook session" }),
  ).toBeEnabled();
});

test("a check after another device abandoned says so and stops", async () => {
  const { user } = await open({
    [READ]: inTurn(session(), session({ version: 2, state: "abandoned" })),
    [CHECK]: refuse(409, { code: "already_closed", message: "Closed" }),
  });
  await user.click(box(melt));
  expect(await screen.findByText(/was already abandoned/)).toBeVisible();
  expect(screen.queryAllByRole("checkbox")).toEqual([]);
  expect(JSON.stringify(sessionStorage)).not.toContain("cook-session");
});

test("refreshing shows what another device checked and unchecked", async () => {
  const { user } = await open({
    [READ]: inTurn(
      session({ version: 2, checks: [step("s1")] }),
      session({ version: 4, checks: [step("s2")] }),
    ),
  });
  await user.click(screen.getByRole("button", { name: "Refresh progress" }));
  await screen.findByText("Progress is up to date.");
  expect(box(melt)).not.toBeChecked();
  expect(box(rest)).toBeChecked();
});

const use = (id: string, over: object = {}) => ({
  path: [id],
  label: "Sauce",
  title: "Sauce",
  amount: "200",
  unit: "g",
  demand: "200",
  demand_unit: "g",
  flags: [],
  batch_id: "b-" + id,
  supply: {
    unit: "g",
    stored: "50",
    bought: "0",
    made: "150",
    unresolved: "0",
  },
  ...over,
});
const batch = (id: string) => ({
  ...mash,
  title: "Sauce",
  batch_id: "b-" + id,
  paths: [[id]],
  scale: "1/2",
  total: "150",
  unit: "g",
  problem: null,
});

test("batches of one recipe are told apart, and an unlinked use has no method", async () => {
  const { user } = await open({
    [READ]: session(
      {},
      {
        scopes: [
          scope("one", "Pasta"),
          scope("b-x", "Sauce", { dish_id: "one", batch_id: "b-x" }),
          scope("b-y", "Sauce", { dish_id: "one", batch_id: "b-y" }),
        ],
        dishes: [
          dish("one", mash, {
            title: "Pasta",
            uses: [
              use("x"),
              use("y"),
              use("z", {
                label: "Pesto",
                title: null,
                flags: ["unlinked"],
                batch_id: null,
                amount: "100",
                demand: null,
                supply: {
                  unit: "g",
                  needed: "200",
                  stored: "0",
                  bought: "0",
                  made: "0",
                  unresolved: "200",
                },
              }),
            ],
            batches: [batch("x"), batch("y")],
          }),
        ],
      },
    ),
  });
  expect(
    screen.getAllByText("50 g from stock", { exact: false })[0],
  ).toHaveTextContent("Sauce · 200 g · 50 g from stock, 150 g from its batch");
  expect(
    screen.getByText(/No recipe is linked/).closest("li"),
  ).toHaveTextContent("Pesto · 200 g");
  const parts = within(screen.getByRole("group", { name: "Dish or batch" }));
  const names = parts.getAllByRole("button").map((b) => b.textContent);
  expect(new Set(names).size).toBe(3);
  await user.click(parts.getAllByRole("button")[2]);
  expect(screen.getAllByRole("heading", { level: 3 })[1].textContent).toMatch(
    /^Sauce batch for .* in Dish 1: Pasta$/,
  );
  expect(
    screen.getByText(/Amounts for scale 1\/2×, making 150 g/),
  ).toBeVisible();
});

test("a lost reply is settled before abandoning, and never blamed on another device", async () => {
  const { calls, user } = await open({
    [CHECK]: inTurn(lost, progress(2, step("s1"))),
    [ABANDON]: { ...progress(3, step("s1")), state: "abandoned" },
  });
  await user.click(box(melt));
  await screen.findByRole("button", { name: "Save checks again" });
  await user.click(
    screen.getByRole("button", { name: "Abandon cook session" }),
  );
  await user.click(screen.getByRole("button", { name: "Confirm abandon" }));
  expect(await screen.findByText("Abandoned.")).toBeVisible();
  const [first, second] = sent(calls, CHECK).map((c) => c.body);
  expect(second).toEqual(first);
  expect(sent(calls, ABANDON)[0].body).toMatchObject({ version: 2 });
  expect(screen.queryByText(/nother device/)).toBeNull();
});

test("a line the plan could not settle is flagged in its own dish or batch", async () => {
  const about = (code: string, text: string, over: object = {}) => ({
    code,
    text,
    dish_id: "one",
    batch_id: null,
    ...over,
  });
  const { user } = await open({
    [READ]: session(
      {},
      {
        warnings: [
          about("pending_scale", "1 bay leaf"),
          about("unread_part", "50 g butter, soft", { fragments: ["soft"] }),
          about("not_expanded", "x"),
          about("unresolved_line", "A little love", { dish_id: "two" }),
        ],
      },
    ),
  });
  expect(screen.getByText(/“1 bay leaf”.*nobody confirmed/)).toBeVisible();
  expect(screen.getByText(/“soft” in “50 g butter, soft”/)).toBeVisible();
  expect(screen.queryByText(/A little love/)).toBeNull();
  await user.click(screen.getByRole("button", { name: /^Dish 2/ }));
  expect(screen.getByText(/A little love/)).toBeVisible();
  expect(screen.queryByText(/bay leaf/)).toBeNull();
});

test("a plan with too many linked recipes says their methods are missing", async () => {
  await open({
    [READ]: session(
      {},
      { expansion: { complete: false, problem: "too_many_paths" } },
    ),
  });
  expect(screen.getByText(/links too many recipes/)).toBeVisible();
});

test("one dish shows at a time, and a trace stays inside it", async () => {
  const drawn = {
    ...mash,
    document: { ...mash.document, engineering: graph },
    engineering_inputs: [],
  };
  const { calls, user } = await open({
    [READ]: session(
      { checks: [step("s1")] },
      {
        dishes: [dish("one", drawn), dish("two", drawn)],
      },
    ),
  });
  await user.click(screen.getByRole("button", { name: "Engineering" }));
  expect(screen.getAllByText(/Small pan/).length).toBeGreaterThan(0);
  expect(box(melt)).toBeChecked();
  const diagram = document.querySelectorAll("[data-ingredient-control]");
  expect(diagram).toHaveLength(1);
  await user.click(diagram[0]);
  expect(screen.getByText(/^Tracing 50 g butter · Melt/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Clear trace" }));
  expect(diagram[0]).toHaveFocus();
  await user.click(diagram[0]);
  await user.click(screen.getByRole("button", { name: /^Dish 2/ }));
  expect(screen.queryByText(/^Tracing/)).toBeNull();
  expect(document.querySelectorAll("[data-ingredient-control]")).toHaveLength(
    1,
  );
  await user.click(screen.getByRole("button", { name: /^Dish 1/ }));
  expect(screen.queryByText(/^Tracing/)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Traditional" }));
  expect(box(melt)).toBeChecked();
  expect(calls.map((c) => c.method + " " + c.path)).toEqual([READ]);
});

test("the resumable list names each cook session by its dishes, time and cook", async () => {
  const entry = (id: string, started_by: string, minute: number) => ({
    id,
    version: 1,
    started_at: `2026-12-23T10:0${minute}:00+00:00`,
    started_by,
    meal_name: id === "a" ? "Dinner" : null,
    dish_titles: ["Mash", "Greens"],
  });
  serve({
    "GET /cook-sessions": {
      cook_sessions: [entry("a", "alice", 1), entry("b", "bob", 2)],
    },
  });
  const onOpen = vi.fn();
  renderPanel(<CookSessionList onOpen={onOpen} onClose={vi.fn()} />);
  await userEvent.click(
    await screen.findByRole("button", {
      name: /^Resume Mash, Greens · started .* by bob$/,
    }),
  );
  expect(onOpen).toHaveBeenCalledWith("b");
  expect(
    screen.getByRole("button", {
      name: /^Resume Dinner: Mash, Greens .* alice$/,
    }),
  ).toBeVisible();
});

test("an empty or failed list says so", async () => {
  serve({
    "GET /cook-sessions": inTurn(refuse(503, "Busy"), { cook_sessions: [] }),
  });
  renderPanel(<CookSessionList onOpen={vi.fn()} onClose={vi.fn()} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Busy");
  expect(screen.queryByText(/Nothing is being cooked/)).toBeNull();
  await userEvent.click(
    screen.getByRole("button", { name: "Load cook sessions again" }),
  );
  expect(await screen.findByText(/Nothing is being cooked/)).toBeVisible();
});
