import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { CookPlanPanel } from "./CookPlanPanel";
import { RequestError, type Recipe } from "./api";
import { renderPanel, scripted } from "./fakeServer";
import { clearPrivateDrafts } from "./draftStorage";

const request = scripted();
const recipe: Recipe = {
  id: "recipe",
  revision_id: "rev",
  number: 1,
  document: { version: 1, title: "Omelette", ingredients: [], steps: [] },
};
const selection = {
  choice_id: "fresh",
  included: true,
  inclusion_explicit: false,
  explicit: false,
  substitute: null,
  substitution_factor: "1",
  scale_mode: "normal",
  custom_factor: "1",
  stock_food_id: null,
  measurement_context: "",
};
const plan = {
  version: 0,
  revision_id: "rev",
  current_revision: "rev",
  scale: "1",
  selections: { herb: selection },
  requirements: [
    {
      id: "herb",
      ingredient_id: "line",
      original: "oregano",
      food: "fresh oregano",
      choices: [
        { id: "fresh", food: "fresh oregano" },
        { id: "dried", food: "dried oregano" },
      ],
      optional: true,
      included: true,
      explicit: false,
      stock: "unknown",
      display: "1 tsp",
      estimated: false,
      practical: null,
      selection,
    },
  ],
  steps: [{ id: "step", text: "Add oregano", planned_text: "Add oregano" }],
  unresolved: [],
};
beforeEach(() => {
  sessionStorage.clear();
  sessionStorage.setItem("platform-token", "test");
});

test.each([
  [true, "Use the recipe’s scaling"],
  [false, "Use cooking scale"],
])("the first scaling choice says what it does (%s)", async (own, says) => {
  const [line] = plan.requirements;
  request.mockResolvedValueOnce({
    ...plan,
    requirements: [{ ...line, recipe_scaling: own }],
  });
  renderPanel(<CookPlanPanel recipe={recipe} />);
  await userEvent.click(
    screen.getByRole("button", { name: "Open cooking plan" }),
  );
  const scaling = await screen.findByLabelText("Scaling for this requirement");
  expect(within(scaling).getAllByRole("option")[0]).toHaveTextContent(says);
});

test("an action's omitted line does not read as an unknown quantity", async () => {
  const input = { action_label: "Toast", resolved_quantity: null };
  request.mockResolvedValueOnce({
    ...plan,
    engineering_inputs: [
      { ...input, source_label: "walnuts and pecans", omitted: true },
      { ...input, source_label: "salt", omitted: false },
    ],
  });
  renderPanel(<CookPlanPanel recipe={recipe} />);
  await userEvent.click(
    screen.getByRole("button", { name: "Open cooking plan" }),
  );
  const lines = await screen.findAllByText(/^Toast · /);
  expect(lines.map((line) => line.textContent)).toEqual([
    "Toast · walnuts and pecans Omitted",
    "Toast · salt Unknown quantity",
  ]);
});

test("a share of a result reads as not worked out in a changed plan", async () => {
  const share = {
    action_id: "stir",
    action_label: "Stir",
    source: "output",
    source_id: "bowl",
    source_label: "Bowl",
    resolved_quantity: null,
  };
  request.mockResolvedValueOnce({
    ...plan,
    changed_results: ["bowl"],
    engineering_inputs: [{ ...share, quantity: "60" }, share],
  });
  const graph = { complete: false, totals: [], actions: [] };
  renderPanel(
    <CookPlanPanel
      recipe={{
        ...recipe,
        document: { ...recipe.document, engineering: graph },
      }}
    />,
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Open cooking plan" }),
  );
  const lines = await screen.findAllByText(/^Stir · /);
  expect(lines.map((line) => line.textContent)).toEqual([
    "Stir · Bowl Not worked out, because the plan does not simply scale the whole recipe",
    "Stir · Bowl Unknown quantity",
  ]);
});

test("explicit choices and scaling are submitted separately from the recipe", async () => {
  const user = userEvent.setup();
  request
    .mockResolvedValueOnce(plan)
    .mockResolvedValueOnce({ ...plan, version: 1 });
  renderPanel(<CookPlanPanel recipe={recipe} />);
  await user.click(screen.getByRole("button", { name: "Open cooking plan" }));
  await screen.findByText("Provisional plan");
  await user.selectOptions(
    screen.getByLabelText("Choice for requirement 1"),
    "dried",
  );
  await user.click(screen.getByLabelText("Include optional fresh oregano"));
  await user.clear(screen.getByLabelText("Cooking scale"));
  await user.type(screen.getByLabelText("Cooking scale"), "3/2");
  await user.click(screen.getByRole("button", { name: "Save cooking plan" }));
  await screen.findByText("Cooking plan saved.");
  await waitFor(() =>
    expect(request).toHaveBeenLastCalledWith(
      "/recipes/recipe/cooking-plan",
      "PUT",
      expect.objectContaining({
        scale: "3/2",
        base_revision: "rev",
        version: 0,
        selections: {
          herb: expect.objectContaining({
            choice_id: "dried",
            included: false,
            inclusion_explicit: true,
            explicit: true,
          }),
        },
      }),
    ),
  );
});

