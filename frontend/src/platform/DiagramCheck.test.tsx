import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "./App";
import { doubtsOf } from "./diagramCheck/doubts";
import {
  ACTIONS,
  conflictOf,
  drawnBy,
  listOf,
  NEVER,
  ORDER,
  reviewOf,
  sauce,
  SHARED,
  sharedBase,
} from "./diagramCheck/review.fixture";
import type { Review } from "./diagramCheck/review";
import { clearPrivateDrafts } from "./draftStorage";
import { held, inTurn, lost, refuse, sent, serve } from "./fakeServer";

const DRAFT = "/engineering-conversions/d1";
const CHEF = { "GET /preferences/interface": { version: 1, mode: "chef" } };
beforeEach(() => sessionStorage.setItem("platform-token", "alice"));
afterEach(() => {
  clearPrivateDrafts();
  vi.restoreAllMocks();
});

/** Opens the check of the draft that the server has. A route given here replaces the usual one. */
function open(review: Review, routes: Record<string, unknown> = {}) {
  window.history.replaceState(null, "", "/recipes/r1/diagram/d1");
  const calls = serve({
    ...CHEF,
    "GET /recipes/r1": sauce(),
    "GET /recipes/r1/engineering-conversions": listOf(),
    ["GET " + DRAFT]: review,
    ...routes,
  });
  return { calls, user: userEvent.setup(), ...render(<App />) };
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = (name: string | RegExp) => userEvent.click(button(name));
const loaded = () => screen.findByRole("region", { name: "Step by step" });
/** The part of the page about one step. */
const step = (n: number) =>
  within(document.getElementById("step-s" + n) as HTMLElement);
const address = () => window.location.pathname;
const alerts = () =>
  screen.queryAllByRole("alert").map((each) => each.textContent);
const warn = (
  kind: "reading" | "allocation" | "dependency" | "duration" | "yield",
  field: string,
  message: string,
) => ({ kind, field, message, subject: "" });
const refusal = (code: string, more = {}) =>
  refuse(409, { code, message: "Refused", ...more });
/** Leaves step 3 without what it waited for, and nothing is saved. */
async function changeStep3() {
  await press("Change what step 3 happens after");
  await press("Remove step 2 from what step 3 happens after");
}

test("each step stands beside what the diagram does in it", async () => {
  open(reviewOf());
  await loaded();
  expect(step(1).getByText("Melt 60 g butter with salt.")).toBeVisible();
  const done = step(1).getByRole("list", {
    name: "What the diagram does in step 1",
  });
  expect(done).toHaveTextContent("Takes60 g of 100 g buttersalt");
  expect(done).toHaveTextContent("Makes Base5 min hands-on");
  const stir = step(2).getByRole("list", { name: /step 2/ });
  expect(stir).toHaveTextContent("the rest of 100 g butter");
  expect(stir).toHaveTextContent("Base from step 1");
  expect(step(2).getByText(/Happens after/).parentElement).toHaveTextContent(
    "Happens after step 1 (takes Base)",
  );
  expect(step(1).getByText(/Happens after/).parentElement).toHaveTextContent(
    "Happens after Nothing",
  );
  expect(step(3).getByRole("list")).toHaveTextContent("10 min waiting");
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByText(/things? to look at/)).toBeNull();
});

