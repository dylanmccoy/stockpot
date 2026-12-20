import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import type { Document } from "./api";
import { EngineeringTable, type ScaledInput } from "./EngineeringTable";

function pancakes(): Document {
  return {
    version: 1,
    title: "Pancakes",
    ingredients: [
      { id: "wet", text: "200 ml milk" },
      { id: "dry", text: "150 g flour" },
    ],
    steps: [
      { id: "s-wet", text: "Whisk the milk." },
      { id: "s-dry", text: "Sift the flour." },
      { id: "s-mix", text: "Combine both." },
      { id: "s-rest", text: "Rest the batter." },
      { id: "s-cook", text: "Cook on the griddle." },
    ],
    engineering: {
      complete: true,
      totals: [
        { ingredient_id: "wet", quantity: "200", unit: "ml" },
        { ingredient_id: "dry", quantity: "150", unit: "g" },
      ],
      actions: [
        {
          id: "wet-a",
          step_id: "s-wet",
          label: "Whisk milk",
          prerequisites: [],
          active_minutes: "2",
          passive_minutes: undefined as unknown as string,
          inputs: [{ source: "ingredient", source_id: "wet", quantity: "200" }],
          outputs: [{ id: "wet-out", label: "Milk" }],
        },
        {
          id: "dry-a",
          step_id: "s-dry",
          label: "Sift flour",
          prerequisites: [],
          active_minutes: "1",
          inputs: [{ source: "ingredient", source_id: "dry", remainder: true }],
          outputs: [{ id: "dry-out", label: "Flour" }],
        },
        {
          id: "mix",
          step_id: "s-mix",
          label: "Combine",
          prerequisites: ["wet-a", "dry-a"],
          active_minutes: "1",
          inputs: [
            { source: "output", source_id: "wet-out" },
            { source: "output", source_id: "dry-out" },
          ],
          outputs: [{ id: "batter", label: "Batter" }],
        },
        {
          id: "rest",
          step_id: "s-rest",
          label: "Rest batter",
          prerequisites: ["mix"],
          passive_minutes: "10",
          inputs: [{ source: "output", source_id: "batter" }],
          outputs: [{ id: "rested", label: "Rested batter" }],
        },
        {
          id: "cook",
          step_id: "s-cook",
          label: "Cook pancakes",
          prerequisites: ["rest"],
          active_minutes: "3",
          passive_minutes: "2",
          temperature: "180 C",
          equipment: "griddle",
          inputs: [{ source: "output", source_id: "rested" }],
          outputs: [],
        },
      ],
    },
  };
}

test("renders stages, merged cells, kinds and waits with text cues", () => {
  render(<EngineeringTable document={pancakes()} />);
  const table = screen.getByRole("table");
  expect(
    within(table).getByRole("columnheader", {
      name: "Ingredients and amounts",
    }),
  ).toBeInTheDocument();
  expect(
    within(table).getByRole("columnheader", { name: "Stage 3" }),
  ).toBeInTheDocument();
  const combine = screen
    .getByRole("heading", { name: /^Combine/ })
    .closest("article")!;
  expect(combine).toHaveTextContent("Joins Sift flour from another row");
  expect(combine).toHaveAttribute("data-kind", "combine");
  const rest = screen.getByText("Rest batter").closest("article")!;
  expect(rest).toHaveAttribute("data-rest", "true");
  expect(rest).not.toHaveAttribute("data-wait");
  expect(rest).toHaveTextContent("Rest 10 min");
  const cook = screen.getByText("Cook pancakes").closest("article")!;
  expect(cook).toHaveAttribute("data-kind", "heat");
  expect(cook).toHaveAttribute("data-wait", "true");
  expect(cook).toHaveTextContent("180 C");
  expect(cook).toHaveTextContent("griddle");
  expect(cook).toHaveTextContent("Wait 2 min");
});

test("keeps full step text behind a disclosure and shows zero and unknown times distinctly", () => {
  render(<EngineeringTable document={pancakes()} />);
  const whisk = screen.getByText("Whisk milk").closest("article")!;
  expect(whisk).toHaveTextContent("Active 2 min");
  expect(whisk.querySelector("details")).toHaveTextContent("Whisk the milk.");
  const unknown = { ...pancakes() };
  unknown.engineering!.actions[0] = {
    ...unknown.engineering!.actions[0],
    active_minutes: undefined,
  };
  render(<EngineeringTable document={unknown} />);
  expect(screen.getAllByText("Active time unknown").length).toBeGreaterThan(0);
});

