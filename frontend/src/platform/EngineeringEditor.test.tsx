import { render, screen } from "@testing-library/react";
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
  ["Remove total", ["allocations: Stir · 100 g butter (remainder)"]],
  [
    "Remove result",
    [
      "actions: Stir",
      "allocations: Stir · Melted butter",
      "outputs: Melted butter",
    ],
  ],
  [
    "Remove action",
    [
      "actions: Stir",
      "allocations: Stir · Melted butter",
      "outputs: Melted butter",
    ],
  ],
  [
    "Remove engineering graph",
    ["actions: Melt, Stir", "outputs: Melted butter"],
  ],
])("%s names what would break before applying it", async (button, named) => {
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
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const onChange = vi.fn();
  const user = userEvent.setup();
  render(<EngineeringEditor document={doc} onChange={onChange} />);
  await user.click(screen.getAllByRole("button", { name: button })[0]);
  for (const part of named) expect(confirm.mock.calls[0][0]).toContain(part);
  expect(onChange).not.toHaveBeenCalled();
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
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  const user = userEvent.setup();
  const view = render(<Editor />);
  await user.click(screen.getByRole("button", { name: "Remove action" }));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Sauce"));
  expect(latest.engineering!.complete).toBe(false);
  expect(latest.components).toEqual([link]);
  view.unmount();
  render(<Editor />);
  await user.click(
    screen.getByRole("button", { name: "Remove engineering graph" }),
  );
  expect(latest.components).toEqual([
    { id: "u", label: "Sauce", amount: "100", unit: "g" },
  ]);
  confirm.mockRestore();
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