const sauceOutput = (amount: string) => ({
  id: "red",
  label: "Red sauce",
  yield: { amount, unit: "g" },
});
const snapshot = (id: string, number: number, amount: string) => ({
  revision_id: id,
  number,
  title: "Sauce",
  output: sauceOutput(amount),
});
const linkedUse = (path: string[], over: Record<string, unknown> = {}) => ({
  path,
  label: "Left",
  title: "Sauce",
  recipe_id: "sauce",
  pinned_revision_id: "r1",
  revision_id: "r1",
  output_id: "red",
  amount: "120",
  unit: "g",
  demand: "120",
  demand_unit: "g",
  separate: false,
  flags: [] as string[],
  reviewed: snapshot("r1", 1, "400"),
  current: snapshot("r1", 1, "400"),
  batch_id: "shared" as string | null,
  ...over,
});
const uses = [
  linkedUse(["left"]),
  linkedUse(["pie"], {
    title: "Pie",
    label: "Pie",
    recipe_id: "pie",
    amount: "1",
    unit: "unit",
    demand: "1",
    demand_unit: "unit",
    batch_id: "pies",
    reviewed: null,
    current: null,
  }),
  linkedUse(["pie", "filling"], {
    label: "Filling",
    amount: "2/25",
    unit: "kg",
    demand: "80",
  }),
];
const input = (
  id: string,
  food: string,
  display: string,
  over: Record<string, unknown> = {},
) => ({
  requirement_id: id,
  food,
  included: true,
  optional: false,
  display,
  estimated: false,
  selection: { ...selection, choice_id: id + "-choice" },
  recipe_scaling: false,
  set_by_recipe: false,
  pending: null,
  proposed: null,
  ...over,
});
const batch = {
  batch_id: "shared",
  revision_id: "r1",
  output_id: "red",
  title: "Sauce",
  output_label: "Red sauce",
  paths: [["left"], ["pie", "filling"]],
  total: "200",
  unit: "g",
  yield: { amount: "400", unit: "g" },
  scale: "1/2",
  problem: null,
  unresolved: [],
  inputs: [
    input("tomato", "tomatoes", "100 g"),
    input("leaf", "bay leaf", "1 unit", {
      recipe_scaling: true,
      set_by_recipe: true,
    }),
  ],
};
const linked = {
  ...plan,
  component_choices: [],
  uses,
  batches: [batch],
  expansion: { complete: true, problem: null },
};
const changed = (path: string[], over: Record<string, unknown> = {}) =>
  linkedUse(path, {
    flags: ["changed"],
    demand: null,
    demand_unit: null,
    batch_id: null,
    current: snapshot("r2", 2, "200"),
    ...over,
  });
const blocked = {
  ...linked,
  uses: [
    changed(["left"]),
    uses[1],
    changed(["pie", "filling"], { label: "Filling" }),
  ],
  batches: [],
  expansion: { complete: false, problem: null },
};

async function open(first: unknown) {
  const user = userEvent.setup();
  request.mockResolvedValueOnce(first);
  renderPanel(<CookPlanPanel recipe={recipe} />);
  await user.click(screen.getByRole("button", { name: "Open cooking plan" }));
  await screen.findByRole("region", { name: "Linked recipes" });
  return user;
}
const lastBody = () =>
  request.mock.lastCall![2] as { component_choices: unknown[] };

test.each([
  [true, "No purchases suggested for this recipe’s own lines."],
  [undefined, "No purchases suggested."],
])(
  "readiness says when linked ingredients are unchecked: %s",
  async (linked_unchecked, purchases) => {
    request.mockResolvedValue({ cook_records: [], cook_reviews: [] });
    await open({
      ...linked,
      stock_check: {
        required: linked_unchecked ? "uncertain" : "ready",
        optional: "ready",
        rows: [],
        search_limited: false,
        suggestions: [],
        linked_unchecked,
      },
    });
    const section = within(
      screen.getByRole("region", { name: "Stock readiness" }),
    );
    expect(section.getByText(purchases)).toBeVisible();
    expect(
      section.queryAllByText(
        /Ingredients of linked recipes are not checked here/,
      ),
    ).toHaveLength(linked_unchecked ? 1 : 0);
  },
);

test("a shared batch names both paths, keeps the fixed leaf and says what linked needs are left out of", async () => {
  await open(linked);
  const section = screen.getByRole("region", { name: "Linked recipes" });
  expect(section).toHaveTextContent(
    "The ingredients of batches made fresh for linked recipes are not in stock readiness or grocery lists, and recording a cook does not take them from stock. Portions from prepared stock are taken when you record the cook. Portions you choose to buy are added to the grocery list.",
  );
  const shared = screen.getByRole("group", {
    name: "Sauce batch for Sauce, Pie › Sauce",
  });
  expect(shared).toHaveTextContent(
    "Red sauce made here, not something to get · 200 g · Scale 1/2 of a 400 g batch",
  );
  expect(shared).toHaveTextContent("100 g tomatoes");
  expect(shared).toHaveTextContent("1 unit bay leaf · Set by the recipe");
});

test("a changed child shows both revisions and approval previews without saving", async () => {
  const user = await open(blocked);
  expect(
    screen.getAllByText("Not expanded · Changed since last review"),
  ).toHaveLength(2);
  expect(screen.getAllByText("Red sauce — 400 g")).toHaveLength(2);
  expect(screen.getAllByText("Red sauce — 200 g")).toHaveLength(2);
  await user.click(
    screen.getByRole("button", { name: "Keep reviewed revision for Sauce" }),
  );
  expect(
    screen.getByText(
      "Kept the reviewed revision for Sauce. It stays unexpanded.",
    ),
  ).toBeInTheDocument();
  expect(request).toHaveBeenCalledTimes(1);

  request.mockResolvedValueOnce(linked);
  await user.click(
    screen.getByRole("button", {
      name: "Use current revision for Pie › Sauce",
    }),
  );

  await waitFor(() =>
    expect(request).toHaveBeenLastCalledWith(
      "/recipes/recipe/cooking-plan/preview",
      "POST",
      expect.anything(),
    ),
  );
  expect(lastBody().component_choices).toEqual([
    {
      path: ["pie", "filling"],
      revision_id: "r2",
      output_id: "red",
      separate: false,
      selections: {},
      measurement_context: "",
    },
  ]);
});