test("each doubt has its words and place", () => {
  const words = (review: Review) =>
    doubtsOf(review).map(({ places, words, blocks, fixable }) => [
      places.map(({ id }) => id).join(),
      words,
      blocks ? (fixable ? "fixable" : "blocks") : "",
    ]);
  const actions = [
    ...ACTIONS,
    { ...ACTIONS[2], id: "serve", label: "Serve", prerequisites: ["gone"] },
  ];
  const warnings = [
    warn("reading", "ingredients.salt", "The source gives no exact amount."),
    warn(
      "reading",
      "ingredients.butter",
      "This line has more than one ingredient. Split it before completing the graph.",
    ),
    warn("allocation", "ingredients.salt", "No action uses this ingredient."),
    warn("dependency", "steps.s2", "No action covers this step."),
    warn(
      "dependency",
      "actions.stir.prerequisites",
      "No link to an earlier action. Confirm it can run on its own.",
    ),
    warn(
      "dependency",
      "actions.serve.prerequisites",
      "An earlier action is missing.",
    ),
    warn(
      "allocation",
      "actions.melt.inputs.0",
      "60 is not stated in the source step.",
    ),
    warn(
      "allocation",
      "actions.melt.inputs.1",
      "The amount for this use is unknown.",
    ),
    warn("duration", "actions.melt.active_minutes", "Timing is unknown."),
    warn("yield", "actions.melt.outputs.base", "Yield is unknown."),
  ];
  const unfinished = { document: drawnBy(actions), warnings };
  expect(words(reviewOf(unfinished)).map(([, , how]) => how)).toEqual(
    Array(8).fill(""),
  );
  expect(
    words(
      reviewOf({
        ...unfinished,
        blockers: [
          NEVER,
          "Step 1: 60 is not stated in the source step. Use the source's amounts, mark the passage that states it, or use a remainder.",
          "Unknown prerequisite",
        ],
      }),
    ),
  ).toEqual([
    ["s3", "Serve: It needs something that is gone.", "blocks"],
    ["s1", "The step does not say 60 for 100 g butter.", "blocks"],
    ["salt", "It has no exact amount.", ""],
    ["butter", "There is more than one food on this line.", ""],
    ["salt", "No step of the diagram uses it.", ""],
    ["s2", "The diagram leaves this step out.", ""],
    [
      "s2",
      "Nothing says what this waits for, so it can start at any time.",
      "",
    ],
    ["s1", "Nothing says how much salt goes in here.", ""],
  ]);
  // The server refuses a food in two steps only if the recipe gives an amount of it. Salt has none.
  const unknown = "The amount for this use is unknown.";
  const unstated = "The recipe gives no amount for this use.";
  const salted = (ids: string[], message = unknown) =>
    words(
      reviewOf({
        document: drawnBy(
          sharedBase().map((action) => ({
            ...action,
            inputs: [
              ...action.inputs.filter(({ source_id }) => source_id !== "salt"),
              ...(ids.includes(action.id)
                ? [{ source: "ingredient" as const, source_id: "salt" }]
                : []),
            ],
          })),
        ),
        warnings: ids.map((id) =>
          warn("allocation", `actions.${id}.inputs.1`, message),
        ),
        blockers: [NEVER, SHARED],
      }),
    ).map(([place, , how]) => [place, how]);
  expect(salted(["melt"])).toEqual([
    ["s2,s3", "fixable"],
    ["s1", ""],
  ]);
  expect(salted(["melt", "rest"])).toEqual([
    ["s1", "blocks"],
    ["s3", "blocks"],
    ["s2,s3", "fixable"],
  ]);
  expect(salted(["melt", "rest"], unstated)).toEqual([
    ["s2,s3", "fixable"],
    ["s1", ""],
    ["s3", ""],
  ]);
  const later = ACTIONS.map((action) =>
    action.id === "melt" ? { ...action, prerequisites: ["rest"] } : action,
  );
  expect(
    words(reviewOf({ document: drawnBy(later), blockers: [NEVER, ORDER] })),
  ).toEqual([["s1", "This step waits for a later one, step 3.", "fixable"]]);
  expect(
    words(
      reviewOf({ document: drawnBy(sharedBase()), blockers: [NEVER, SHARED] }),
    ),
  ).toEqual([
    [
      "s2,s3",
      "Steps 2 and 3 both take Base from step 1, and nothing says how much. Take step 1 out of one of them and add it again. That one then only waits for it.",
      "fixable",
    ],
  ]);
  expect(
    words(
      reviewOf({
        conflicts: [
          conflictOf(),
          conflictOf({ id: "allocation:butter", kind: "allocation" }),
          conflictOf({ id: "action:x", previous: null, resolution: null }),
          conflictOf({ id: "action:y", resolution: "discarded" }),
        ],
        blockers: ["Resolve the conflict in Rest: Its step changed."],
      }),
    ).map(([place, , how]) => [place, how]),
  ).toEqual([
    ["s3", "fixable"],
    ["butter", "fixable"],
    ["", "fixable"],
  ]);
  // A sentence that nothing on the page explains.
  for (const sentence of ["Remainder must be positive", ORDER, "Brand new"])
    expect(words(reviewOf({ blockers: [sentence] }))).toEqual([
      ["", "Something in this diagram does not fit together.", "blocks"],
    ]);
});

