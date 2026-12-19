import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, test } from "vitest";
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
