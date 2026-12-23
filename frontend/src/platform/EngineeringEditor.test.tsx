import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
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
