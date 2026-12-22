import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { FoodResolutionPanel, type FoodProposal } from "./FoodResolutionPanel";
import type * as api from "./api";
import { RequestError, request, type Line, type Recipe } from "./api";

vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof api>()),
  request: vi.fn(),
}));

const line: Line = { id: "onion", text: "1 onion" };
const recipe: Recipe = {
  id: "r",
  revision_id: "v",
  number: 1,
  document: { version: 1, title: "Soup", ingredients: [line], steps: [] },
};
const food = (
  slug: string,
  name: string,
  match: "exact" | "satisfies" | "similar",
) => ({ food_id: "food:" + slug, name, form: "fresh", match });

function proposal(
  changes: Partial<FoodProposal> = {},
  ranking: Partial<FoodProposal["ranking"]> = {},
): FoodProposal {
  return {
    id: "p",
    revision_id: "v",
    occurrence_id: "onion",
    choice: { requirement: 0, choice: 0 },
    state: "open",
    stale: false,
    unavailable: {},
    configured: true,
    worker: { alive: true },
    frozen: {
      text: "1 onion",
      wanted: "onion",
      saves_reading: true,
      conflict: null,
      alternatives: [],
      substitutes: [],
      reading: {
        requirements: [
          {
            optional: false,
            divided: false,
            choices: [
              {
                food: "onion",
                amount: {
                  kind: "measured",
                  value: "1",
                  min: null,
                  max: null,
                  unit: null,
                  approximate: false,
                },
                package: null,
                size: null,
                preparation: ["chop"],
                form_constraint: null,
                purpose: null,
                notes: null,
              },
            ],
          },
        ],
        unresolved: [],
      },
      candidates: [
        food("onion", "Onion", "exact"),
        food("yellow-onion", "Yellow onion", "satisfies"),
      ],
      excluded: [
        {
          food_id: "food:green-onion",
          name: "Green onion",
          form: "fresh",
          message:
            "Green onion is a different food from the one this line names.",
        },
      ],
    },
    ranking: {
      state: "not_sent",
      attempt: 0,
      problem: null,
      reason: null,
      can_rank: true,
      result: null,
      ...ranking,
    },
    ...changes,
  };
}

function serve(handlers: Record<string, (body?: unknown) => unknown>) {
  vi.mocked(request).mockImplementation((async (
    path: string,
    method = "GET",
    body?: unknown,
  ) => {
    const handler = handlers[method + " " + path];
    if (!handler) throw new Error("Unexpected request " + method + " " + path);
    return handler(body);
  }) as typeof request);
}
const calls = (method: string) =>
  vi.mocked(request).mock.calls.filter((c) => (c[1] ?? "GET") === method);
const posted = () => calls("POST").map((c) => c[0]);
const openChoice = (
  name = "onion",
  ranking_blocked: string | null = null,
  choice = 0,
) => ({ requirement: 0, choice, food: name, ranking_blocked });
const listed =
  (
    proposals: FoodProposal[] = [],
    choices = [openChoice()],
    problem: string | null = null,
  ) =>
  () => ({ proposals, line: { choices, problem } });
const LIST = "GET /recipes/r/food-proposals?occurrence_id=onion";
const CREATE = "POST /recipes/r/food-proposals";
const APPROVE = "POST /food-proposals/p/approve";

function show(props: Partial<Parameters<typeof FoodResolutionPanel>[0]> = {}) {
  return render(
    <FoodResolutionPanel
      recipe={recipe}
      line={line}
      onChange={vi.fn()}
      onEdit={vi.fn()}
      onUnauthorized={vi.fn()}
      {...props}
    />,
  );
}

async function open(
  value: FoodProposal,
  extra: Record<string, (body?: unknown) => unknown> = {},
) {
  serve({ [LIST]: listed([value]), ...extra });
  const user = userEvent.setup();
  const view = show();
  await user.click(
    screen.getByRole("button", { name: "Find a food for 1 onion" }),
  );
  await screen.findByRole("button", { name: "Keep unresolved: 1 onion" });
  return { user, view };
}