test("a warning does not hold Accept back", async () => {
  const { calls } = open(
    reviewOf({
      warnings: [
        warn(
          "reading",
          "ingredients.salt",
          "The source gives no exact amount.",
        ),
      ],
    }),
    {
      [`POST ${DRAFT}/approve`]: reviewOf({ state: "approved" }),
      "GET /recipes/r1": inTurn(
        sauce(),
        sauce({ revision_id: "rev2", number: 2, document: drawnBy() }),
      ),
    },
  );
  await loaded();
  expect(screen.getByText("1 thing to look at")).toBeVisible();
  await press("salt: It has no exact amount.");
  const place = document.getElementById("ingredient-salt")!;
  expect(place).toHaveFocus();
  expect(place).toHaveTextContent("Look here");
  await press("Accept");
  expect(await screen.findByText("The diagram is saved")).toBeVisible();
  expect(address()).toBe("/recipes/r1");
  expect(sent(calls, `POST ${DRAFT}/approve`)[0].body).toEqual({
    operation_id: expect.any(String),
    version: 2,
    complete: true,
  });
});

test("with a blocker Accept sends nothing and says what is missing", async () => {
  const { calls } = open(
    reviewOf({ document: drawnBy(sharedBase()), blockers: [NEVER, SHARED] }),
  );
  await loaded();
  await press("Accept");
  const list = screen.getByRole("region", {
    name: "Before you can accept this",
  });
  expect(within(list).getByRole("heading")).toHaveFocus();
  expect(list).not.toHaveTextContent("This cannot be fixed here");
  expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
});

test("a blocker that this page cannot settle says so", async () => {
  open(reviewOf({ blockers: ["Remainder must be positive"] }));
  await loaded();
  await press("Accept");
  expect(
    screen.getByRole("region", { name: "Before you can accept this" }),
  ).toHaveTextContent(
    "This cannot be fixed here. Reject it and make a new one, or change it in dev mode, which is in Settings.",
  );
});

test("one step at a time", async () => {
  const fixed = reviewOf({ version: 3 });
  const { calls } = open(
    reviewOf({ document: drawnBy(sharedBase()), blockers: [NEVER, SHARED] }),
    { ["PATCH " + DRAFT]: fixed },
  );
  await loaded();
  await press("Change what step 3 happens after");
  await press("Remove step 1 from what step 3 happens after");
  await userEvent.selectOptions(screen.getByLabelText("Add a step"), "s1");
  // Another step waits its turn, and so does Accept.
  await press("Change what step 2 happens after");
  const first = "Save or cancel your change to step 3 first.";
  expect(step(2).getByRole("alert")).toHaveTextContent(first);
  await press("Accept");
  expect(alerts()).toContain(first);
  await press("Save step");
  await waitFor(() => expect(screen.queryByText(/to look at/)).toBeNull());
  const [change] = sent(calls, "PATCH " + DRAFT);
  expect(Object.keys(change.body).sort()).toEqual([
    "document",
    "operation_id",
    "version",
  ]);
  expect(change.body.version).toBe(2);
  const saved = (change.body as { document: ReturnType<typeof drawnBy> })
    .document.engineering!.actions[2];
  expect(saved.prerequisites.sort()).toEqual(["melt", "stir"]);
  expect(saved.inputs).toEqual([]);
  // Cancel drops a change.
  await changeStep3();
  await press("Cancel");
  expect(button("Change what step 3 happens after")).toHaveFocus();
  expect(step(3).getByText(/Happens after/).parentElement).toHaveTextContent(
    "Happens after step 2",
  );
  expect(sent(calls, "PATCH " + DRAFT)).toHaveLength(1);
});

test("a step that would wait for itself", async () => {
  // Step 1 waits for step 3, so step 3 cannot wait for step 1.
  const later = ACTIONS.map((action) =>
    action.id === "melt"
      ? { ...action, prerequisites: ["rest"] }
      : { ...action, prerequisites: [], inputs: [] },
  );
  const { calls } = open(
    reviewOf({ document: drawnBy(later), blockers: [NEVER, ORDER] }),
  );
  await loaded();
  await press("Change what step 3 happens after");
  await userEvent.selectOptions(screen.getByLabelText("Add a step"), "s1");
  expect(step(3).getByRole("alert")).toHaveTextContent(
    "This step would wait for itself",
  );
  await press("Save step");
  expect(button("Remove step 1 from what step 3 happens after")).toBeVisible();
  expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
});

