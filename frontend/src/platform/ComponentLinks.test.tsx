import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import { ComponentLinks, type LinkState } from "./ComponentLinks";
import { RequestError, type Document, type Recipe } from "./api";
import { renderPanel, scripted } from "./fakeServer";
import { LinkedRecipes } from "./recipe/LinkedRecipes";
import { marksOf } from "./recipe/marks";
import { listed } from "./recipes.fixture";

const request = scripted();

const output = {
  id: "o",
  label: "Red sauce",
  yield: { amount: "400", unit: "g" },
};
let parents: Array<{ id: string; title: string; current: boolean }> = [];
const sauce: Recipe = {
  id: "sauce",
  revision_id: "s1",
  number: 1,
  document: {
    version: 1,
    title: "Sauce",
    ingredients: [],
    steps: [],
    outputs: [output],
  },
};
const parentDocument: Document = {
  version: 1,
  title: "Lasagna",
  ingredients: [],
  steps: [{ id: "step", text: "Layer." }],
  engineering: {
    complete: false,
    totals: [],
    actions: [
      {
        id: "layer",
        step_id: "step",
        label: "Layer sheets",
        prerequisites: [],
        inputs: [],
        outputs: [],
      },
    ],
  },
};
const use = {
  id: "u",
  label: "Sauce · Red sauce",
  recipe_id: "sauce",
  revision_id: "s1",
  output_id: "o",
  amount: "100",
  unit: "g",
};

const snapshot = (
  revision: string,
  number: number,
  grams: string,
  step: string,
) => ({
  revision_id: revision,
  number,
  title: "Sauce",
  output: { ...output, yield: { amount: grams, unit: "g" } },
  ingredients: ["200 g tomatoes"],
  steps: [step],
});
const unchanged: LinkState = {
  id: "u",
  flags: [],
  reviewed: snapshot("s1", 1, "400", "Simmer briefly."),
  current: snapshot("s1", 1, "400", "Simmer briefly."),
};
const changed: LinkState = {
  id: "u",
  flags: ["changed"],
  reviewed: snapshot("s1", 1, "400", "Simmer briefly."),
  current: snapshot("s2", 2, "800", "Simmer for an hour."),
};

let states: LinkState[] = [];
beforeEach(() => {
  sessionStorage.setItem("platform-token", "alice");
  states = [unchanged];
  parents = [];
  request.mockImplementation(async (path) => {
    if (path === "/recipes")
      return {
        recipes: [
          listed(sauce),
          listed({
            ...sauce,
            id: "parent",
            document: { ...sauce.document, title: "Lasagna" },
          }),
          listed({
            ...sauce,
            id: "old",
            archived: true,
            document: { ...sauce.document, title: "Old sauce" },
          }),
        ],
      };
    if (path === "/recipes/parent/dependencies")
      return { dependent_recipes: parents };
    if (path === "/components/review") return { links: states };
    if (path.startsWith("/catalog/search"))
      return {
        foods: [{ id: "food:tomato", name: "Tomato paste", form: "" }],
      };
    throw new Error("Unexpected request " + path);
  });
});

/** The links as the recipe page shows them, before its amounts are in. */
const ComponentSummary = ({
  document,
  onOpen,
}: {
  document: Document;
  onOpen: (id: string) => void;
}) => (
  <LinkedRecipes
    recipe={{ ...sauce, id: "parent", document }}
    amounts={{ shown: AS_WRITTEN, loading: false, retry: vi.fn() }}
    marks={marksOf(null)}
    kitchen={false}
    onOpen={onOpen}
  />
);
const AS_WRITTEN = {
  ...{ scale: "1", steps: null, summary: null, summaryError: "" },
  ...{ plan: null, linked: null, linkedError: "", note: null },
};

let saved: Document;
function Editor({ initial }: { initial: Document }) {
  const [document, setDocument] = useState(initial);
  saved = document;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        throw new Error("The form must not submit");
      }}
    >
      <ComponentLinks
        document={document}
        recipeId="parent"
        onChange={setDocument}
      />
    </form>
  );
}

