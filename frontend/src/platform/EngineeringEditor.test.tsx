import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type FormEvent } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { EngineeringEditor, EngineeringSummary } from "./EngineeringEditor";
import type { Document } from "./api";
import { carbonara } from "./connections.fixture";

afterEach(() => vi.restoreAllMocks());

test("links a prose step and an ingredient with accessible selectors", async () => {
  function Editor() {
    const [doc, setDoc] = useState<Document>({
      version: 1,
      title: "Pancakes",
      ingredients: [{ id: null, text: "100 g flour" }],
      steps: [{ id: null, text: "Mix flour" }],
    });
    return (
      <>
        <EngineeringEditor document={doc} onChange={setDoc} />
        <EngineeringSummary document={doc} />
      </>
    );
  }
  const user = userEvent.setup();
  render(<Editor />);
  await user.click(
    screen.getByRole("button", { name: "Add engineering actions" }),
  );
  await user.click(screen.getByRole("button", { name: "Add action" }));
  await user.selectOptions(screen.getByLabelText("Add input"), "0");
  await user.click(screen.getByRole("button", { name: "Add result" }));
  expect(screen.getByLabelText("Engineering actions")).toHaveTextContent(
    "New action — Mix flour",
  );
  expect(screen.getByLabelText("Engineering actions")).toHaveTextContent(
    "100 g flour",
  );
});

test("renaming an inline reference updates its prose and linked inputs", async () => {
  const doc: Document = {
    version: 1,
    title: "Carbonara",
    ingredients: [{ id: "water", text: "Pasta water" }],
    steps: [
      { id: "s", text: "Reserve [A]." },
      { id: "t", text: "Use [A]." },
      { id: "unrelated", text: "See literal [A]." },
    ],
    engineering: {
      complete: true,
      totals: [],
      actions: [
        {
          id: "reserve",
          step_id: "s",
          label: "Reserve",
          prerequisites: [],
          inputs: [],
          outputs: [{ id: "water-out", label: "Water", reference: "A" }],
        },
        {
          id: "use",
          step_id: "t",
          label: "Use",
          prerequisites: [],
          inputs: [
            { source: "output", source_id: "water-out", reference: "A" },
          ],
          outputs: [],
        },
      ],
    },
  };
  function Editor() {
    const [value, setValue] = useState(doc);
    return (
      <>
        <EngineeringEditor document={value} onChange={setValue} />
        <p data-testid="prose">{value.steps.map((s) => s.text).join(" ")}</p>
      </>
    );
  }
  const user = userEvent.setup();
  render(<Editor />);
  const reference = screen.getByLabelText("reference");
  await user.clear(reference);
  await user.type(reference, "B");
  await user.tab();
  expect(screen.getByTestId("prose")).toHaveTextContent(
    "Reserve [B]. Use [B]. See literal [A].",
  );
});

test("Enter commits a reference once and leaves the recipe form open", async () => {
  const submitted = vi.fn((e: FormEvent) => e.preventDefault());
  const changes: Document[] = [];
  function Editor() {
    const [value, setValue] = useState(carbonara());
    return (
      <form onSubmit={submitted}>
        <EngineeringEditor
          document={value}
          onChange={(next) => {
            changes.push(next);
            setValue(next);
          }}
        />
        <button>Save recipe</button>
      </form>
    );
  }
  const user = userEvent.setup();
  render(<Editor />);
  const reference = screen.getAllByLabelText("reference")[1];
  const linked = screen.getAllByLabelText("Inline reference")[2];
  const prose = () => changes[changes.length - 1].steps.map((s) => s.text);
  await user.type(reference, "{Enter}");
  expect(changes).toHaveLength(0);

  await user.clear(reference);
  await user.type(reference, "water{Enter}{Enter}");
  expect(changes).toHaveLength(1);
  expect(reference).toHaveFocus();
  await user.tab();
  expect(changes).toHaveLength(1);
  expect(prose().slice(0, 2)).toEqual([
    "Boil the spaghetti. Reserve pasta water [water].",
    "Loosen the yolks with [water].",
  ]);
  expect(linked).toHaveValue("water");

  // The use names the same reference, and leaving the box still commits.
  await user.clear(linked);
  await user.type(linked, "W{Enter}2");
  await user.tab();
  expect(changes).toHaveLength(3);
  expect(prose()[0]).toBe("Boil the spaghetti. Reserve pasta water [W2].");
  expect(reference).toHaveValue("W2");
  expect(submitted).not.toHaveBeenCalled();
});