test("no answer", async () => {
  const { calls, unmount } = open(reviewOf(), {
    ["PATCH " + DRAFT]: inTurn(lost, lost, reviewOf({ version: 3 })),
  });
  await loaded();
  await changeStep3();
  await press("Save step");
  expect(
    await screen.findByText("No answer came. Press again to find out."),
  ).toBeVisible();
  await press("Save step");
  await waitFor(() => expect(sent(calls, "PATCH " + DRAFT)).toHaveLength(2));
  unmount();
  // A reload keeps the change and its key.
  const again = open(reviewOf(), {
    ["PATCH " + DRAFT]: reviewOf({ version: 3 }),
  });
  await loaded();
  expect(alerts()).toContain(
    "Your last change got no answer. Press “Save step” to find out.",
  );
  await press("Save step");
  await waitFor(() =>
    expect(sent(again.calls, "PATCH " + DRAFT)).toHaveLength(1),
  );
  const keys = [...calls, ...again.calls]
    .filter((call) => call.method === "PATCH")
    .map((call) => JSON.stringify(call.body));
  expect(new Set(keys).size).toBe(1);
});

test("a change taken back after no answer can still be settled", async () => {
  const stirred = (after: string[], version: number) =>
    reviewOf({
      version,
      document: drawnBy(
        ACTIONS.map((a) =>
          a.id === "rest" ? { ...a, prerequisites: after } : a,
        ),
      ),
    });
  const { calls } = open(reviewOf(), {
    ["PATCH " + DRAFT]: inTurn(lost, stirred([], 3), stirred(["stir"], 4)),
  });
  await loaded();
  await changeStep3();
  await press("Save step");
  await screen.findByText("No answer came. Press again to find out.");
  // The server may have it, so taking it back is a change of its own.
  await userEvent.selectOptions(screen.getByLabelText("Add a step"), "s2");
  expect(button("Save step")).toBeEnabled();
  await press("Accept");
  expect(alerts()).toContain("Save or cancel your change to step 3 first.");
  await press("Save step");
  await waitFor(() =>
    expect(button("Change what step 3 happens after")).toBeVisible(),
  );
  const [first, repeat, back] = sent(calls, "PATCH " + DRAFT);
  expect(repeat.body).toEqual(first.body);
  expect(back.body.version).toBe(3);
  const { actions } = (back.body as { document: ReturnType<typeof drawnBy> })
    .document.engineering!;
  expect(actions[2].prerequisites).toEqual(["stir"]);
});

test("a save that arrived before someone else's leaves nothing to choose", async () => {
  const { unmount } = open(reviewOf(), { ["PATCH " + DRAFT]: lost });
  await loaded();
  await changeStep3();
  await press("Save step");
  await screen.findByText("No answer came. Press again to find out.");
  unmount();
  // The server had it as version 3, and version 4 is someone else's.
  const mine = drawnBy(
    ACTIONS.map((a) => (a.id === "rest" ? { ...a, prerequisites: [] } : a)),
  );
  const theirs = drawnBy(
    mine.engineering!.actions.map((a) =>
      a.id === "melt" ? { ...a, label: "Warm" } : a,
    ),
  );
  open(reviewOf({ version: 4, document: theirs }), {
    ["PATCH " + DRAFT]: reviewOf({ version: 3, document: mine }),
  });
  await loaded();
  expect(
    await screen.findByRole("button", {
      name: "Change what step 3 happens after",
    }),
  ).toBeVisible();
  expect(step(1).getByText("Warm")).toBeVisible();
});

test("an Accept without an answer is sent again as it was", async () => {
  const { calls } = open(reviewOf(), {
    [`POST ${DRAFT}/approve`]: inTurn(lost, reviewOf({ state: "approved" })),
  });
  await loaded();
  await press("Accept");
  expect(
    await screen.findByText("No answer came. Press again to find out."),
  ).toBeVisible();
  await press("Accept");
  expect(await screen.findByText("The diagram is saved")).toBeVisible();
  const [one, two] = sent(calls, `POST ${DRAFT}/approve`);
  expect(two.body).toEqual(one.body);
});

test("a second person accepts the same version", async () => {
  // The server answers with the revision that the first one made.
  open(reviewOf(), {
    [`POST ${DRAFT}/approve`]: reviewOf({
      state: "approved",
      applied_revision: "rev2",
    }),
  });
  await loaded();
  await press("Accept");
  expect(await screen.findByText("The diagram is saved")).toBeVisible();
});