test("separating a use previews at once and a batch control writes to every path that shares it", async () => {
  const user = await open(linked);
  request.mockResolvedValueOnce(linked);
  await user.click(screen.getByLabelText("Make a separate batch for Sauce"));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(lastBody().component_choices).toEqual([
    expect.objectContaining({
      path: ["left"],
      separate: true,
      revision_id: "r1",
    }),
  ]);

  request.mockResolvedValueOnce({ ...linked, version: 1 });
  await screen.findByText("Preview updated. Save to keep these choices.");
  await user.selectOptions(
    screen.getByLabelText("Scaling for tomatoes"),
    "fixed",
  );
  await user.click(screen.getByRole("button", { name: "Save cooking plan" }));
  await screen.findByText("Cooking plan saved.");
  expect(lastBody().component_choices).toEqual(
    [["left"], ["pie", "filling"]].map((path) =>
      expect.objectContaining({
        path,
        selections: {
          tomato: expect.objectContaining({ scale_mode: "fixed" }),
        },
      }),
    ),
  );
});

test("a custom allocation waits until it is confirmed by name", async () => {
  const waiting = {
    ...linked,
    batches: [
      {
        ...batch,
        inputs: [
          input("leaf", "bay leaf", "", {
            display: null,
            recipe_scaling: true,
            set_by_recipe: true,
            pending: "custom_scale",
            proposed: { display: "3 unit", estimated: false },
          }),
        ],
      },
    ],
  };
  const user = await open(waiting);
  expect(screen.getByText("Waiting for your confirmation")).toBeInTheDocument();
  request.mockResolvedValueOnce(linked);
  await user.click(
    screen.getByRole("button", { name: "Confirm 3 unit bay leaf" }),
  );
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(lastBody().component_choices).toEqual(
    [["left"], ["pie", "filling"]].map((path) =>
      expect.objectContaining({
        path,
        selections: {
          leaf: expect.objectContaining({ choice_id: "leaf-choice" }),
        },
      }),
    ),
  );
});

test("a cook can replace the factor the recipe sets in a batch", async () => {
  const leaf = {
    recipe_scaling: true,
    set_by_recipe: true,
    pending: "custom_scale",
    proposed: { display: "3 unit", estimated: false },
  };
  const user = await open({
    ...linked,
    batches: [{ ...batch, inputs: [input("leaf", "bay leaf", "", leaf)] }],
  });
  const scaling = screen.getByLabelText("Scaling for bay leaf");
  expect(within(scaling).getAllByRole("option")[0]).toHaveTextContent(
    "Use the recipe’s scaling",
  );
  await user.selectOptions(scaling, "custom");
  const factor = screen.getByLabelText("Custom multiplier for bay leaf");
  await user.clear(factor);
  await user.type(factor, "5");

  const sent = (selection: Record<string, unknown>) =>
    expect(lastBody().component_choices).toEqual(
      [["left"], ["pie", "filling"]].map((path) =>
        expect.objectContaining({
          path,
          selections: { leaf: expect.objectContaining(selection) },
        }),
      ),
    );
  request.mockResolvedValueOnce({
    ...linked,
    batches: [
      {
        ...batch,
        inputs: [
          input("leaf", "bay leaf", "5 unit", {
            recipe_scaling: true,
            selection: {
              ...selection,
              choice_id: "leaf-choice",
              scale_mode: "custom",
              custom_factor: "5",
            },
          }),
        ],
      },
    ],
  });
  await user.click(screen.getByRole("button", { name: "Preview plan" }));
  expect(await screen.findByText(/5 unit bay leaf/)).not.toHaveTextContent(
    "Set by the recipe",
  );
  sent({ scale_mode: "custom", custom_factor: "5" });
  expect(screen.getByLabelText("Scaling for bay leaf")).toHaveValue("custom");
});

test("confirming the recipe's amount drops a factor typed beside it", async () => {
  const user = await open({
    ...linked,
    batches: [
      {
        ...batch,
        inputs: [
          input("leaf", "bay leaf", "", {
            recipe_scaling: true,
            set_by_recipe: true,
            pending: "custom_scale",
            proposed: { display: "3 unit", estimated: false },
          }),
        ],
      },
    ],
  });
  await user.selectOptions(
    screen.getByLabelText("Scaling for bay leaf"),
    "custom",
  );
  request.mockResolvedValueOnce(linked);
  await user.click(
    screen.getByRole("button", { name: "Confirm 3 unit bay leaf" }),
  );
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(lastBody().component_choices).toEqual(
    [["left"], ["pie", "filling"]].map((path) =>
      expect.objectContaining({
        path,
        selections: { leaf: expect.objectContaining({ scale_mode: "normal" }) },
      }),
    ),
  );
});

