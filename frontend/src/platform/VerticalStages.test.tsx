import { alice, pancakes } from "./placements.fixture";
import { render, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { Document, EngineeringAction } from "./api";
import { VerticalStages } from "./VerticalStages";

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

function carbonara(): Document {
  return {
    version: 1,
    title: "Carbonara",
    ingredient_groups: [
      { id: "pasta", title: "Pasta" },
      { id: "sauce", title: "Sauce" },
      { id: "topping", title: "Topping" },
    ],
    ingredients: [
      { id: "pancetta", text: "100 g pancetta", group: "pasta" },
      { id: "spaghetti", text: "200 g spaghetti", group: "pasta" },
      { id: "yolks", text: "80 g egg yolks", group: "sauce" },
      { id: "parm1", text: "50 g parmesan", group: "sauce" },
      { id: "parm2", text: "50 g parmesan", group: "topping" },
    ],
    steps: [
      { id: "s-crisp", text: "Crisp the pancetta. Reserve the fat [B]." },
      { id: "s-boil", text: "Boil the spaghetti. Reserve pasta water [A]." },
      { id: "s-toss", text: "Toss the spaghetti with the pancetta and [B]." },
      { id: "s-whisk", text: "Whisk the yolks and parmesan." },
      { id: "s-emulsify", text: "Emulsify with [A]." },
      { id: "s-bake", text: "Bake the remaining parmesan." },
      { id: "s-serve", text: "Serve at once." },
    ],
    engineering: {
      complete: true,
      totals: [
        { ingredient_id: "pancetta", quantity: "100", unit: "g" },
        { ingredient_id: "spaghetti", quantity: "200", unit: "g" },
        { ingredient_id: "yolks", quantity: "80", unit: "g" },
        { ingredient_id: "parm1", quantity: "50", unit: "g" },
        { ingredient_id: "parm2", quantity: "50", unit: "g" },
      ],
      actions: [
        action("crisp", {
          label: "Crisp pancetta",
          inputs: [
            { source: "ingredient", source_id: "pancetta", quantity: "100" },
          ],
          outputs: [
            { id: "bits", label: "Crisped pancetta" },
            {
              id: "fat",
              label: "Pancetta fat",
              quantity: "30",
              unit: "g",
              reference: "B",
            },
          ],
        }),
        action("boil", {
          label: "Boil spaghetti",
          inputs: [
            { source: "ingredient", source_id: "spaghetti", quantity: "200" },
          ],
          outputs: [
            { id: "drained", label: "Drained spaghetti" },
            {
              id: "water",
              label: "Pasta water",
              quantity: "150",
              unit: "ml",
              reference: "A",
            },
          ],
        }),
        action("toss", {
          label: "Toss spaghetti",
          outputs: [{ id: "toss-out", label: "Tossed spaghetti" }],
          inputs: [
            { source: "output", source_id: "drained" },
            { source: "output", source_id: "bits" },
            {
              source: "output",
              source_id: "fat",
              quantity: "30",
              reference: "B",
            },
          ],
        }),
        action("whisk", {
          label: "Whisk sauce",
          inputs: [
            { source: "ingredient", source_id: "yolks", quantity: "80" },
            { source: "ingredient", source_id: "parm1", quantity: "50" },
          ],
          outputs: [{ id: "sauce", label: "Sauce" }],
        }),
        action("emulsify", {
          label: "Emulsify sauce",
          inputs: [
            { source: "output", source_id: "toss-out" },
            { source: "output", source_id: "sauce" },
            {
              source: "output",
              source_id: "water",
              quantity: "150",
              reference: "A",
            },
          ],
        }),
        action("bake", {
          label: "Bake crisps",
          prerequisites: ["whisk"],
          inputs: [
            { source: "ingredient", source_id: "parm2", quantity: "50" },
          ],
        }),
      ],
    },
  };
}

const scaled2 = [
  {
    action_id: "boil",
    source: "ingredient",
    source_id: "spaghetti",
    resolved_quantity: "400",
  },
  {
    action_id: "emulsify",
    source: "output",
    source_id: "water",
    resolved_quantity: "300",
  },
];

test("shows every action with inputs, prior results and full instructions", () => {
  render(<VerticalStages document={carbonara()} />);
  const region = screen.getByRole("region", { name: "Vertical phases" });
  for (const label of [
    "Crisp pancetta",
    "Boil spaghetti",
    "Toss spaghetti",
    "Whisk sauce",
    "Emulsify sauce",
    "Bake crisps",
  ]) {
    expect(
      screen.getByRole("heading", { name: new RegExp("^" + label) }),
    ).toBeInTheDocument();
  }
  expect(region).toHaveTextContent("80 g egg yolks");
  expect(region).toHaveTextContent("Pasta water from Boil spaghetti · 150 ml");
  expect(region).toHaveTextContent("Sauce from Whisk sauce");
  expect(region).toHaveTextContent("Crisp the pancetta. Reserve the fat [B].");
  expect(
    screen.getByRole("region", { name: "Steps without actions" }),
  ).toHaveTextContent("Serve at once.");
  expect(screen.queryByRole("table")).toBeNull();
});

test("shows a scaled reserve at both ends in vertical stages", () => {
  render(<VerticalStages document={carbonara()} scaled={scaled2} scale="2" />);
  const boil = screen
    .getByRole("heading", { name: /^Boil spaghetti/ })
    .closest("article")!;
  const emulsify = screen
    .getByRole("heading", { name: /^Emulsify sauce/ })
    .closest("article")!;
  expect(boil).toHaveTextContent("Pasta water · 300 ml");
  expect(emulsify).toHaveTextContent(
    "Pasta water from Boil spaghetti · 300 ml",
  );
});

test("tracing from a collapsed group expands it", () => {
  const onToggleGroup = vi.fn();
  render(
    <VerticalStages
      document={carbonara()}
      collapsed={new Set(["sauce"])}
      onToggleGroup={onToggleGroup}
    />,
  );
  screen
    .getByRole("button", {
      name: "Trace 50 g parmesan (ingredient 4) from Whisk sauce",
    })
    .click();
  expect(onToggleGroup).toHaveBeenCalledWith("sauce");
});

test("vertical stages show plan notes and a quantity control", () => {
  render(
    <VerticalStages
      document={carbonara()}
      notes={
        new Map([
          ["yolks", [{ text: "160 g oat yolks (substitute)", factor: "1" }]],
        ])
      }
      quantityControl={(line) => (
        <button type="button">Convert {line.text}</button>
      )}
    />,
  );
  expect(
    screen.getAllByText("Plan: 160 g oat yolks (substitute)"),
  ).toHaveLength(2);
  expect(
    screen.getByRole("button", { name: "Convert 80 g egg yolks" }),
  ).toBeInTheDocument();
});

test("tracing a hidden ingredient expands it and focuses the ingredient control", () => {
  const onToggleGroup = vi.fn();
  const { rerender } = render(
    <VerticalStages
      document={carbonara()}
      collapsed={new Set(["sauce"])}
      onToggleGroup={onToggleGroup}
    />,
  );
  screen
    .getByRole("button", {
      name: "Trace 50 g parmesan (ingredient 4) from Whisk sauce",
    })
    .click();
  expect(onToggleGroup).toHaveBeenCalledWith("sauce");
  rerender(
    <VerticalStages
      document={carbonara()}
      collapsed={new Set()}
      onToggleGroup={onToggleGroup}
    />,
  );
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Trace 50 g parmesan (ingredient 4)" }),
  );
});