test("each refusal of Accept", async () => {
  const theirs = reviewOf({
    version: 3,
    document: drawnBy(
      ACTIONS.map((a) => (a.id === "rest" ? { ...a, label: "Stand" } : a)),
    ),
  });
  const { calls } = open(reviewOf(), {
    ["GET " + DRAFT]: inTurn(reviewOf(), theirs, {
      ...theirs,
      stale: true,
      current_revision: "rev2",
    }),
    [`POST ${DRAFT}/approve`]: inTurn(
      refusal("recipe_archived"),
      refuse(422, { message: "x", blockers: ["Remainder must be positive"] }),
      refusal("engineering_conversion_changed", { version: 3 }),
      refusal("recipe_changed"),
    ),
  });
  await loaded();
  await press("Accept");
  expect(
    await screen.findByText(
      "This recipe is archived. Unarchive it to accept its diagram.",
    ),
  ).toBeVisible();
  await press("Accept");
  expect(
    (
      await screen.findAllByText(
        "Something in this diagram does not fit together.",
      )
    )[0],
  ).toBeVisible();
  expect(step(3).getByText("Rest")).toBeVisible();
  // What the server found missing holds the next press back.
  expect(sent(calls, `POST ${DRAFT}/approve`)).toHaveLength(2);
});

test("a diagram that someone changed is drawn again before it can be accepted", async () => {
  const theirs = reviewOf({
    version: 3,
    document: drawnBy(
      ACTIONS.map((a) => (a.id === "rest" ? { ...a, label: "Stand" } : a)),
    ),
  });
  const { calls } = open(reviewOf(), {
    ["GET " + DRAFT]: inTurn(reviewOf(), theirs, {
      ...theirs,
      stale: true,
      current_revision: "rev2",
    }),
    [`POST ${DRAFT}/approve`]: inTurn(
      refusal("engineering_conversion_changed", { version: 3 }),
      refusal("recipe_changed"),
    ),
  });
  await loaded();
  await press("Accept");
  expect(
    await screen.findByText("Someone changed this diagram. Look at it again."),
  ).toBeVisible();
  expect(step(3).getByText("Stand")).toBeVisible();
  expect(sent(calls, `POST ${DRAFT}/approve`)).toHaveLength(1);
  await press("Accept");
  expect(await screen.findByText("The recipe changed.")).toBeVisible();
  expect(button("Use the latest recipe")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
  expect(
    sent(calls, `POST ${DRAFT}/approve`).map((call) => call.body.version),
  ).toEqual([2, 3]);
});

const newer = () =>
  reviewOf({
    version: 3,
    document: drawnBy(
      ACTIONS.map((a) => (a.id === "melt" ? { ...a, label: "Warm" } : a)),
    ),
  });

test("a change meets a version that someone else saved", async () => {
  const routes = {
    ["GET " + DRAFT]: inTurn(reviewOf(), newer()),
    ["PATCH " + DRAFT]: inTurn(
      refusal("engineering_conversion_changed", { version: 3 }),
      reviewOf({ version: 4 }),
    ),
  };
  const { calls, unmount } = open(reviewOf(), routes);
  await loaded();
  await changeStep3();
  await press("Save step");
  expect(await screen.findByText(/Your change is not saved/)).toHaveTextContent(
    "Step 3 happens after: Nothing",
  );
  expect(step(1).getByText("Warm")).toBeVisible();
  await press("Accept");
  expect(alerts()).toContain("Choose what to do with your change first.");
  // It is still there after a reload.
  unmount();
  const again = open(newer(), {
    ["PATCH " + DRAFT]: reviewOf({ version: 4 }),
  });
  await loaded();
  await press("Keep mine");
  await press("Save step");
  await waitFor(() =>
    expect(sent(again.calls, "PATCH " + DRAFT)).toHaveLength(1),
  );
  const [{ body }] = sent(again.calls, "PATCH " + DRAFT);
  const { actions } = (body as { document: ReturnType<typeof drawnBy> })
    .document.engineering!;
  expect(body.version).toBe(3);
  expect(actions.map(({ label }) => label)).toEqual(["Warm", "Stir", "Rest"]);
  expect(actions[2].prerequisites).toEqual([]);
  expect(sent(calls, `POST ${DRAFT}/approve`)).toEqual([]);
});

test("Use theirs drops the change", async () => {
  open(reviewOf(), {
    ["GET " + DRAFT]: inTurn(reviewOf(), newer()),
    ["PATCH " + DRAFT]: refusal("engineering_conversion_changed", {
      version: 3,
    }),
  });
  await loaded();
  await changeStep3();
  await press("Save step");
  await userEvent.click(
    await screen.findByRole("button", { name: "Use theirs" }),
  );
  expect(step(3).getByText(/Happens after/).parentElement).toHaveTextContent(
    "Happens after step 2",
  );
  expect(step(1).getByText("Warm")).toBeVisible();
});

test("a change to a draft that ended stays readable", async () => {
  open(reviewOf(), {
    ["GET " + DRAFT]: inTurn(reviewOf(), reviewOf({ state: "rejected" })),
    ["PATCH " + DRAFT]: refusal("already_closed"),
  });
  await loaded();
  await changeStep3();
  await press("Save step");
  expect(await screen.findByText("This was not saved")).toBeVisible();
  expect(alerts()[0]).toContain("Step 3 happens after: Nothing");
  await press("Put it away");
  expect(screen.queryByText("This was not saved")).toBeNull();
});

test("how a draft ended", async () => {
  for (const [ended, words] of [
    [{ state: "approved" }, "Someone accepted this diagram."],
    [{ state: "rejected" }, "Someone rejected this diagram."],
    [
      { state: "cancelled", stale: true },
      "The recipe changed, so this diagram no longer fits.",
    ],
    [{ state: "cancelled" }, "This diagram was closed."],
  ] as const) {
    const { unmount } = open(reviewOf(ended));
    await loaded();
    expect(alerts()).toEqual([words]);
    expect(button("Back to the recipe")).toBeVisible();
    for (const name of [/^Change/, "Accept", "Reject"])
      expect(screen.queryByRole("button", { name })).toBeNull();
    unmount();
  }
});

test("a draft of another recipe is not found", async () => {
  open(reviewOf({ recipe_id: "r2" }));
  expect(
    await screen.findByRole("heading", { name: "Page not found" }),
  ).toBeVisible();
});

test("what did not carry over", async () => {
  const carried = reviewOf({
    ...{ answer_ready: false, origin_engineering_conversion_id: "d0" },
    document: drawnBy([
      ...ACTIONS.slice(0, 2),
      {
        ...{ id: "serve", step_id: "s3", label: "Serve", outputs: [] },
        ...{ prerequisites: ["rest", "stir"], inputs: [] },
      },
    ]),
    conflicts: [
      conflictOf(),
      // The line it was about is gone, so today's review cannot restore it either.
      conflictOf({
        ...{ id: "allocation:gone", kind: "allocation", label: "old butter" },
        previous: { total: null, shares: [] },
      }),
    ],
    blockers: [
      NEVER,
      "Resolve the conflict in Rest: x",
      "Resolve the conflict in old butter: x",
    ],
  });
  const { calls } = open(carried, {
    ["PATCH " + DRAFT]: inTurn(
      { ...carried, version: 3, conflicts: carried.conflicts.slice(1) },
      { ...carried, version: 4, conflicts: [], blockers: [NEVER] },
    ),
  });
  await loaded();
  expect(
    step(3).getByText("The recipe changed here, so this was left out: Rest"),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Put it back: old butter" }),
  ).toBeNull();
  await press("Put it back: Rest");
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Put it back: Rest" }),
    ).toBeNull(),
  );
  await press("Leave it out: old butter");
  await waitFor(() => expect(screen.queryByText(/to look at/)).toBeNull());
  const [back, out] = sent(calls, "PATCH " + DRAFT).map(
    (call) =>
      call.body as {
        resolutions: object;
        document: ReturnType<typeof drawnBy>;
      },
  );
  expect(back.resolutions).toEqual({ "action:rest": "repaired" });
  expect(back.document.engineering!.actions.map(({ id }) => id)).toContain(
    "rest",
  );
  expect(out.resolutions).toEqual({ "allocation:gone": "discarded" });
  // Nothing points at what is not there.
  expect(out.document.engineering!.actions[2].prerequisites).toEqual(["stir"]);
});