test("a child that moved again keeps the approvals and preview stays available", async () => {
  const user = await open(blocked);
  const approved = {
    ...linked,
    component_choices: [
      {
        path: ["left"],
        revision_id: "r2",
        output_id: "red",
        separate: true,
        selections: {},
        measurement_context: "",
      },
    ],
  };
  request.mockResolvedValueOnce(approved);
  await user.click(
    screen.getByRole("button", { name: "Use current revision for Sauce" }),
  );
  await screen.findByText("Preview updated. Save to keep these choices.");
  request.mockRejectedValueOnce(
    new RequestError(
      "A linked recipe changed again. Preview and review it.",
      409,
      {
        code: "linked_recipe_changed",
        message: "A linked recipe changed again. Preview and review it.",
        paths: [["left"]],
      },
    ),
  );

  await user.click(screen.getByRole("button", { name: "Save cooking plan" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "A linked recipe changed again. Preview and review it.",
  );
  expect(screen.queryByRole("region", { name: "Plan conflict" })).toBeNull();
  expect(screen.getByRole("button", { name: "Preview plan" })).toBeEnabled();
  request.mockResolvedValueOnce(approved);
  await user.click(screen.getByRole("button", { name: "Preview plan" }));
  await waitFor(() =>
    expect(lastBody().component_choices).toEqual(approved.component_choices),
  );
});

test("batches and plans that cannot expand say why", async () => {
  await open({
    ...linked,
    uses: [
      linkedUse(["left"], {
        flags: ["incompatible"],
        demand: null,
        demand_unit: null,
      }),
      linkedUse(["pie", "filling"]),
    ],
    batches: [
      {
        ...batch,
        problem: "incompatible",
        total: null,
        scale: null,
        inputs: [],
      },
    ],
  });
  expect(
    screen.getByText("Not expanded · Unit does not match the yield"),
  ).toBeInTheDocument();
  expect(
    screen.getByText("Not expanded · Another use in its batch is blocked."),
  ).toBeInTheDocument();
  expect(
    screen.getByText(
      "Not expanded · A use in this batch cannot be converted to the yield unit.",
    ),
  ).toBeInTheDocument();
});

test.each([
  ["scale_limit", "This needs more than 1000 batches.", "2500"],
  [
    "scale_conflict",
    "The recipe's fixed amounts exceed this batch size.",
    "1/2",
  ],
])(
  "a use in a %s batch says that reason, not that another use is blocked",
  async (problem, reason, scale) => {
    await open({
      ...linked,
      batches: [{ ...batch, problem, scale, inputs: [] }],
    });
    expect(
      screen.getAllByText("Not expanded · " + reason).length,
    ).toBeGreaterThan(1);
    expect(
      screen.queryByText("Not expanded · Another use in its batch is blocked."),
    ).toBeNull();
  },
);

test("a batch too precise to total does not claim it needs too many batches", async () => {
  await open({
    ...linked,
    batches: [
      {
        ...batch,
        problem: "scale_limit",
        total: null,
        scale: null,
        inputs: [],
      },
    ],
  });
  expect(
    screen.getAllByText(
      "Not expanded · This batch's amount is too precise to calculate.",
    ).length,
  ).toBeGreaterThan(1);
  expect(screen.queryByText(/more than 1000 batches/)).toBeNull();
});

test("a separate-batch choice stays ticked when its preview fails", async () => {
  const user = await open(linked);
  request.mockRejectedValueOnce(new RequestError("Server is busy", 500, null));
  await user.click(screen.getByLabelText("Make a separate batch for Sauce"));
  await screen.findByRole("alert");
  expect(
    screen.getByLabelText("Make a separate batch for Sauce"),
  ).toBeChecked();
});

test("a plan over the path limit shows a notice and saves the same choices", async () => {
  const user = await open({
    ...linked,
    uses: [],
    batches: [],
    expansion: { complete: false, problem: "too_many_paths" },
  });
  expect(
    screen.getByText(
      "This plan links too many paths to expand, so no linked batches are shown.",
    ),
  ).toBeInTheDocument();
  request.mockResolvedValueOnce(linked);
  await user.click(screen.getByRole("button", { name: "Save cooking plan" }));
  await screen.findByText("Cooking plan saved.");
  expect(lastBody().component_choices).toEqual(linked.component_choices);
});

test("a private draft keeps component choices until sign-out clears it", async () => {
  const user = await open(linked);
  await user.type(
    screen.getByLabelText("Measurement context for Sauce (optional)"),
    "warm",
  );
  const drafts = () =>
    Object.keys(sessionStorage).filter((k) =>
      k.startsWith("stockpot.private-draft."),
    );
  await waitFor(() =>
    expect(sessionStorage.getItem(drafts()[0])).toContain(
      '"measurement_context":"warm"',
    ),
  );
  clearPrivateDrafts();
  expect(drafts()).toEqual([]);
});

test.each(["account", "revision"])(
  "a late preview cannot update a different %s",
  async (change) => {
    const user = userEvent.setup();
    const onPlan = vi.fn();
    let answer: (value: unknown) => void = () => {};
    request.mockResolvedValueOnce(linked).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const panel = (shown: Recipe) => (
      <CookPlanPanel key={shown.revision_id} recipe={shown} onPlan={onPlan} />
    );
    const view = renderPanel(panel(recipe));
    await user.click(screen.getByRole("button", { name: "Open cooking plan" }));
    await screen.findByRole("region", { name: "Linked recipes" });
    await user.click(screen.getByRole("button", { name: "Preview plan" }));

    if (change === "account") sessionStorage.setItem("platform-token", "other");
    else view.rerender(panel({ ...recipe, revision_id: "next" }));
    onPlan.mockClear();
    await act(async () => answer({ ...linked, scale: "7" }));

    expect(onPlan).not.toHaveBeenCalledWith(
      expect.objectContaining({ scale: "7" }),
    );
    expect(screen.queryByDisplayValue("7")).toBeNull();
  },
);

test("a save acknowledged after the panel closed is no change to review on return", async () => {
  const user = userEvent.setup();
  let reply!: (value: unknown) => void;
  request
    .mockResolvedValueOnce(plan)
    .mockReturnValueOnce(new Promise((resolve) => (reply = resolve)));
  const view = renderPanel(<CookPlanPanel recipe={recipe} />);
  await user.click(screen.getByRole("button", { name: "Open cooking plan" }));
  await user.selectOptions(
    await screen.findByLabelText("Choice for requirement 1"),
    "dried",
  );
  const kept = () =>
    Object.keys(sessionStorage).filter((key) => key.includes("private-draft"));
  expect(kept()).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "Save cooking plan" }));
  view.unmount();
  await act(async () => reply({ ...plan, version: 1 }));
  request.mockResolvedValue({ ...plan, version: 1 });
  renderPanel(<CookPlanPanel recipe={recipe} />);
  await user.click(screen.getByRole("button", { name: "Open cooking plan" }));
  expect(await screen.findByText("Saved plan")).toBeVisible();
  expect(screen.queryByRole("region", { name: "Plan conflict" })).toBeNull();
  expect(kept()).toEqual([]);
});