/** Relinks the marked pasta water that Loosen yolks uses. Returns the link it leaves. */
async function relinkReserve(doc: Document, source: string) {
  let latest = doc;
  function Editor() {
    const [value, setValue] = useState(doc);
    latest = value;
    return <EngineeringEditor document={value} onChange={setValue} />;
  }
  render(<Editor />);
  await userEvent
    .setup()
    .selectOptions(screen.getAllByLabelText("Linked source")[2], source);
  expect(latest.steps).toEqual(doc.steps);
  // As it would be sent.
  return JSON.parse(JSON.stringify(latest.engineering!.actions[1].inputs[1]));
}

test.each([
  ["a result", "output:drained", { source: "output", source_id: "drained" }],
  [
    "an ingredient",
    "ingredient:pepper",
    { source: "ingredient", source_id: "pepper" },
  ],
])(
  "relinking to %s drops a reference that still marks the old source",
  async (_, option, source) => {
    expect(await relinkReserve(carbonara(), option)).toEqual({
      ...source,
      quantity: "150",
    });
  },
);

test("relinking keeps a reference that nothing else uses", async () => {
  const doc = carbonara();
  delete doc.engineering!.actions[0].outputs[1].reference;
  expect(await relinkReserve(doc, "output:drained")).toEqual({
    source: "output",
    source_id: "drained",
    quantity: "150",
    reference: "A",
  });
});

test("relinking drops the reference when the new source has its own", async () => {
  const doc = carbonara();
  const [boil, , toss] = doc.engineering!.actions;
  delete boil.outputs[1].reference;
  toss.inputs[0].reference = "B";
  expect(await relinkReserve(doc, "output:drained")).toEqual({
    source: "output",
    source_id: "drained",
    quantity: "150",
  });
});

test.each([
  {
    button: "Remove total",
    title: "Remove the total of 100 g butter?",
    words: [
      "These uses then have nothing to be a part of: allocations: Stir · 100 g butter (remainder)",
      "The graph becomes a draft for you to repair.",
    ],
    yes: "Remove total",
    focus: "Add total",
  },
  {
    button: "Remove result",
    title: "Remove the result Melted butter?",
    words: [
      "It is used by: actions: Stir",
      "allocations: Stir · Melted butter",
      "outputs: Melted butter",
      "Those links stay and need repair. The graph becomes a draft.",
    ],
    yes: "Remove result",
    focus: "Add result",
  },
  {
    button: "Remove action",
    title: "Remove the action Melt?",
    words: [
      "Affected: actions: Stir",
      "allocations: Stir · Melted butter",
      "outputs: Melted butter",
      "Those links stay and need repair. The graph becomes a draft.",
    ],
    yes: "Remove action",
    focus: "Add action",
  },
  {
    button: "Remove engineering graph",
    title: "Remove the engineering graph?",
    words: [
      "All its actions, results and shares go: actions: Melt, Stir",
      "outputs: Melted butter",
      "The ingredients and steps stay. Until you save, Cancel in the editor brings it back.",
    ],
    yes: "Remove graph",
    focus: "Add engineering actions",
  },
])("$button names what would break before applying it", async (asked) => {
  const doc: Document = {
    version: 1,
    title: "Butter",
    ingredients: [{ id: "butter", text: "100 g butter" }],
    steps: [
      { id: "s", text: "Melt." },
      { id: "t", text: "Stir." },
    ],
    engineering: {
      complete: true,
      totals: [{ ingredient_id: "butter", quantity: "100", unit: "g" }],
      actions: [
        {
          id: "melt",
          step_id: "s",
          label: "Melt",
          prerequisites: [],
          inputs: [],
          outputs: [{ id: "melted", label: "Melted butter" }],
        },
        {
          id: "stir",
          step_id: "t",
          label: "Stir",
          prerequisites: ["melt"],
          outputs: [],
          inputs: [
            { source: "output", source_id: "melted" },
            { source: "ingredient", source_id: "butter", remainder: true },
          ],
        },
      ],
    },
  };
  const onChange = vi.fn();
  function Editor() {
    const [value, setValue] = useState(doc);
    return (
      <EngineeringEditor
        document={value}
        onChange={(next) => {
          onChange(next);
          setValue(next);
        }}
      />
    );
  }
  const user = userEvent.setup();
  render(<Editor />);
  const press = (name: string) =>
    user.click(screen.getAllByRole("button", { name })[0]);
  const pressed = screen.getAllByRole("button", { name: asked.button })[0];
  for (const no of ["Keep it", "Close", "Escape"]) {
    await user.click(pressed);
    const question = screen.getByRole("dialog", { name: asked.title });
    for (const part of asked.words) expect(question).toHaveTextContent(part);
    if (no === "Escape") await user.keyboard("{Escape}");
    else await press(no);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(pressed).toHaveFocus();
  }
  expect(onChange).not.toHaveBeenCalled();
  await user.click(pressed);
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: asked.yes,
    }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(onChange).toHaveBeenCalledTimes(1);
  await waitFor(() =>
    expect(
      screen.getAllByRole("button", { name: asked.focus })[0],
    ).toHaveFocus(),
  );
  const { engineering } = onChange.mock.lastCall![0] as Document;
  expect(engineering?.complete ?? false).toBe(false);
});