test("sets an output with its yield and household food", async () => {
  const user = userEvent.setup();
  renderPanel(<Editor initial={parentDocument} />);
  await user.click(screen.getByRole("button", { name: "Add output" }));
  await user.type(screen.getByLabelText("Output label"), "Lasagna tray");
  expect(saved.outputs).toEqual([
    { id: expect.stringMatching(/^temp:/), label: "Lasagna tray" },
  ]);
  await user.type(screen.getByLabelText("Yield amount"), "2");
  expect(screen.getByLabelText("Yield unit")).toBeRequired();
  await user.type(screen.getByLabelText("Yield unit"), "kg");
  expect(saved.outputs![0].yield).toEqual({ amount: "2", unit: "kg" });
  await user.type(
    screen.getByLabelText("Find household food"),
    "tomato{Enter}",
  );
  await user.click(
    await screen.findByRole("button", { name: "Use Tomato paste" }),
  );
  expect(saved.outputs![0].food_id).toBe("food:tomato");
  await user.click(screen.getByRole("button", { name: "Remove food link" }));
  expect(saved.outputs![0]).not.toHaveProperty("food_id");
  await user.clear(screen.getByLabelText("Yield amount"));
  await user.clear(screen.getByLabelText("Yield unit"));
  expect(saved.outputs![0]).not.toHaveProperty("yield");
  await user.click(screen.getByRole("button", { name: "Remove output" }));
  expect(saved.outputs).toBeUndefined();
});

test("links a saved output, offering neither this recipe nor an archived one", async () => {
  const user = userEvent.setup();
  renderPanel(<Editor initial={parentDocument} />);
  await user.click(screen.getByRole("button", { name: "Link a saved recipe" }));
  const picker = await screen.findByLabelText("Recipe to link");
  expect(
    within(picker)
      .getAllByRole("option")
      .map((o) => o.textContent),
  ).toEqual(["Select recipe", "Sauce"]);
  await user.selectOptions(picker, "sauce");
  await user.selectOptions(screen.getByLabelText("Output to use"), "o");
  await user.click(screen.getByRole("button", { name: "Add link" }));
  await user.type(screen.getByLabelText("Required amount"), "150");
  await user.selectOptions(screen.getByLabelText("Consuming action"), "layer");
  expect(saved.components).toEqual([
    {
      ...use,
      id: expect.stringMatching(/^temp:/),
      amount: "150",
      action_id: "layer",
    },
  ]);
  await user.click(screen.getByRole("button", { name: "Remove link" }));
  expect(saved.components).toBeUndefined();
});

test("compares revisions side by side and accepts the current one only when asked", async () => {
  states = [changed];
  const user = userEvent.setup();
  renderPanel(<Editor initial={{ ...parentDocument, components: [use] }} />);
  const before = await screen.findByRole("region", {
    name: "Last reviewed revision",
  });
  const after = screen.getByRole("region", { name: "Current revision" });
  expect(before).toHaveTextContent("Revision 1");
  expect(before).toHaveTextContent("400 g");
  expect(before).toHaveTextContent("Simmer briefly.");
  expect(after).toHaveTextContent("800 g");
  expect(after).toHaveTextContent("Simmer for an hour.");
  expect(screen.getByText("Changed since last review")).toBeVisible();
  expect(saved.components![0].revision_id).toBe("s1");
  await user.click(
    screen.getByRole("button", { name: "Use current revision" }),
  );
  expect(saved.components![0].revision_id).toBe("s2");
});

test("relinks an imported use without giving it a new identity", async () => {
  states = [{ id: "u", flags: ["unlinked"], reviewed: null, current: null }];
  const user = userEvent.setup();
  renderPanel(
    <Editor
      initial={{
        ...parentDocument,
        components: [{ id: "u", label: "Old sauce", amount: "100", unit: "g" }],
      }}
    />,
  );
  expect(await screen.findByText("Needs relinking")).toBeVisible();
  await user.click(
    screen.getByRole("button", { name: "Choose linked recipe" }),
  );
  await user.selectOptions(
    await screen.findByLabelText("Recipe to link"),
    "sauce",
  );
  await user.selectOptions(screen.getByLabelText("Output to use"), "o");
  await user.click(screen.getByRole("button", { name: "Replace link" }));
  expect(saved.components).toEqual([use]);
});

test("ignores a review that arrives after a newer one", async () => {
  let finish!: (value: { links: LinkState[] }) => void;
  request.mockImplementationOnce(
    (() =>
      new Promise<{ links: LinkState[] }>((resolve) => {
        finish = resolve;
      })) as unknown as typeof request,
  );
  const user = userEvent.setup();
  renderPanel(<Editor initial={{ ...parentDocument, components: [use] }} />);
  states = [{ ...unchanged, flags: ["incompatible"] }];
  await user.type(screen.getByLabelText("Required unit"), "x");
  expect(
    await screen.findByText("Unit does not match the yield"),
  ).toBeVisible();
  await act(async () => finish({ links: [changed] }));
  expect(
    screen.queryByText("Changed since last review"),
  ).not.toBeInTheDocument();
});