const lostReply = () =>
  request.mockRejectedValueOnce(new TypeError("Failed to fetch"));
const saves = () =>
  request.mock.calls.filter(([, method]) => method === "PUT").map((c) => c[2]);
/** Changes the scale and loses the reply to its save. */
async function loseSave() {
  const user = userEvent.setup();
  request.mockResolvedValueOnce(plan);
  const view = renderPanel(<CookPlanPanel recipe={recipe} />);
  await user.click(screen.getByRole("button", { name: "Open cooking plan" }));
  await user.type(await screen.findByLabelText("Cooking scale"), "2");
  lostReply();
  await user.click(screen.getByRole("button", { name: "Save cooking plan" }));
  await screen.findByText("Failed to fetch");
  return { user, view };
}
const savedPlan = { ...plan, version: 5, scale: "12" };

test("edits made after a lost reply wait until that save is confirmed", async () => {
  const { user } = await loseSave();
  await user.type(screen.getByLabelText("Cooking scale"), "3");
  request.mockResolvedValueOnce(savedPlan);
  await user.click(screen.getByRole("button", { name: "Save cooking plan" }));
  await user.click(
    await screen.findByRole("button", {
      name: "Keep my edits against latest plan",
    }),
  );
  expect(saves()[1]).toEqual(saves()[0]);
  // The cook's own save is no conflict with the later edit.
  expect(
    screen.queryByRole("region", { name: "Merged plan conflicts" }),
  ).toBeNull();
  request.mockResolvedValueOnce({ ...savedPlan, version: 6, scale: "123" });
  await user.click(screen.getByRole("button", { name: "Save cooking plan" }));
  await screen.findByText("Cooking plan saved.");
  expect(saves()[2]).toMatchObject({ version: 5, scale: "123" });
});

test("a plan saved by a request whose reply was lost is not offered as a change", async () => {
  const { user, view } = await loseSave();
  view.unmount();
  request.mockResolvedValue(savedPlan);
  renderPanel(<CookPlanPanel recipe={recipe} />);
  await user.click(screen.getByRole("button", { name: "Open cooking plan" }));
  expect(await screen.findByText("Saved plan")).toBeVisible();
  expect(screen.getByLabelText("Cooking scale")).toHaveValue("12");
  expect(screen.queryByRole("region", { name: "Plan conflict" })).toBeNull();
  expect(saves()[1]).toEqual(saves()[0]);
});

test("a preview after a lost reply is no later edit", async () => {
  const { user } = await loseSave();
  request.mockResolvedValueOnce({
    ...plan,
    scale: "12",
    requirements: [{ ...plan.requirements[0], display: "12 tsp" }],
  });
  await user.click(screen.getByRole("button", { name: "Preview plan" }));
  await screen.findByText("Preview updated. Save to keep these choices.");
  request.mockResolvedValueOnce(savedPlan);
  await user.click(screen.getByRole("button", { name: "Save cooking plan" }));
  expect(await screen.findByText("Cooking plan saved.")).toBeVisible();
  expect(screen.queryByRole("region", { name: "Plan conflict" })).toBeNull();
});

test("undoing a tick leaves nothing to save", async () => {
  const user = userEvent.setup();
  request.mockResolvedValueOnce({
    ...plan,
    version: 1,
    checked: ["step:a", "step:b"],
    checklist: {
      ingredients: [],
      steps: [
        { id: "a", text: "Chop" },
        { id: "b", text: "Fry" },
      ],
    },
  });
  renderPanel(<CookPlanPanel recipe={recipe} />);
  await user.click(screen.getByRole("button", { name: "Open cooking plan" }));
  const chop = await screen.findByLabelText("Chop");
  await user.click(chop);
  expect(screen.getByText(/Changes are unsynced/)).toBeVisible();
  await user.click(chop);
  expect(screen.getByText("Saved plan")).toBeVisible();
});

const groceries = {
  id: "list",
  recipe_id: "recipe",
  revision_id: "rev",
  plan_version: 1,
  version: 1,
  lines: [
    {
      id: "flour",
      food_id: null,
      food: "Flour",
      original: "flour",
      unit: "g",
      shortfall: "800",
      package_size: null,
      packages: null,
      purchase_amount: "800",
      selected: false,
      optional: false,
      estimated: false,
      uncertain: false,
    },
  ],
};
const bought = {
  ...groceries,
  version: 2,
  lines: [{ ...groceries.lines[0], selected: true }],
};
const checked = {
  required: "ready",
  optional: "ready",
  rows: [],
  search_limited: false,
  suggestions: [],
};
/** Opens a grocery list from the plan and marks its line. */
async function openGroceries() {
  const user = await open({ ...linked, version: 1, stock_check: checked });
  request.mockResolvedValueOnce(groceries);
  await user.click(
    screen.getByRole("button", { name: "Create or open grocery list" }),
  );
  await user.click(await screen.findByLabelText("Mark for purchase"));
  return user;
}
async function reopenPlan(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Close cooking plan" }));
  await user.click(screen.getByRole("button", { name: "Open cooking plan" }));
}

test("a saved grocery list is still the saved one after the plan is closed and opened", async () => {
  request.mockResolvedValue({ cook_records: [], cook_reviews: [] });
  const user = await openGroceries();
  request.mockResolvedValueOnce(bought);
  await user.click(screen.getByRole("button", { name: "Save grocery list" }));
  await screen.findByText("Grocery list saved.");
  await reopenPlan(user);
  expect(await screen.findByLabelText("Mark for purchase")).toBeChecked();
});

