import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, test, vi } from "vitest";
import { CookingContext, useCooking } from "./cooking/useCooking";
import { CookSession } from "./CookSession";
import { CookSessionList } from "./CookSessionList";
import type {
  Checked,
  Progress,
  RecordedParts,
  Schedule,
  ScheduledTask,
  StoredCookSession,
  TaskProgress,
  Timer,
} from "./cookSessionApi";
import { clearPrivateDrafts } from "./draftStorage";
import {
  held,
  inTurn,
  lost,
  refuse,
  renderPanel,
  sent,
  serve,
} from "./fakeServer";
import type { Mode } from "./mode";
import { VisitProvider } from "./pages/visit";
import { ANSWER_MS, POLL_MS } from "./usePoll";

const Around = ({
  children,
  address = "/cooking/k",
  around,
}: {
  children: ReactNode;
  address?: string;
  /** What the bar around the page knows and does. */
  around?: Partial<ReturnType<typeof useCooking>>;
}) => (
  <MemoryRouter initialEntries={[address]}>
    <VisitProvider signOut={vi.fn()}>
      {/* The frame puts what stays in sight here. */}
      <div id="page-below" />
      <CookingContext value={{ ...useCooking(), cooks: null, ...around }}>
        {children}
      </CookingContext>
    </VisitProvider>
  </MemoryRouter>
);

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
  recipe_id: "recipe-" + scope_id,
  title,
  ...over,
});
const session = (
  over: Partial<StoredCookSession> = {},
  snapshot: object = {},
) => ({
  id: "k",
  version: 1,
  checks_version: over.version ?? 1,
  state: "active",
  paused_at: null,
  read_at: new Date().toISOString(),
  started_at: "2026-12-23T10:00:00+00:00",
  started_by: "alice",
  checks: [] as Checked[],
  cook_records: [] as RecordedParts[],
  schedule_version: over.schedule?.version ?? null,
  schedule: null,
  guidance: "self_paced",
  task_progress: [],
  snapshot: {
    meal: null,
    scopes: [scope("one"), scope("two")],
    dishes: [dish("one"), dish("two")],
    warnings: [],
    expansion: { complete: true, problem: null },
    ...snapshot,
  },
  ...over,
  // Only a read adds this.
  timers: (over.timers ?? []).map((t) => ({ ...t, status: t.state })),
});
const step = (line_id: string, scope_id = "one"): Checked => ({
  scope_id,
  kind: "step",
  line_id,
});
/** What a saved check returns. */
const progress = (version: number, ...checks: Checked[]): Progress => ({
  id: "k",
  version,
  state: "active",
  checks,
  checks_version: version,
  paused_at: null,
  timers: [] as Timer[],
  cook_records: [],
  schedule_version: null,
  guidance: "self_paced",
  task_progress: [],
});
/** A refusal after someone changed the checks, or what `over` says. */
const changed = (version: number, ...checks: Checked[]) =>
  moved(progress(version, ...checks));
const moved = ({ id, state, ...now }: Progress) =>
  refuse(409, {
    code: "cook_session_changed",
    message: "Moved " + id + state,
    ...now,
  });

const READ = "GET /cook-sessions/k";
const CHECK = "PATCH /cook-sessions/k";
const ABANDON = "POST /cook-sessions/k/abandon";
const melt = "Step 1 of Mash, 1 of 2: Melt it";
const rest = "Step 2 of Mash, 1 of 2: Rest it";
const box = (name: string) =>
  screen.getByRole("checkbox", { name: new RegExp("^" + name) });

async function open(
  routes: Record<string, unknown>,
  address?: string,
  around?: Partial<ReturnType<typeof useCooking>>,
  mode?: Mode,
) {
  const calls = serve({
    [READ]: session(),
    ...routes,
  });
  const props = {
    onOpenRecipe: vi.fn(),
    onList: vi.fn(),
    onMissing: vi.fn(),
    onEnded: vi.fn(),
    onClose: vi.fn(),
  };
  const view = renderPanel(
    <Around {...{ address, around }}>
      <CookSession id="k" {...props} />
    </Around>,
    undefined,
    mode,
  );
  await screen.findByText(/^Started /);
  return { calls, props, user: userEvent.setup(), ...view };
}

test("a dish keeps the order of its recipe where only some steps have a section", async () => {
  const words = ["Preheat", "Mix", "Knead", "Bake"];
  const document = {
    ...mash.document,
    instruction_groups: [{ id: "g", title: "Make the dough" }],
    steps: words.map((text, i) => ({
      id: "s" + i,
      text,
      group: i === 1 || i === 2 ? "g" : null,
    })),
  };
  await open({
    [READ]: session({}, { dishes: [dish("one", { ...mash, document })] }),
  });
  const steps = screen.getAllByRole("region", { name: "Steps" })[0];
  const boxes = within(steps).getAllByRole("checkbox");
  words.forEach((text, i) =>
    expect(boxes[i]).toHaveAccessibleName(
      new RegExp(`^Step ${i + 1} of .*${text}`),
    ),
  );
  const title = within(steps).getByRole("heading", { name: "Make the dough" });
  expect(title.parentElement!.textContent).toMatch(/Mix.*Knead/);
  expect(title.parentElement).not.toHaveTextContent(/Preheat|Bake/);
});

test("a dish without a graph shows its scaled amount beside the pinned line", async () => {
  await open({});
  expect(screen.getByText("For 2 batches")).toBeVisible();
  const line = box("Ingredient 1 of Mash, 1 of 2: 50 g butter").closest("li")!;
  expect(line).toHaveTextContent("Plan: 100 g butter");
  expect(screen.queryByRole("group", { name: "Format" })).toBeNull();
  expect(box(melt).closest("li")).toHaveTextContent(
    "Plan: Use butter · 100 g in all",
  );
});

test("a check is saved at once and belongs to one dish", async () => {
  const { calls, user } = await open({ [CHECK]: progress(2, step("s1")) });
  await user.click(box(melt));
  await screen.findByRole("button", { name: "Mash, 1 of 2 · 1 of 3 checked" });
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
    screen.getByRole("button", { name: "Mash, 2 of 2 · 0 of 3 checked" }),
  );
  expect(box("Step 1 of Mash, 2 of 2: Melt it")).not.toBeChecked();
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
  await screen.findByRole("button", { name: "Mash, 1 of 2 · 2 of 3 checked" });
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
  expect(await conflict()).toHaveTextContent("Check “Melt it” in Mash, 1 of 2");
  expect(box(melt)).not.toBeChecked();
  expect(box(melt).closest("label")).toHaveTextContent(
    "Your change is not saved: check",
  );
  expect(
    screen.getByRole("button", { name: "Mash, 2 of 2 · 1 of 3 checked" }),
  ).toBeVisible();
  unmount();
  const reads = serve({
    [READ]: session({ version: 3, checks: [step("s1", "two")] }),
    [CHECK]: progress(4, step("s1"), step("s1", "two")),
  });
  renderPanel(
    <Around>
      <CookSession id="k" {...props} />
    </Around>,
  );
  expect(await conflict()).toHaveTextContent("Check “Melt it” in Mash, 1 of 2");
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
  expect(unsaved()).toHaveTextContent(
    "Not saved yet: Check “Melt it” in Mash, 1 of 2.",
  );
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
  renderPanel(
    <Around>
      <CookSession id="other" {...props} />
    </Around>,
  );
  await screen.findByText(/^Started /);
  expect(box(melt)).not.toBeChecked();
});

