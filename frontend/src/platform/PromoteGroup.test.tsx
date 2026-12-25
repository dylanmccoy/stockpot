import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { PromoteGroup } from "./PromoteGroup";
import { RequestError, type Document, type Recipe } from "./api";
import { renderPanel, scripted } from "./fakeServer";

const request = scripted();

const sauce = {
  ingredient_groups: [{ id: "g-sauce", title: "Sauce" }],
  ingredients: [{ id: "butter", text: "100 g butter", group: "g-sauce" }],
  instruction_groups: [{ id: "s-sauce", title: "Make the sauce" }],
  steps: [{ id: "melt", text: "Melt 60 g of the butter.", group: "s-sauce" }],
};
const lasagna: Document = {
  version: 1,
  title: "Lasagna",
  ...sauce,
  steps: [...sauce.steps, { id: "layering", text: "Layer it." }],
  engineering: {
    complete: false,
    totals: [],
    actions: [
      {
        id: "finish",
        step_id: "melt",
        label: "Finish",
        prerequisites: [],
        inputs: [],
        outputs: [{ id: "out", label: "Sauce", quantity: "400", unit: "g" }],
      },
      {
        id: "layer",
        step_id: "layering",
        label: "Layer",
        prerequisites: [],
        inputs: [{ source: "output", source_id: "out" }],
        outputs: [],
      },
    ],
  },
};
const recipe: Recipe = {
  id: "parent",
  revision_id: "r1",
  number: 1,
  document: lasagna,
};

type Body = { handoffs: unknown[]; base_revision: string };
function answer(body: Body) {
  const repaired = body.handoffs.length > 0;
  return {
    child_document: {
      version: 1,
      title: "Make the sauce",
      outputs: [
        {
          id: "temp:output",
          label: "Sauce",
          yield: { amount: "400", unit: "g" },
        },
      ],
      ...sauce,
    },
    parent_document: {
      version: 1,
      title: "Lasagna",
      ingredients: [],
      steps: [{ id: "layering", text: "Layer it." }],
      components: repaired
        ? [
            {
              id: "temp:9",
              label: "Sauce",
              recipe_id: "temp:child",
              action_id: "layer",
              amount: "400",
              unit: "g",
            },
          ]
        : [],
    },
    crossings: repaired
      ? []
      : [
          {
            kind: "output",
            action_id: "layer",
            source_id: "out",
            message: "Layer uses Sauce from the selected group.",
            amount: "400",
            unit: "g",
          },
        ],
    preview_digest: repaired ? "digest" : null,
  };
}

const sent: Array<{ path: string; body: Body & Record<string, unknown> }> = [];
beforeEach(() => {
  sessionStorage.setItem("platform-token", "alice");
  sent.length = 0;
  request.mockImplementation((async (
    path: string,
    _method: string,
    body: Body & Record<string, unknown>,
  ) => {
    sent.push({ path, body });
    return path.endsWith("/preview") ? answer(body) : { id: "parent" };
  }) as typeof request);
});

function panel(props: Partial<Parameters<typeof PromoteGroup>[0]> = {}) {
  const calls = {
    onSave: vi.fn(async (): Promise<Recipe | null> => null),
    onRun: vi.fn(async (action: () => Promise<void>) => action()),
    onPromoted: vi.fn(async () => {}),
    onReload: vi.fn(),
  };
  const view = (extra: typeof props) => (
    <form onSubmit={(e) => e.preventDefault()}>
      <PromoteGroup
        document={lasagna}
        recipe={recipe}
        dirty={false}
        awaitingReview={false}
        busy={false}
        {...calls}
        {...extra}
      />
    </form>
  );
  const rendered = renderPanel(view(props));
  return {
    ...calls,
    update: (extra: typeof props) => rendered.rerender(view(extra)),
  };
}

const button = (name: string) => screen.getByRole("button", { name });