const stale = { stale: true, current_revision: "rev2" };
test("the latest recipe takes the corrections over", async () => {
  const next = reviewOf({
    ...{ id: "d2", base_revision: "rev2", current_revision: "rev2" },
    origin_engineering_conversion_id: "d1",
  });
  const { calls } = open(reviewOf(stale), {
    ["PATCH " + DRAFT]: reviewOf({ ...stale, version: 3 }),
    [`POST ${DRAFT}/transfer/preview`]: inTurn(
      refusal("recipe_changed", { current_revision: "rev3" }),
      { preview_digest: "x" },
    ),
    [`POST ${DRAFT}/transfer`]: next,
    [`POST ${DRAFT}/cancel`]: reviewOf({ state: "cancelled" }),
    "GET /engineering-conversions/d2": next,
  });
  await loaded();
  await changeStep3();
  await press("Use the latest recipe");
  expect(
    await screen.findByText(
      "The recipe changed again. Press “Use the latest recipe” once more.",
    ),
  ).toBeVisible();
  await press("Use the latest recipe");
  await waitFor(() => expect(address()).toBe("/recipes/r1/diagram/d2"));
  await screen.findByRole("button", { name: "Accept" });
  expect(
    calls
      .filter((call) => call.method !== "GET")
      .map(({ method, path, body }) => [
        method + path.slice(DRAFT.length),
        body.version,
      ]),
  ).toEqual([
    ["PATCH", 2],
    ["POST/transfer/preview", 3],
    ["POST/transfer/preview", 3],
    ["POST/transfer", 3],
    ["POST/cancel", 3],
  ]);
});