test("abandoning asks first, then offers no checks", async () => {
  const { calls, user } = await open({
    [READ]: session({ version: 2, checks: [step("s1")] }),
    [ABANDON]: { ...progress(3, step("s1")), state: "abandoned" },
  });
  await user.click(screen.getByRole("button", { name: "Drop this cook" }));
  expect(sent(calls, ABANDON)).toEqual([]);
  expect(
    screen.getByRole("dialog", { name: "Drop Mash, Mash?" }),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Keep it" }));
  const again = screen.getByRole("button", { name: "Drop this cook" });
  await waitFor(() => expect(again).toHaveFocus());
  await user.click(again);
  await user.click(screen.getByRole("button", { name: "Yes, drop it" }));
  expect(await screen.findByText("Dropped.")).toBeVisible();
  expect(sent(calls, ABANDON)[0].body).toMatchObject({ version: 2 });
  expect(screen.queryAllByRole("checkbox")).toEqual([]);
  expect(screen.getByText(/Melt it/).closest("li")).toHaveTextContent(
    "Melt it · Checked",
  );
  expect(screen.queryByRole("button", { name: /Drop|Refresh/ })).toBeNull();
  await waitFor(() =>
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus(),
  );
});

test("abandoning after another device's check shows it and asks again", async () => {
  const { user } = await open({ [ABANDON]: changed(2, step("s1")) });
  await user.click(screen.getByRole("button", { name: "Drop this cook" }));
  await user.click(screen.getByRole("button", { name: "Yes, drop it" }));
  expect(await screen.findByText(/so it was not dropped/)).toBeVisible();
  await keepIt(user);
  expect(box(melt)).toBeChecked();
  expect(screen.getByRole("button", { name: "Drop this cook" })).toBeEnabled();
});

test("a check after another device abandoned says so and stops", async () => {
  const { user } = await open({
    [READ]: inTurn(session(), session({ version: 2, state: "abandoned" })),
    [CHECK]: refuse(409, { code: "already_closed", message: "Closed" }),
  });
  await user.click(box(melt));
  expect(await screen.findByText(/was already dropped/)).toBeVisible();
  expect(screen.queryAllByRole("checkbox")).toEqual([]);
  expect(JSON.stringify(sessionStorage)).not.toContain("cook-session");
});

test("coming back shows what another device checked and unchecked", async () => {
  await open({
    [READ]: inTurn(
      session({ version: 2, checks: [step("s1")] }),
      session({ version: 4, checks: [step("s2")] }),
    ),
  });
  // The page follows the cook by itself, so it has no button for this.
  expect(screen.queryByRole("button", { name: /Refresh/ })).toBeNull();
  show("visible");
  await waitFor(() => expect(box(melt)).not.toBeChecked());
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
  expect(
    screen.getByRole("heading", { name: "Sauce for Pasta, 2 of 2" }),
  ).toBeVisible();
  expect(screen.getByText("For ½ batch, making 150 g")).toBeVisible();
});

test("a lost reply is settled before abandoning, and never blamed on another device", async () => {
  const { calls, user } = await open({
    [CHECK]: inTurn(lost, progress(2, step("s1"))),
    [ABANDON]: { ...progress(3, step("s1")), state: "abandoned" },
  });
  await user.click(box(melt));
  await screen.findByRole("button", { name: "Save checks again" });
  await user.click(screen.getByRole("button", { name: "Drop this cook" }));
  await user.click(screen.getByRole("button", { name: "Yes, drop it" }));
  expect(await screen.findByText("Dropped.")).toBeVisible();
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
  await user.click(screen.getByRole("button", { name: /^Mash, 2 of 2/ }));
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

test("a changed dish keeps its results as written while it cooks", async () => {
  const [melting, rest] = graph.actions;
  const measured = [{ ...melting.outputs[0], quantity: "50", unit: "g" }];
  const drawn = {
    ...mash,
    document: {
      ...mash.document,
      engineering: {
        ...graph,
        actions: [{ ...melting, outputs: measured }, rest],
      },
    },
    engineering_inputs: [],
    scale: "2",
  };
  const dishes = [
    dish("one", drawn, { changed_results: ["melted"] }),
    dish("two", drawn),
  ];
  const { user } = await open({ [READ]: session({}, { dishes }) });
  await user.click(screen.getByRole("tab", { name: "Diagram" }));
  expect(
    screen.getAllByText(/^(Makes: )?Melted butter/).map((l) => l.textContent),
  ).toEqual(
    [
      ["Makes: Melted butter · 50 g", ""],
      ["Melted butter from Melt · 50 g", " (step 1)"],
    ].map(([text, step]) =>
      [
        text,
        "Plan: Not worked out, because the plan does not simply scale the whole recipe",
        step,
      ].join(""),
    ),
  );
  await user.click(screen.getByRole("button", { name: /^Mash, 2 of 2/ }));
  expect(screen.getAllByText(/^Makes: Melted butter · 100 g$/)).toHaveLength(1);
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
  await user.click(screen.getByRole("tab", { name: "Diagram" }));
  expect(screen.getAllByText(/Small pan/).length).toBeGreaterThan(0);
  expect(box(melt)).toBeChecked();
  expect(document.querySelectorAll("[data-old]")).toHaveLength(0);
  const diagram = document.querySelectorAll("[data-ingredient-control]");
  expect(diagram).toHaveLength(1);
  await user.click(diagram[0]);
  expect(screen.getByText(/^Tracing 50 g butter · Melt/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Clear trace" }));
  expect(diagram[0]).toHaveFocus();
  await user.click(diagram[0]);
  await user.click(screen.getByRole("button", { name: /^Mash, 2 of 2/ }));
  expect(screen.queryByText(/^Tracing/)).toBeNull();
  expect(document.querySelectorAll("[data-ingredient-control]")).toHaveLength(
    1,
  );
  await user.click(screen.getByRole("button", { name: /^Mash, 1 of 2/ }));
  expect(screen.queryByText(/^Tracing/)).toBeNull();
  await user.click(screen.getByRole("tab", { name: "Recipe" }));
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
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText(/Nothing is being cooked/)).toBeVisible();
});

// Timers, the pause and the wake lock

const at = (time: string) => `2026-12-23T${time}:00+00:00`;
const timer = (over: Partial<Timer> = {}): Timer => ({
  id: "t1",
  label: "Boil",
  step: null,
  action: null,
  duration_seconds: 600,
  state: "running",
  deadline_at: at("12:10"),
  remaining_seconds: null,
  ...over,
});
const paused = timer({
  state: "paused",
  deadline_at: null,
  remaining_seconds: 420,
});
/** Progress after a change that was not a check. */
const timed = (
  version: number,
  timers: Timer[],
  over: Partial<Progress> = {},
) => ({ ...progress(version), checks_version: 1, timers, ...over });
const TIMERS = "POST /cook-sessions/k/timers";
const PAUSE = TIMERS + "/t1/pause";
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const conflict = () =>
  screen.queryByRole("region", { name: "Changed on another device" });
const unsaved = () =>
  screen.getByRole("region", { name: "Checks that are not saved" });
/** A drop that did not happen says so in its question, which stays open. */
const keepIt = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(button("Keep it"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
};
const versions = (calls: Parameters<typeof sent>[0], route: string) =>
  sent(calls, route).map((call) => call.body.version);
const keys = (calls: Parameters<typeof sent>[0], route: string) =>
  new Set(sent(calls, route).map((call) => call.body.operation_id)).size;
/** This device's own clock. */
const setClock = (time: string) => vi.setSystemTime(new Date(at(time)));
const withTimer = (time: string, over: object = {}) => {
  setClock(time);
  return session({ timers: [timer()], ...over });
};
function show(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
}
async function fillTimer(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByText("Start a timer"));
  await user.type(screen.getByLabelText("Timer name"), "Boil");
  await user.type(screen.getByLabelText("Minutes"), "10");
}
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (document as { visibilityState?: unknown }).visibilityState;
  delete (navigator as { wakeLock?: unknown }).wakeLock;
});

test("a fast client clock shows the same time left", async () => {
  setClock("12:08");
  await open({ [READ]: session({ timers: [timer()], read_at: at("12:03") }) });
  expect(screen.getByText("7:00")).toBeVisible();
});

test("a start that was overtaken and then lost is repeated as it was", async () => {
  const { calls, user } = await open({
    [TIMERS]: inTurn(
      moved(timed(2, [])),
      lost,
      timed(3, [timer({ id: "t9" })]),
    ),
  });
  await fillTimer(user);
  await user.click(button("Start timer"));
  await screen.findByText(/No answer came/);
  await user.click(button("Start timer"));
  await waitFor(() => expect(sent(calls, TIMERS)).toHaveLength(3));
  const [first, again, repeated] = sent(calls, TIMERS).map(({ body }) => body);
  expect(again.version).toBe(2);
  expect(again.operation_id).not.toBe(first.operation_id);
  expect(repeated).toEqual(again);
});

test("a check and a timer action together both save", async () => {
  let answer!: (reply: object) => void;
  const { calls, user } = await open({
    [READ]: withTimer("12:03"),
    [CHECK]: () => new Promise((resolve) => (answer = resolve)),
    [PAUSE]: inTurn(
      moved({ ...progress(2, step("s1")), timers: [timer()] }),
      timed(3, [paused], { checks: [step("s1")], checks_version: 2 }),
    ),
  });
  await user.click(box(melt));
  await user.click(button("Pause Boil"));
  await screen.findByText("7:00 · paused");
  await act(async () =>
    answer({ ...progress(2, step("s1")), timers: [timer()] }),
  );
  await waitFor(() =>
    expect(screen.queryByText(/Saving|Not saved/)).toBeNull(),
  );
  // The late reply to the check is older than the pause.
  expect(screen.getByText("7:00 · paused")).toBeVisible();
  expect(box(melt)).toBeChecked();
  expect(conflict()).toBeNull();
  expect(versions(calls, PAUSE)).toEqual([1, 2]);
  expect(sent(calls, CHECK)).toHaveLength(1);
});

test("a check sent while a timer action is on its way saves after it", async () => {
  let answer!: (reply: object) => void;
  const { calls, user } = await open({
    [READ]: withTimer("12:03"),
    [PAUSE]: () => new Promise((resolve) => (answer = resolve)),
    [CHECK]: inTurn(moved(timed(2, [paused])), {
      ...progress(3, step("s1")),
      timers: [paused],
    }),
  });
  await user.click(button("Pause Boil"));
  await user.click(box(melt));
  await waitFor(() =>
    expect(screen.queryByText(/Saving|Not saved/)).toBeNull(),
  );
  await act(async () => answer(timed(2, [paused])));
  expect(box(melt)).toBeChecked();
  expect(screen.getByText("7:00 · paused")).toBeVisible();
  expect(conflict()).toBeNull();
  expect([versions(calls, CHECK), keys(calls, CHECK)]).toEqual([[1, 2], 2]);
});

test("a change elsewhere to something else is not a conflict", async () => {
  // Another device paused cooking, then checked a line.
  const pausedAt = at("12:03");
  const { calls, user } = await open({
    [READ]: withTimer("12:03"),
    [CHECK]: inTurn(moved(timed(2, [timer()], { paused_at: pausedAt })), {
      ...progress(3, step("s1")),
      paused_at: pausedAt,
      timers: [timer()],
    }),
    [PAUSE]: inTurn(
      moved({
        ...progress(4, step("s1"), step("s2")),
        paused_at: pausedAt,
        timers: [timer()],
      }),
      timed(5, [paused], {
        checks: [step("s1"), step("s2")],
        checks_version: 4,
        paused_at: pausedAt,
      }),
    ),
  });
  await user.click(box(melt));
  expect(await screen.findByText("Cooking is paused")).toBeVisible();
  await waitFor(() =>
    expect(screen.queryByText(/Saving|Not saved/)).toBeNull(),
  );
  expect([versions(calls, CHECK), keys(calls, CHECK)]).toEqual([[1, 2], 2]);
  await user.click(button("Pause Boil"));
  expect(await screen.findByText("7:00 · paused")).toBeVisible();
  expect([versions(calls, PAUSE), keys(calls, PAUSE)]).toEqual([[3, 4], 2]);
  expect(box(rest)).toBeChecked();
  expect(conflict()).toBeNull();
  expect(screen.queryByText(/in the meantime/)).toBeNull();
});

test.each([
  ["Pause Boil", PAUSE, [paused], "7:00 · paused"],
  ["Cancel this timer Boil", TIMERS + "/t1/cancel", [], "No timers."],
])(
  "a timer changed elsewhere is shown, not changed again: %s",
  async (name, route, timers, text) => {
    const { calls, user } = await open({
      [READ]: withTimer("12:03"),
      [route]: moved(timed(2, timers)),
    });
    await user.click(button(name));
    expect(await screen.findByText(text)).toBeVisible();
    expect(
      screen.getByText(/“Boil” had changed in the meantime/),
    ).toBeVisible();
    expect(sent(calls, route)).toHaveLength(1);
  },
);

test("the pause changed elsewhere is shown, not changed again", async () => {
  const { calls, user } = await open({
    "POST /cook-sessions/k/pause": moved(
      timed(2, [], { paused_at: at("12:03") }),
    ),
  });
  await user.click(button("Pause cooking"));
  expect(await screen.findByText(/pause had changed/)).toBeVisible();
  expect(button("Resume cooking")).toHaveFocus();
  expect(sent(calls, "POST /cook-sessions/k/pause")).toHaveLength(1);
  expect(sent(calls, READ)).toHaveLength(1);
});

test("a lost pause that did arrive stops asking for another press", async () => {
  const { user } = await open({
    [READ]: inTurn(session(), session({ version: 2, paused_at: at("12:03") })),
    "POST /cook-sessions/k/pause": lost,
  });
  await user.click(button("Pause cooking"));
  expect(await screen.findByText(/^No answer came/)).toBeVisible();
  expect(screen.queryByText("Cooking is paused")).toBeNull();
  show("visible");
  expect(await screen.findByText("Cooking is paused")).toBeVisible();
  expect(screen.queryByText(/^No answer came/)).toBeNull();
});

test("a busy server did nothing, which only a lost try before it leaves open", async () => {
  const message = "The database is busy. This attempt saved nothing.";
  const busy = refuse(503, { code: "busy", message });
  const { user } = await open({
    "POST /cook-sessions/k/pause": inTurn(busy, busy, lost, busy),
  });
  const shown: string[] = [];
  for (let i = 0; i < 4; i++) {
    await user.click(button("Pause cooking"));
    await waitFor(() => expect(button("Pause cooking")).toBeEnabled());
    shown.push(screen.getByRole("alert").textContent!);
  }
  expect(shown.map((text) => /may or may not/.test(text))).toEqual([
    false,
    false,
    true,
    true,
  ]);
  expect(shown[1]).toBe(message);
});

test("a repeated pause says when cooking was resumed since", async () => {
  const { user } = await open({
    [READ]: inTurn(session(), session({ version: 3 })),
    "POST /cook-sessions/k/pause": inTurn(
      lost,
      timed(2, [], { paused_at: at("12:03") }),
    ),
  });
  await user.click(button("Pause cooking"));
  await screen.findByText(/^No answer came/);
  await user.click(button("Pause cooking"));
  expect(
    await screen.findByText("Cooking had been paused, and was resumed since."),
  ).toBeVisible();
  expect(screen.queryByText("Cooking is paused")).toBeNull();
});

test("a timer action leaves a conflicting check to the cook", async () => {
  const theirs = step("s1", "two");
  const { calls, user } = await open({
    [READ]: withTimer("12:03"),
    [CHECK]: inTurn(moved({ ...progress(2, theirs), timers: [timer()] }), {
      ...progress(4, step("s1"), theirs),
      timers: [paused],
    }),
    [PAUSE]: timed(3, [paused], { checks: [theirs], checks_version: 2 }),
  });
  await user.click(box(melt));
  await waitFor(() => expect(conflict()).toBeVisible());
  await user.click(button("Pause Boil"));
  expect(await screen.findByText("7:00 · paused")).toBeVisible();
  expect(conflict()).toHaveTextContent("Check “Melt it” in Mash, 1 of 2");
  expect(sent(calls, CHECK)).toHaveLength(1);
  await user.click(button("Apply my changes again"));
  await waitFor(() => expect(conflict()).toBeNull());
  expect(versions(calls, CHECK)).toEqual([1, 3]);
  await waitFor(() => expect(box(melt)).toBeChecked());
});

test("checks changed elsewhere are found by a timer action and never overwritten", async () => {
  const { calls, user } = await open({
    [READ]: withTimer("12:03"),
    // The check never arrived. Another device then checked the other step.
    [CHECK]: inTurn(
      lost,
      moved({ ...progress(3, step("s2")), timers: [paused] }),
    ),
    [PAUSE]: inTurn(
      moved({ ...progress(2, step("s2")), timers: [timer()] }),
      timed(3, [paused], { checks: [step("s2")], checks_version: 2 }),
    ),
  });
  await user.click(box(melt));
  await screen.findByRole("button", { name: "Save checks again" });
  await user.click(button("Pause Boil"));
  await screen.findByText("7:00 · paused");
  expect(conflict()).toBeNull();
  await user.click(button("Save checks again"));
  await waitFor(() => expect(conflict()).toBeVisible());
  expect([versions(calls, CHECK), keys(calls, CHECK)]).toEqual([[1, 1], 1]);
});

test("an unsaved check reloads without a false conflict", async () => {
  const first = await open({ [CHECK]: lost });
  await first.user.click(box(melt));
  await screen.findByRole("button", { name: "Save checks again" });
  first.unmount();
  const { calls, user } = await open({
    [READ]: withTimer("12:03", { version: 2, checks_version: 1 }),
    [CHECK]: inTurn(moved(timed(2, [timer()])), {
      ...progress(3, step("s1")),
      timers: [timer()],
    }),
  });
  expect(unsaved()).toHaveTextContent(
    "Not saved yet: Check “Melt it” in Mash, 1 of 2.",
  );
  expect(conflict()).toBeNull();
  expect(sent(calls, CHECK)).toEqual([]);
  await user.click(button("Save checks again"));
  await waitFor(() =>
    expect(screen.queryByText(/Saving|Not saved/)).toBeNull(),
  );
  const retried = sent(calls, CHECK).map((call) => call.body);
  expect(retried[0]).toEqual(sent(first.calls, CHECK)[0].body);
  expect(versions(calls, CHECK)).toEqual([1, 2]);
  expect(box(melt)).toBeChecked();
});

test("a timer start with no answer is repeated once", async () => {
  setClock("12:00");
  const { calls, user } = await open({
    [TIMERS]: inTurn(
      lost,
      moved(progress(2, step("s1"))),
      timed(3, [timer()], { checks: [step("s1")], checks_version: 2 }),
    ),
    [CHECK]: progress(2, step("s1")),
  });
  await fillTimer(user);
  await user.click(button("Start timer"));
  await screen.findByText(/No answer came, so it may or may not/);
  expect(screen.getByText("No timers.")).toBeVisible();
  await user.click(box(melt));
  await screen.findByRole("button", { name: /1 of 3 checked/ });
  expect(screen.getByLabelText("Timer name")).toHaveValue("Boil");
  await user.click(button("Start timer"));
  expect(await screen.findByText("10:00")).toBeVisible();
  const [first, again, resent] = sent(calls, TIMERS).map((call) => call.body);
  expect(again).toEqual(first);
  expect(resent).toEqual({
    ...first,
    version: 2,
    operation_id: expect.not.stringMatching(first.operation_id as string),
  });
  expect(screen.getByLabelText("Timer name")).toHaveValue("");
});

test("a start that did arrive clears its form as soon as its timer shows", async () => {
  setClock("12:00");
  const second = timer({ id: "t2" });
  const { calls, user } = await open({
    [TIMERS]: inTurn(lost, { ...timed(4, [timer(), second]), timer_id: "t2" }),
    [CHECK]: inTurn(moved(timed(2, [timer()])), {
      ...progress(3, step("s1")),
      timers: [timer()],
    }),
  });
  await fillTimer(user);
  await user.click(button("Start timer"));
  await screen.findByText(/No answer came, so it may or may not/);
  await user.click(box(melt));
  expect(await screen.findByText("10:00")).toBeVisible();
  await waitFor(() =>
    expect(screen.getByLabelText("Timer name")).toHaveValue(""),
  );
  expect(screen.queryByText(/No answer came/)).toBeNull();
  // The same timer again is a new one.
  await user.type(screen.getByLabelText("Timer name"), "Boil");
  await user.type(screen.getByLabelText("Minutes"), "10");
  await user.click(button("Start timer"));
  await waitFor(() => expect(screen.getAllByText("10:00")).toHaveLength(2));
  expect([versions(calls, TIMERS), keys(calls, TIMERS)]).toEqual([[1, 3], 2]);
});

test("an unanswered timer action is repeated unchanged, unless the timer moved", async () => {
  const later = timer({ deadline_at: at("12:20") });
  const { calls, user } = await open({
    [READ]: withTimer("12:03"),
    [PAUSE]: inTurn(lost, lost, timed(4, [paused])),
    [CHECK]: { ...progress(3, step("s1")), timers: [later] },
  });
  await user.click(button("Pause Boil"));
  expect(await screen.findByText(/No answer came/)).toBeVisible();
  expect(screen.getByText("7:00")).toBeVisible();
  await user.click(button("Pause Boil"));
  await waitFor(() => expect(sent(calls, PAUSE)).toHaveLength(2));
  await user.click(box(melt));
  expect(await screen.findByText("17:00")).toBeVisible();
  // It was paused and resumed elsewhere, so this press is a new pause.
  await user.click(button("Pause Boil"));
  expect(await screen.findByText("7:00 · paused")).toBeVisible();
  expect([versions(calls, PAUSE), keys(calls, PAUSE)]).toEqual([[1, 1, 3], 2]);
  expect(screen.queryByText(/No answer came/)).toBeNull();
});

test("a timer like an unanswered start answers for it, and nothing is sent again", async () => {
  setClock("12:00");
  const theirs = [timer({ id: "b1" })];
  const { calls, user } = await open({
    [READ]: inTurn(session(), session({ version: 2, timers: theirs })),
    [TIMERS]: inTurn(lost, {
      ...timed(3, [...theirs, timer()]),
      timer_id: "t1",
    }),
  });
  await fillTimer(user);
  await user.click(button("Start timer"));
  await screen.findByText(/No answer came/);
  show("visible");
  expect(await screen.findAllByText("10:00")).toHaveLength(1);
  expect(screen.queryByText(/No answer came/)).toBeNull();
  expect(screen.getByLabelText("Timer name")).toHaveValue("");
  expect(sent(calls, TIMERS)).toHaveLength(1);
  // The next one is a new one, even with the same words.
  await user.type(screen.getByLabelText("Timer name"), "Boil");
  await user.type(screen.getByLabelText("Minutes"), "10");
  await user.click(button("Start timer"));
  await waitFor(() => expect(screen.getAllByText("10:00")).toHaveLength(2));
  expect([versions(calls, TIMERS), keys(calls, TIMERS)]).toEqual([[1, 2], 2]);
});

test("a repeated start says when its timer has ended since", async () => {
  setClock("12:00");
  const { user } = await open({
    [READ]: inTurn(session(), session({ version: 3 })),
    [TIMERS]: inTurn(lost, { ...timed(2, [timer()]), timer_id: "t1" }),
  });
  await fillTimer(user);
  await user.click(button("Start timer"));
  await screen.findByText(/No answer came/);
  await user.click(button("Start timer"));
  expect(
    await screen.findByText("“Boil” had started, and has ended since."),
  ).toBeVisible();
  expect(screen.getByText("No timers.")).toBeVisible();
  expect(screen.getByLabelText("Timer name")).toHaveValue("");
});

test("a repeated change shows what happened after it", async () => {
  const later = timer({ deadline_at: at("12:20") });
  const { user } = await open({
    [READ]: inTurn(
      withTimer("12:03"),
      session({ version: 3, checks_version: 1, timers: [later] }),
    ),
    // It was paused, and another device then resumed it.
    [PAUSE]: inTurn(lost, timed(2, [paused])),
  });
  await user.click(button("Pause Boil"));
  await screen.findByText(/No answer came/);
  await user.click(button("Pause Boil"));
  expect(await screen.findByText("17:00")).toBeVisible();
  expect(button("Pause Boil")).toBeVisible();
});

test("a look that slept on its way asks for the time again", async () => {
  let answer!: (reply: object) => void;
  const { calls } = await open({
    [READ]: inTurn(
      withTimer("12:04", { read_at: at("12:04") }),
      () => new Promise((resolve) => (answer = resolve)),
      session({ timers: [timer()], read_at: at("12:12") }),
    ),
  });
  show("visible");
  await waitFor(() => expect(sent(calls, READ)).toHaveLength(2));
  setClock("12:12");
  await act(async () =>
    answer(session({ timers: [timer()], read_at: at("12:04") })),
  );
  expect(await screen.findByText("2 min ago")).toBeVisible();
  expect(sent(calls, READ)).toHaveLength(3);
});

test("abandoning after an unsaved check still asks about a timer it finds", async () => {
  setClock("12:03");
  const { calls, user } = await open({
    [CHECK]: inTurn(lost, moved(timed(2, [timer()])), {
      ...progress(3, step("s1")),
      timers: [timer()],
    }),
    [ABANDON]: timed(4, [], { state: "abandoned" }),
  });
  await user.click(box(melt));
  await screen.findByRole("button", { name: "Save checks again" });
  await user.click(button("Drop this cook"));
  await user.click(button("Yes, drop it"));
  expect(
    await screen.findByText(/^The timers changed, so it was not dropped/),
  ).toBeVisible();
  expect(sent(calls, ABANDON)).toEqual([]);
  await keepIt(user);
  expect(screen.getByText("7:00")).toBeVisible();
  expect(box(melt)).toBeChecked();
  await user.click(button("Drop this cook"));
  await user.click(button("Yes, drop it"));
  expect(await screen.findByText("Dropped.")).toBeVisible();
});

test("a refused timer says why in the words of a cook", async () => {
  const { user } = await open({
    [READ]: withTimer("12:03"),
    [PAUSE]: refuse(422, "Cook session is not yours"),
  });
  await user.click(button("Pause Boil"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /^It was not done\. Cook is not yours$/,
  );
});

test("a cook session removed elsewhere stops here too", async () => {
  const { user } = await open({
    [READ]: inTurn(withTimer("12:03"), refuse(404, "Cook session not found")),
    [PAUSE]: refuse(404, "Cook session not found"),
  });
  await user.click(button("Pause Boil"));
  expect(await screen.findByText("Dropped.")).toBeVisible();
  expect(screen.getByText(/It has since been removed/)).toBeVisible();
  expect(screen.queryByRole("region", { name: "Timers" })).toBeNull();
});

test("an older reply replaces nothing", async () => {
  let answer!: (reply: object) => void;
  const { user } = await open({
    [READ]: withTimer("12:03"),
    [PAUSE]: () => new Promise((resolve) => (answer = resolve)),
    [CHECK]: { ...progress(4, step("s1")), timers: [] },
  });
  await user.click(button("Pause Boil"));
  await user.click(box(melt));
  expect(await screen.findByText("No timers.")).toBeVisible();
  await act(async () => answer(timed(2, [paused])));
  expect(screen.getByText("No timers.")).toBeVisible();
  expect(box(melt)).toBeChecked();
});

test.each([
  ["and shows it", session({ timers: [timer()], read_at: at("12:10") })],
  ["when it cannot look again", lost],
])("a timer that finished while pressed says so, %s", async (_, reply) => {
  const { user } = await open({
    [READ]: inTurn(session({ timers: [timer()], read_at: at("12:09") }), reply),
    [PAUSE]: refuse(409, {
      code: "wrong_state",
      message: "Nothing changed, because this timer is overdue.",
      timer_id: "t1",
      status: "overdue",
    }),
  });
  await user.click(button("Pause Boil"));
  expect(await screen.findByText(/this timer is overdue/)).toBeVisible();
  expect(screen.queryByText(/No answer came/)).toBeNull();
  if (reply === lost)
    expect(await screen.findByText(/may be out of date/)).toBeVisible();
  else expect(await screen.findByText("Boil is done")).toBeVisible();
});

test("returning to the page keeps or reports an unsaved check", async () => {
  const { calls, user } = await open({
    [READ]: inTurn(
      withTimer("12:03"),
      session({ version: 2, checks_version: 1, timers: [paused] }),
      session({ version: 3, state: "abandoned", checks_version: 1 }),
    ),
    [CHECK]: inTurn(refuse(422, "Bad"), lost),
  });
  await user.click(box(melt));
  await screen.findByRole("button", { name: "Save checks again" });
  show("hidden");
  expect(sent(calls, READ)).toHaveLength(1);
  show("visible");
  expect(await screen.findByText("7:00 · paused")).toBeVisible();
  expect(unsaved()).toHaveTextContent(
    "Not saved yet: Check “Melt it” in Mash, 1 of 2.",
  );
  expect(conflict()).toBeNull();
  show("visible");
  expect(
    await screen.findByText(
      "This cook was already dropped. This was not saved: Check “Melt it” in Mash, 1 of 2.",
    ),
  ).toBeVisible();
  expect(JSON.stringify(sessionStorage)).not.toContain("cook-session");
  // It is closed, so there is nothing left to look for.
  show("visible");
  expect(sent(calls, READ)).toHaveLength(3);
});

test("a failed look says the progress may be old", async () => {
  const { user } = await open({ [READ]: inTurn(session(), lost, session()) });
  show("visible");
  expect(await screen.findByText(/may be out of date/)).toBeVisible();
  await user.click(button("Try again"));
  await waitFor(() =>
    expect(screen.queryByText(/may be out of date/)).toBeNull(),
  );
});

test("abandoning after a timer started elsewhere asks again", async () => {
  setClock("12:03");
  const { calls, user } = await open({
    [ABANDON]: moved(timed(2, [timer()])),
  });
  await user.click(button("Drop this cook"));
  await user.click(button("Yes, drop it"));
  expect(
    await screen.findByText(/^The timers changed, so it was not dropped/),
  ).toBeVisible();
  await keepIt(user);
  expect(screen.getByText("7:00")).toBeVisible();
  expect(sent(calls, ABANDON)).toHaveLength(1);
  expect(button("Drop this cook")).toBeEnabled();
});

test("timers stay on screen across dishes and formats", async () => {
  setClock("12:03");
  const drawn = {
    ...mash,
    document: { ...mash.document, engineering: graph },
    engineering_inputs: [],
  };
  const { user } = await open({
    [READ]: session(
      {
        timers: [
          timer({ action: { scope_id: "one", action_id: "melt" } }),
          timer({ id: "t2", label: "Rest", action: null }),
        ],
      },
      { dishes: [dish("one", drawn), dish("two", drawn)] },
    ),
  });
  const both = () => {
    const list = within(screen.getByRole("region", { name: "Timers" }));
    expect(list.getAllByText("7:00")).toHaveLength(2);
    expect(
      list.getByText("Melt in Mash, 1 of 2", { ignore: "option" }),
    ).toBeVisible();
    expect(button("Pause Boil, Melt in Mash, 1 of 2")).toBeVisible();
  };
  both();
  await user.click(button(/^Mash, 2 of 2/));
  both();
  await user.click(screen.getByRole("tab", { name: "Diagram" }));
  both();
});

test("a late timer reply reaches no other account or cook session", async () => {
  let answer!: (reply: object) => void;
  const { user, unmount, props } = await open({
    [READ]: withTimer("12:03"),
    [PAUSE]: () => new Promise((resolve) => (answer = resolve)),
  });
  await user.click(button("Pause Boil"));
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => answer(timed(2, [paused])));
  expect(screen.getByText("7:00")).toBeVisible();
  unmount();
  serve({ "GET /cook-sessions/other": session({ id: "other" }) });
  renderPanel(
    <Around>
      <CookSession id="other" {...props} />
    </Around>,
  );
  expect(await screen.findByText("No timers.")).toBeVisible();
});

/** A browser that grants every request until `deny` is set. */
function wakeLock() {
  const locks: Array<{ released: boolean; drop: () => void }> = [];
  const state = { deny: false, locks, held: () => 0, request: vi.fn() };
  state.held = () => locks.filter((lock) => !lock.released).length;
  state.request = vi.fn(async () => {
    if (state.deny) throw new Error("denied");
    const listeners: Array<() => void> = [];
    const lock = {
      released: false,
      addEventListener: (_: string, listener: () => void) =>
        listeners.push(listener),
      release: async () => lock.drop(),
      drop: () => {
        if (lock.released) return;
        lock.released = true;
        listeners.forEach((listener) => listener());
      },
    };
    locks.push(lock);
    return lock;
  });
  Object.defineProperty(navigator, "wakeLock", {
    configurable: true,
    value: { request: state.request },
  });
  return state;
}
/** The tab, which keeps the wake choice while cook sessions open and close. */
function Tab() {
  const [keepAwake, setKeepAwake] = useState(true);
  const [id, setId] = useState<string | null>("k");
  const cooking = useCooking();
  return id ? (
    <CookingContext.Provider value={{ ...cooking, keepAwake, setKeepAwake }}>
      <CookSession
        key={id}
        id={id}
        onOpenRecipe={vi.fn()}
        onList={() => setId(null)}
        onMissing={vi.fn()}
        onEnded={vi.fn()}
        onClose={vi.fn()}
      />
    </CookingContext.Provider>
  ) : (
    <button onClick={() => setId("other")}>Open another</button>
  );
}
async function cookInTab(routes: Record<string, unknown> = {}) {
  setClock("12:03");
  const calls = serve({
    [READ]: session({ timers: [timer()] }),
    "GET /cook-sessions/other": session({ id: "other" }),
    ...routes,
  });
  const view = renderPanel(
    <Around>
      <Tab />
    </Around>,
  );
  await screen.findByText(/^Started /);
  const user = userEvent.setup();
  const another = async () => {
    await user.click(button("Cooking now"));
    await user.click(button("Open another"));
    await screen.findByText(/^Started /);
  };
  return { calls, user, another, ...view };
}
const awake = () => button("Keep screen awake").getAttribute("aria-pressed");

test("cooking asks for the wake lock once and respects a refusal", async () => {
  const wake = wakeLock();
  const { user, another } = await cookInTab({
    [PAUSE]: timed(2, [paused]),
    "POST /cook-sessions/k/pause": timed(3, [paused], {
      paused_at: at("12:03"),
    }),
  });
  await screen.findByText("The screen is staying awake.");
  expect(awake()).toBe("true");
  await user.click(button("Pause Boil"));
  await user.click(button("Pause cooking"));
  await screen.findByText("Cooking is paused");
  expect([wake.request.mock.calls.length, wake.held()]).toEqual([1, 1]);
  await another();
  await screen.findByText("The screen is staying awake.");
  expect([wake.request.mock.calls.length, wake.held()]).toEqual([2, 1]);
});

test.each(["deny", "lose", "turn off"])(
  "the tab does not ask again after this: %s",
  async (how) => {
    const wake = wakeLock();
    wake.deny = how === "deny";
    const { user, another } = await cookInTab();
    if (how === "deny") await screen.findByText(/could not be kept awake/);
    else await screen.findByText("The screen is staying awake.");
    if (how === "lose") act(() => wake.locks[0].drop());
    if (how === "turn off") await user.click(button("Keep screen awake"));
    expect(awake()).toBe("false");
    show("visible");
    await another();
    expect(awake()).toBe("false");
    expect([wake.request.mock.calls.length, wake.held()]).toEqual([1, 0]);
    wake.deny = false;
    await user.click(button("Keep screen awake"));
    await screen.findByText("The screen is staying awake.");
    expect(wake.held()).toBe(1);
  },
);

test("a wake denial leaves timers and checks working", async () => {
  wakeLock().deny = true;
  const { user } = await cookInTab({
    [CHECK]: { ...progress(2, step("s1")), timers: [timer()] },
    [PAUSE]: timed(3, [paused], { checks: [step("s1")], checks_version: 2 }),
  });
  await screen.findByText(/could not be kept awake/);
  expect(screen.getByText("7:00")).toBeVisible();
  await user.click(box(melt));
  await user.click(button("Pause Boil"));
  expect(await screen.findByText("7:00 · paused")).toBeVisible();
  expect(box(melt)).toBeChecked();
});

test("leaving or abandoning anywhere releases the lock", async () => {
  const wake = wakeLock();
  const held = () => waitFor(() => expect(wake.held()).toBe(1));
  const left = await cookInTab();
  await held();
  left.unmount();
  expect(wake.held()).toBe(0);
  const here = await cookInTab({
    [ABANDON]: timed(2, [], { state: "abandoned" }),
  });
  await held();
  await here.user.click(button("Drop this cook"));
  await here.user.click(button("Yes, drop it"));
  await screen.findByText("Dropped.");
  expect(wake.held()).toBe(0);
  here.unmount();
  await cookInTab({
    [READ]: inTurn(session(), session({ version: 2, state: "abandoned" })),
  });
  await held();
  show("visible");
  await screen.findByText("Dropped.");
  expect(wake.held()).toBe(0);
  expect(wake.request).toHaveBeenCalledTimes(3);
});

test("unavailable timer and wake controls say why", async () => {
  await cookInTab({
    [READ]: inTurn(session(), session({ version: 2, state: "abandoned" })),
  });
  expect(button("Keep screen awake")).toBeDisabled();
  expect(button("Keep screen awake")).toHaveAttribute("aria-pressed", "false");
  expect(
    screen.getByText(/browser cannot keep the screen awake/),
  ).toBeVisible();
  show("visible");
  await screen.findByText("Dropped.");
  expect(
    screen.queryByRole("button", { name: /timer|Pause|awake/i }),
  ).toBeNull();
  expect(screen.queryByRole("region", { name: "Timers" })).toBeNull();
});

const recordedMeal = {
  id: "record",
  cook_session_id: "k",
  created_at: "2026-12-23T18:00:00+00:00",
  recorded_by: "mia",
  meal_name: null,
  deducted: true,
  expansion: { complete: true, problem: null },
  scopes: [
    {
      ...scope("one"),
      dish_title: "Mash",
      dish_number: 1,
      lines: [],
      fresh: [],
      output: null,
    },
  ],
};
const recordedBy = {
  cook_record_id: "record",
  cook_records: [{ id: "record", scope_ids: ["one", "two"] }],
};

test("a cook session recorded elsewhere shows its record", async () => {
  const { user } = await open({
    [READ]: inTurn(
      session(),
      session({ version: 2, state: "completed", ...recordedBy }),
    ),
    [CHECK]: refuse(409, {
      code: "already_closed",
      message: "Closed",
      state: "completed",
    }),
    "GET /cook-records/meals/record": recordedMeal,
  });
  await user.click(box(melt));
  expect(
    await screen.findByText(/^mia finished Mash, 1 of 2 on Wednesday/),
  ).toBeVisible();
  expect(screen.getByText(/was already recorded/)).toHaveTextContent(
    "This was not saved: Check “Melt it” in Mash, 1 of 2.",
  );
  expect(screen.getByText("Recorded.")).toBeVisible();
  expect(document.body).not.toHaveTextContent(/dropped/i);
  expect(screen.queryAllByRole("checkbox")).toEqual([]);
  expect(screen.queryByRole("link", { name: "Finish" })).toBeNull();
});

test("a record that cannot be read yet can be asked for again", async () => {
  const done = session({
    version: 2,
    state: "completed",
    ...recordedBy,
  });
  const { user } = await open({
    [READ]: done,
    "GET /cook-records/meals/record": inTurn(lost, recordedMeal),
  });
  await user.click(await screen.findByRole("button", { name: "Try again" }));
  expect(
    await screen.findByText(/^mia finished Mash, 1 of 2 on Wednesday/),
  ).toBeVisible();
});

test("an unsaved check does not stop Finish", async () => {
  const { user } = await open({ [CHECK]: lost });
  await user.click(box(melt));
  await screen.findByRole("button", { name: "Save checks again" });
  expect(screen.getByRole("link", { name: "Finish" })).toHaveAttribute(
    "href",
    "/cooking/k/finish",
  );
});

test("abandoning keeps a recorded part on screen", async () => {
  const cook_records = [{ id: "record", scope_ids: ["one"] }];
  const { calls, user } = await open({
    [READ]: session({ version: 2, cook_records }),
    "GET /cook-records/meals/record": recordedMeal,
    "POST /cook-sessions/k/abandon": {
      ...progress(3),
      state: "abandoned",
      cook_records,
    },
  });
  const record = await screen.findByRole("region", {
    name: "What was recorded",
  });
  expect(
    await within(record).findByText(/^mia finished Mash, 1 of 2 on Wednesday/),
  ).toBeVisible();
  expect(button(/^Mash, 1 of 2 · .* checked · Recorded$/)).toBeVisible();
  // The page opens on what is not recorded yet. A recorded part can still be checked.
  expect(screen.getByRole("heading", { name: "Mash, 2 of 2" })).toBeVisible();
  await user.click(button(/^Mash, 1 of 2/));
  expect(screen.getByText(/You can go on checking it/)).toBeVisible();
  expect(box(melt)).toBeEnabled();
  await user.click(button("Drop this cook"));
  expect(screen.getByRole("dialog")).toHaveTextContent(
    "What you recorded stays recorded",
  );
  await user.click(button("Yes, drop it"));
  expect(
    await screen.findByText("Nothing else was taken from stock."),
  ).toBeVisible();
  expect(screen.getByText("Dropped.").parentElement).toHaveTextContent(
    /What was recorded stays recorded.*The rest was not recorded\./,
  );
  expect(
    screen.getByRole("region", { name: "What was recorded" }),
  ).toBeVisible();
  expect(sent(calls, "POST /cook-sessions/k/abandon")).toHaveLength(1);
});

test("a part recorded elsewhere stops abandoning until the cook has seen it", async () => {
  const cook_records = [{ id: "record", scope_ids: ["one"] }];
  const { calls, user } = await open({
    [READ]: session(),
    "GET /cook-records/meals/record": recordedMeal,
    "POST /cook-sessions/k/abandon": moved({
      ...progress(2),
      checks_version: 1,
      cook_records,
    }),
  });
  await user.click(button("Drop this cook"));
  await user.click(button("Yes, drop it"));
  expect(
    await screen.findByText(
      /^The recorded parts changed, so it was not dropped/,
    ),
  ).toBeVisible();
  await keepIt(user);
  expect(
    await screen.findByRole("region", { name: "What was recorded" }),
  ).toBeVisible();
  expect(sent(calls, "POST /cook-sessions/k/abandon")).toHaveLength(1);
});

// Schedules

const SCHEDULE = "PUT /cook-sessions/k/schedule";
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
/** A schedule of plating alone, saved at this version. */
const planned = (version: number, over: Partial<Schedule> = {}): Schedule => ({
  version,
  saved_at: at("12:00"),
  from_at: at("12:00"),
  mode: "start_now",
  ready_by_at: null,
  time_zone: "UTC",
  plating_minutes: "5",
  equipment_answers: [],
  conflicts: [],
  unclear_task_ids: [],
  takes_turns: [],
  preview_digest: "digest",
  start_at: at("12:00"),
  finish_at: at("12:05"),
  latest_start_at: null,
  earliest_finish_at: null,
  late_minutes: null,
  slack_minutes: null,
  outcome: null,
  estimate: false,
  dishes: [],
  tasks: [],
  ...over,
});
/** Progress in which a schedule was last saved at `schedule_version`. */
const scheduled = (
  version: number,
  schedule_version: number | null,
  over: object = {},
) => timed(version, [], { schedule_version, ...over });
const madeAt = (version: number, over: Partial<Schedule> = {}) => ({
  ...scheduled(version, version),
  schedule: planned(version, over),
});
const plan = () => screen.getByRole("region", { name: "Finish together" });
const planText = (text: string | RegExp) =>
  waitFor(() => expect(plan()).toHaveTextContent(text));
const plating = () => screen.getByLabelText(/Plating time/);

test("without a schedule the questions are open", async () => {
  const { calls, user } = await open({
    [SCHEDULE]: madeAt(2, { plating_minutes: "7" }),
  });
  expect(button("Save plan")).toBeVisible();
  expect(plating()).toHaveValue("0");
  await user.click(screen.getByLabelText("Be ready by a time"));
  await user.click(button("Save plan"));
  expect(plan()).toHaveTextContent("Give the date and time to be ready by.");
  expect(sent(calls, SCHEDULE)).toEqual([]);
  const target = screen.getByLabelText("Ready by");
  await user.type(target, "2027-01-02T00:15");
  await user.clear(plating());
  await user.type(plating(), "7");
  await user.click(button("Save plan"));
  await screen.findByText("The plan is saved.");
  expect(sent(calls, SCHEDULE).map((call) => call.body)).toEqual([
    {
      operation_id: expect.any(String),
      version: 1,
      mode: "ready_by",
      // The same wall clock, read by this device.
      ready_by_at: new Date(2027, 0, 2, 0, 15).toISOString(),
      time_zone: zone,
      equipment_answers: [],
      plating_minutes: "7",
    },
  ]);
  expect(plating()).toHaveValue("7");
  expect(plan()).toHaveTextContent("Start at 12:00 PM to be ready at 12:05 PM");
});

test("plating minutes are sent as typed", async () => {
  const { calls, user } = await open({
    [SCHEDULE]: refuse(422, "Use nonnegative minutes, such as 5 or 1/2"),
  });
  await user.clear(plating());
  await user.type(plating(), "1 1/2 ");
  await user.click(button("Save plan"));
  await planText("Use nonnegative minutes, such as 5 or 1/2");
  // Without its space this would be five and a half.
  expect(sent(calls, SCHEDULE)[0].body).toMatchObject({
    plating_minutes: "1 1/2",
  });
});

test("a failed save keeps the input and the checks usable", async () => {
  const { calls, user } = await open({
    [SCHEDULE]: inTurn(
      refuse(422, "Use nonnegative plating minutes, such as 5 or 1/2"),
      lost,
      madeAt(2, { plating_minutes: "2" }),
    ),
    // The repeated save returns its first reply, so the screen looks for anything newer.
    [READ]: inTurn(
      session(),
      session({ version: 3, schedule: planned(2), checks: [step("s1")] }),
    ),
    [CHECK]: { ...progress(3, step("s1")), schedule_version: 2 },
  });
  await user.clear(plating());
  await user.type(plating(), "x");
  await user.click(button("Save plan"));
  await planText("It was not done. Use nonnegative plating minutes");
  expect(plating()).toHaveValue("x");
  expect(plan()).toHaveTextContent("Plan the times");
  await user.clear(plating());
  await user.type(plating(), "2");
  await user.click(button("Save plan"));
  await planText("No answer came, so it may or may not have been done.");
  expect(plating()).toHaveValue("2");
  expect(plan()).toHaveTextContent("Plan the times");
  expect(box(melt)).toBeEnabled();
  expect(button("Start timer")).toBeInTheDocument();
  await user.click(button("Save plan"));
  await screen.findByText("The plan is saved.");
  const [, second, third] = sent(calls, SCHEDULE).map((call) => call.body);
  expect(third).toEqual(second);
  await user.click(box(melt));
  await waitFor(() => expect(box(melt)).toBeChecked());
});

test("a schedule is sent again after an unrelated change", async () => {
  const { calls, user } = await open({
    [SCHEDULE]: inTurn(
      moved({ ...progress(4, step("s1")), paused_at: at("12:03") }),
      moved({
        ...progress(6, step("s1")),
        cook_records: [{ id: "r", scope_ids: ["two"] }],
      }),
      { ...madeAt(7), checks: [step("s1")], checks_version: 4 },
    ),
    "GET /cook-records/meals/r": refuse(404),
  });
  await user.click(button("Save plan"));
  await screen.findByText("The plan is saved.");
  expect([versions(calls, SCHEDULE), keys(calls, SCHEDULE)]).toEqual([
    [1, 4, 6],
    3,
  ]);
});

test("another device's schedule is shown before the cook replaces it", async () => {
  const theirs = planned(2, { finish_at: at("12:30") });
  const { calls, user } = await open({
    [READ]: inTurn(session(), session({ version: 2, schedule: theirs })),
    [SCHEDULE]: inTurn(moved(scheduled(2, 2)), madeAt(3)),
  });
  await user.clear(plating());
  await user.type(plating(), "9");
  await user.click(button("Save plan"));
  await screen.findByText(
    /^The plan changed in the meantime, so yours was not saved/,
  );
  await planText("to be ready at 12:30 PM");
  expect(plating()).toHaveValue("9");
  expect(versions(calls, SCHEDULE)).toEqual([1]);
  await user.click(button("Save a new plan"));
  await planText("to be ready at 12:05 PM");
  expect(versions(calls, SCHEDULE)).toEqual([1, 2]);
  expect(sent(calls, SCHEDULE)[1].body.plating_minutes).toBe("9");
});

test("a newer schedule replaces the one on screen", async () => {
  const { user } = await open({
    [READ]: inTurn(
      session({ version: 2, schedule: planned(2) }),
      refuse(503),
      session({
        version: 4,
        schedule: planned(3, { finish_at: at("12:30") }),
        checks: [step("s1")],
      }),
    ),
    [CHECK]: { ...progress(4, step("s1")), schedule_version: 3 },
  });
  await planText("to be ready at 12:05 PM");
  await user.click(box(melt));
  await planText(
    "The plan changed, and the newest one is not on this page yet.",
  );
  expect(plan()).not.toHaveTextContent("12:05 PM");
  await screen.findByText(/The progress shown may be out of date/);
  await user.click(button("Load the plan"));
  await planText("to be ready at 12:30 PM");
});

test("a read overtaken by a later reply is made again", async () => {
  let answer!: (reply: object) => void;
  const theirs = planned(2, { finish_at: at("12:30") });
  const { calls, user } = await open({
    [READ]: inTurn(
      session(),
      () => new Promise((resolve) => (answer = resolve)),
      session({ version: 3, schedule: theirs, checks: [step("s1")] }),
    ),
    [CHECK]: inTurn(moved(scheduled(2, 2)), {
      ...progress(3, step("s1")),
      schedule_version: 2,
    }),
  });
  await user.click(box(melt));
  await waitFor(() => expect(sent(calls, CHECK)).toHaveLength(2));
  await user.click(button("Save plan"));
  expect(plan()).toHaveTextContent("Load it before you replace it.");
  await act(async () => answer(session({ version: 2, schedule: theirs })));
  await planText("to be ready at 12:30 PM");
  expect(sent(calls, READ)).toHaveLength(3);
});

test("a part recorded since the save is marked in the schedule", async () => {
  const boil = {
    id: "one:action:boil",
    scope_id: "one",
    kind: "action" as const,
    line_id: "boil",
    label: "Boil",
    cue: null,
    equipment: null,
    temperature: null,
    optional: false,
    depends_on: [],
    active_minutes: "5",
    passive_minutes: "0",
    start_at: at("12:00"),
    finish_at: at("12:05"),
    started_at: null,
    completed_at: null,
    behind_minutes: "0",
    reason: null,
  };
  await open({
    [READ]: session({
      version: 3,
      schedule: planned(2, { tasks: [boil] }),
      cook_records: [{ id: "r", scope_ids: ["one"] }],
    }),
    "GET /cook-records/meals/r": refuse(404),
  });
  expect(plan()).toHaveTextContent("FinishedBoil");
});

/** Two dishes whose melting needs the same pan, which overlaps until it is answered. */
const melts = ["one:action:melt", "two:action:melt"];
const clash = {
  cause: "same_tool" as const,
  task_ids: melts,
  dish_ids: ["one", "two"],
  start_at: at("12:00"),
  finish_at: at("12:05"),
};
const turns = {
  task_ids: melts,
  tool: "Small pan",
  use: "exclusive" as const,
  temperature: null,
};
const withPans = (over: object) =>
  session(over, {
    dishes: ["one", "two"].map((id) =>
      dish(id, {
        ...mash,
        document: { ...mash.document, engineering: graph },
      }),
    ),
  });
const oneAtATime = () => screen.getByRole("radio", { name: /^One at a time/ });
const saveAnswers = () => button("Save answers and plan again");

test("a new target keeps the answers and an answer keeps the target", async () => {
  const target = {
    mode: "ready_by" as const,
    ready_by_at: at("23:00"),
    time_zone: "Asia/Calcutta",
    plating_minutes: "7",
  };
  const { calls, user } = await open({
    [READ]: withPans({
      version: 2,
      schedule: planned(2, { ...target, conflicts: [clash] }),
    }),
    [SCHEDULE]: inTurn(
      madeAt(3, { ...target, equipment_answers: [turns] }),
      madeAt(4, { equipment_answers: [turns] }),
    ),
  });
  await user.click(oneAtATime());
  await user.click(saveAnswers());
  await screen.findByText("The plan is saved.");
  expect(sent(calls, SCHEDULE)[0].body).toEqual({
    operation_id: expect.any(String),
    version: 2,
    ...target,
    equipment_answers: [turns],
  });
  expect(plan()).toHaveTextContent("Saved answer: one at a time.");
  await user.click(screen.getByText("Change the plan"));
  await user.click(screen.getByLabelText("Start now"));
  await user.click(button("Save a new plan"));
  await waitFor(() => expect(sent(calls, SCHEDULE)).toHaveLength(2));
  expect(sent(calls, SCHEDULE)[1].body).toMatchObject({
    version: 3,
    mode: "start_now",
    equipment_answers: [turns],
  });
});

test("a refused answer stays, and cooking goes on", async () => {
  const theirs = planned(4, {
    conflicts: [clash],
    plating_minutes: "9",
    equipment_answers: [
      { ...turns, task_ids: ["one:action:melt", "two:action:rest"] },
    ],
  });
  const { calls, user } = await open({
    [READ]: inTurn(
      withPans({ version: 2, schedule: planned(2, { conflicts: [clash] }) }),
      withPans({ version: 4, schedule: theirs, checks: [step("s1")] }),
    ),
    [CHECK]: { ...progress(3, step("s1")), schedule_version: 2 },
    [SCHEDULE]: inTurn(
      refuse(422, "Answer once for the same actions"),
      moved({ ...scheduled(4, 4), checks: [step("s1")], checks_version: 3 }),
      madeAt(5, { equipment_answers: [turns] }),
    ),
  });
  expect(plan()).toHaveTextContent("You can cook without answering.");
  await user.click(oneAtATime());
  await user.click(saveAnswers());
  await planText("Answer once for the same actions");
  expect(oneAtATime()).toBeChecked();
  expect(plan()).toHaveTextContent("Your choice below is not saved yet.");
  // Cooking needs no answer.
  await user.click(box(melt));
  await waitFor(() => expect(sent(calls, CHECK)).toHaveLength(1));
  // Another device saved a schedule meanwhile. It is shown, and the cook decides.
  await user.click(saveAnswers());
  await screen.findByText(/^The plan changed in the meantime/);
  await waitFor(() => expect(plan()).toHaveTextContent("Your other answers"));
  expect(sent(calls, SCHEDULE)).toHaveLength(2);
  expect(
    screen.getAllByRole("radio", { name: /^One/, checked: true }),
  ).toHaveLength(2);
  await user.click(saveAnswers());
  await screen.findByText("The plan is saved.");
  expect(sent(calls, SCHEDULE)[2].body).toMatchObject({
    version: 4,
    plating_minutes: "9",
    equipment_answers: [turns, theirs.equipment_answers[0]],
  });
  expect(plan()).not.toHaveTextContent("not saved yet");
});

test("late replies and closed cook sessions show no answers", async () => {
  let answer!: (reply: object) => void;
  const asking = withPans({
    version: 2,
    schedule: planned(2, { conflicts: [clash] }),
  });
  const { user, unmount, props } = await open({
    [READ]: asking,
    [SCHEDULE]: () => new Promise((resolve) => (answer = resolve)),
  });
  await user.click(oneAtATime());
  await user.click(saveAnswers());
  await planText("Saving…");
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => answer(madeAt(3, { equipment_answers: [turns] })));
  expect(plan()).toHaveTextContent("No answer is saved.");
  expect(screen.queryByText("The plan is saved.")).toBeNull();
  unmount();
  for (const state of ["abandoned", "completed"] as const) {
    serve({
      [READ]: inTurn(
        asking,
        withPans({ version: 3, state, schedule: planned(2) }),
      ),
      [SCHEDULE]: refuse(409, {
        code: "already_closed",
        message: "Closed",
        state,
      }),
    });
    const view = renderPanel(
      <Around>
        <CookSession id="k" {...props} />
      </Around>,
    );
    await user.click(await screen.findByRole("radio", { name: /^One/ }));
    await user.click(saveAnswers());
    await waitFor(() =>
      expect(screen.queryByRole("radio", { name: /^One/ })).toBeNull(),
    );
    expect(screen.getByText(/already (recorded|dropped)/)).toBeVisible();
    view.unmount();
  }
});

test("late replies and closed cook sessions show no schedule form", async () => {
  let answer!: (reply: object) => void;
  const { user, unmount, props } = await open({
    [SCHEDULE]: () => new Promise((resolve) => (answer = resolve)),
  });
  await user.click(button("Save plan"));
  await planText("Saving…");
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => answer(madeAt(2)));
  expect(plan()).toHaveTextContent("Plan the times");
  expect(screen.queryByText("The plan is saved.")).toBeNull();
  unmount();
  for (const state of ["abandoned", "completed"] as const) {
    serve({
      [READ]: inTurn(
        session(),
        session({ version: 3, state, schedule: planned(2) }),
      ),
      [SCHEDULE]: refuse(409, {
        code: "already_closed",
        message: "Closed",
        state,
      }),
    });
    const view = renderPanel(
      <Around>
        <CookSession id="k" {...props} />
      </Around>,
    );
    await user.click(await screen.findByRole("button", { name: "Save plan" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Finish together" }),
      ).toBeNull(),
    );
    expect(screen.getByText(/already (recorded|dropped)/)).toBeVisible();
    view.unmount();
  }
});

// Guided cooking

const BOIL = "one:action:boil";
const TASKS = `POST /cook-sessions/k/tasks/${encodeURIComponent(BOIL)}`;
const boil = (over: Partial<ScheduledTask> = {}): ScheduledTask => ({
  id: BOIL,
  scope_id: "one",
  kind: "action",
  line_id: "boil",
  label: "Boil",
  cue: null,
  equipment: null,
  temperature: null,
  optional: false,
  depends_on: [],
  active_minutes: "5",
  passive_minutes: "0",
  start_at: at("12:00"),
  finish_at: at("12:05"),
  started_at: null,
  completed_at: null,
  behind_minutes: "0",
  reason: null,
  ...over,
});
const said = (over: Partial<TaskProgress> = {}): TaskProgress => ({
  task_id: BOIL,
  started_at: null,
  completed_at: null,
  delay_minutes: "0",
  added_active_minutes: "0",
  added_passive_minutes: "0",
  ...over,
});
const started = { started_at: at("12:00") };
/** The reply to a task action, or a read when given to `session`. */
const guided = (
  version: number,
  task: Partial<ScheduledTask> = {},
  report: Partial<TaskProgress> | null = task,
) => ({
  version,
  checks_version: 1,
  guidance: "guided" as const,
  schedule_version: version,
  schedule: planned(version, { tasks: [boil(task)] }),
  task_progress: report ? [said(report)] : [],
});
const reply = (...given: Parameters<typeof guided>) => ({
  ...progress(given[0]),
  ...guided(...given),
});
/** A refusal names the newest plan without returning it. */
const refused = (...given: Parameters<typeof guided>) => {
  const { schedule, ...now } = reply(...given);
  expect(schedule).toBeTruthy();
  return moved(now);
};
const taskButton = (text: string) => button(`${text} Boil, Mash, 1 of 2`);
const guidedSwitch = () =>
  screen.getByRole("checkbox", { name: "Guided cooking" });

test("a press meant for Pause stops nothing", async () => {
  const ACKNOWLEDGE = TIMERS + "/t1/acknowledge";
  const { calls, user } = await open({
    [READ]: withTimer("12:03"),
    [ACKNOWLEDGE]: timed(2, []),
  });
  const pause = button("Pause Boil");
  // It finishes at the moment the cook presses Pause, which is one element with Stop.
  setClock("12:10");
  await screen.findByText("Boil is done", undefined, { timeout: 3000 });
  expect(button("Stop Boil")).toBe(pause);
  await user.click(pause);
  expect(sent(calls, ACKNOWLEDGE)).toEqual([]);
  expect(button("Stop Boil")).toBeVisible();
  setClock("12:11");
  await user.click(pause);
  expect(await screen.findByText("No timers.")).toBeVisible();
  expect(sent(calls, ACKNOWLEDGE)).toHaveLength(1);
});

test("a double press starts a task once", async () => {
  setClock("12:00");
  const over = { ...started, completed_at: at("12:04") };
  const { calls, user } = await open({
    [READ]: session(guided(2, {}, null)),
    [TASKS + "/start"]: reply(3, started),
    [TASKS + "/complete"]: reply(4, over),
  });
  await user.click(taskButton("Start"));
  const done = await screen.findByRole("button", { name: /^Done Boil/ });
  expect(done).toHaveFocus();
  await user.click(done);
  expect(sent(calls, TASKS + "/complete")).toEqual([]);
  setClock("12:04");
  await user.click(done);
  await planText("12:00 PM to 12:05 PMDone");
  // The same button takes it back, so a double press must not do that either.
  expect(done).toHaveFocus();
  expect(done).toHaveAccessibleName("Undo done Boil, Mash, 1 of 2");
  await user.click(done);
  expect(calls.filter((call) => call.path.includes("/tasks/"))).toHaveLength(2);
  expect(versions(calls, TASKS + "/complete")).toEqual([3]);
});

test("a guidance switch keeps the wake lock and focus", async () => {
  const wake = wakeLock();
  const plannedAt = { schedule: planned(2, { tasks: [boil()] }) };
  const { calls, user } = await cookInTab({
    [READ]: session({ version: 2, checks: [step("s1")], ...plannedAt }),
    [CHECK]: inTurn(
      { ...scheduled(3, 2), checks: [step("s1")], guidance: "guided" },
      { ...scheduled(4, 2), checks: [step("s1")] },
    ),
  });
  await screen.findByText("The screen is staying awake.");
  expect(screen.queryByRole("button", { name: /^Start Boil/ })).toBeNull();
  await user.click(guidedSwitch());
  await screen.findByRole("button", { name: /^Start Boil/ });
  expect(guidedSwitch()).toBeChecked();
  expect(guidedSwitch()).toHaveFocus();
  expect(box(melt)).toBeChecked();
  await user.click(guidedSwitch());
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: /^Start Boil/ })).toBeNull(),
  );
  expect(guidedSwitch()).toHaveFocus();
  expect(plan()).toHaveTextContent("Boil");
  expect([wake.request.mock.calls.length, wake.held()]).toEqual([1, 1]);
  expect(
    sent(calls, CHECK).map(({ body }) => [body.version, body.guidance]),
  ).toEqual([
    [2, "guided"],
    [3, "self_paced"],
  ]);
});