test("removing an action that uses a linked recipe keeps the link for repair", async () => {
  const link = {
    id: "u",
    label: "Sauce",
    amount: "100",
    unit: "g",
    action_id: "layer",
  };
  const doc: Document = {
    version: 1,
    title: "Lasagna",
    ingredients: [],
    steps: [{ id: "s", text: "Layer." }],
    components: [link],
    engineering: {
      complete: true,
      totals: [],
      actions: [
        {
          id: "layer",
          step_id: "s",
          label: "Layer sheets",
          prerequisites: [],
          inputs: [],
          outputs: [],
        },
      ],
    },
  };
  let latest = doc;
  function Editor() {
    const [value, setValue] = useState(doc);
    latest = value;
    return <EngineeringEditor document={value} onChange={setValue} />;
  }
  const user = userEvent.setup();
  const view = render(<Editor />);
  const yes = async (name: string, words: string) => {
    const question = screen.getByRole("dialog");
    expect(question).toHaveTextContent(words);
    await user.click(within(question).getByRole("button", { name }));
  };
  await user.click(screen.getByRole("button", { name: "Remove action" }));
  await yes("Remove action", "linked recipes: Sauce");
  expect(latest.engineering!.complete).toBe(false);
  expect(latest.components).toEqual([link]);
  view.unmount();
  render(<Editor />);
  await user.click(
    screen.getByRole("button", { name: "Remove engineering graph" }),
  );
  await yes("Remove graph", "actions: Layer sheets");
  expect(latest.components).toEqual([
    { id: "u", label: "Sauce", amount: "100", unit: "g" },
  ]);
});

const measured: Document = {
  version: 1,
  title: "Sauce",
  ingredients: [
    { id: "milk", text: "236.588 g milk" },
    { id: "thirds", text: "1/3 cup cream" },
  ],
  steps: [{ id: "s", text: "Warm the milk." }],
  engineering: {
    complete: false,
    totals: [
      { ingredient_id: "milk", quantity: "59147/250", unit: "g" },
      { ingredient_id: "thirds", quantity: "1/3", unit: "cup" },
    ],
    actions: [
      {
        id: "warm",
        step_id: "s",
        label: "Warm",
        prerequisites: [],
        active_minutes: "5/2",
        inputs: [
          { source: "ingredient", source_id: "milk", quantity: "59147/250" },
          {
            source: "ingredient",
            source_id: "thirds",
            fraction: "1/40",
            scale_mode: "custom",
            custom_factor: "3/2",
          },
        ],
        outputs: [{ id: "o", label: "Warm milk", quantity: "1/2", unit: "g" }],
      },
    ],
  },
};