test("shows the linked method and opens the child without editing", async () => {
  states = [changed];
  const open = vi.fn();
  const user = userEvent.setup();
  renderPanel(
    <ComponentSummary
      document={{
        ...parentDocument,
        components: [{ ...use, action_id: "layer" }],
        outputs: [{ id: "dish", label: "Tray" }],
      }}
      onOpen={open}
    />,
  );
  const section = screen.getByRole("region", {
    name: "Outputs and linked recipes",
  });
  expect(section).toHaveTextContent("Tray — yield unknown");
  expect(section).toHaveTextContent("100 g of Sauce · Red sauce");
  expect(section).toHaveTextContent("Used by Layer sheets");
  expect(
    await screen.findByRole("region", { name: "Current revision" }),
  ).toHaveTextContent("Simmer for an hour.");
  expect(
    screen.getByRole("region", { name: "Last reviewed revision" }),
  ).toHaveTextContent("Simmer briefly.");
  expect(
    screen.queryByRole("button", { name: "Use current revision" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Open Sauce" }));
  expect(open).toHaveBeenCalledWith("sauce");
});

test("names the recipes that rely on this one before an output changes", async () => {
  parents = [
    { id: "a", title: "Sunday lasagna", current: true },
    { id: "b", title: "Dropped", current: false },
  ];
  renderPanel(<Editor initial={{ ...parentDocument, outputs: [output] }} />);
  expect(
    (await screen.findByText(/Linked by Sunday lasagna\./)).closest("p"),
  ).toHaveTextContent("Changing or removing an output asks them to review.");
  expect(screen.queryByText(/Dropped/)).not.toBeInTheDocument();
});

test("says so when it cannot check which recipes rely on this one", async () => {
  request.mockImplementationOnce(async () => {
    throw new Error("Offline");
  });
  renderPanel(<Editor initial={{ ...parentDocument, outputs: [output] }} />);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Could not check which recipes link here: Offline",
  );
});

test("asks only what decides a flag and clears a failure once a check succeeds", async () => {
  request.mockImplementationOnce(async () => {
    throw new Error("Offline");
  });
  const user = userEvent.setup();
  renderPanel(<Editor initial={{ ...parentDocument, components: [use] }} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Offline");
  await user.type(screen.getByLabelText("Required unit"), "x");
  await vi.waitFor(() =>
    expect(screen.queryByRole("alert")).not.toBeInTheDocument(),
  );
  expect(request).toHaveBeenLastCalledWith("/components/review", "POST", {
    components: [
      {
        id: "u",
        recipe_id: "sauce",
        revision_id: "s1",
        output_id: "o",
        unit: "gx",
      },
    ],
  });
});

test("refuses a zero amount in the field before saving", async () => {
  const user = userEvent.setup();
  renderPanel(
    <Editor
      initial={{ ...parentDocument, components: [{ ...use, amount: "" }] }}
    />,
  );
  const amount = screen.getByLabelText<HTMLInputElement>("Required amount");
  for (const [value, valid] of [
    ["0", false],
    ["0.0", false],
    ["0/5", false],
    ["1/0", false],
    ["0.5", true],
    ["1/2", true],
    ["100", true],
  ] as const) {
    await user.clear(amount);
    await user.type(amount, value);
    expect([value, amount.validity.patternMismatch]).toEqual([value, !valid]);
  }
});

test("shows the surviving food of a retired link", async () => {
  const user = userEvent.setup();
  const fallback = request.getMockImplementation()!;
  request.mockImplementation(((path: string, ...rest: []) =>
    path === "/catalog/foods/food%3Aroma"
      ? Promise.resolve({ id: "food:tomato", name: "Tomato", form: "" })
      : fallback(path, ...rest)) as unknown as typeof request);
  renderPanel(
    <Editor
      initial={{
        ...parentDocument,
        outputs: [{ ...output, food_id: "food:roma" }],
      }}
    />,
  );
  expect(await screen.findByText(/Household food: Tomato/)).toBeVisible();
  // The answer is for the link as saved, so it is asked for once.
  await user.type(screen.getByLabelText("Output label"), "!");
  expect(
    request.mock.calls.filter(([path]) => path.startsWith("/catalog/foods/")),
  ).toHaveLength(1);
});

test("drops a food search that answers after a newer one", async () => {
  const answers: Array<(foods: unknown) => void> = [];
  request.mockImplementation(
    (() =>
      new Promise((resolve) =>
        answers.push(resolve),
      )) as unknown as typeof request,
  );
  const user = userEvent.setup();
  renderPanel(
    <Editor
      initial={{
        ...parentDocument,
        outputs: [{ id: "temp:o", label: "Tray" }],
      }}
    />,
  );
  await user.type(screen.getByLabelText("Find household food"), "tom{Enter}");
  await user.type(screen.getByLabelText("Find household food"), "ato{Enter}");
  const [first, second] = answers.slice(-2);
  await act(async () =>
    second({ foods: [{ id: "b", name: "Tomato", form: "" }] }),
  );
  await act(async () =>
    first({ foods: [{ id: "a", name: "Tom yum", form: "" }] }),
  );
  expect(screen.getByRole("button", { name: "Use Tomato" })).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Use Tom yum" }),
  ).not.toBeInTheDocument();
});

test.each([
  ["sign-out", () => sessionStorage.removeItem("platform-token")],
  ["an account switch", () => sessionStorage.setItem("platform-token", "bob")],
])(
  "ignores review, picker, dependency and food answers that arrive after %s",
  async (_, leave) => {
    const answers: Record<string, (value: unknown) => void> = {};
    request.mockImplementation(
      ((path: string) =>
        new Promise((resolve) => {
          answers[path.split("?")[0]] = resolve;
        })) as unknown as typeof request,
    );
    const user = userEvent.setup();
    renderPanel(
      <Editor
        initial={{
          ...parentDocument,
          components: [use],
          outputs: [
            { ...output, food_id: "food:tomato" },
            { id: "temp:tray", label: "Tray" },
          ],
        }}
      />,
    );
    await user.type(screen.getByLabelText("Find household food"), "tom{Enter}");
    await user.click(
      screen.getByRole("button", { name: "Link a saved recipe" }),
    );
    leave();
    await act(async () => {
      answers["/components/review"]({ links: [changed] });
      answers["/recipes"]({ recipes: [listed(sauce)] });
      answers["/recipes/parent/dependencies"]({
        dependent_recipes: [{ title: "Sunday lasagna", current: true }],
      });
      answers["/catalog/foods/food%3Atomato"]({
        id: "food:tomato",
        name: "Tomato paste",
        form: "",
      });
      answers["/catalog/search"]({
        foods: [{ id: "food:tomato", name: "Tomato puree", form: "" }],
      });
    });
    for (const late of [
      /Changed since last review/,
      /Sunday lasagna/,
      /Tomato paste/,
      /Tomato puree/,
    ])
      expect(screen.queryByText(late)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "Sauce" }),
    ).not.toBeInTheDocument();
  },
);