test("a refused task action is sent or offered again", async () => {
  setClock("12:00");
  const START = TASKS + "/start";
  // Another device reported another task, so this start still holds.
  const { calls, user, unmount } = await open({
    [READ]: inTurn(session(guided(2, {}, null)), session(guided(4, started))),
    [START]: inTurn(refused(3, {}, null), reply(4, started)),
  });
  await user.click(taskButton("Start"));
  await planText("12:00 PM to 12:05 PMRunning");
  expect(versions(calls, START)).toEqual([2, 3]);
  unmount();
  // Here it had started this very task.
  const theirs = { started_at: at("11:58"), start_at: at("11:58") };
  const again = await open({
    [READ]: inTurn(session(guided(2, {}, null)), session(guided(3, theirs))),
    [START]: refused(3, theirs),
  });
  await again.user.click(taskButton("Start"));
  await screen.findByText(/^“Boil” had changed in the meantime/);
  await planText("11:58 AM to 12:05 PMRunning");
  expect(versions(again.calls, START)).toEqual([2]);
});

test("a delay counts from the plan on screen, and once", async () => {
  setClock("12:00");
  const DELAY = TASKS + "/delay";
  const longer = { delay_minutes: "10" };
  const newer = { start_at: at("12:20"), finish_at: at("12:25") };
  const { calls, user } = await open({
    [READ]: inTurn(
      session(guided(2, {}, null)),
      session(guided(3, newer, null)),
      session(guided(4, newer, longer)),
    ),
    [DELAY]: inTurn(refused(3, newer, null), lost, reply(4, newer, longer)),
  });
  await user.click(taskButton("Delay"));
  const field = () => screen.queryByLabelText("Start later by (min)");
  await user.type(field()!, "10");
  await user.click(taskButton("Save delay"));
  // The minutes wait beside the newer plan for the cook.
  await planText("12:20 PM to 12:25 PM");
  expect(
    screen.getByRole("heading", { name: "Finish together" }),
  ).toHaveFocus();
  expect(field()).toHaveValue("10");
  expect(plan()).toHaveTextContent(
    "This delay is not in the plan, which has changed.",
  );
  expect(plan()).not.toHaveTextContent("Delay you reported");
  expect(sent(calls, DELAY)).toHaveLength(1);
  // The next one gets no answer, and is never shown as saved until it is.
  await user.click(taskButton("Save delay"));
  await planText("No answer came, so it may or may not have been done.");
  expect(plan()).not.toHaveTextContent("Delay you reported");
  await user.click(taskButton("Save delay"));
  await planText("Delay you reported: 10 minutes later start.");
  await screen.findByText("The delay of “Boil” is saved. It counts once.");
  expect(field()).toBeNull();
  const [first, second, third] = sent(calls, DELAY).map((call) => call.body);
  expect([first.version, second.version]).toEqual([2, 3]);
  expect(third).toEqual(second);
});