test("cards show split allocations, remainders and omissions", () => {
  const d: Document = {
    version: 1,
    title: "Dough",
    ingredients: [{ id: "flour", text: "1 1/2 cups flour" }],
    steps: [
      { id: "s-mix", text: "Mix the flour." },
      { id: "s-dust", text: "Dust with the rest." },
    ],
    engineering: {
      complete: true,
      totals: [{ ingredient_id: "flour", quantity: "3/2", unit: "cup" }],
      actions: [
        action("mix", {
          label: "Mix",
          inputs: [{ source: "ingredient", source_id: "flour", quantity: "1" }],
          outputs: [{ id: "dough", label: "Dough" }],
        }),
        action("dust", {
          label: "Dust",
          inputs: [
            { source: "ingredient", source_id: "flour", remainder: true },
          ],
        }),
      ],
    },
  };
  render(<VerticalStages document={d} />);
  expect(screen.getByRole("article", { name: "Mix" })).toHaveTextContent(
    "1 cup · 1 1/2 cups flour",
  );
  expect(screen.getByRole("article", { name: "Dust" })).toHaveTextContent(
    "remainder · 1 1/2 cups flour",
  );
});

test("collapsed vertical cards show plan notes for hidden members", () => {
  render(
    <VerticalStages
      document={carbonara()}
      collapsed={new Set(["sauce"])}
      notes={
        new Map([
          ["yolks", [{ text: "160 g oat yolks (substitute)", factor: "1" }]],
          ["parm1", [{ text: "Omitted parmesan", omitted: true, factor: "1" }]],
        ])
      }
    />,
  );
  const whisk = screen.getByRole("article", { name: "Whisk sauce" });
  expect(whisk).toHaveTextContent("Plan: 160 g oat yolks (substitute)");
  expect(whisk).toHaveTextContent("Plan: Omitted parmesan");
});