test("a late reply", async () => {
  const slow = held();
  const { user } = open(reviewOf(), { ["GET " + DRAFT]: slow.route });
  await screen.findByText("Loading the diagram…");
  await user.click(button("Back to the recipe"));
  await slow.answer(reviewOf());
  expect(screen.queryByRole("region", { name: "Step by step" })).toBeNull();
  expect(address()).toBe("/recipes/r1");
});

test("signing out takes the change out of the browser", async () => {
  open(reviewOf());
  await loaded();
  await changeStep3();
  const stored = () => JSON.stringify({ ...sessionStorage });
  expect(stored()).toContain("Rest the sauce");
  await userEvent.click(screen.getByRole("link", { name: "Settings" }));
  await userEvent.click(
    await screen.findByRole("button", { name: "Sign out" }),
  );
  await waitFor(() => expect(stored()).not.toContain("Rest the sauce"));
});

/** The recipe changed at the steps named, so what the draft had there was left out. */
function carriedWithout(...ids: string[]) {
  const reasons: Record<string, [string, string]> = {
    melt: ["Melt", "An earlier action is missing."],
    stir: ["Stir", "An earlier action is missing."],
  };
  return reviewOf({
    ...{ answer_ready: false, origin_engineering_conversion_id: "d0" },
    document: drawnBy(ACTIONS.filter((action) => !ids.includes(action.id))),
    conflicts: ids.map((id) =>
      conflictOf({
        ...{ id: "action:" + id, label: reasons[id][0] },
        previous: ACTIONS.find((action) => action.id === id),
      }),
    ),
    warnings: ACTIONS.filter(
      (action) =>
        !ids.includes(action.id) &&
        action.prerequisites.some((id) => ids.includes(id)),
    ).map((action) =>
      warn(
        "dependency",
        `actions.${action.id}.prerequisites`,
        "An earlier action is missing.",
      ),
    ),
    blockers: [
      NEVER,
      ...ids.map((id) => `Resolve the conflict in ${reasons[id][0]}: x`),
      "Unknown prerequisite",
    ],
  });
}

test("a carried draft whose result is gone still draws", async () => {
  // Stir takes the base that Melt makes, and Melt was left out.
  open(carriedWithout("melt"));
  await loaded();
  expect(screen.queryByText("Something went wrong")).toBeNull();
  expect(step(2).getByText("something that is gone")).toBeVisible();
  expect(button("Put it back: Melt")).toBeVisible();
  expect(button("Reject")).toBeVisible();
});

test("what was left out can be settled, so nothing says otherwise", async () => {
  open(carriedWithout("stir"));
  await loaded();
  await press("Accept");
  const list = screen.getByRole("region", {
    name: "Before you can accept this",
  });
  expect(list).toHaveTextContent("this was left out: Stir");
  expect(list).not.toHaveTextContent("This cannot be fixed here");
});