test("an author's decimals come back as decimals and stay exact until edited", async () => {
  const onChange = vi.fn();
  function Editor() {
    const [doc, setDoc] = useState(measured);
    return (
      <>
        <EngineeringEditor
          document={doc}
          onChange={(next) => {
            onChange(next);
            setDoc(next);
          }}
        />
        <EngineeringSummary document={doc} />
      </>
    );
  }
  const user = userEvent.setup();
  render(<Editor />);
  const boxes = (name: string) =>
    screen
      .getAllByLabelText<HTMLInputElement>(name)
      .map((control) => control.value);
  expect(boxes("quantity")).toEqual(["236.588", "1/3", "0.5"]);
  expect(boxes("Quantity")).toEqual(["236.588", ""]);
  expect(boxes("Fraction of total")).toEqual(["", "0.025"]);
  expect(boxes("Factor")).toEqual(["1.5"]);
  expect(boxes("active minutes")).toEqual(["2.5"]);
  const summary = screen.getByRole("region", { name: "Engineering actions" });
  expect(summary).toHaveTextContent("236.588 g milk 236.588");
  expect(summary).toHaveTextContent("0.025 of total");
  expect(summary).toHaveTextContent("Active 2.5 min");

  // An edit elsewhere keeps every exact amount.
  await user.type(
    screen.getByLabelText("label", { selector: "input[value='Warm']" }),
    "!",
  );
  const graph = () => (onChange.mock.lastCall![0] as Document).engineering!;
  expect(graph().totals).toEqual(measured.engineering!.totals);
  expect(graph().actions[0].inputs).toEqual(
    measured.engineering!.actions[0].inputs,
  );

  // A fraction is left alone while it is typed, though 1/25 is a decimal on the way to 1/256.
  const amount = screen.getAllByLabelText("Quantity")[0];
  await user.clear(amount);
  await user.type(amount, "1/256");
  expect(amount).toHaveValue("1/256");
  expect(graph().actions[0].inputs[0].quantity).toBe("1/256");
});

/** Two actions, where the second one names what is gone. */
const broken: Document = {
  version: 1,
  title: "Butter",
  ingredients: [
    { id: "butter", text: "100 g butter" },
    { id: null, text: "salt" },
  ],
  steps: [
    { id: "s", text: "Melt." },
    { id: "t", text: "Stir." },
  ],
  engineering: {
    complete: false,
    totals: [],
    actions: [
      {
        id: "melt",
        step_id: "s",
        label: "Melt",
        prerequisites: [],
        inputs: [{ source: "ingredient", source_id: "butter" }],
        outputs: [{ id: "melted", label: "Melted butter", reference: "M" }],
      },
      {
        id: "stir",
        step_id: "t",
        label: "Stir",
        prerequisites: ["gone"],
        inputs: [{ source: "output", source_id: "gone" }],
        outputs: [],
      },
    ],
  },
};

function edit(doc: Document) {
  let latest = doc;
  function Editor() {
    const [value, setValue] = useState(doc);
    latest = value;
    return (
      <>
        <EngineeringEditor document={value} onChange={setValue} />
        <EngineeringSummary document={value} />
      </>
    );
  }
  render(<Editor />);
  const action = (name: string) =>
    within(screen.getAllByRole("group", { name })[0]);
  const graph = () => latest.engineering!;
  return {
    user: userEvent.setup(),
    action,
    graph,
    /** The action as it is in the recipe now. */
    now: (id: string) => graph().actions.find((each) => each.id === id)!,
    doc: () => latest,
  };
}

test("each field of an action is saved with it", async () => {
  const { user, action, now } = edit(broken);
  const melt = action("Melt");
  await user.type(melt.getByLabelText("equipment"), "pan");
  await user.type(melt.getByLabelText("temperature"), "low");
  await user.type(melt.getByLabelText("passive minutes"), "5");
  await user.type(melt.getByLabelText("cue"), "clear");
  expect(now("melt")).toMatchObject({
    equipment: "pan",
    temperature: "low",
    passive_minutes: "5",
    cue: "clear",
  });
  await user.clear(melt.getByLabelText("cue"));
  expect(now("melt").cue).toBeUndefined();
});

test("an action waits for others, and a missing one can be taken out", async () => {
  const { user, action, now } = edit(broken);
  const stir = action("Stir");
  await user.click(
    stir.getByRole("button", { name: "Remove missing prerequisite gone" }),
  );
  expect(now("stir").prerequisites).toEqual([]);
  await user.click(
    within(stir.getByRole("group", { name: "Prerequisites" })).getByRole(
      "checkbox",
      { name: "Melt" },
    ),
  );
  expect(now("stir").prerequisites).toEqual(["melt"]);
});