test("a delay that did arrive is not added again from a newer screen", async () => {
  setClock("12:00");
  const DELAY = TASKS + "/delay";
  const longer = { delay_minutes: "10" };
  const { calls, user } = await open({
    [READ]: inTurn(
      session(guided(2, {}, null)),
      session(guided(3, {}, longer)),
    ),
    [DELAY]: inTurn(lost, reply(3, {}, longer)),
  });
  await user.click(taskButton("Delay"));
  await user.type(screen.getByLabelText("Start later by (min)"), "10");
  await user.click(taskButton("Save delay"));
  await planText("No answer came");
  show("visible");
  await planText("Delay you reported: 10 minutes later start.");
  await user.click(taskButton("Save delay"));
  await screen.findByText("The delay of “Boil” is saved. It counts once.");
  const [first, second] = sent(calls, DELAY).map((call) => call.body);
  expect(second).toEqual(first);
});

test("a repeated action that was taken back since says so", async () => {
  setClock("12:00");
  const DELAY = TASKS + "/delay";
  const longer = { delay_minutes: "10" };
  const { calls, user, unmount } = await open({
    [READ]: inTurn(
      session(guided(2, {}, null)),
      session(guided(3, {}, longer)),
      session(guided(4, {}, null)),
    ),
    [DELAY]: inTurn(lost, reply(3, {}, longer), reply(5, {}, longer)),
    [TASKS + "/undo"]: reply(4, {}, null),
  });
  await user.click(taskButton("Delay"));
  await user.type(screen.getByLabelText("Start later by (min)"), "10");
  await user.click(taskButton("Save delay"));
  await planText("No answer came");
  show("visible");
  await planText("Delay you reported");
  setClock("12:01");
  await user.click(taskButton("Undo delay"));
  await waitFor(() => expect(plan()).not.toHaveTextContent("Delay you"));
  // The first request is repeated, and its reply is older than the undo.
  await user.click(taskButton("Save delay"));
  await screen.findByText(/had been saved, and was changed again since/);
  expect(screen.queryByText(/It counts once/)).toBeNull();
  expect(screen.getByLabelText("Start later by (min)")).toHaveValue("10");
  await user.click(taskButton("Save delay"));
  await planText("Delay you reported: 10 minutes later start.");
  expect(versions(calls, DELAY)).toEqual([2, 2, 4]);
  expect(keys(calls, DELAY)).toBe(2);
  unmount();

  setClock("12:00");
  const START = TASKS + "/start";
  const again = await open({
    [READ]: inTurn(
      session(guided(2, {}, null)),
      session(guided(3, started)),
      session(guided(4, {}, null)),
    ),
    [START]: inTurn(lost, reply(3, started), reply(5, started)),
    [TASKS + "/undo"]: reply(4, {}, null),
  });
  await again.user.click(taskButton("Start"));
  await planText("No answer came");
  show("visible");
  await planText("Running");
  setClock("12:01");
  await again.user.click(taskButton("Undo start"));
  await waitFor(() => expect(plan()).not.toHaveTextContent("Running"));
  setClock("12:02");
  await again.user.click(taskButton("Start"));
  await screen.findByText(/had been saved, and was changed again since/);
  expect(plan()).not.toHaveTextContent("Running");
  await again.user.click(taskButton("Start"));
  await planText("Running");
  expect(versions(again.calls, START)).toEqual([2, 2, 4]);
});