test("a slow older grocery list never replaces a newer one", async () => {
  request.mockResolvedValue({ cook_records: [], cook_reviews: [] });
  const user = await openGroceries();
  let answer!: (reply: unknown) => void;
  request.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  await user.click(
    screen.getByRole("button", { name: "Create or open grocery list" }),
  );
  request.mockResolvedValueOnce(bought);
  await user.click(screen.getByRole("button", { name: "Save grocery list" }));
  await screen.findByText("Grocery list saved.");
  await act(async () => answer(groceries));
  expect(screen.getByLabelText("Mark for purchase")).toBeChecked();
  await reopenPlan(user);
  expect(await screen.findByLabelText("Mark for purchase")).toBeChecked();
});

test("receive amounts typed after reopening survive the reply to an earlier receive", async () => {
  request.mockResolvedValue({ cook_records: [], cook_reviews: [] });
  const user = await openGroceries();
  request.mockResolvedValueOnce(bought);
  await user.click(screen.getByRole("button", { name: "Save grocery list" }));
  await screen.findByText("Grocery list saved.");
  let answer!: (reply: unknown) => void;
  request.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  await user.click(
    screen.getByRole("button", { name: "Receive checked purchases" }),
  );
  await reopenPlan(user);
  const amount = await screen.findByLabelText(/^Amount received/);
  await user.clear(amount);
  await user.type(amount, "950");
  await act(async () => answer({ ...bought, version: 3 }));
  expect(screen.getByLabelText(/^Amount received/)).toHaveValue("950");
});

/** The list as someone else saved it since. */
const elsewhere = {
  ...bought,
  version: 3,
  lines: [{ ...bought.lines[0], purchase_amount: "900" }],
};
const changedList = () =>
  new RequestError("Grocery list changed. Reload before receiving.", 409, {
    code: "grocery_list_changed",
    version: 3,
  });

test("after a refused receipt the button shows the newer list", async () => {
  request.mockResolvedValue({ cook_records: [], cook_reviews: [] });
  const user = await openGroceries();
  request.mockResolvedValueOnce(bought);
  await user.click(screen.getByRole("button", { name: "Save grocery list" }));
  await screen.findByText("Grocery list saved.");
  request.mockRejectedValueOnce(changedList());
  await user.click(
    screen.getByRole("button", { name: "Receive checked purchases" }),
  );
  await screen.findByText(/Your edits are unsynced/);
  request.mockResolvedValueOnce(elsewhere);
  await user.click(
    screen.getByRole("button", { name: "Create or open grocery list" }),
  );
  await screen.findByText("Grocery list ready.");
  expect(screen.getByLabelText("Purchase amount (g)")).toHaveValue("900");
  expect(screen.queryByText(/Your edits are unsynced/)).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Receive checked purchases" }),
  ).toBeEnabled();
});

test("unsaved grocery edits survive a refusal and the button", async () => {
  request.mockResolvedValue({ cook_records: [], cook_reviews: [] });
  const user = await openGroceries();
  const amount = screen.getByLabelText("Purchase amount (g)");
  await user.clear(amount);
  await user.type(amount, "1200");
  request.mockRejectedValueOnce(changedList());
  await user.click(screen.getByRole("button", { name: "Save grocery list" }));
  await screen.findByText(/Your edits are unsynced/);
  request.mockResolvedValueOnce(elsewhere);
  await user.click(
    screen.getByRole("button", { name: "Create or open grocery list" }),
  );
  const latest = await screen.findByRole("region", {
    name: "Latest grocery list",
  });
  expect(latest).toHaveTextContent("Flour · 900 g");
  expect(screen.getByLabelText("Purchase amount (g)")).toHaveValue("1200");
  await user.click(
    screen.getByRole("button", { name: "Keep my edits against latest list" }),
  );
  expect(screen.getByLabelText("Purchase amount (g)")).toHaveValue("1200");
});

test("edits made after a receipt survive its late reply and a reload", async () => {
  request.mockResolvedValue({ cook_records: [], cook_reviews: [] });
  const user = await openGroceries();
  request.mockResolvedValueOnce(bought);
  await user.click(screen.getByRole("button", { name: "Save grocery list" }));
  await screen.findByText("Grocery list saved.");
  let answer!: (reply: unknown) => void;
  request.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  await user.click(
    screen.getByRole("button", { name: "Receive checked purchases" }),
  );
  await reopenPlan(user);
  const amount = await screen.findByLabelText("Purchase amount (g)");
  await user.clear(amount);
  await user.type(amount, "1200");
  await act(async () => answer(elsewhere));
  expect(screen.getByLabelText("Purchase amount (g)")).toHaveValue("1200");

  // A reload keeps only what the tab stored.
  cleanup();
  const again = await open({ ...linked, version: 1, stock_check: checked });
  request.mockResolvedValueOnce(elsewhere);
  await again.click(
    screen.getByRole("button", { name: "Create or open grocery list" }),
  );
  expect(await screen.findByLabelText("Purchase amount (g)")).toHaveValue(
    "1200",
  );
  expect(
    screen.getByRole("region", { name: "Latest grocery list" }),
  ).toHaveTextContent("Flour · 900 g");
});

test("a receipt answered after closing leaves nothing to review", async () => {
  request.mockResolvedValue({ cook_records: [], cook_reviews: [] });
  const user = await openGroceries();
  request.mockResolvedValueOnce(bought);
  await user.click(screen.getByRole("button", { name: "Save grocery list" }));
  const amount = await screen.findByLabelText(/^Amount received/);
  await user.clear(amount);
  await user.type(amount, "500");
  let answer!: (reply: unknown) => void;
  request.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  await user.click(
    screen.getByRole("button", { name: "Receive checked purchases" }),
  );
  await user.click(screen.getByRole("button", { name: "Close cooking plan" }));
  await act(async () => answer(elsewhere));
  await user.click(screen.getByRole("button", { name: "Open cooking plan" }));
  expect(await screen.findByLabelText("Purchase amount (g)")).toHaveValue(
    "900",
  );
  expect(
    screen.queryByRole("region", { name: "Latest grocery list" }),
  ).toBeNull();
});