async function choose(user: ReturnType<typeof userEvent.setup>) {
  await user.click(button("Promote a group"));
  await user.click(screen.getByLabelText("Ingredients: Sauce"));
  await user.click(screen.getByLabelText("Steps: Make the sauce"));
}

test("previews the method, repairs the consumer and promotes what was shown", async () => {
  const user = userEvent.setup();
  const { onPromoted } = panel();
  await choose(user);
  expect(screen.getByLabelText("New recipe title")).toHaveValue(
    "Make the sauce",
  );
  expect(screen.getByLabelText("Promoted output label")).toHaveValue("Sauce");
  expect(screen.getByLabelText("Promoted yield amount")).toHaveValue("400");

  await user.click(button("Preview promotion"));
  const repairs = await screen.findByRole("region", {
    name: "References to repair",
  });
  expect(repairs).toHaveTextContent(
    "Layer uses Sauce from the selected group.",
  );
  expect(button("Promote group")).toBeDisabled();
  expect(
    screen.getByText("Repair every reference before promoting."),
  ).toBeVisible();

  await user.click(button("Use the promoted output in Layer"));
  const proposed = await screen.findByRole("region", {
    name: "Proposed recipe",
  });
  expect(proposed).toHaveTextContent("100 g butter");
  expect(proposed).toHaveTextContent("Melt 60 g of the butter.");
  expect(proposed).toHaveTextContent("Makes Sauce — 400 g");
  expect(
    screen.getByRole("region", { name: "In this recipe" }),
  ).toHaveTextContent("Layer takes 400 g of Sauce from Make the sauce");
  const shown = sent[sent.length - 1].body;
  expect(shown.handoffs).toEqual([
    { source_output_id: "out", action_id: "layer", amount: "400", unit: "g" },
  ]);

  await user.click(button("Promote group"));
  const saved = sent[sent.length - 1];
  expect(saved.path).toBe("/recipes/parent/promote-group");
  expect(saved.body).toEqual({
    ...shown,
    preview_digest: "digest",
    operation_id: expect.any(String),
  });
  expect(onPromoted).toHaveBeenCalledOnce();
});

test("changing the selection or a field drops the preview", async () => {
  const user = userEvent.setup();
  panel();
  await choose(user);
  await user.click(button("Preview promotion"));
  await screen.findByRole("region", { name: "Proposed recipe" });
  await user.type(screen.getByLabelText("New recipe title"), "!");
  expect(screen.queryByRole("region", { name: "Proposed recipe" })).toBeNull();
  expect(button("Promote group")).toBeDisabled();
});

test("an answer to an earlier selection or sign-in is ignored", async () => {
  const user = userEvent.setup();
  panel();
  await choose(user);
  const late: Array<() => void> = [];
  request.mockImplementation(
    ((_path: string, _m: string, body: Body) =>
      new Promise<unknown>((resolve) =>
        late.push(() => resolve(answer(body))),
      )) as typeof request,
  );

  await user.click(button("Preview promotion"));
  await user.type(screen.getByLabelText("New recipe title"), "!");
  await act(async () => late[0]());
  expect(screen.queryByRole("region", { name: "Proposed recipe" })).toBeNull();

  await user.click(button("Preview promotion"));
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => late[1]());
  expect(screen.queryByRole("region", { name: "Proposed recipe" })).toBeNull();
});

test("a conflict keeps every entry and offers the latest revision", async () => {
  const user = userEvent.setup();
  const { onReload, onPromoted } = panel();
  await choose(user);
  await user.type(screen.getByLabelText("New recipe title"), " base");
  await user.click(button("Preview promotion"));
  await user.click(
    await screen.findByRole("button", {
      name: "Use the promoted output in Layer",
    }),
  );
  await screen.findByRole("region", { name: "Proposed recipe" });
  request.mockRejectedValue(
    new RequestError("This recipe changed.", 409, { code: "recipe_changed" }),
  );

  await user.click(button("Promote group"));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This recipe changed.",
  );
  expect(screen.getByLabelText("Steps: Make the sauce")).toBeChecked();
  expect(screen.getByLabelText("New recipe title")).toHaveValue(
    "Make the sauce base",
  );
  expect(screen.getByLabelText("Promoted yield amount")).toHaveValue("400");
  expect(
    screen.getByText(/Layer takes 400 g of the promoted output/),
  ).toBeVisible();
  expect(onPromoted).not.toHaveBeenCalled();
  await user.click(button("Load the latest revision"));
  expect(onReload).toHaveBeenCalled();
});