test("a late reply shows no task progress elsewhere", async () => {
  let answer!: (reply: object) => void;
  const { user, unmount, props } = await open({
    [READ]: session(guided(2, {}, null)),
    [TASKS + "/start"]: () => new Promise((resolve) => (answer = resolve)),
  });
  await user.click(taskButton("Start"));
  await planText("Sending…");
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => answer(reply(3, started)));
  expect(plan()).not.toHaveTextContent("Running");
  unmount();
  serve({
    "GET /cook-sessions/other": session({
      id: "other",
      ...guided(2, {}, null),
    }),
  });
  renderPanel(
    <Around>
      <CookSession id="other" {...props} />
    </Around>,
  );
  await planText("12:00 PM to 12:05 PM");
  expect(plan()).not.toHaveTextContent("Running");
});

test("closed cook sessions offer no guidance and no task actions", async () => {
  for (const state of ["abandoned", "completed"] as const) {
    const { user, unmount } = await open({
      [READ]: inTurn(
        session(guided(2, {}, null)),
        session({ ...guided(3, {}, null), state }),
      ),
      [TASKS + "/start"]: refuse(409, {
        code: "already_closed",
        message: "Closed",
        state,
      }),
    });
    await user.click(taskButton("Start"));
    await screen.findByText(/^(Recorded|Dropped)\.$/);
    expect(
      screen.queryByRole("region", { name: "Finish together" }),
    ).toBeNull();
    unmount();
  }
});