test("a missing source is named, linked anew, scaled and removed", async () => {
  const { user, action, now } = edit(broken);
  const stir = action("Stir");
  const linked = stir.getByLabelText("Linked source");
  expect(linked).toHaveDisplayValue("Missing source");
  await user.selectOptions(linked, "Melted butter");
  await user.selectOptions(stir.getByLabelText("Scaling"), "Fixed");
  expect(now("stir").inputs).toEqual([
    { source: "output", source_id: "melted", scale_mode: "fixed" },
  ]);
  await user.click(stir.getByRole("button", { name: "Remove input" }));
  expect(now("stir").inputs).toEqual([]);
});

test("a source is dropped on an action, and anything else is ignored", () => {
  const { now } = edit(broken);
  const stir = screen.getAllByRole("group", { name: "Stir" })[0];
  const drop = (data: string) =>
    fireEvent.drop(stir, { dataTransfer: { getData: () => data } });
  drop("a word");
  drop(JSON.stringify({ source: "output", id: "unknown" }));
  expect(now("stir").inputs).toHaveLength(1);
  drop(JSON.stringify({ source: "ingredient", id: "butter" }));
  expect(now("stir").inputs[1]).toEqual({
    source: "ingredient",
    source_id: "butter",
  });
});

test("a result is named in the words of its step", async () => {
  const { user, doc } = edit(broken);
  await user.click(
    screen.getAllByRole("button", { name: "Insert reference in prose" })[0],
  );
  expect(doc().steps[0].text).toBe("Melt. [M]");
});

test("new lines are named so that the graph can use them, and a draft says so", async () => {
  const { user, action, doc } = edit(broken);
  expect(
    screen.getByRole("region", { name: "Engineering actions" }),
  ).toHaveTextContent("Draft graph");
  const choices = () =>
    within(action("Stir").getByLabelText("Add input"))
      .getAllByRole("option")
      .map((option) => option.textContent);
  expect(choices()).not.toContain("salt");
  await user.click(
    screen.getByRole("button", { name: "Identify new lines for linking" }),
  );
  expect(choices()).toContain("salt");
  expect(doc().ingredients[1].id).toMatch(/^temp:/);
  expect(
    screen.queryByRole("button", { name: "Identify new lines for linking" }),
  ).toBeNull();
});

test("Add action says what it waits for", () => {
  edit({
    ...broken,
    steps: [],
    engineering: { complete: false, totals: [], actions: [] },
  });
  expect(screen.getByRole("button", { name: "Add action" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  expect(
    screen.getByText("Write a step first. Each action belongs to one."),
  ).toBeVisible();
});

test("a question stays about its total when the totals change place", async () => {
  const onChange = vi.fn();
  const of = (order: string[]): Document => ({
    version: 1,
    title: "Dough",
    ingredients: [
      { id: "butter", text: "100 g butter" },
      { id: "flour", text: "200 g flour" },
    ],
    steps: [{ id: "s", text: "Mix the rest." }],
    engineering: {
      complete: true,
      totals: order.map((id) => ({
        ingredient_id: id,
        quantity: "100",
        unit: "g",
      })),
      actions: [
        {
          ...{ id: "a", label: "Mix", step_id: "s" },
          ...{ prerequisites: [], outputs: [] },
          inputs: ["butter", "flour"].map((source_id) => ({
            source: "ingredient",
            source_id,
            remainder: true,
          })),
        },
      ],
    },
  });
  const user = userEvent.setup();
  const editor = (doc: Document) => (
    <EngineeringEditor document={doc} onChange={onChange} />
  );
  const view = render(editor(of(["butter", "flour"])));
  await user.click(screen.getAllByRole("button", { name: "Remove total" })[0]);
  view.rerender(editor(of(["flour", "butter"])));
  const asked = screen.getByRole("dialog", {
    name: "Remove the total of 100 g butter?",
  });
  await user.click(within(asked).getByRole("button", { name: "Remove total" }));
  expect(
    (onChange.mock.calls[0][0] as Document).engineering!.totals.map(
      (total) => total.ingredient_id,
    ),
  ).toEqual(["flour"]);

  // One that has nothing left to ask closes for good.
  await user.click(screen.getAllByRole("button", { name: "Remove total" })[0]);
  view.rerender(editor(of(["butter"])));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  view.rerender(editor(of(["flour", "butter"])));
  expect(screen.queryByRole("dialog")).toBeNull();
});