test("a save answered after the sign-in changed updates nothing", async () => {
  const user = userEvent.setup();
  const { onPromoted } = panel();
  await choose(user);
  await user.click(button("Preview promotion"));
  await user.click(
    await screen.findByRole("button", {
      name: "Use the promoted output in Layer",
    }),
  );
  await screen.findByRole("region", { name: "Proposed recipe" });
  request.mockImplementation(async () => {
    sessionStorage.setItem("platform-token", "bob");
    return { id: "lasagna" };
  });

  await user.click(button("Promote group"));

  expect(onPromoted).not.toHaveBeenCalled();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("unsaved changes are saved first and the saved revision is previewed", async () => {
  const user = userEvent.setup();
  const draft: Document = {
    ...lasagna,
    instruction_groups: [{ id: "temp:new", title: "Make the sauce" }],
    steps: [{ ...lasagna.steps[0], group: "temp:new" }, lasagna.steps[1]],
  };
  const stored: Recipe = { ...recipe, revision_id: "r2", number: 2 };
  const { onSave, update } = panel({ document: draft, dirty: true });
  onSave.mockImplementation(async () => {
    update({ document: stored.document, recipe: stored, dirty: false });
    return stored;
  });
  await choose(user);
  expect(
    screen.queryByRole("button", { name: "Preview promotion" }),
  ).toBeNull();

  await user.click(button("Save changes and preview"));

  expect(
    await screen.findByRole("region", { name: "Proposed recipe" }),
  ).toBeVisible();
  expect(onSave).toHaveBeenCalled();
  expect(sent[0].body.base_revision).toBe("r2");
  expect(sent[0].body.instruction_group_ids).toEqual(["s-sauce"]);
  expect(screen.getByLabelText("Steps: Make the sauce")).toBeChecked();
});

test("a failed save leaves the panel as it was", async () => {
  const user = userEvent.setup();
  panel({ dirty: true });
  await choose(user);
  await user.click(button("Save changes and preview"));
  expect(sent).toEqual([]);
  expect(screen.getByLabelText("Steps: Make the sauce")).toBeChecked();
});

test("asks once for the amount when nothing outside takes the result", async () => {
  const user = userEvent.setup();
  panel({
    document: { ...lasagna, engineering: undefined },
    recipe: { ...recipe, document: { ...lasagna, engineering: undefined } },
  });
  await choose(user);
  const preview = button("Preview promotion");
  expect(preview).toBeDisabled();
  expect(
    screen.getByText("Give the amount and unit this recipe takes."),
  ).toBeVisible();
  await user.type(screen.getByLabelText("Amount this recipe takes"), "400");
  await user.type(screen.getByLabelText("Unit this recipe takes"), "g");
  await user.click(preview);
  expect(sent[0].body.handoffs).toEqual([
    { source_output_id: null, action_id: null, amount: "400", unit: "g" },
  ]);
});

test.each([
  [{ recipe: null }, "Save this recipe before promoting a group."],
  [
    { awaitingReview: true },
    "Review the latest saved revision before promoting a group.",
  ],
  [
    { document: { ...lasagna, instruction_groups: [] } },
    "Give some steps a group before promoting them.",
  ],
])("says why promotion is unavailable", (props, reason) => {
  panel(props);
  expect(button("Promote a group")).toBeDisabled();
  expect(screen.getByText(reason)).toBeVisible();
});

test("its fields neither block nor submit the recipe form", async () => {
  const user = userEvent.setup();
  panel();
  await choose(user);
  const form = button("Promote a group").closest("form")!;
  const amount = screen.getByLabelText("Promoted yield amount");
  await user.clear(amount);
  await user.type(amount, "lots");
  expect(form.checkValidity()).toBe(true);
  for (const element of within(form).getAllByRole("textbox"))
    expect((element as HTMLInputElement).form).toBeNull();
});

test("a yield the user cleared stays cleared and is sent as unknown", async () => {
  const user = userEvent.setup();
  panel();
  await choose(user);
  await user.clear(screen.getByLabelText("Promoted yield amount"));
  await user.clear(screen.getByLabelText("Promoted yield unit"));
  expect(screen.getByLabelText("Promoted yield amount")).toHaveValue("");
  expect(screen.getByLabelText("Promoted yield unit")).toHaveValue("");

  await user.click(button("Preview promotion"));
  expect(sent[0].body.output).toEqual({ label: "Sauce" });
});

test("a preview conflict offers the latest revision", async () => {
  const user = userEvent.setup();
  const { onReload } = panel();
  await choose(user);
  request.mockRejectedValue(
    new RequestError("This recipe changed.", 409, { code: "recipe_changed" }),
  );
  await user.click(button("Preview promotion"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This recipe changed.",
  );
  await user.click(button("Load the latest revision"));
  expect(onReload).toHaveBeenCalled();
});

test("new groups that saving merges are selected once", async () => {
  const user = userEvent.setup();
  const draft: Document = {
    ...lasagna,
    instruction_groups: [
      { id: "temp:a", title: "Make the sauce" },
      { id: "temp:b", title: "Make the sauce " },
    ],
    steps: [
      { ...lasagna.steps[0], group: "temp:a" },
      { ...lasagna.steps[1], group: "temp:b" },
    ],
  };
  const stored: Recipe = { ...recipe, revision_id: "r2", number: 2 };
  const { onSave, update } = panel({ document: draft, dirty: true });
  onSave.mockImplementation(async () => {
    update({ document: stored.document, recipe: stored, dirty: false });
    return stored;
  });
  await user.click(button("Promote a group"));
  for (const box of screen.getAllByLabelText(/^Steps: Make the sauce/))
    await user.click(box);
  await user.type(screen.getByLabelText("Amount this recipe takes"), "400");
  await user.type(screen.getByLabelText("Unit this recipe takes"), "g");

  await user.click(button("Save changes and preview"));

  await screen.findByRole("region", { name: "References to repair" });
  expect(sent[0].body.instruction_group_ids).toEqual(["s-sauce"]);
});

test("an archived recipe is not offered as a newer revision", async () => {
  const user = userEvent.setup();
  panel();
  await choose(user);
  request.mockRejectedValue(
    new RequestError("Unarchive the recipe before editing", 409, {
      code: "recipe_archived",
    }),
  );
  await user.click(button("Preview promotion"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Unarchive the recipe before editing",
  );
  expect(
    screen.queryByRole("button", { name: "Load the latest revision" }),
  ).toBeNull();
});

test("a repair can be undone, and then holds the promotion back again", async () => {
  const user = userEvent.setup();
  panel();
  await choose(user);
  await user.click(button("Preview promotion"));
  await user.click(
    await screen.findByRole("button", {
      name: "Use the promoted output in Layer",
    }),
  );
  await screen.findByRole("region", { name: "Proposed recipe" });
  await user.click(button("Undo repair for Layer"));
  expect(screen.queryByText(/Layer takes 400 g/)).toBeNull();
  expect(screen.queryByRole("region", { name: "Proposed recipe" })).toBeNull();
  await user.click(button("Preview promotion"));
  await screen.findByRole("region", { name: "References to repair" });
  expect(sent[sent.length - 1].body.handoffs).toEqual([]);
  expect(button("Promote group")).toBeDisabled();
});