test("the rest that was left out can still come back", async () => {
  const short = {
    ...carriedWithout("stir"),
    // Rest still waits for it, so that its link is there when it comes back.
    blockers: [NEVER, "Unknown prerequisite"],
  };
  const settledAs = (resolution: string | null, more = {}) => ({
    ...short,
    conflicts: short.conflicts.map((each) => ({ ...each, resolution })),
    ...more,
  });
  const away = settledAs("discarded") as Review;
  const { calls, unmount } = open(away, {
    ["PATCH " + DRAFT]: reviewOf({ version: 3 }),
  });
  await loaded();
  await press("Accept");
  const list = screen.getByRole("region", {
    name: "Before you can accept this",
  });
  expect(list).toHaveTextContent(
    "Nothing takes the rest of 100 g butter now, because this was left out: Stir",
  );
  expect(list).not.toHaveTextContent("This cannot be fixed here");
  expect(screen.queryByRole("button", { name: /^Leave it out/ })).toBeNull();
  await press("Put it back: Stir");
  await waitFor(() => expect(sent(calls, "PATCH " + DRAFT)).toHaveLength(1));
  const { body } = sent(calls, "PATCH " + DRAFT)[0] as unknown as {
    body: { resolutions: object; document: ReturnType<typeof drawnBy> };
  };
  expect(body.resolutions).toEqual({ "action:stir": "repaired" });
  expect(body.document.engineering!.actions).toHaveLength(ACTIONS.length);
  expect(
    body.document.engineering!.actions.find(({ id }) => id === "stir")!.inputs,
  ).toEqual(ACTIONS.find(({ id }) => id === "stir")!.inputs);
  expect(
    body.document.engineering!.actions.find(({ id }) => id === "rest"),
  ).toEqual(ACTIONS.find(({ id }) => id === "rest"));
  unmount();

  // Without a refusal, a settled choice stays away.
  open(settledAs("discarded", { blockers: [NEVER] }) as Review);
  await loaded();
  expect(screen.queryByRole("button", { name: /^Put it back/ })).toBeNull();
});

test("a link stays while what it points to can still be put back", async () => {
  const both = carriedWithout("melt", "stir");
  const { calls } = open(both, {
    ["PATCH " + DRAFT]: inTurn(
      { ...both, version: 3, conflicts: both.conflicts.slice(1) },
      reviewOf({ version: 4 }),
    ),
  });
  await loaded();
  await press("Leave it out: Melt");
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Leave it out: Melt" }),
    ).toBeNull(),
  );
  await press("Put it back: Stir");
  await waitFor(() => expect(sent(calls, "PATCH " + DRAFT)).toHaveLength(2));
  const [out, back] = sent(calls, "PATCH " + DRAFT).map(
    ({ body }) =>
      (body as { document: ReturnType<typeof drawnBy> }).document.engineering!
        .actions,
  );
  // Rest waits for Stir, which can still come back.
  expect(out.map((a) => [a.id, a.prerequisites])).toEqual([["rest", ["stir"]]]);
  // Stir comes back without what it had from Melt.
  const stir = back.find((action) => action.id === "stir")!;
  expect(stir.prerequisites).toEqual([]);
  expect(stir.inputs.map((input) => input.source_id)).toEqual(["butter"]);
});

test("a refusal that only the server knew leads to the list", async () => {
  open(reviewOf(), {
    [`POST ${DRAFT}/approve`]: refuse(422, {
      ...{ message: "x", blockers: ["Remainder must be positive"] },
    }),
  });
  await loaded();
  await press("Accept");
  const list = await screen.findByRole("region", {
    name: "Before you can accept this",
  });
  await waitFor(() => expect(within(list).getByRole("heading")).toHaveFocus());
});

test("a second refusal leads to the list again", async () => {
  // Step 1 waits for step 3, and once that is gone the server finds something else.
  const later = ACTIONS.map((action) => ({
    ...action,
    ...{ inputs: [], prerequisites: action.id === "melt" ? ["rest"] : [] },
  }));
  open(reviewOf({ document: drawnBy(later), blockers: [NEVER, ORDER] }), {
    ["PATCH " + DRAFT]: reviewOf({ version: 3 }),
    [`POST ${DRAFT}/approve`]: refuse(422, {
      ...{ message: "x", blockers: ["Remainder must be positive"] },
    }),
  });
  await loaded();
  await press("Accept");
  await press("Change what step 1 happens after");
  await press("Remove step 3 from what step 1 happens after");
  await press("Save step");
  await waitFor(() => expect(screen.queryByText(/Before you can/)).toBeNull());
  await press("Accept");
  const list = await screen.findByRole("region", {
    name: "Before you can accept this",
  });
  await waitFor(() => expect(within(list).getByRole("heading")).toHaveFocus());
});

test("a diagram that did not load can be asked for again", async () => {
  open(reviewOf(), {
    ["GET " + DRAFT]: inTurn(refuse(500, "Out of order"), reviewOf()),
  });
  expect(
    await screen.findByText("The diagram could not be loaded"),
  ).toBeVisible();
  await press("Try again");
  expect(await loaded()).toBeVisible();
});