test("ignores a review of a link or reviewed revision that has since changed", async () => {
  const answers: Array<(reviewed: { links: LinkState[] }) => void> = [];
  request.mockImplementation(
    (() =>
      new Promise<{ links: LinkState[] }>((resolve) =>
        answers.push(resolve),
      )) as unknown as typeof request,
  );
  const view = renderPanel(
    <ComponentSummary
      document={{ ...parentDocument, components: [use] }}
      onOpen={vi.fn()}
    />,
  );
  view.rerender(
    <ComponentSummary
      document={{
        ...parentDocument,
        components: [{ ...use, revision_id: "s2" }],
      }}
      onOpen={vi.fn()}
    />,
  );
  await act(async () => answers[0]({ links: [changed] }));
  expect(
    screen.queryByText("Changed since last review"),
  ).not.toBeInTheDocument();
});

test("reads every flag as text", async () => {
  const flags = {
    changed: "Changed since last review",
    archived: "Linked recipe is archived",
    incompatible: "Unit does not match the yield",
    missing_output: "Output was removed",
    unknown_yield: "Yield unknown",
    unlinked: "Needs relinking",
    missing: "Linked recipe is unavailable",
  };
  states = [
    { id: "u", flags: Object.keys(flags), reviewed: null, current: null },
  ];
  renderPanel(
    <ComponentSummary
      document={{ ...parentDocument, components: [use] }}
      onOpen={vi.fn()}
    />,
  );
  for (const text of Object.values(flags))
    expect(await screen.findByText(text)).toBeVisible();
});