// Finish together

const goesOn = () => {
  show("hidden");
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  show("visible");
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
};
const title = () => screen.getByRole("heading", { name: "Finish together" });
/** Asked for by 6 in the evening, with nothing more to know. */
const evening = {
  ...{ mode: "ready_by" as const, ready_by_at: at("18:00") },
  ...{ time_zone: "America/New_York", plating_minutes: "5" },
  equipment_answers: [turns],
};

test("the schedule is found once", async () => {
  setClock("11:00");
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  const routes = {
    [READ]: inTurn(
      session({ version: 2, schedule: planned(2) }),
      session({ version: 3, schedule: planned(3) }),
    ),
  };
  const { unmount } = await open(routes, "/cooking/k#schedule");
  expect(title()).toHaveFocus();
  expect(scroll).toHaveBeenCalledTimes(1);
  title().blur();
  goesOn();
  await screen.findByText(/^The plan changed/);
  expect(title()).not.toHaveFocus();
  expect(scroll).toHaveBeenCalledTimes(1);
  unmount();
  // Someone who pressed something meanwhile stays where they are.
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => (answer = resolve));
  serve({ [READ]: () => answered.then(() => session()) });
  const props = { ...{ onOpenRecipe: vi.fn(), onList: vi.fn() }, onMissing };
  renderPanel(
    <Around address="/cooking/k#schedule">
      <CookSession id="k" {...props} onEnded={vi.fn()} onClose={vi.fn()} />
    </Around>,
  );
  fireEvent.pointerDown(document.body);
  // Replies wait while a finger is down.
  fireEvent.pointerUp(document.body);
  act(answer);
  await screen.findByText(/^Started /);
  expect(title()).not.toHaveFocus();
  expect(scroll).toHaveBeenCalledTimes(1);
});
const onMissing = vi.fn();

test("a mark elsewhere is not another schedule", async () => {
  setClock("12:00");
  const theirs = planned(4, { ready_by_at: at("20:00"), mode: "ready_by" });
  let now = session(guided(2, {}, null));
  const { user } = await open({ [READ]: () => now });
  expect(plan()).not.toHaveTextContent(/changed/);
  await user.click(screen.getByText("Change the plan"));
  await user.clear(plating());
  await user.type(plating(), "9");
  now = session(guided(3, started));
  goesOn();
  await planText(
    "The times changed, because of what someone marked on a task.",
  );
  now = session({ ...guided(4, started), schedule: theirs });
  goesOn();
  await planText("The plan changed. Someone saved another one.");
  expect(plating()).toHaveValue("9");
  expect(plan()).toHaveTextContent("What you typed is not saved yet.");
});

test("planning again keeps the request", async () => {
  setClock("18:40");
  const { calls, user } = await open({
    [READ]: session({
      version: 2,
      schedule: planned(2, { ...evening, tasks: [boil()] }),
    }),
    [SCHEDULE]: inTurn(
      moved(scheduled(3, 2)),
      madeAt(4, { ...evening, finish_at: at("19:20"), late_minutes: "50" }),
    ),
  });
  await planText("The time of this plan has passed");
  await user.click(button("Plan the rest again"));
  await planText("50 minutes late.");
  expect(sent(calls, SCHEDULE)[1].body).toEqual({
    ...{ operation_id: expect.any(String), version: 3 },
    ...evening,
  });
});

test("resuming plans the rest again", async () => {
  setClock("12:30");
  const paused_at = at("12:01");
  const { user } = await open({
    [READ]: session({
      ...{ version: 2, schedule: planned(2, { tasks: [boil()] }) },
      paused_at,
    }),
    "POST /cook-sessions/k/resume": madeAt(3, {
      ...{ finish_at: at("12:35"), start_at: at("12:30") },
    }),
  });
  await planText(
    "The times are planned again when you press “Resume cooking”.",
  );
  expect(plan()).not.toHaveTextContent(/passed/);
  await user.click(button("Resume cooking"));
  await planText("to be ready at 12:35 PM");
  expect(button("Pause cooking")).toBeVisible();
});

test("a schedule without an answer is sent again", async () => {
  const { calls, user } = await open({
    [SCHEDULE]: inTurn(lost, madeAt(2)),
    [READ]: inTurn(session(), session({ version: 2, schedule: planned(2) })),
  });
  await user.click(button("Save plan"));
  await planText("No answer came, so it may or may not have been done.");
  await user.click(button("Save plan"));
  await planText("The plan is saved.");
  const [first, second] = sent(calls, SCHEDULE).map(({ body }) => body);
  expect(second).toEqual(first);
  // The form closes, and the focus stays beside the plan.
  expect(screen.getByText("Change the plan").closest("summary")).toHaveFocus();
});

