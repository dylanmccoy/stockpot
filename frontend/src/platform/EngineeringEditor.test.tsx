import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import { EngineeringEditor, EngineeringSummary } from "./EngineeringEditor";
import type { Document } from "./api";

test("links a prose step and an ingredient with accessible selectors", async () => {
  function Editor() {
    const [doc, setDoc] = useState<Document>({ version: 1, title: "Pancakes",
      ingredients: [{ id: null, text: "100 g flour" }], steps: [{ id: null, text: "Mix flour" }] });
    return <><EngineeringEditor document={doc} onChange={setDoc} /><EngineeringSummary document={doc} /></>;
  }
  const user = userEvent.setup();
  render(<Editor />);
  await user.click(screen.getByRole("button", { name: "Add engineering actions" }));
  await user.click(screen.getByRole("button", { name: "Add action" }));
  await user.selectOptions(screen.getByLabelText("Add input"), "0");
  await user.click(screen.getByRole("button", { name: "Add result" }));
  expect(screen.getByLabelText("Engineering actions")).toHaveTextContent("New action — Mix flour");
  expect(screen.getByLabelText("Engineering actions")).toHaveTextContent("100 g flour");
});

test("renaming an inline reference updates its prose and linked inputs", async () => {
  const doc: Document = { version: 1, title: "Carbonara",
    ingredients: [{ id: "water", text: "Pasta water" }],
    steps: [{ id: "s", text: "Reserve [A]." }, { id: "t", text: "Use [A]." },
      { id: "unrelated", text: "See literal [A]." }],
    engineering: { complete: true, totals: [], actions: [
      { id: "reserve", step_id: "s", label: "Reserve", prerequisites: [], inputs: [],
        outputs: [{ id: "water-out", label: "Water", reference: "A" }] },
      { id: "use", step_id: "t", label: "Use", prerequisites: [],
        inputs: [{ source: "output", source_id: "water-out", reference: "A" }], outputs: [] },
    ] } };
  function Editor() {
    const [value, setValue] = useState(doc);
    return <><EngineeringEditor document={value} onChange={setValue} />
      <p data-testid="prose">{value.steps.map(s => s.text).join(" ")}</p></>;
  }
  const user = userEvent.setup();
  render(<Editor />);
  const reference = screen.getByLabelText("reference");
  await user.clear(reference);
  await user.type(reference, "B");
  await user.tab();
  expect(screen.getByTestId("prose")).toHaveTextContent("Reserve [B]. Use [B]. See literal [A].");
});

test("removing an action that uses a linked recipe keeps the link for repair", async () => {
  const link = { id: "u", label: "Sauce", amount: "100", unit: "g", action_id: "layer" };
  const doc: Document = { version: 1, title: "Lasagna", ingredients: [], steps: [{ id: "s", text: "Layer." }],
    components: [link], engineering: { complete: true, totals: [], actions: [
      { id: "layer", step_id: "s", label: "Layer sheets", prerequisites: [], inputs: [], outputs: [] }] } };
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
  await user.click(screen.getByRole("button", { name: "Remove engineering graph" }));
  expect(latest.components).toEqual([{ id: "u", label: "Sauce", amount: "100", unit: "g" }]);
  confirm.mockRestore();
});