test("closing the plan while its grocery list saves shows the saved list on return", async () => {
  request.mockResolvedValue({ cook_records: [], cook_reviews: [] });
  const user = await openGroceries();
  let answer!: (reply: unknown) => void;
  request.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  await user.click(screen.getByRole("button", { name: "Save grocery list" }));
  await user.click(screen.getByRole("button", { name: "Close cooking plan" }));
  await act(async () => answer(bought));
  // Opening it again confirms the save.
  request.mockImplementation((_, method) =>
    method === "PUT" ? bought : { cook_records: [], cook_reviews: [] },
  );
  await user.click(screen.getByRole("button", { name: "Open cooking plan" }));
  expect(await screen.findByLabelText("Mark for purchase")).toBeChecked();
  expect(
    screen.getByRole("button", { name: "Receive checked purchases" }),
  ).toBeEnabled();
  expect(
    screen.queryByRole("region", { name: "Latest grocery list" }),
  ).toBeNull();
});

test("an ended session signs out", async () => {
  request.mockRejectedValueOnce(new RequestError("Sign in required", 401));
  const { signOut } = renderPanel(<CookPlanPanel recipe={recipe} />);
  await userEvent.click(
    screen.getByRole("button", { name: "Open cooking plan" }),
  );
  await waitFor(() => expect(signOut).toHaveBeenCalledOnce());
});

test.each(["blocked", "recipe_archived"])(
  "an archived recipe refused as %s gives the reason and is no conflict",
  async (code) => {
    const message = "Unarchive the recipe before changing its plan";
    const user = await open(linked);
    for (const name of ["Preview plan", "Save cooking plan"]) {
      request.mockRejectedValueOnce(new RequestError(message, 409, { code }));
      await user.click(screen.getByRole("button", { name }));
      expect(await screen.findByRole("alert")).toHaveTextContent(message);
      expect(
        screen.queryByRole("region", { name: "Plan conflict" }),
      ).toBeNull();
      expect(
        screen.getByRole("button", { name: "Save cooking plan" }),
      ).toBeEnabled();
    }
  },
);

const start = () => screen.getByRole("button", { name: "Start cooking" });
const previewOf = (
  body: { dishes: Array<{ id: string }> },
  digest: string,
) => ({
  multiplier: "1",
  ready: true,
  preview_digest: digest,
  dishes: [{ ...body.dishes[0], flags: [] }],
  plan: {
    required: "ready",
    optional: "ready",
    search_limited: false,
    expansion: { complete: true, problem: null },
    needs: [],
    suggestions: [],
    prepared_stock: [],
    warnings: [],
    dishes: [
      {
        dish_id: body.dishes[0].id,
        scale: "2",
        adjustments: [],
        requirements: [
          { ...plan.requirements[0], display: "2 tsp" },
          {
            ...plan.requirements[0],
            id: "salt",
            food: "salt",
            included: false,
          },
        ],
        uses: [],
        batches: [
          {
            batch_id: "b",
            title: "Sauce",
            requirements: [
              {
                ...plan.requirements[0],
                food: "tomatoes",
                display: "200 g",
                choices: [{ id: "t", food: "tomatoes" }],
              },
            ],
          },
        ],
      },
    ],
  },
});

test("a saved cooking plan shows its amounts first, then starts as one dish", async () => {
  const user = userEvent.setup();
  const onCook = vi.fn();
  const saved = {
    ...plan,
    version: 3,
    scale: "2",
    selections: { herb: { ...selection, included: false }, fixed: selection },
    component_choices: [{ path: ["u"], revision_id: "s", output_id: "o" }],
  };
  const writes: Array<[string, unknown]> = [];
  let digest = "first";
  request.mockImplementation((path, method, body) => {
    if (!body) return saved;
    if (path === "/meals/preview") return previewOf(body as never, digest);
    writes.push([method + " " + path, body]);
    if (digest === "first") {
      digest = "second";
      throw new RequestError("The plan or its stock changed.", 409, {
        code: "preview_changed",
      });
    }
    return { id: "cooking" };
  });
  renderPanel(<CookPlanPanel recipe={recipe} onCook={onCook} />);
  await user.click(screen.getByRole("button", { name: "Open cooking plan" }));
  await screen.findByText("Saved plan");
  expect(start()).toBeDisabled();
  expect(start()).toHaveAccessibleDescription(
    "Review the amounts before you start.",
  );
  await user.click(
    screen.getByRole("button", { name: "Review before cooking" }),
  );
  const review = await screen.findByRole("region", { name: "Cook this plan" });
  expect(await within(review).findByText("Amounts at 2×")).toBeVisible();
  expect(review).toHaveTextContent(
    "2 tsp fresh oregano · Picked automatically",
  );
  expect(review).toHaveTextContent("Leave out salt");
  expect(review).toHaveTextContent("For its Sauce batch200 g tomatoes");
  expect(writes).toEqual([]);

  await user.click(start());
  expect(await screen.findByText(/^Cooking did not start/)).toHaveTextContent(
    "The plan or its stock changed.",
  );
  expect(screen.getByLabelText("Cooking scale")).toHaveValue("2");
  await waitFor(() => expect(start()).toBeEnabled());
  await user.click(start());
  await waitFor(() => expect(onCook).toHaveBeenCalledWith("cooking"));
  expect(writes[1]).toEqual([
    "POST /cook-sessions",
    {
      operation_id: expect.any(String),
      multiplier: "1",
      preview_digest: "second",
      dishes: [
        {
          id: expect.stringMatching(/^temp:/),
          recipe_id: "recipe",
          revision_id: "rev",
          included: true,
          factor: "2",
          selections: {
            herb: { ...selection, included: false, inclusion_explicit: true },
            fixed: selection,
          },
          component_choices: saved.component_choices,
        },
      ],
    },
  ]);
});