test("the cook ends while the schedule is open", async () => {
  for (const [state, words] of [
    ["completed", /^Recorded\.$/],
    ["abandoned", /^Dropped\.$/],
  ] as const) {
    const { user, unmount } = await open({
      [READ]: inTurn(
        session({ version: 2, schedule: planned(2) }),
        session({ version: 3, state, schedule: planned(2) }),
      ),
    });
    await user.click(screen.getByText("Change the plan"));
    await user.click(plating());
    expect(plating()).toHaveFocus();
    goesOn();
    expect(await screen.findByText(words)).toBeVisible();
    expect(
      screen.queryByRole("region", { name: "Finish together" }),
    ).toBeNull();
    expect(screen.getByRole("heading", { name: /^Cooking / })).toHaveFocus();
    unmount();
  }
});

test("guided cooking without a schedule", async () => {
  await open({ [READ]: session({ guidance: "guided" }) });
  expect(guidedSwitch()).toBeChecked();
  expect(plan()).toHaveTextContent(
    "Save a plan first to be guided through its tasks.",
  );
  expect(screen.queryByRole("list", { name: /^Tasks/ })).toBeNull();
});

test("an Undo that takes long", async () => {
  setClock("12:01");
  const slow = held();
  const { calls, user } = await open({
    [READ]: session(guided(2, started)),
    [TASKS + "/undo"]: slow.route,
  });
  await user.click(taskButton("Undo start"));
  const working = button("Undoing… Boil, Mash, 1 of 2");
  expect(working).toHaveTextContent("Undoing…");
  expect(plan()).toHaveTextContent("12:00 PM to 12:05 PMRunning");
  await user.click(working);
  await user.click(taskButton("Done"));
  expect(calls.filter(({ path }) => path.includes("/tasks/"))).toHaveLength(1);
  await slow.answer(reply(3, {}, null));
  await waitFor(() => expect(plan()).not.toHaveTextContent("Running"));
});

test("offline", async () => {
  const { calls, user } = await open({ [READ]: session(guided(2, {}, null)) });
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  act(() => void window.dispatchEvent(new Event("offline")));
  await planText("There is no connection, so this plan may be old.");
  await user.click(taskButton("Start"));
  await user.click(button("Plan the rest again"));
  expect(
    screen.getAllByText("There is no connection, so nothing was sent."),
  ).toHaveLength(2);
  expect(plan()).toHaveTextContent("Boil");
  expect(calls.filter(({ method }) => method !== "GET")).toEqual([]);
  online.mockRestore();
});

test("each state of the schedule", async () => {
  setClock("12:00");
  // Loading, before the cook is known.
  let answer: () => unknown = () => new Promise(() => {});
  serve({ [READ]: () => answer() });
  const props = { ...{ onOpenRecipe: vi.fn(), onList: vi.fn() }, onMissing };
  const { unmount } = renderPanel(
    <Around>
      <CookSession id="k" {...props} onEnded={vi.fn()} onClose={vi.fn()} />
    </Around>,
  );
  expect(screen.getByText(/^Loading/)).toBeVisible();
  expect(screen.queryByRole("region", { name: "Finish together" })).toBeNull();
  unmount();
  // Empty, and then a failed read of a cook that is on screen.
  answer = () => session();
  await open({ [READ]: () => answer() });
  expect(plan()).toHaveTextContent("Plan the times");
  expect(button("Save plan")).toBeVisible();
  answer = lost;
  goesOn();
  await planText("The server gave no answer, so what you see here may be old.");
  answer = () =>
    session({ version: 2, schedule: planned(2, { tasks: [boil()] }) });
  goesOn();
  await planText("Start at 12:00 PM to be ready at 12:05 PM");
  expect(plan()).not.toHaveTextContent("may be old");
  answer = lost;
  goesOn();
  await planText("The server gave no answer, so this plan may be old.");
  expect(plan()).toHaveTextContent("Boil");
});

test("a save without an answer that a read finds is settled", async () => {
  // The first plan, and then another time on top of it.
  const mine = (version: number, plating_minutes: string) =>
    session({
      version,
      schedule: planned(version, { plating_minutes, time_zone: zone }),
    });
  let now = session();
  const { calls, user } = await open({
    [SCHEDULE]: inTurn(lost, lost, madeAt(4)),
    [READ]: () => now,
  });
  await user.click(button("Save plan"));
  await planText("No answer came, so it may or may not have been done.");
  now = mine(2, "0");
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  goesOn();
  await planText("The plan is saved.");
  // The cook may read elsewhere by now, so the page does not scroll to it.
  expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
  expect(screen.getByText("Change the plan").closest("summary")).toHaveFocus();
  expect(plan()).not.toHaveTextContent(/No answer came|Someone|not saved yet/);
  await user.click(screen.getByText("Change the plan"));
  await user.clear(plating());
  await user.type(plating(), "9.0");
  expect(plan()).not.toHaveTextContent("The plan is saved.");
  await user.click(button("Save a new plan"));
  await planText("No answer came, so it may or may not have been done.");
  now = mine(3, "9");
  goesOn();
  await planText("The plan is saved.");
  expect(plan()).not.toHaveTextContent(/No answer came|Someone/);
  expect(sent(calls, SCHEDULE)).toHaveLength(2);
});

test("what was said of a save goes when it is no longer so", async () => {
  let now = session();
  const { user } = await open({
    [READ]: () => now,
    [SCHEDULE]: madeAt(2),
  });
  const save = button("Save plan");
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  await user.click(save);
  await planText("The plan is saved.");
  // The answer to a press shows its plan.
  expect(focus).toHaveBeenLastCalledWith();
  expect(screen.getByText("Change the plan").closest("summary")).toHaveFocus();
  now = session({
    version: 3,
    schedule: planned(3, { plating_minutes: "7" }),
  });
  goesOn();
  await planText("The plan changed. Someone saved another one.");
  expect(plan()).not.toHaveTextContent("The plan is saved.");
});

test("a refused plan leaves the focus in its section", async () => {
  const slow = held();
  const { user } = await open({
    [READ]: inTurn(session({ version: 2, schedule: planned(2) }), slow.route),
    [SCHEDULE]: moved(scheduled(3, 3)),
  });
  await user.click(button("Plan the rest again"));
  await planText("the newest one is not on this page yet");
  expect(title()).toHaveFocus();
  await slow.answer(session({ version: 3, schedule: planned(3) }));
  await planText("yours was not saved");
  expect(title()).toHaveFocus();
});

test("a mark that a reply told of before its plan", async () => {
  const theirs = guided(3, started);
  const { user } = await open({
    [READ]: inTurn(session(guided(2, {}, null)), session(theirs)),
    [CHECK]: {
      ...progress(3, step("s1")),
      ...{ task_progress: theirs.task_progress, schedule_version: 3 },
      guidance: "guided",
    },
  });
  await user.click(box(melt));
  await planText(
    "The times changed, because of what someone marked on a task.",
  );
});

// The page as a cook in chef mode reads it

/** One dish of mash for two, cooked for four. */
const forTwo = { ...mash.document, servings: 2, engineering: graph };
const alone = {
  scopes: [scope("one")],
  dishes: [dish("one", { ...mash, document: forTwo, engineering_inputs: [] })],
};
const place = () => screen.getByRole("heading", { level: 2, name: /^Mash/ });
const drop = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(button("Drop this cook"));
  await user.click(button("Yes, drop it"));
};

test("the words in chef mode", async () => {
  const read = { source_text: "50 g butter", unresolved: ["soft"] };
  const [part] = alone.dishes;
  const document = {
    ...forTwo,
    ingredients: [{ id: "i1", text: "50 g butter", interpretation: read }],
  };
  await open(
    { [READ]: session({}, { ...alone, dishes: [{ ...part, document }] }) },
    undefined,
    undefined,
    "chef",
  );
  expect(screen.getByText("For 4 servings")).toBeVisible();
  expect(screen.getByText(/^Started/)).toHaveTextContent(
    /^Started Dec 23, 2026, \d+:00\s[AP]M by alice\. It follows/,
  );
  // One dish is no choice, and needs no number.
  expect(screen.queryByRole("group", { name: "Dish or batch" })).toBeNull();
  expect(box("Step 2 of Mash: Rest it")).not.toBeChecked();
  expect(box("Ingredient 1 of Mash: 50 g butter")).toHaveAccessibleName(
    /Plan: 100 g butter/,
  );
  expect(screen.getByText("Check this yourself")).toBeVisible();
  expect(button("Cooking now")).toBeVisible();
  for (const each of window.document.querySelectorAll("[aria-label]"))
    expect(each.getAttribute("aria-label")).not.toMatch(/session|scale/i);
  expect(window.document.body).not.toHaveTextContent(
    /session|scale|revision|interpretation/i,
  );
});

test("opens on the first dish still to record, and stays there", async () => {
  const made = (...scope_ids: string[]) => ({
    cook_records: [{ id: "record", scope_ids }],
  });
  const { user } = await open({
    [READ]: inTurn(
      session(made("one")),
      session({ version: 2, ...made("one", "two") }),
    ),
    "GET /cook-records/meals/record": recordedMeal,
  });
  expect(place()).toHaveTextContent("Mash, 2 of 2");
  const words = "You can go on checking it. That changes no stock.";
  expect(screen.queryByText(words, { exact: false })).toBeNull();
  show("visible");
  expect(await screen.findByText(words, { exact: false })).toBeVisible();
  expect(place()).toHaveTextContent("Mash, 2 of 2");
  expect(button("Mash, 2 of 2 · 0 of 3 checked · Recorded")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await user.click(button(/^Mash, 1 of 2/));
  expect(place()).toHaveTextContent("Mash, 1 of 2");
});

test.each(["chef", "dev"] as const)(
  "the tabs and their options in %s mode",
  async (mode) => {
    const dev = mode === "dev";
    const drawn = { ...alone.dishes[0], dish_id: "two" };
    const rice = dish("three", { ...mash, title: "Rice" });
    const { user } = await open(
      {
        [READ]: session(
          {},
          {
            scopes: [scope("one"), scope("two"), scope("three", "Rice")],
            dishes: [alone.dishes[0], drawn, rice],
          },
        ),
      },
      undefined,
      undefined,
      mode,
    );
    const tab = (name: string) => screen.getByRole("tab", { name });
    expect(tab("Recipe")).toHaveAttribute("aria-selected", "true");
    await user.click(tab("Diagram"));
    const options = button("Diagram options");
    expect(options).toHaveAttribute("aria-expanded", String(dev));
    if (!dev) await user.click(options);
    expect(options).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("group", { name: /layout/i })).toBeVisible();
    // The lines with their checks stand below the diagram.
    const drawing = window.document.querySelector("[data-ingredient-control]")!;
    expect(
      drawing.compareDocumentPosition(box(melt)) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await user.click(button(/^Mash, 2 of 2/));
    expect(tab("Diagram")).toHaveAttribute("aria-selected", "true");
    await user.click(button(/^Rice/));
    expect(screen.queryByRole("tab")).toBeNull();
    expect(box("Step 1 of Rice: Melt it")).toBeVisible();
    await user.click(button(/^Mash, 1 of 2/));
    expect(tab("Diagram")).toHaveAttribute("aria-selected", "true");
  },
);

test("a tab without storage says so, also in a conflict", async () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Full");
  });
  const { user } = await open({
    [CHECK]: inTurn(lost, changed(2, step("s2"))),
  });
  const words = "This tab cannot keep a copy if you leave before it saves.";
  await user.click(box(melt));
  await user.click(
    await screen.findByRole("button", { name: "Save checks again" }),
  );
  await waitFor(() => expect(conflict()).toHaveTextContent(words));
  expect(conflict()).toHaveTextContent("Another device changed this cook.");
  // The box waits, and keeps the focus it may have.
  expect(box(melt)).toHaveAttribute("aria-disabled", "true");
  await user.click(box(melt));
  expect(box(melt)).not.toBeChecked();
});

test.each([
  ["dropped", "abandoned"],
  ["recorded", "completed"],
] as const)(
  "a reload after the cook was %s names the check",
  async (word, state) => {
    const first = await open({ [CHECK]: lost });
    await first.user.click(box(rest));
    await screen.findByRole("button", { name: "Save checks again" });
    first.unmount();
    // The same request again is the only way to learn whether it had arrived.
    const { calls } = await open({
      [READ]: session({ version: 2, state }),
      [CHECK]: refuse(409, {
        code: "already_closed",
        message: "Closed",
        state,
      }),
    });
    expect(
      await screen.findByText(
        `This cook was already ${word}. This was not saved: Check “Rest it” in Mash, 1 of 2.`,
      ),
    ).toBeVisible();
    expect(sent(calls, CHECK).map(({ body }) => body)).toEqual([
      sent(first.calls, CHECK)[0].body,
    ]);
    expect(JSON.stringify(sessionStorage)).not.toContain("cook-session");
  },
);

test("a change while the page loads", async () => {
  const cooks = [{ id: "k", version: 2 }] as ReturnType<
    typeof useCooking
  >["cooks"];
  const { calls } = await open(
    {
      [READ]: inTurn(session(), session({ version: 2, checks: [step("s2")] })),
    },
    undefined,
    { cooks },
  );
  await waitFor(() => expect(box(rest)).toBeChecked());
  expect(sent(calls, READ)).toHaveLength(2);
});

test("a cook that ended while the page loads", async () => {
  await open(
    {
      [READ]: inTurn(session(), session({ version: 2, state: "abandoned" })),
    },
    undefined,
    { cooks: [] },
  );
  expect(await screen.findByText("Dropped.")).toBeVisible();
});

test("a read without an answer is asked again", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await open({
    [READ]: inTurn(
      session(),
      lost,
      lost,
      session({ version: 2, checks: [step("s2")] }),
    ),
  });
  show("visible");
  expect(await screen.findByText(/may be out of date/)).toHaveTextContent(
    "The progress shown may be out of date. The server gave no answer.",
  );
  expect(box(rest)).not.toBeChecked();
  await act(() => vi.advanceTimersByTimeAsync(POLL_MS + 100));
  expect(screen.getByText(/may be out of date/)).toBeVisible();
  button("Try again").focus();
  await act(() => vi.advanceTimersByTimeAsync(POLL_MS + 100));
  expect(screen.queryByText(/may be out of date/)).toBeNull();
  expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  expect(box(rest)).toBeChecked();
});