test("explains why there is nothing to link yet", async () => {
  request.mockImplementation(async () => ({ recipes: [] }));
  const user = userEvent.setup();
  renderPanel(<Editor initial={parentDocument} />);
  await user.click(screen.getByRole("button", { name: "Link a saved recipe" }));
  expect(
    await screen.findByText(
      "Give another saved recipe an output before linking it.",
    ),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Add link" })).toBeDisabled();
});

test("names every control", async () => {
  states = [changed];
  const user = userEvent.setup();
  const { container } = renderPanel(
    <Editor
      initial={{
        ...parentDocument,
        components: [use],
        outputs: [{ id: "temp:tray", label: "Tray" }],
      }}
    />,
  );
  await user.type(screen.getByLabelText("Find household food"), "tom{Enter}");
  await user.click(
    await screen.findByRole("button", { name: "Change linked recipe" }),
  );
  await screen.findByRole("button", { name: "Use Tomato paste" });
  const controls = [...container.querySelectorAll("input, select, button")];
  for (const control of controls) expect(control).toHaveAccessibleName();
  for (const name of [
    "Output label",
    "Yield amount",
    "Yield unit",
    "Find household food",
    "Required amount",
    "Required unit",
    "Consuming action",
    "Recipe to link",
    "Output to use",
  ])
    expect(screen.getByLabelText(name)).toBeInTheDocument();
  for (const name of [
    "Search foods",
    "Use Tomato paste",
    "Use current revision",
    "Change linked recipe",
    "Remove link",
    "Remove output",
    "Add output",
    "Replace link",
  ])
    expect(screen.getByRole("button", { name })).toBeInTheDocument();
});

test.each([
  ["another output of the same child", changed, { output_id: "o2" }],
  [
    "a link chosen after none",
    { id: "u", flags: ["unlinked"], reviewed: null, current: null },
    {},
  ],
])(
  "drops the shown review once the use points at %s",
  async (_, shown, next) => {
    const first = shown.flags.includes("unlinked")
      ? {
          ...use,
          recipe_id: undefined,
          revision_id: undefined,
          output_id: undefined,
        }
      : use;
    states = [shown];
    const view = renderPanel(
      <ComponentSummary
        document={{ ...parentDocument, components: [first] }}
        onOpen={vi.fn()}
      />,
    );
    const label = shown.flags.includes("unlinked")
      ? "Needs relinking"
      : "Changed since last review";
    expect(await screen.findByText(label)).toBeVisible();
    request.mockImplementation(async () => {
      throw new Error("Offline");
    });
    view.rerender(
      <ComponentSummary
        document={{ ...parentDocument, components: [{ ...use, ...next }] }}
        onOpen={vi.fn()}
      />,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Offline");
    expect(screen.queryByText(label)).not.toBeInTheDocument();
  },
);

test("offers promoting a group beside linking a saved recipe", () => {
  renderPanel(
    <ComponentLinks
      document={parentDocument}
      onChange={() => {}}
      promote={<button type="button">Promote a group</button>}
    />,
  );
  const link = screen.getByRole("button", { name: "Link a saved recipe" });
  expect(link.nextElementSibling).toBe(
    screen.getByRole("button", { name: "Promote a group" }),
  );
});

test("keeps an archived child's reviewed method readable from its parent", async () => {
  const user = userEvent.setup();
  states = [{ ...unchanged, flags: ["archived"] }];
  renderPanel(
    <ComponentSummary
      document={{ ...parentDocument, components: [use] }}
      onOpen={vi.fn()}
    />,
  );

  expect(
    await screen.findByText("Linked recipe is archived"),
  ).toBeInTheDocument();
  await user.click(screen.getByText("Linked method"));
  expect(screen.getByText("Simmer briefly.")).toBeInTheDocument();
  expect(screen.getByText("Red sauce — 400 g")).toBeInTheDocument();
});

test("an ended session signs out", async () => {
  request.mockRejectedValue(new RequestError("Sign in required", 401));
  const { signOut } = renderPanel(
    <Editor initial={{ ...parentDocument, outputs: [output] }} />,
  );
  await waitFor(() => expect(signOut).toHaveBeenCalled());
});

test("linked amounts come back as the decimals the author wrote", async () => {
  const user = userEvent.setup();
  const initial: Document = {
    ...parentDocument,
    outputs: [
      { id: "tray", label: "Tray", yield: { amount: "59147/250", unit: "g" } },
    ],
    components: [{ ...use, amount: "5/2", unit: "kg" }],
  };
  renderPanel(<Editor initial={initial} />);
  expect(screen.getByLabelText("Yield amount")).toHaveValue("236.588");
  const amount = screen.getByLabelText("Required amount");
  expect(amount).toHaveValue("2.5");
  await user.type(screen.getByLabelText("Output label"), "!");
  expect(saved.outputs![0].yield!.amount).toBe("59147/250");
  expect(saved.components![0].amount).toBe("5/2");
  await user.clear(amount);
  await user.type(amount, "1/3");
  expect(amount).toHaveValue("1/3");
  expect(saved.components![0].amount).toBe("1/3");
});