test("cooking cannot start from unsaved plan changes or an older revision", async () => {
  const user = userEvent.setup();
  request.mockResolvedValueOnce({ ...plan, version: 1 });
  const view = renderPanel(<CookPlanPanel recipe={recipe} onCook={vi.fn()} />);
  await user.click(screen.getByRole("button", { name: "Open cooking plan" }));
  await screen.findByText("Saved plan");
  await user.type(screen.getByLabelText("Cooking scale"), "2");
  expect(start()).toHaveAccessibleDescription(/unsaved changes/);
  expect(
    screen.getByRole("button", { name: "Review before cooking" }),
  ).toBeDisabled();
  view.unmount();
  clearPrivateDrafts();
  request.mockResolvedValueOnce({
    ...plan,
    version: 1,
    current_revision: "new",
  });
  renderPanel(<CookPlanPanel recipe={recipe} onCook={vi.fn()} />);
  await user.click(screen.getByRole("button", { name: "Open cooking plan" }));
  await screen.findByText("Saved plan");
  expect(start()).toHaveAccessibleDescription(/earlier recipe revision/);
});

test("the scale of Cook survives discarding a plan of an earlier revision", async () => {
  const user = userEvent.setup();
  const onPlan = vi.fn();
  let gone = false;
  request.mockImplementation((_path, method, body) => {
    if (method === "DELETE") {
      gone = true;
      return {};
    }
    const { scale } = (body ?? { scale: "1" }) as { scale: string };
    return gone
      ? { ...plan, scale }
      : { ...plan, version: 1, current_revision: "new" };
  });
  renderPanel(
    <CookPlanPanel
      recipe={recipe}
      cook={{ scale: "2" }}
      onPlan={onPlan}
      onCook={vi.fn()}
    />,
  );
  await screen.findByRole("button", { name: "Discard saved plan" });
  onPlan.mockClear();
  await user.click(screen.getByRole("button", { name: "Discard saved plan" }));
  await user.click(
    screen.getByRole("button", { name: "Confirm discard plan" }),
  );
  await waitFor(() =>
    expect(screen.getByLabelText("Cooking scale")).toHaveValue("2"),
  );
  await waitFor(() => expect(onPlan).toHaveBeenCalled());
  // The page never hears the defaults, which would set it back to its own servings.
  for (const [shown] of onPlan.mock.calls)
    expect(shown).toMatchObject({ scale: "2" });
});

test("a start with no answer is repeated, even after another review", async () => {
  const user = userEvent.setup();
  const onCook = vi.fn();
  const writes: unknown[] = [];
  request.mockImplementation((path, _method, body) => {
    if (!body) return { ...plan, version: 1 };
    if (path === "/meals/preview") return previewOf(body as never, "same");
    writes.push(body);
    if (writes.length === 1) throw new TypeError("Failed to fetch");
    return { id: "cooking" };
  });
  renderPanel(<CookPlanPanel recipe={recipe} onCook={onCook} />);
  await user.click(screen.getByRole("button", { name: "Open cooking plan" }));
  await screen.findByText("Saved plan");
  await user.click(
    screen.getByRole("button", { name: "Review before cooking" }),
  );
  await waitFor(() => expect(start()).toBeEnabled());
  await user.click(start());
  expect(await screen.findByText(/cooking may have started/)).toBeVisible();
  await user.click(
    screen.getByRole("button", { name: "Review the amounts again" }),
  );
  await waitFor(() => expect(start()).toBeEnabled());
  await user.click(start());
  await waitFor(() => expect(onCook).toHaveBeenCalledTimes(1));
  expect(writes[1]).toEqual(writes[0]);
});

const stockRow = (status: string, value: string) => ({
  requirement_id: "herb",
  food: "Oregano",
  food_id: "food:oregano",
  included: true,
  optional: true,
  status,
  unit: null,
  needed: null,
  allocated: null,
  shortfall: null,
  quantity_unverified: status === "available",
  stock_detail: [
    {
      unit: "presence",
      state: "",
      basis: "",
      value,
      estimated: false,
      stale: false,
    },
  ],
  options: [
    {
      choice_id: "fresh",
      food_id: "food:oregano",
      food: "Oregano",
      status,
      available: status !== "out",
    },
  ],
});
async function openStock(status: string, value: string) {
  request.mockResolvedValueOnce({
    ...plan,
    stock_check: {
      required: "uncertain",
      optional: "uncertain",
      rows: [stockRow(status, value)],
      suggestions: [],
      search_limited: false,
    },
  });
  renderPanel(<CookPlanPanel recipe={recipe} />);
  await userEvent.click(
    screen.getByRole("button", { name: "Open cooking plan" }),
  );
}

test.each([
  ["available", "half", "On hand", "Recorded Half"],
  ["available", "available", "On hand", "Recorded Plenty"],
  ["low", "low", "Running low", "Recorded A little"],
  ["out", "out", "Out", "Recorded Out"],
])(
  "a status is not a level, and recorded levels read as words (%s, %s)",
  async (status, value, said, level) => {
    await openStock(status, value);
    const detail = await screen.findByText(/^Recorded /, {
      selector: "li li",
    });
    expect(detail.textContent?.trim()).toBe(level);
    expect(detail.closest("ul")!.parentElement).toHaveTextContent(
      "Oregano · " + said + " · Optional",
    );
    expect(screen.getByText(/Provisional choice/)).toHaveTextContent(
      "Stock " + said,
    );
    expect(
      screen.getByRole("option", { name: "Oregano · " + said }),
    ).toBeInTheDocument();
  },
);