test("uses resolved amounts from the saved plan and keeps the scale visible", () => {
  const scaled: ScaledInput[] = [
    {
      action_id: "wet-a",
      source: "ingredient",
      source_id: "wet",
      resolved_quantity: "400",
    },
    {
      action_id: "dry-a",
      source: "ingredient",
      source_id: "dry",
      resolved_quantity: "1/2",
    },
  ];
  render(<EngineeringTable document={pancakes()} scaled={scaled} scale="2" />);
  expect(screen.getByText("Amounts for scale 2.")).toBeInTheDocument();
  expect(screen.getAllByText("200 ml milk · 400 ml").length).toBeGreaterThan(0);
  expect(
    screen.getAllByText("150 g flour · 0.5 g (remainder)")[0],
  ).toBeInTheDocument();
});

test("a draft graph falls back to a repair message instead of a table", () => {
  const draft = pancakes();
  draft.engineering!.complete = false;
  render(<EngineeringTable document={draft} />);
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.getByRole("status")).toHaveTextContent("Draft graph");
});

test("the sticky ingredient column carries each row's scaled amount", () => {
  const scaled: ScaledInput[] = [
    {
      action_id: "wet-a",
      source: "ingredient",
      source_id: "wet",
      resolved_quantity: "400",
    },
    {
      action_id: "dry-a",
      source: "ingredient",
      source_id: "dry",
      resolved_quantity: "300",
    },
  ];
  render(<EngineeringTable document={pancakes()} scaled={scaled} scale="2" />);
  const headerCell = screen.getAllByRole("rowheader")[0];
  expect(headerCell).toHaveTextContent("200 ml milk · 400 ml");
});

test("a same-row skip is described in the cell", () => {
  const doc: Document = {
    version: 1,
    title: "Skip",
    ingredients: [{ id: "x", text: "1 egg" }],
    steps: [
      { id: "a", text: "A" },
      { id: "b", text: "B" },
      { id: "c", text: "C" },
    ],
    engineering: {
      complete: true,
      totals: [],
      actions: [
        {
          id: "a",
          step_id: "a",
          label: "Crack",
          prerequisites: [],
          inputs: [{ source: "ingredient", source_id: "x" }],
          outputs: [{ id: "ao", label: "A" }],
        },
        {
          id: "b",
          step_id: "b",
          label: "Whisk",
          prerequisites: ["a"],
          inputs: [{ source: "output", source_id: "ao" }],
          outputs: [{ id: "bo", label: "B" }],
        },
        {
          id: "c",
          step_id: "c",
          label: "Serve",
          prerequisites: ["a", "b"],
          inputs: [
            { source: "output", source_id: "ao" },
            { source: "output", source_id: "bo" },
          ],
          outputs: [],
        },
      ],
    },
  };
  render(<EngineeringTable document={doc} />);
  expect(
    screen.getByText(/Connects from Crack across stages/),
  ).toBeInTheDocument();
});

test("a repeated ingredient in one action shows each allocation's own amount", () => {
  const doc: Document = {
    version: 1,
    title: "Split",
    ingredients: [{ id: "flour", text: "100 g flour" }],
    steps: [{ id: "s", text: "Measure" }],
    engineering: {
      complete: true,
      totals: [{ ingredient_id: "flour", quantity: "100", unit: "g" }],
      actions: [
        {
          id: "a",
          step_id: "s",
          label: "Measure",
          prerequisites: [],
          inputs: [
            { source: "ingredient", source_id: "flour", quantity: "60" },
            { source: "ingredient", source_id: "flour", remainder: true },
          ],
          outputs: [],
        },
      ],
    },
  };
  const scaled: ScaledInput[] = [
    {
      action_id: "a",
      source: "ingredient",
      source_id: "flour",
      resolved_quantity: "120",
    },
    {
      action_id: "a",
      source: "ingredient",
      source_id: "flour",
      resolved_quantity: "80",
      remainder: true,
    },
  ];
  render(<EngineeringTable document={doc} scaled={scaled} scale="2" />);
  const header = screen.getAllByRole("rowheader")[0];
  expect(header).toHaveTextContent("100 g flour · 120 g");
  expect(header).toHaveTextContent("100 g flour · 80 g (remainder)");
});