test("a read that hangs is given up, so what Sam does still comes", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const hangs = held();
  await open({
    [READ]: inTurn(
      session(),
      hangs.route,
      session({ version: 2, checks: [step("s2")] }),
    ),
  });
  show("visible");
  await act(() => vi.advanceTimersByTimeAsync(ANSWER_MS - 100));
  expect(screen.queryByText(/may be out of date/)).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(200));
  expect(screen.getByText(/may be out of date/)).toHaveTextContent(
    "The progress shown may be out of date. The server gave no answer.",
  );
  await act(() => vi.advanceTimersByTimeAsync(POLL_MS + 100));
  expect(screen.queryByText(/may be out of date/)).toBeNull();
  expect(box(rest)).toBeChecked();
});

test("a save that takes long is not cut off", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const saves = held();
  const { calls } = await open({ [CHECK]: saves.route });
  fireEvent.click(box(melt));
  await act(() => vi.advanceTimersByTimeAsync(ANSWER_MS + 100));
  expect(sent(calls, CHECK)).toHaveLength(1);
  await saves.answer(session({ checks_version: 2, checks: [step("s1")] }));
  expect(
    screen.queryByRole("button", { name: "Save checks again" }),
  ).toBeNull();
  expect(box(melt)).toBeChecked();
});

test("the title takes the focus when the cook ends under an unsaved check", async () => {
  const { user } = await open({
    [READ]: inTurn(session(), session({ version: 2, state: "abandoned" })),
    [CHECK]: lost,
  });
  await user.click(box(melt));
  (await screen.findByRole("button", { name: "Save checks again" })).focus();
  show("visible");
  expect(await screen.findByText("Dropped.")).toBeVisible();
  expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
});

test("a check on its way takes no room until that lasts", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const slow = held();
  const { user } = await open({ [CHECK]: slow.route });
  await user.click(box(melt));
  const line = within(box(melt).closest("li")!);
  // It is read aloud at once, but the lines below stay where they are.
  expect(line.getByText("Not saved yet")).toHaveClass("sr-only");
  await act(() => vi.advanceTimersByTimeAsync(1100));
  expect(line.getByText("Not saved yet")).not.toHaveClass("sr-only");
  await slow.answer(progress(2, step("s1")));
  expect(line.queryByText("Not saved yet")).toBeNull();
});

test("a refused drop says so where it was pressed", async () => {
  const { calls, user } = await open({
    [ABANDON]: inTurn(
      refuse(422, "Not of this cook session"),
      lost,
      timed(2, [], { state: "abandoned" }),
    ),
  });
  await drop(user);
  const question = () => within(screen.getByRole("dialog"));
  expect(await question().findByRole("alert")).toHaveTextContent(
    /^It was not dropped\. Not of this cook$/,
  );
  await user.click(button("Yes, drop it"));
  await waitFor(() =>
    expect(question().getByRole("alert")).toHaveTextContent(
      "No answer came, so it may or may not have been dropped. Press “Yes, drop it” again to make sure.",
    ),
  );
  await user.click(button("Yes, drop it"));
  expect(await screen.findByText("Dropped.")).toBeVisible();
  const [, second, third] = sent(calls, ABANDON).map(({ body }) => body);
  expect(third).toEqual(second);
});

test("a timer that Sam starts while the question is open stops the drop", async () => {
  setClock("12:03");
  const { calls, user } = await open({
    [READ]: inTurn(
      session(),
      session({ version: 2, checks_version: 1, timers: [timer()] }),
    ),
  });
  await user.click(button("Drop this cook"));
  show("visible");
  await screen.findByText("7:00");
  await user.click(button("Yes, drop it"));
  expect(
    await screen.findByText(/^The timers changed, so it was not dropped/),
  ).toBeVisible();
  expect(sent(calls, ABANDON)).toEqual([]);
});

test("a drop waits for a check", async () => {
  const slow = held();
  const { user } = await open({ [CHECK]: slow.route });
  await user.click(box(melt));
  const pressed = button("Drop this cook");
  expect(pressed).toHaveAttribute("aria-disabled", "true");
  expect(pressed).toHaveAccessibleDescription(
    "Wait until your check is saved.",
  );
  await user.click(pressed);
  expect(screen.queryByRole("dialog")).toBeNull();
  await slow.answer(progress(2, step("s1")));
  expect(pressed).not.toHaveAttribute("aria-disabled", "true");
  expect(pressed).not.toHaveAccessibleDescription();
  await user.click(pressed);
  expect(screen.getByRole("dialog")).toBeVisible();
});

test("a drop names the check that it gives up", async () => {
  const { user } = await open({
    [CHECK]: refuse(422, "Bad"),
    [ABANDON]: timed(2, [], { state: "abandoned" }),
  });
  await user.click(box(melt));
  await screen.findByRole("button", { name: "Save checks again" });
  await drop(user);
  expect(
    await screen.findByText(
      "Nothing was taken from stock. This was not saved: Check “Melt it” in Mash, 1 of 2.",
    ),
  ).toBeVisible();
});

test("Stop is silent here before the server answers", async () => {
  const slow = held();
  const silence = vi.fn();
  const { user } = await open(
    {
      [READ]: withTimer("12:11"),
      [TIMERS + "/t1/acknowledge"]: slow.route,
    },
    undefined,
    { silence },
  );
  expect(screen.getByText("Boil is done")).toBeVisible();
  await user.click(button("Stop Boil"));
  expect(silence).toHaveBeenCalledTimes(1);
  expect(silence).toHaveBeenCalledWith("t1");
  await slow.answer(timed(2, []));
  expect(await screen.findByText("No timers.")).toBeVisible();
});

test("a sleeping device is said to make no sound, only while a timer runs", async () => {
  const words = "This device makes no sound while it sleeps";
  const { user } = await open({
    [READ]: withTimer("12:03"),
    [PAUSE]: timed(2, [paused]),
  });
  expect(screen.getByText(words)).toBeVisible();
  await user.click(button("Pause Boil"));
  await screen.findByText("7:00 · paused");
  expect(screen.queryByText(words)).toBeNull();
});

test.each([
  ["Recorded.", { state: "completed", ...recordedBy }],
  ["Dropped.", { state: "abandoned" }],
  [
    "mia took this cook back.",
    {
      state: "completed",
      ...recordedBy,
      undone: { undone_by: "mia", cook_session_id: "copy" },
    },
  ],
] as const)("an ended cook says first: %s", async (words, over) => {
  await open({
    [READ]: session({
      version: 2,
      checks: [step("s1")],
      timers: [timer()],
      ...(over as Partial<StoredCookSession>),
    }),
    "GET /cook-records/meals/record": recordedMeal,
  });
  const first = screen.getByText(words);
  const line = screen.getByText(/Melt it/).closest("li")!;
  expect(line).toHaveTextContent("Melt it · Checked");
  expect(within(line).getByText("1.")).not.toHaveAttribute(
    "aria-hidden",
    "true",
  );
  expect(
    first.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(screen.queryAllByRole("checkbox")).toEqual([]);
  for (const name of ["Timers", "Finish together"])
    expect(screen.queryByRole("region", { name })).toBeNull();
  expect(screen.queryByRole("link", { name: "Finish" })).toBeNull();
  expect(screen.queryByRole("button", { name: /Drop/ })).toBeNull();
  if ("undone" in over)
    expect(screen.getByRole("link", { name: "Go on with it" })).toHaveAttribute(
      "href",
      "/cooking/copy/finish",
    );
});

test("a cook that was taken back still shows what was recorded, as undone", async () => {
  await open({
    [READ]: session({
      version: 2,
      state: "completed",
      ...recordedBy,
      undone: { undone_by: "mia", cook_session_id: "copy" },
    } as Partial<StoredCookSession>),
    "GET /cook-records/meals/record": recordedMeal,
  });
  const record = screen.getByRole("region", {
    name: "What was recorded, now undone",
  });
  expect(
    within(record).getByRole("heading", {
      name: "What was recorded, now undone",
    }),
  ).toBeVisible();
  expect(
    await within(record).findByText(/^mia finished Mash, 1 of 2 on Wednesday/),
  ).toBeVisible();
  // It comes between what became of the cook and its lines, and nothing in it can be pressed.
  const follows = (first: Element, next: Element) =>
    first.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING;
  expect(
    follows(screen.getByText("mia took this cook back."), record),
  ).toBeTruthy();
  expect(follows(record, screen.getByText(/Melt it/))).toBeTruthy();
  expect(within(record).queryAllByRole("button")).toEqual([]);
  expect(within(record).queryAllByRole("link")).toEqual([]);
  expect(screen.queryByText("What was recorded")).toBeNull();
});

test("a page that never loaded can be asked for again", async () => {
  serve({ [READ]: inTurn(lost, session()) });
  const nothing = vi.fn();
  renderPanel(
    <Around>
      <CookSession
        id="k"
        onOpenRecipe={nothing}
        onList={nothing}
        onMissing={nothing}
        onEnded={nothing}
        onClose={nothing}
      />
    </Around>,
  );
  expect(await screen.findByText("The server gave no answer.")).toBeVisible();
  await userEvent.click(button("Try again"));
  expect(await screen.findByText(/^Started/)).toBeVisible();
});

// Several things at once

/** Checks both steps, of which the first has no answer yet, and reloads. */
async function keptSave() {
  const first = await open({ [CHECK]: lost });
  await first.user.click(box(melt));
  await screen.findByRole("button", { name: "Save checks again" });
  first.unmount();
  return sent(first.calls, CHECK)[0].body;
}
const dropButton = () => button("Drop this cook");

test("while a reload repeats a check nothing can replace it", async () => {
  await keptSave();
  const slow = held();
  const { calls, user } = await open({
    [READ]: session({ version: 2, checks: [step("s2")] }),
    [CHECK]: slow.route,
  });
  expect(box(melt)).toBeChecked();
  expect(box(melt).closest("label")).toHaveTextContent("Not saved yet");
  await user.click(box(rest));
  expect(box(rest)).toBeChecked();
  expect(dropButton()).toHaveAttribute("aria-disabled", "true");
  expect(sent(calls, CHECK)).toHaveLength(1);
  await slow.answer(changed(2, step("s2")));
  expect(conflict()).toHaveTextContent("Check “Melt it” in Mash, 1 of 2");
  expect(dropButton()).not.toHaveAttribute("aria-disabled", "true");
});

test("a repeat after a reload that gets no answer either is no conflict", async () => {
  const body = await keptSave();
  const { calls, user } = await open({
    // It has not arrived, and Sam checked the other step.
    [READ]: session({ version: 2, checks: [step("s2")] }),
    [CHECK]: inTurn(lost, changed(2, step("s2")), {
      ...progress(3, step("s1"), step("s2")),
    }),
  });
  const again = await screen.findByRole("button", {
    name: "Save checks again",
  });
  expect(unsaved()).toHaveTextContent("The server gave no answer.");
  expect(conflict()).toBeNull();
  expect(screen.queryByText(/Failed to fetch/)).toBeNull();
  await user.click(again);
  await waitFor(() => expect(conflict()).toBeVisible());
  expect(sent(calls, CHECK).map((call) => call.body)).toEqual([body, body]);
  await user.click(button("Apply my changes again"));
  await waitFor(() => expect(conflict()).toBeNull());
  expect(box(melt)).toBeChecked();
  expect(box(rest)).toBeChecked();
});

test("a check that had arrived is saved after a reload, also without an answer", async () => {
  await keptSave();
  await open({
    [READ]: session({ version: 2, checks: [step("s1")] }),
    [CHECK]: lost,
  });
  await waitFor(() => expect(screen.queryByText(/Not saved yet/)).toBeNull());
  expect(box(melt)).toBeChecked();
  expect(screen.queryByText(/another device/i)).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("one slow check does not make the next one loud", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const slow = held();
  await open({ [CHECK]: slow.route });
  const said = () =>
    screen.queryByRole("region", { name: "Checks that are not saved" });
  fireEvent.click(box(melt));
  expect(said()).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(2100));
  expect(said()).toHaveTextContent("Not saved yet: Check “Melt it”");
  await slow.answer(progress(2, step("s1")));
  expect(said()).toBeNull();
  fireEvent.click(box(rest));
  expect(said()).toBeNull();
  await slow.answer(progress(3, step("s1"), step("s2")));
});

test("a refused drop says so after its question was closed", async () => {
  const slow = held();
  const { user } = await open({ [ABANDON]: slow.route });
  await drop(user);
  await keepIt(user);
  await slow.answer(refuse(422, "Bad"));
  expect(screen.getByRole("alert")).toHaveTextContent(
    "It was not dropped. Bad",
  );
  await user.click(dropButton());
  expect(screen.queryByText("It was not dropped. Bad")).toBeNull();
});

test("a check made while the drop is on its way is named", async () => {
  const slow = held();
  const { user } = await open({ [ABANDON]: slow.route, [CHECK]: held().route });
  await drop(user);
  await keepIt(user);
  await user.click(box(rest));
  await slow.answer(timed(2, [], { state: "abandoned" }));
  expect(await screen.findByText("Dropped.")).toBeVisible();
  expect(
    screen.getByText(
      /may not have been saved: Check “Rest it” in Mash, 1 of 2/,
    ),
  ).toBeVisible();
});

test("an ended cook is not out of date", async () => {
  const { user } = await open({
    [READ]: inTurn(session(), lost),
    [CHECK]: refuse(409, {
      code: "already_closed",
      message: "Closed",
      state: "abandoned",
    }),
  });
  await user.click(box(melt));
  expect(await screen.findByText("Dropped.")).toBeVisible();
  expect(screen.queryByText(/may be out of date/)).toBeNull();
});
