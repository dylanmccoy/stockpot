import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import type { Document, EngineeringAction } from "./api";
import { EngineeringTable } from "./EngineeringTable";

function action(
  id: string,
  extra: Partial<EngineeringAction>,
): EngineeringAction {
  return {
    id,
    step_id: "s-" + id,
    label: id,
    prerequisites: [],
    inputs: [],
    outputs: [],
    ...extra,
  };
}

function doc(): Document {
  return {
    version: 1,
    title: "Pancakes",
    ingredients: [
      { id: "flour1", text: "100 g flour" },
      { id: "milk", text: "200 ml milk" },
      { id: "flour2", text: "25 g flour" },
      { id: "salt", text: "salt, to taste" },
    ],
    steps: [
      { id: "s-mix", text: "Mix the flour and milk." },
      { id: "s-Dough", text: "Let the dough rest." },
      { id: "s-fry", text: "Fry in the pan." },
      { id: "s-loose", text: "Season to your liking with flour." },
    ],
    engineering: {
      complete: true,
      totals: [
        { ingredient_id: "flour1", quantity: "100", unit: "g" },
        { ingredient_id: "milk", quantity: "200", unit: "ml" },
      ],
      actions: [
        action("mix", {
          label: "Mix",
          inputs: [
            { source: "ingredient", source_id: "flour1", quantity: "60" },
            { source: "ingredient", source_id: "flour1", remainder: true },
            { source: "ingredient", source_id: "milk", remainder: true },
            { source: "ingredient", source_id: "salt" },
          ],
          outputs: [{ id: "batter", label: "Batter" }],
        }),
        action("Dough", {
          label: "Dough",
          inputs: [{ source: "output", source_id: "batter" }],
          outputs: [{ id: "rested", label: "Rested batter" }],
        }),
        action("fry", {
          label: "Fry",
          equipment: "20 cm pan",
          temperature: "180 C",
          passive_minutes: "5",
          inputs: [{ source: "output", source_id: "rested" }],
        }),
      ],
    },
  };
}

test("shows one row per occurrence with allocations, rest, pan and prose", () => {
  render(<EngineeringTable document={doc()} />);
  const table = screen.getByRole("table");
  const rows = within(table).getAllByRole("rowheader");
  expect(rows.map((r) => r.querySelector("strong")?.textContent)).toEqual([
    "100 g flour",
    "200 ml milk",
    "25 g flour",
    "salt, to taste",
  ]);
  expect(rows[0]).toHaveTextContent("60 g");
  expect(rows[0]).toHaveTextContent("remainder");
  expect(rows[3]).toHaveTextContent("amount unknown");
  // An authored rest stays readable although the label says only "Dough".
  expect(table).toHaveTextContent("Let the dough rest.");
  expect(table).toHaveTextContent("Rest time unknown");
  expect(table).toHaveTextContent("20 cm pan");
  expect(table).toHaveTextContent("Wait 5 min");
  const loose = screen.getByRole("region", { name: "Steps without actions" });
  expect(loose).toHaveTextContent("Season to your liking with flour.");
});

test("shows the plan's scale, substitution and omission on its rows", () => {
  render(
    <EngineeringTable
      document={doc()}
      scaled={[
        {
          action_id: "mix",
          source: "ingredient",
          source_id: "flour1",
          resolved_quantity: "120",
        },
        {
          action_id: "mix",
          source: "ingredient",
          source_id: "flour1",
          resolved_quantity: "80",
          remainder: true,
        },
        {
          action_id: "mix",
          source: "ingredient",
          source_id: "milk",
          resolved_quantity: "400",
          remainder: true,
        },
        {
          action_id: "mix",
          source: "ingredient",
          source_id: "salt",
          resolved_quantity: null,
          omitted: true,
        },
      ]}
      notes={
        new Map([
          ["milk", [{ text: "400 ml oat milk (substitute)", factor: "1" }]],
          ["salt", [{ text: "Omitted", omitted: true, factor: "1" }]],
        ])
      }
    />,
  );
  const rows = screen.getAllByRole("rowheader");
  expect(rows[0]).toHaveTextContent("120 g");
  expect(rows[0]).toHaveTextContent("80 g (remainder)");
  expect(rows[1]).toHaveTextContent("oat milk");
  expect(rows[3]).toHaveTextContent("Omitted");
  expect(screen.getByRole("table")).toHaveTextContent("Wait 5 min");
  expect(screen.getByRole("table")).toHaveTextContent("180 C");
});