beforeEach(() => {
  vi.mocked(request).mockReset();
  sessionStorage.setItem("platform-token", "alice");
});
afterEach(() => sessionStorage.clear());

test("opening asks for nothing", async () => {
  serve({ [LIST]: listed() });
  const user = userEvent.setup();
  show();
  expect(vi.mocked(request)).not.toHaveBeenCalled();
  await user.click(
    screen.getByRole("button", { name: "Find a food for 1 onion" }),
  );
  await screen.findByRole("button", { name: "Rank with local AI: 1 onion" });
  expect(
    screen.getByRole("button", { name: "Compare without AI: 1 onion" }),
  ).toBeEnabled();
  const disclosure = screen.getByText(
    /Ranking sends this line, its alternatives and the candidate names/,
  );
  const rank = screen.getByRole("button", {
    name: "Rank with local AI: 1 onion",
  });
  expect(
    disclosure.compareDocumentPosition(rank) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  await user.click(
    screen.getByRole("button", {
      name: "Find a food for 1 onion",
      expanded: true,
    }),
  );
  expect(calls("POST")).toHaveLength(0);
});

test("groups the comparison", async () => {
  const base = proposal(
    {},
    {
      state: "complete",
      attempt: 1,
      can_rank: false,
      result: {
        decision: "ranked",
        food_ids: ["food:yellow-onion", "food:onion"],
      },
    },
  );
  const onEdit = vi.fn();
  serve({
    [LIST]: listed([
      {
        ...base,
        frozen: {
          ...base.frozen,
          alternatives: [{ food: "shallots", food_id: null }],
          substitutes: [
            {
              food_id: "food:powder",
              name: "Onion powder",
              form: "dried",
              quantity_factor: "1/8",
              requested_unit: "onion",
              substitute_unit: "tsp",
            },
          ],
        },
      },
    ]),
  });
  const user = userEvent.setup();
  show({ onEdit });
  await user.click(
    screen.getByRole("button", { name: "Find a food for 1 onion" }),
  );
  await screen.findByRole("button", { name: "Keep unresolved: 1 onion" });
  const list = (heading: string) =>
    screen.getByRole("heading", { name: heading }).nextElementSibling!;
  expect(list("Local AI ranking")).toHaveTextContent(/Yellow onion.*Onion/);
  expect(list("Same food")).toHaveTextContent("Onion (fresh) · Ranked 2nd");
  expect(list("More specific foods")).toHaveTextContent(
    "Yellow onion (fresh) · Ranked 1st",
  );
  expect(list("Alternatives in this recipe")).toHaveTextContent("shallots");
  expect(list("Alternatives in this recipe")).not.toHaveTextContent(
    "Yellow onion",
  );
  expect(list("Substitutes")).toHaveTextContent(
    "Onion powder (dried) · 1/8 tsp per onion",
  );
  expect(list("Not suitable")).toHaveTextContent(
    "Green onion is a different food",
  );
  expect(
    screen.getByRole("button", {
      name: "Choose Yellow onion (fresh) for 1 onion",
    }),
  ).toBeEnabled();
  expect(
    screen.queryByRole("button", { name: /Choose Onion powder/ }),
  ).not.toBeInTheDocument();
  await user.click(
    screen.getByRole("button", {
      name: "Review in the ingredient editor: Onion powder as a substitute for 1 onion",
    }),
  );
  expect(onEdit).toHaveBeenCalled();
  expect(posted()).toEqual([]);
});

test("every control names its food or line", async () => {
  const base = proposal();
  const value = {
    ...base,
    frozen: {
      ...base.frozen,
      conflict: { visible: "1 onion", structured: ["1 red onion"] },
      substitutes: [
        {
          food_id: "food:powder",
          name: "Onion powder",
          form: "dried",
          quantity_factor: "1/8",
          requested_unit: "onion",
          substitute_unit: "tsp",
        },
      ],
    },
  };
  const { user } = await open(value, {
    "GET /catalog/search?q=onion": () => [
      {
        id: "food:red-onion",
        name: "Red onion",
        form: "fresh",
        status: "curated",
      },
    ],
    "GET /catalog/categories": () => [{ id: "c", name: "Produce" }],
  });
  await user.click(
    screen.getByRole("button", { name: "Find foods for 1 onion" }),
  );
  await user.click(
    await screen.findByRole("button", { name: "Select Red onion fresh" }),
  );
  await user.click(
    screen.getByRole("button", { name: "Create draft food for 1 onion" }),
  );
  await user.click(
    screen.getByRole("button", { name: "Load categories for 1 onion" }),
  );
  await screen.findByRole("combobox");
  const region = within(
    screen.getByRole("region", { name: "Food for 1 onion" }),
  );
  const controls = ["button", "textbox", "checkbox", "combobox"].flatMap(
    (role) => region.getAllByRole(role),
  );
  expect(controls.length).toBeGreaterThan(12);
  for (const control of controls)
    expect(control).toHaveAccessibleName(/onion/i);
});

test("shows the reading it will save", async () => {
  await open(proposal());
  expect(
    screen.getByText(
      "Approving also saves this reading of the line: 1 onion chop",
    ),
  ).toBeInTheDocument();
});

test("shows why an answer was rejected", async () => {
  await open(
    proposal(
      {},
      {
        state: "failed",
        attempt: 1,
        problem: "invalid_result",
        reason: "The answer named the same food twice.",
        can_rank: true,
      },
    ),
  );
  expect(screen.getByRole("status")).toHaveTextContent(
    "The answer was rejected. The answer named the same food twice.",
  );
  expect(
    screen.getByRole("button", { name: "Retry ranking: 1 onion" }),
  ).toBeEnabled();
  expect(
    screen.getByRole("textbox", { name: "Search foods for 1 onion" }),
  ).toHaveValue("onion");
});

test.each([
  [
    {
      state: "not_sent",
      reason: "Local AI is not configured",
      can_rank: false,
    },
    "Local AI is not configured",
  ],
  [
    {
      state: "not_sent",
      reason: "No catalog food matches this wording.",
      can_rank: false,
    },
    "No catalog food matches",
  ],
  [{ state: "queued", attempt: 1 }, "Queued to send."],
  [
    { state: "uncertain", attempt: 1 },
    "The queue may already hold this request.",
  ],
  [
    { state: "submitted", attempt: 1, problem: "poll_failed" },
    "Cannot reach the local queue.",
  ],
  [
    {
      state: "failed",
      attempt: 1,
      problem: "remote_failed",
      reason: "out of memory",
    },
    "Ranking failed. out of memory",
  ],
  [
    { state: "complete", attempt: 1, result: { decision: "unknown" as const } },
    "could not tell",
  ],
])("status text %#", async (ranking, message) => {
  await open(proposal({ worker: { alive: false } }, ranking));
  expect(screen.getByRole("status")).toHaveTextContent(message);
  expect(
    screen.getByRole("textbox", { name: "Search foods for 1 onion" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Choose Onion (fresh) for 1 onion" }),
  ).toBeEnabled();
  const stopped = screen.queryByText(/worker is not running/);
  expect(!!stopped).toBe(["queued", "submitted"].includes(ranking.state));
  if ("can_rank" in ranking)
    expect(
      screen.getByRole("button", { name: "Rank with local AI: 1 onion" }),
    ).toBeDisabled();
});

test("an unavailable candidate cannot be chosen", async () => {
  await open(
    proposal(
      {
        unavailable: {
          "food:yellow-onion": "This food is no longer available.",
        },
      },
      {
        state: "complete",
        attempt: 1,
        result: { decision: "ranked", food_ids: ["food:yellow-onion"] },
      },
    ),
  );
  expect(
    screen.getByRole("heading", { name: "More specific foods" })
      .nextElementSibling,
  ).toHaveTextContent("Unavailable: This food is no longer available.");
  expect(
    screen.queryByRole("button", { name: /Choose Yellow onion/ }),
  ).not.toBeInTheDocument();
});

test("a source conflict needs review", async () => {
  const base = proposal();
  const value = {
    ...base,
    frozen: {
      ...base.frozen,
      conflict: { visible: "1 onion", structured: ["1 red onion"] },
    },
  };
  const { user } = await open(value, {
    [APPROVE]: () => ({ ...value, state: "approved" }),
    "GET /recipes/r": () => recipe,
  });
  expect(screen.getByText("Page: “1 onion”")).toBeInTheDocument();
  expect(screen.getByText("Metadata: “1 red onion”")).toBeInTheDocument();
  await user.click(
    screen.getByRole("button", { name: "Choose Onion (fresh) for 1 onion" }),
  );
  await user.click(screen.getByRole("button", { name: "Approve Onion" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Review the conflicting source evidence",
  );
  expect(calls("POST")).toHaveLength(0);
  await user.click(
    screen.getByRole("checkbox", {
      name: /I reviewed the conflicting evidence/,
    }),
  );
  await user.click(screen.getByRole("button", { name: "Approve Onion" }));
  await screen.findByText("Food saved.");
  expect(calls("POST")[0][2]).toMatchObject({
    food_id: "food:onion",
    reviewed_conflict: true,
    base_revision: "v",
  });
});

test("an amount nobody can read is explained before approval", async () => {
  let approved = 0;
  const { user } = await open(proposal({ unread_amount: "1 head" }), {
    [APPROVE]: () => {
      approved += 1;
      return proposal({ state: "approved" });
    },
    "GET /recipes/r": () => recipe,
  });
  await user.click(
    screen.getByRole("button", { name: "Choose Onion (fresh) for 1 onion" }),
  );
  expect(
    screen.getByText(/“1 head” is not an amount Stockpot can read/),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Approve Onion" }));
  await waitFor(() => expect(approved).toBe(1));
});

test("choosing by hand stops once to show an amount nobody can read", async () => {
  serve({
    [LIST]: listed(),
    [CREATE]: () => proposal({ unread_amount: "1 head" }),
    [APPROVE]: () => proposal({ state: "approved" }),
    "GET /recipes/r": () => recipe,
    "GET /catalog/search?q=onion": () => [
      { id: "food:onion", name: "Onion", form: "fresh", status: "curated" },
    ],
  });
  const user = userEvent.setup();
  show();
  await user.click(
    screen.getByRole("button", { name: "Find a food for 1 onion" }),
  );
  await user.click(
    await screen.findByRole("button", { name: "Find foods for 1 onion" }),
  );
  await user.click(
    await screen.findByRole("button", { name: "Select Onion fresh" }),
  );
  await user.click(screen.getByRole("button", { name: "Approve Onion" }));
  expect(
    await screen.findByText(/“1 head” is not an amount Stockpot can read/),
  ).toBeVisible();
  expect(posted()).toEqual(["/recipes/r/food-proposals"]);
  await user.click(screen.getByRole("button", { name: "Approve Onion" }));
  await waitFor(() => expect(posted()).toContain("/food-proposals/p/approve"));
});

test("a food chosen by hand rechecks an amount nobody could read", async () => {
  const { user } = await open(proposal({ unread_amount: "1 head" }), {
    "GET /food-proposals/p": () => proposal({ unread_amount: null }),
    "GET /catalog/search?q=onion": () => [
      { id: "food:new", name: "Head onion", form: "", status: "draft" },
    ],
  });
  await user.click(
    screen.getByRole("button", { name: "Find foods for 1 onion" }),
  );
  await user.click(
    await screen.findByRole("button", { name: /Select Head onion/ }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Approve Head onion" }),
    ).toBeEnabled(),
  );
  expect(
    screen.queryByText(/is not an amount Stockpot can read/),
  ).not.toBeInTheDocument();
});

test("choosing by hand sends no ranking", async () => {
  const onChange = vi.fn();
  serve({
    [LIST]: listed(),
    "GET /catalog/search?q=onion": () => [
      {
        id: "food:red-onion",
        name: "Red onion",
        form: "fresh",
        status: "curated",
      },
    ],
    [CREATE]: () => proposal(),
    [APPROVE]: () => proposal({ state: "approved" }),
    "GET /recipes/r": () => ({ ...recipe, revision_id: "w" }),
  });
  const user = userEvent.setup();
  show({ onChange });
  await user.click(
    screen.getByRole("button", { name: "Find a food for 1 onion" }),
  );
  await user.click(
    await screen.findByRole("button", { name: "Find foods for 1 onion" }),
  );
  await user.click(
    await screen.findByRole("button", { name: "Select Red onion fresh" }),
  );
  expect(calls("POST")).toHaveLength(0);
  await user.click(screen.getByRole("button", { name: "Approve Red onion" }));
  await waitFor(() => expect(onChange).toHaveBeenCalled());
  expect(posted()).toEqual([
    "/recipes/r/food-proposals",
    "/food-proposals/p/approve",
  ]);
  // The open choice is always named: the server may count others the list leaves out.
  expect(calls("POST")[0][2]).toMatchObject({
    rank: false,
    revision_id: "v",
    occurrence_id: "onion",
    choice: { requirement: 0, choice: 0 },
  });
  expect(calls("POST")[1][2]).toMatchObject({ food_id: "food:red-onion" });
});

test("a conflict keeps the selection", async () => {
  const keys: string[] = [];
  let failure: Error = new TypeError("offline");
  const { user } = await open(proposal(), {
    [APPROVE]: (body) => {
      keys.push((body as { operation_id: string }).operation_id);
      throw failure;
    },
    "GET /catalog/search?q=onion": () => [],
  });
  await user.click(
    screen.getByRole("button", { name: "Find foods for 1 onion" }),
  );
  await user.click(
    screen.getByRole("button", {
      name: "Choose Yellow onion (fresh) for 1 onion",
    }),
  );
  const approve = screen.getByRole("button", { name: "Approve Yellow onion" });
  await user.click(approve);
  await user.click(approve);
  expect(keys[1]).toBe(keys[0]);
  failure = new RequestError(
    "Onion is a different food from the one this line names.",
    409,
  );
  await user.click(approve);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "a different food",
  );
  expect(
    screen.getByRole("group", { name: "Confirm the food for 1 onion" }),
  ).toHaveTextContent("Yellow onion");
  expect(
    screen.getByRole("textbox", { name: "Search foods for 1 onion" }),
  ).toHaveValue("onion");
  expect(screen.getByText(/No match/)).toBeInTheDocument();
});

test("asks which food of a line, and compares that one", async () => {
  const amount = {
    kind: "unspecified" as const,
    value: null,
    min: null,
    max: null,
    unit: null,
    approximate: false,
  };
  const choice = (name: string) => ({
    food: name,
    amount,
    package: null,
    size: null,
    preparation: [],
    form_constraint: null,
    purpose: null,
    notes: null,
  });
  const both: Line = {
    ...line,
    interpretation: {
      unresolved: [],
      requirements: [
        {
          optional: false,
          divided: false,
          choices: [choice("onion"), choice("shallots")],
        },
      ],
    },
  };
  serve({
    [LIST]: listed([], [openChoice("onion"), openChoice("shallots", null, 1)]),
    [CREATE]: () => proposal({ choice: { requirement: 0, choice: 1 } }),
  });
  const user = userEvent.setup();
  show({ line: both });
  await user.click(
    screen.getByRole("button", { name: "Find a food for 1 onion" }),
  );
  await user.selectOptions(
    await screen.findByRole("combobox", { name: "Which food in 1 onion?" }),
    "shallots",
  );
  await user.click(
    screen.getByRole("button", { name: "Compare without AI: 1 onion" }),
  );
  expect(calls("POST")[0][2]).toMatchObject({
    choice: { requirement: 0, choice: 1 },
  });
});

test("shows the chosen food and offers nothing more for it", () => {
  const amount = {
    kind: "unspecified" as const,
    value: null,
    min: null,
    max: null,
    unit: null,
    approximate: false,
  };
  show({
    line: {
      ...line,
      interpretation: {
        unresolved: [],
        requirements: [
          {
            optional: false,
            divided: false,
            choices: [
              {
                food: "Red onion",
                food_id: "food:red-onion",
                selection_evidence: { suggestion: null, alternatives: [] },
                amount,
                package: null,
                size: null,
                preparation: [],
                form_constraint: null,
                purpose: null,
                notes: null,
              },
            ],
          },
        ],
      },
    },
  });
  expect(screen.getByText("Food: Red onion")).toBeInTheDocument();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

test("a replaced recipe or revision drops the late response", async () => {
  let answer: (value: unknown) => void = () => {};
  serve({
    [LIST]: listed([proposal()]),
    [APPROVE]: () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  });
  const user = userEvent.setup();
  const onChange = vi.fn();
  const view = show({ onChange });
  await user.click(
    screen.getByRole("button", { name: "Find a food for 1 onion" }),
  );
  await user.click(
    await screen.findByRole("button", {
      name: "Choose Onion (fresh) for 1 onion",
    }),
  );
  await user.click(screen.getByRole("button", { name: "Approve Onion" }));
  view.unmount(); // The saved view keys the panel by recipe, revision and line.
  answer(proposal({ state: "approved" }));
  await Promise.resolve();
  expect(onChange).not.toHaveBeenCalled();
  expect(calls("GET").map((c) => c[0])).not.toContain("/recipes/r");
});

test("late responses are dropped", async () => {
  let answer: (value: unknown) => void = () => {};
  const onChange = vi.fn();
  const { user, view } = await open(proposal(), {
    [APPROVE]: () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  });
  await user.click(
    screen.getByRole("button", { name: "Choose Onion (fresh) for 1 onion" }),
  );
  await user.click(screen.getByRole("button", { name: "Approve Onion" }));
  sessionStorage.setItem("platform-token", "bob");
  answer(proposal({ state: "approved" }));
  await Promise.resolve();
  expect(screen.queryByText("Food saved.")).not.toBeInTheDocument();
  view.unmount();
  expect(onChange).not.toHaveBeenCalled();
  expect(within(document.body).queryByRole("alert")).not.toBeInTheDocument();
  expect(calls("GET").map((c) => c[0])).not.toContain("/recipes/r");
});

test.each([
  "Local AI is not configured",
  "No catalog food matches this wording.",
])(
  "before comparing, %s disables ranking beside its reason",
  async (reason) => {
    serve({ [LIST]: listed([], [openChoice("onion", reason)]) });
    const user = userEvent.setup();
    show();
    await user.click(
      screen.getByRole("button", { name: "Find a food for 1 onion" }),
    );
    expect(await screen.findByText(reason)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Rank with local AI: 1 onion" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Compare without AI: 1 onion" }),
    ).toBeEnabled();
  },
);

test("a line that cannot be read says so on opening", async () => {
  serve({ [LIST]: listed([], [], "Review this ingredient’s wording first.") });
  const user = userEvent.setup();
  show();
  await user.click(
    screen.getByRole("button", { name: "Find a food for 1 onion" }),
  );
  expect(
    await screen.findByText("Review this ingredient’s wording first."),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /Compare without AI/ }),
  ).not.toBeInTheDocument();
});

test("a refused first approval keeps the typed search and its results", async () => {
  serve({
    [LIST]: listed(),
    "GET /catalog/search?q=green": () => [
      {
        id: "food:green-onion",
        name: "Green onion",
        form: "fresh",
        status: "curated",
      },
    ],
    [CREATE]: () => proposal(),
    [APPROVE]: () => {
      throw new RequestError("Green onion is a different food.", 422);
    },
  });
  const user = userEvent.setup();
  show();
  await user.click(
    screen.getByRole("button", { name: "Find a food for 1 onion" }),
  );
  const search = await screen.findByRole("textbox", {
    name: "Search foods for 1 onion",
  });
  await user.clear(search);
  await user.type(search, "green");
  await user.click(
    screen.getByRole("button", { name: "Find foods for 1 onion" }),
  );
  await user.click(
    await screen.findByRole("button", { name: "Select Green onion fresh" }),
  );
  await user.click(screen.getByRole("button", { name: "Approve Green onion" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "a different food",
  );
  expect(
    screen.getByRole("textbox", { name: "Search foods for 1 onion" }),
  ).toHaveValue("green");
  expect(
    screen.getByRole("button", { name: "Select Green onion fresh" }),
  ).toBeInTheDocument();
});

test("a recipe saved elsewhere keeps the selection through polling", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const live = proposal({}, { state: "submitted", attempt: 1 });
  let current = live;
  const { user } = await open(live, {
    "GET /food-proposals/p": () => current,
    "GET /catalog/search?q=onion": () => [],
    [APPROVE]: () => {
      current = { ...live, stale: true };
      throw new RequestError("This recipe changed.", 409, {
        current_revision: "w",
      });
    },
  });
  await user.click(
    screen.getByRole("button", { name: "Find foods for 1 onion" }),
  );
  await user.click(
    screen.getByRole("button", {
      name: "Choose Yellow onion (fresh) for 1 onion",
    }),
  );
  await user.click(
    screen.getByRole("button", { name: "Approve Yellow onion" }),
  );
  await act(() => vi.advanceTimersByTimeAsync(3100));
  expect(
    screen.getByRole("group", { name: "Confirm the food for 1 onion" }),
  ).toHaveTextContent("Yellow onion");
  expect(screen.getByText(/No match/)).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Approve Yellow onion" }),
  ).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Load the latest recipe for 1 onion" }),
  ).toBeEnabled();
  vi.useRealTimers();
});

test("a failed reload after a refusal does not claim a save", async () => {
  const { user } = await open(proposal(), {
    [APPROVE]: () => {
      throw new RequestError("This recipe changed.", 409, {
        current_revision: "w",
      });
    },
    "GET /recipes/r": () => {
      throw new TypeError("offline");
    },
  });
  await user.click(
    screen.getByRole("button", { name: "Choose Onion (fresh) for 1 onion" }),
  );
  await user.click(screen.getByRole("button", { name: "Approve Onion" }));
  await user.click(
    await screen.findByRole("button", {
      name: "Load the latest recipe for 1 onion",
    }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Could not load the latest recipe.",
  );
  expect(screen.queryByText(/was saved/)).not.toBeInTheDocument();
});

test("a comparison cancelled elsewhere gives way to a new one", async () => {
  const { user } = await open(proposal(), {
    [APPROVE]: () => {
      throw new RequestError("This comparison is already cancelled.", 409, {
        state: "cancelled",
        applied_revision: null,
      });
    },
  });
  await user.click(
    screen.getByRole("button", { name: "Choose Onion (fresh) for 1 onion" }),
  );
  await user.click(screen.getByRole("button", { name: "Approve Onion" }));
  expect(
    await screen.findByRole("button", { name: "Compare without AI: 1 onion" }),
  ).toBeEnabled();
  expect(
    screen.queryByRole("button", { name: "Keep unresolved: 1 onion" }),
  ).not.toBeInTheDocument();
});

test("reopening during a slow comparison keeps the food it is for", async () => {
  let answer: (value: unknown) => void = () => {};
  serve({
    [LIST]: listed([], [openChoice("onion"), openChoice("shallots", null, 1)]),
    [CREATE]: () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  });
  const user = userEvent.setup();
  show();
  const find = () =>
    screen.getByRole("button", { name: "Find a food for 1 onion" });
  await user.click(find());
  await user.selectOptions(
    await screen.findByRole("combobox", { name: "Which food in 1 onion?" }),
    "shallots",
  );
  await user.click(
    screen.getByRole("button", { name: "Compare without AI: 1 onion" }),
  );
  await user.click(find());
  await user.click(find());
  await act(async () =>
    answer(proposal({ choice: { requirement: 0, choice: 1 } })),
  );
  expect(
    screen.getByRole("combobox", { name: "Which food in 1 onion?" }),
  ).toHaveDisplayValue("shallots");
  await user.click(
    screen.getByRole("button", { name: "Choose Onion (fresh) for 1 onion" }),
  );
  expect(
    screen.getByRole("group", {
      name: "Confirm the food for 1 onion: shallots",
    }),
  ).toBeInTheDocument();
});

test("kitchen view hides the choice but keeps the chosen food", () => {
  const amount = {
    kind: "unspecified" as const,
    value: null,
    min: null,
    max: null,
    unit: null,
    approximate: false,
  };
  const plain = {
    amount,
    package: null,
    size: null,
    preparation: [],
    form_constraint: null,
    purpose: null,
    notes: null,
  };
  show({
    hideActions: true,
    line: {
      ...line,
      interpretation: {
        unresolved: [],
        requirements: [
          {
            optional: false,
            divided: false,
            choices: [
              {
                ...plain,
                food: "Red onion",
                food_id: "food:red-onion",
                selection_evidence: { suggestion: null, alternatives: [] },
              },
            ],
          },
          {
            optional: false,
            divided: false,
            choices: [{ ...plain, food: "shallots" }],
          },
        ],
      },
    },
  });
  expect(screen.getByText("Food: Red onion")).toBeVisible();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

test("a comparison closed elsewhere offers the latest recipe", async () => {
  const { user } = await open(proposal(), {
    [APPROVE]: () => {
      throw new RequestError("This comparison is already approved.", 409, {
        applied_revision: "w",
      });
    },
  });
  await user.click(
    screen.getByRole("button", { name: "Choose Onion (fresh) for 1 onion" }),
  );
  await user.click(screen.getByRole("button", { name: "Approve Onion" }));
  expect(
    await screen.findByRole("button", {
      name: "Load the latest recipe for 1 onion",
    }),
  ).toBeEnabled();
});

test("the food of a line cannot change while a comparison is on its way", async () => {
  let answer: (value: unknown) => void = () => {};
  serve({
    [LIST]: listed([], [openChoice("onion"), openChoice("shallots", null, 1)]),
    [CREATE]: () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  });
  const user = userEvent.setup();
  show();
  await user.click(
    screen.getByRole("button", { name: "Find a food for 1 onion" }),
  );
  await user.click(
    await screen.findByRole("button", { name: "Compare without AI: 1 onion" }),
  );
  expect(
    screen.getByRole("combobox", { name: "Which food in 1 onion?" }),
  ).toBeDisabled();
  await act(async () => answer(proposal()));
  expect(
    screen.getByRole("combobox", { name: "Which food in 1 onion?" }),
  ).toBeEnabled();
  await user.click(
    screen.getByRole("button", { name: "Choose Onion (fresh) for 1 onion" }),
  );
  expect(
    screen.getByRole("group", { name: "Confirm the food for 1 onion: onion" }),
  ).toBeInTheDocument();
});

test("reopening a line with two foods shows which one is compared", async () => {
  const other = proposal({ choice: { requirement: 0, choice: 1 } });
  serve({
    [LIST]: listed(
      [other],
      [openChoice("onion"), openChoice("shallots", null, 1)],
    ),
  });
  const user = userEvent.setup();
  show();
  await user.click(
    screen.getByRole("button", { name: "Find a food for 1 onion" }),
  );
  await screen.findByRole("button", { name: "Keep unresolved: 1 onion" });
  expect(
    screen.getByRole("combobox", { name: "Which food in 1 onion?" }),
  ).toHaveDisplayValue("shallots");
  await user.selectOptions(
    screen.getByRole("combobox", { name: "Which food in 1 onion?" }),
    "onion",
  );
  expect(
    await screen.findByRole("button", { name: "Compare without AI: 1 onion" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Keep unresolved: 1 onion" }),
  ).not.toBeInTheDocument();
});