test("the Ingredients section respects collapsed groups", () => {
  render(
    <VerticalStages
      document={carbonara()}
      collapsed={new Set(["sauce"])}
      quantityControl={(line) => (
        <button type="button">Convert {line.text}</button>
      )}
    />,
  );
  const ingredients = screen.getByRole("region", { name: "Ingredients" });
  expect(ingredients).toHaveTextContent("Sauce (2 ingredients)");
  expect(
    within(ingredients).getAllByRole("button", {
      name: "Trace 50 g parmesan (ingredient 4)",
    }),
  ).toHaveLength(1);
  expect(
    within(ingredients).getAllByRole("button", {
      name: "Trace 80 g egg yolks (ingredient 3)",
    }),
  ).toHaveLength(1);
  expect(
    screen.queryByRole("button", { name: "Convert 80 g egg yolks" }),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: "Convert 100 g pancetta" }),
  ).toBeInTheDocument();
});

test("a scaled split whose allocation equals the authored amount still shows it", () => {
  const d: Document = {
    version: 1,
    title: "Bread",
    ingredients: [{ id: "flour", text: "100 g flour" }],
    steps: [
      { id: "s-first", text: "Mix the first half." },
      { id: "s-second", text: "Mix the second half." },
    ],
    engineering: {
      complete: true,
      totals: [{ ingredient_id: "flour", quantity: "100", unit: "g" }],
      actions: [
        action("first", {
          label: "First half",
          inputs: [
            { source: "ingredient", source_id: "flour", quantity: "50" },
          ],
        }),
        action("second", {
          label: "Second half",
          inputs: [
            { source: "ingredient", source_id: "flour", quantity: "50" },
          ],
        }),
      ],
    },
  };
  render(
    <VerticalStages
      document={d}
      scale="2"
      scaled={[
        {
          action_id: "first",
          source: "ingredient",
          source_id: "flour",
          resolved_quantity: "100",
        },
        {
          action_id: "second",
          source: "ingredient",
          source_id: "flour",
          resolved_quantity: "100",
        },
      ]}
      notes={
        new Map([["flour", [{ text: "200 g flour (scaled)", factor: "1" }]]])
      }
    />,
  );
  expect(screen.getByRole("article", { name: "First half" })).toHaveTextContent(
    "100 g · 100 g flour",
  );
  expect(
    screen.getByRole("article", { name: "Second half" }),
  ).toHaveTextContent("100 g · 100 g flour");
});

test("vertical stages list actions and ingredients in the saved order", () => {
  render(<VerticalStages document={pancakes()} rowOrder={alice().rows} />);
  const stage = screen.getByRole("region", { name: "Phase 1" });
  expect(
    within(stage)
      .getAllByRole("article")
      .map((a) => a.getAttribute("aria-label")),
  ).toEqual(["Heat pan", "Whisk dry", "Whisk wet"]);
  const list = screen.getByRole("region", { name: "Ingredients" });
  expect(
    [...list.querySelectorAll("strong button")].map((b) => b.textContent),
  ).toEqual(["125 g flour", "20 g sugar", "1 egg", "250 ml milk", "1 lemon"]);
});

test.each([
  ["2/3 l milk", "2/3", "l"],
  ["236.588 ml milk", "59147/250", "ml"],
])("%s used whole does not repeat its amount", (text, quantity, unit) => {
  const d: Document = {
    version: 1,
    title: "Milk",
    ingredients: [{ id: "milk", text }],
    steps: [{ id: "s-warm", text: "Warm the milk." }],
    engineering: {
      complete: true,
      totals: [{ ingredient_id: "milk", quantity, unit }],
      actions: [
        action("warm", {
          label: "Warm",
          inputs: [{ source: "ingredient", source_id: "milk", quantity }],
        }),
      ],
    },
  };
  render(<VerticalStages document={d} />);
  const card = screen.getByRole("article", { name: "Warm" });
  expect(card).toHaveTextContent(text);
  expect(card).not.toHaveTextContent(" · " + text);
});