test("a rest with a recorded interval shows it, and a plain gap never rests", () => {
  const d = doc();
  d.engineering!.actions[1].passive_minutes = "30";
  render(<EngineeringTable document={d} />);
  expect(screen.getByRole("table")).toHaveTextContent("Rest 30 min");
});

test("shows waiting cells, far connectors and the full step", () => {
  const d = doc();
  d.ingredients.splice(1, 0, { id: "sugar", text: "10 g sugar" });
  d.engineering!.actions.push(
    action("top", {
      label: "Top",
      inputs: [
        { source: "output", source_id: "batter" },
        { source: "ingredient", source_id: "sugar" },
      ],
    }),
  );
  render(<EngineeringTable document={d} />);
  const table = screen.getByRole("table");
  const idle = table.querySelectorAll(".engineering-idle");
  expect(idle.length).toBeGreaterThan(0);
  idle.forEach((cell) => {
    expect(cell).toHaveTextContent("Waiting");
    expect(cell).not.toHaveTextContent(/rest|min/i);
  });
  expect(table.querySelector(".engineering-connector")).toHaveTextContent(
    "Into",
  );
  expect(table.querySelector("details")).toHaveTextContent(
    "Mix the flour and milk.",
  );
});

test("a rest later in the step does not replace the action's own stage", () => {
  const d = doc();
  d.steps[0].text = "Mix the flour and milk. Let the dough rest.";
  render(<EngineeringTable document={d} />);
  const mix = screen.getByRole("heading", { name: /^Mix/ }).closest("article")!;
  expect(mix).toHaveAttribute("data-kind", "combine");
  expect(mix).toHaveTextContent("Let the dough rest.");
});

test("a line is struck through only when all of it is omitted", () => {
  const d = doc();
  d.ingredients[2].interpretation = {
    requirements: [{ choices: [] }, { choices: [] }],
  } as never;
  const omitted = { text: "Omitted flour", omitted: true, factor: "1" };
  render(
    <EngineeringTable document={d} notes={new Map([["flour2", [omitted]]])} />,
  );
  const row = screen.getAllByRole("rowheader")[2];
  expect(row).toHaveTextContent("Omitted flour");
  expect(row.querySelector("strong")).not.toHaveAttribute("data-omitted");
});

test("tiny and recurring allocations stay exact instead of rounding to zero", () => {
  const recipe = doc();
  const input = recipe.engineering!.actions[0].inputs[0];
  input.quantity = "1/1000";
  render(
    <EngineeringTable
      document={recipe}
      scaled={[
        {
          action_id: "mix",
          source: "ingredient",
          source_id: "flour1",
          resolved_quantity: "1/1000",
        },
        {
          action_id: "mix",
          source: "ingredient",
          source_id: "flour1",
          resolved_quantity: "1/3",
          remainder: true,
        },
      ]}
    />,
  );
  const row = screen.getByRole("rowheader", { name: /100 g flour/ });
  expect(row).toHaveTextContent("1/1000 g");
  expect(row).toHaveTextContent("1/3 g");
});

test("timing prerequisites alone do not label an action as combining", () => {
  const recipe = doc();
  recipe.engineering!.actions = [
    action("first", {
      inputs: [{ source: "ingredient", source_id: "flour1" }],
    }),
    action("second", { inputs: [{ source: "ingredient", source_id: "milk" }] }),
    action("Dough", {
      prerequisites: ["first", "second"],
      step_id: "s-dough-neutral",
      inputs: [{ source: "ingredient", source_id: "flour2" }],
    }),
  ];
  recipe.steps.push({ id: "s-dough-neutral", text: "Dough." });
  render(<EngineeringTable document={recipe} />);
  const cell = screen
    .getByText("Dough", { selector: "h4 span" })
    .closest("article");
  expect(cell).not.toHaveAttribute("data-kind", "combine");
  expect(cell).toHaveTextContent("After first and second");
});
