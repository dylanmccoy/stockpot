import { pancakes } from "./placements.fixture";
import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import type { Document, EngineeringAction } from "./api";
import { curry, shaped } from "./lanes.fixture";
import { EngineeringTable, type PlanNote } from "./EngineeringTable";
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
  expect(table).toHaveTextContent("20 cm pan");
  expect(table).toHaveTextContent("5 min waiting");
  const loose = screen.getByRole("region", { name: "Other steps" });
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
  // The step tells screen readers the same.
  const mix = within(screen.getByRole("article", { name: "Mix" }));
  const told = mix
    .getAllByRole("listitem")
    .filter((each) => each.classList.contains("sr-only"));
  expect(told.map((each) => each.textContent)).toEqual([
    expect.stringContaining("120 g"),
    expect.stringContaining("80 g (remainder)"),
    expect.stringContaining("400 ml oat milk (substitute)"),
    expect.stringContaining("Omitted"),
  ]);
  expect(screen.getByRole("table")).toHaveTextContent("5 min waiting");
  expect(screen.getByRole("table")).toHaveTextContent("180 C");
});

test("a swapped food takes no share that was written for another amount", () => {
  const document = doc();
  const milk = document.ingredients.find((l) => l.id === "milk")!;
  const shown = (note: Partial<PlanNote>) => {
    const { unmount } = render(
      <EngineeringTable
        document={document}
        scaled={[
          {
            action_id: "mix",
            source: "ingredient",
            source_id: "milk",
            resolved_quantity: "400",
          },
        ]}
        notes={new Map([["milk", [{ text: "Swapped", factor: "1", ...note }]]])}
      />,
    );
    const row = screen.getAllByRole("rowheader")[1].textContent;
    unmount();
    return row;
  };
  expect(shown({})).toContain("400 ml");
  // The plan's own amount stands in the note, and the share of the other food does not apply.
  expect(shown({ uncompared: true })).toContain("amount unknown");
  expect(shown({ factor: "2" })).toContain("800 ml");
  // A line of two foods has no one factor.
  milk.interpretation = { requirements: [{}, {}], unresolved: [] } as never;
  expect(shown({ factor: "2" })).toContain("amount unknown");
  expect(shown({})).toContain("400 ml");
});

test("a rest with a recorded interval shows it, and a plain gap never rests", () => {
  const d = doc();
  d.engineering!.actions[1].passive_minutes = "30";
  render(<EngineeringTable document={d} />);
  expect(screen.getByRole("table")).toHaveTextContent("30 min waiting");
  const kinds = screen
    .getAllByRole("article")
    .map((each) => [each.getAttribute("aria-label"), each.dataset.kind]);
  expect(kinds.filter(([, kind]) => kind === "rest")).toEqual([
    ["Dough", "rest"],
  ]);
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
  const idle = table.querySelectorAll("[data-idle]");
  expect(idle.length).toBeGreaterThan(0);
  idle.forEach((cell) => {
    expect(cell).toHaveTextContent("Waiting");
    expect(cell).not.toHaveTextContent(/rest|min/i);
  });
  expect(table.querySelector("[data-goes-on]")).toHaveTextContent("Into");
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

test("a line whose two foods are both left out reads as omitted", () => {
  const d = doc();
  d.ingredients[3].interpretation = {
    requirements: [{ choices: [] }, { choices: [] }],
  } as never;
  const left = (food: string) => ({
    text: "Omitted " + food,
    omitted: true,
    factor: "1",
  });
  render(
    <EngineeringTable
      document={d}
      scaled={[
        {
          action_id: "mix",
          source: "ingredient",
          source_id: "salt",
          resolved_quantity: null,
          omitted: true,
        },
      ]}
      notes={new Map([["salt", [left("walnuts"), left("pecans")]]])}
    />,
  );
  const row = screen.getAllByRole("rowheader")[3];
  expect(row.querySelector("strong [data-omitted]")).not.toBeNull();
  expect(within(row).getByRole("listitem")).toHaveTextContent(/^omitted · /);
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
  const cell = screen.getByText("Dough", { selector: "h4" }).closest("article");
  expect(cell).not.toHaveAttribute("data-kind", "combine");
  expect(cell).toHaveTextContent("After first");
  expect(cell).toHaveTextContent("After second");
});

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
  {
    action_id: "crisp",
    source: "ingredient",
    source_id: "pancetta",
    resolved_quantity: "200",
  },
  {
    action_id: "toss",
    source: "output",
    source_id: "fat",
    resolved_quantity: "60",
  },
];

test("traces one of two identically named ingredients through outputs", () => {
  const d = carbonara();
  const onSelect = vi.fn();
  const { rerender } = render(
    <EngineeringTable document={d} onSelect={onSelect} />,
  );
  const traced = (label: string) =>
    screen
      .getByRole("heading", { name: new RegExp("^" + label) })
      .closest("article")!;
  void traced;
  expect(document.body).not.toHaveTextContent("In trace");
  // Select parm1 (second 50 g parmesan row), then re-render as selected.
  const controls = screen.getAllByRole("button", {
    name: /^Trace 50 g parmesan/,
  });
  expect(controls).toHaveLength(2);
  controls[0].click();
  expect(onSelect).toHaveBeenCalledWith({ kind: "ingredient", id: "parm1" });
  rerender(
    <EngineeringTable
      document={d}
      selection={{ kind: "ingredient", id: "parm1" }}
      onSelect={onSelect}
    />,
  );
  expect(traced("Whisk sauce")).toHaveTextContent("In trace");
  expect(traced("Emulsify sauce")).toHaveTextContent("In trace");
  expect(traced("Bake crisps")).not.toHaveTextContent("In trace");
  expect(traced("Boil spaghetti")).not.toHaveTextContent("In trace");
  expect(
    screen.getByRole("button", { name: "Trace 50 g parmesan (ingredient 4)" }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(
    screen.getByRole("button", { name: "Trace 50 g parmesan (ingredient 5)" }),
  ).toHaveAttribute("aria-pressed", "false");
});

test("shows a scaled reserve at both ends and names every prior result", () => {
  render(
    <EngineeringTable document={carbonara()} scaled={scaled2} scale="2" />,
  );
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
  expect(emulsify).toHaveTextContent("Sauce from Whisk sauce");
  expect(emulsify).toHaveTextContent("Tossed spaghetti from Toss spaghetti");
});

test("a changed plan keeps results as written and says why", () => {
  const d = carbonara();
  const said =
    "Plan: Not worked out, because the plan does not simply scale the whole recipe";
  const emulsify = d.engineering!.actions.find((a) => a.id === "emulsify")!;
  const cell = (label: string) =>
    screen
      .getByRole("heading", { level: 4, name: new RegExp("^" + label) })
      .closest("article")!;
  const water = "Pasta water from Boil spaghetti";
  const shares = [
    [{ quantity: "150" }, " · 150 ml"],
    [{ fraction: "1/2" }, " · 1/2 of total"],
    [{ remainder: true }, " · remainder"],
    // All of a measured result.
    [{}, " · 150 ml"],
  ] as const;
  const unresolved = scaled2.map((i) =>
    i.source === "output" ? { ...i, resolved_quantity: null } : i,
  );
  const { rerender } = render(<EngineeringTable document={d} />);
  for (const [share, shown] of shares) {
    emulsify.inputs[2] = { source: "output", source_id: "water", ...share };
    for (const Diagram of [EngineeringTable, VerticalStages])
      for (const print of [false, true]) {
        rerender(
          <Diagram
            document={{ ...d }}
            scaled={unresolved}
            scale="2"
            changedResults={["water"]}
            print={print}
          />,
        );
        expect(cell("Boil spaghetti")).toHaveTextContent(
          "Pasta water · 150 ml" + said,
        );
        expect(cell("Emulsify sauce")).toHaveTextContent(water + shown + said);
        // Another result keeps its planned amount, and one nobody measured has none to explain.
        expect(cell("Crisp pancetta")).toHaveTextContent(
          /Pancetta fat · 60 g(?!Plan)/,
        );
        expect(cell("Emulsify sauce")).toHaveTextContent(
          /Sauce from Whisk sauce(?!Plan)/,
        );
      }
  }
});

test("activating [A] emphasises both ends without emphasising [B]", () => {
  const d = carbonara();
  const onSelect = vi.fn();
  const { rerender } = render(
    <EngineeringTable
      document={d}
      scaled={scaled2}
      scale="2"
      onSelect={onSelect}
    />,
  );
  screen.getByRole("button", { name: "[A] to Emulsify sauce" }).click();
  expect(onSelect).toHaveBeenCalledWith({
    kind: "reference",
    source: "output",
    id: "water",
    actionId: "emulsify",
    position: 2,
  });
  rerender(
    <EngineeringTable
      document={d}
      scaled={scaled2}
      scale="2"
      selection={{
        kind: "reference",
        source: "output",
        id: "water",
        actionId: "emulsify",
        position: 2,
      }}
      onSelect={onSelect}
    />,
  );
  expect(
    screen.getByRole("button", { name: "[A] to Emulsify sauce" }),
  ).toHaveAttribute("aria-current", "true");
  expect(
    screen.getByRole("button", { name: "[A] from Boil spaghetti" }),
  ).toHaveAttribute("aria-current", "true");
  expect(
    screen.getByRole("button", { name: "[B] to Toss spaghetti" }),
  ).not.toHaveAttribute("aria-current");
  expect(document.querySelectorAll(".in-trace")).toHaveLength(0);
});

test("clicking an untraced action clears the trace", () => {
  const onSelect = vi.fn();
  render(
    <EngineeringTable
      document={carbonara()}
      selection={{ kind: "ingredient", id: "parm1" }}
      onSelect={onSelect}
    />,
  );
  screen.getByRole("article", { name: /^Bake crisps/ }).click();
  expect(onSelect).toHaveBeenCalledWith(null);
});

test("a split reserve offers a separate round trip for each use", () => {
  const d = carbonara();
  const toss = d.engineering!.actions.find((a) => a.id === "toss")!;
  toss.inputs.push({
    source: "output",
    source_id: "water",
    quantity: "50",
    reference: "A",
  });
  const onSelect = vi.fn();
  render(
    <EngineeringTable
      document={d}
      scaled={scaled2}
      scale="2"
      onSelect={onSelect}
    />,
  );
  expect(
    screen.getAllByRole("button", { name: "[A] to Toss spaghetti" }),
  ).toHaveLength(1);
  screen.getByRole("button", { name: "[A] to Toss spaghetti" }).click();
  expect(onSelect).toHaveBeenCalledWith({
    kind: "reference",
    source: "output",
    id: "water",
    actionId: "toss",
    position: 3,
  });
  expect(
    screen.getByRole("heading", { name: /^Toss spaghetti/ }).closest("article"),
  ).toHaveTextContent("Pasta water from Boil spaghetti · 100 ml");
});

test("an ingredient reference links only its marked use", () => {
  const d = carbonara();
  const emulsify = d.engineering!.actions.find((a) => a.id === "emulsify")!;
  emulsify.inputs.push({
    source: "ingredient",
    source_id: "parm1",
    quantity: "20",
    reference: "C",
  });
  render(<EngineeringTable document={d} />);
  expect(
    screen.getByRole("button", { name: "[C] to Emulsify sauce" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "[C] from 50 g parmesan" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("heading", { name: /^Whisk sauce/ }).closest("article"),
  ).not.toHaveTextContent("[C]");
});

test("tracing from a collapsed group expands it and focuses the ingredient", () => {
  const d = carbonara();
  const onToggleGroup = vi.fn();
  const { rerender } = render(
    <EngineeringTable
      document={d}
      collapsed={new Set(["sauce"])}
      onToggleGroup={onToggleGroup}
    />,
  );
  expect(screen.getAllByRole("rowheader")).toHaveLength(4);
  const trace = within(
    screen.getByRole("rowheader", { name: /Sauce \(2 ingredients\)/ }),
  ).getByRole("button", { name: "Trace 50 g parmesan (ingredient 4)" });
  trace.click();
  expect(onToggleGroup).toHaveBeenCalledWith("sauce");
  rerender(
    <EngineeringTable
      document={d}
      collapsed={new Set()}
      onToggleGroup={onToggleGroup}
    />,
  );
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Trace 50 g parmesan (ingredient 4)" }),
  );
});

test("a collapsed group row names the member that actually feeds the action", () => {
  const d = carbonara();
  render(<EngineeringTable document={d} collapsed={new Set(["sauce"])} />);
  const table = screen.getByRole("table");
  // Whisk sauce uses yolks and parm1; Bake crisps uses parm2 (topping, expanded).
  expect(table).toHaveTextContent("80 g egg yolks");
  expect(table).toHaveTextContent("50 g parmesan");
  expect(table).toHaveTextContent("80 g · Whisk sauce");
  expect(table.querySelector(".engineering-also")).toBeNull();
});

test("an ingredient reference returns to its source and expands a collapsed group", async () => {
  const d = carbonara();
  const emulsify = d.engineering!.actions.find((a) => a.id === "emulsify")!;
  emulsify.inputs.push({
    source: "ingredient",
    source_id: "parm1",
    quantity: "20",
    reference: "C",
  });
  const onSelect = vi.fn();
  const onToggleGroup = vi.fn();
  const { rerender } = render(
    <EngineeringTable
      document={d}
      collapsed={new Set(["sauce"])}
      onSelect={onSelect}
      onToggleGroup={onToggleGroup}
    />,
  );
  screen.getByRole("button", { name: "[C] from 50 g parmesan" }).click();
  expect(onToggleGroup).toHaveBeenCalledWith("sauce");
  expect(onSelect).toHaveBeenCalledWith({
    kind: "reference",
    source: "ingredient",
    id: "parm1",
    actionId: "emulsify",
    position: 3,
  });
  rerender(
    <EngineeringTable
      document={d}
      collapsed={new Set()}
      selection={{
        kind: "reference",
        source: "ingredient",
        id: "parm1",
        actionId: "emulsify",
        position: 3,
      }}
      onSelect={onSelect}
      onToggleGroup={onToggleGroup}
    />,
  );
  expect(
    screen.getByRole("button", { name: "[C] to Emulsify sauce" }),
  ).toHaveAttribute("aria-current", "true");
  expect(
    screen.getByRole("button", { name: "[C] from 50 g parmesan" }),
  ).toHaveAttribute("aria-current", "true");
});

test("saved widths size their stage's header and cells, but never paper", () => {
  const widths = [undefined, undefined, 20];
  const { container, rerender } = render(
    <EngineeringTable document={pancakes()} widths={widths} />,
  );
  expect(container.querySelector("table")).toHaveAttribute("data-sized");
  expect(
    container.querySelector("table")!.style.getPropertyValue("--columns"),
  ).toMatch(/^var\(--first\) (fit-content\(16rem\) ){2}20rem/);
  rerender(<EngineeringTable document={pancakes()} widths={widths} print />);
  expect(container.querySelector("[style], [data-sized]")).toBeNull();
});

test("a cell says which step to wait for when no food comes from it", () => {
  render(
    <EngineeringTable
      document={shaped("Cake", [
        { label: "Preheat the oven" },
        { label: "Mix", lines: ["200 g flour"] },
        { label: "Bake", takes: [2], after: [1] },
      ])}
      tools={false}
    />,
  );
  const bake = within(screen.getByRole("article", { name: "Bake" }));
  expect(bake.getByText("After Preheat the oven (step 1)")).not.toHaveClass(
    "sr-only",
  );
  // The row of the flour leads from Mix to Bake.
  expect(bake.getByText("Result 2 from Mix (step 2)")).toHaveClass("sr-only");
});

test("the steps stand in the order of the recipe, each with the rows it covers", () => {
  const { container } = render(
    <EngineeringTable document={curry()} tools={false} />,
  );
  const numbers = [...container.querySelectorAll("summary")].map((each) =>
    parseInt(each.textContent!),
  );
  expect(numbers).toEqual([1, 3, 4, 5, 6, 7, 8]);
  // A screen reader finds a cell by counting: its row, and its place in the row. No cell spans.
  const [head, ...rows] = [...container.querySelectorAll("tr")];
  expect(rows).toHaveLength(12 + 7);
  for (const row of rows) expect(row.cells).toHaveLength(head.cells.length);
  expect(container.querySelector("[rowspan], [colspan]")).toBeNull();
  const stands = (name: string) => {
    const cell = screen.getByRole("article", { name }).closest("td")!;
    return [head.cells[cell.cellIndex].textContent, cell.style.gridArea];
  };
  expect(stands("Season")).toEqual(["Phase 1", "2 / 2 / 5 / 3"]);
  expect(stands("Stir")).toEqual(["Phase 2", "6 / 3 / 11 / 4"]);
  expect(stands("Combine and simmer")[0]).toBe("Phase 4");
  // The rows that a cell covers are only to be seen, so the step says its ingredients too.
  const season = within(screen.getByRole("article", { name: "Season" }));
  for (const line of ["1 lb chicken", "1 1/2 tsp salt", "1 tsp garam masala"])
    expect(season.getByText(line).closest("li")).toHaveClass("sr-only");
});

test("a cell names a result that no row leads to it", () => {
  const told = (name: string, words: string) =>
    within(screen.getByRole("article", { name })).getByText(words);
  const { unmount } = render(
    <EngineeringTable
      document={shaped("Pasta", [
        { label: "Boil", lines: ["200 g pasta"], makes: "Pasta water" },
        { label: "Toss", takes: [1] },
        { label: "Emulsify", takes: [2, 1] },
      ])}
      tools={false}
    />,
  );
  expect(told("Emulsify", "Pasta water from Boil (step 1)")).not.toHaveClass(
    "sr-only",
  );
  expect(told("Emulsify", "Result 2 from Toss (step 2)")).toHaveClass(
    "sr-only",
  );
  unmount();
  render(
    <EngineeringTable
      document={shaped("Grains", [
        { label: "Boil the water", makes: "Boiling water" },
        { label: "Rinse", lines: ["1 cup bulgur"] },
        { label: "Soak", takes: [2, 1] },
      ])}
      tools={false}
    />,
  );
  expect(
    told("Soak", "Boiling water from Boil the water (step 1)"),
  ).not.toHaveClass("sr-only");
});

/** What the named step says about a need, and whether only a screen reader hears it. */
const tells = (name: string, words: string) =>
  within(screen.getByRole("article", { name }))
    .getByText(words)
    .classList.contains("sr-only")
    ? "heard"
    : "seen";
const draw = (document: Document) =>
  render(<EngineeringTable document={document} tools={false} />);

test("a cell names a result when its row leads into another step first", () => {
  const recipe = shaped("Pasta", [
    { label: "Boil", lines: ["400 g spaghetti"] },
    { label: "Pick", lines: ["1 bunch basil"] },
    { label: "Blend", takes: [2] },
    { label: "Toss", lines: ["2 tbsp oil", "50 g cheese"], takes: [1] },
    { label: "Emulsify", takes: [4, 3] },
  ]);
  const { actions } = recipe.engineering!;
  actions[0].outputs.push({ id: "water", label: "Pasta water" });
  actions[4].inputs.push({ source: "output", source_id: "water" });
  draw(recipe);
  expect(screen.getByText(/Into Toss/)).toBeVisible();
  expect(tells("Emulsify", "Pasta water from Boil (step 1)")).toBe("seen");
  expect(tells("Emulsify", "Result 4 from Toss (step 4)")).toBe("heard");
});

test("steps that share a cell each name what they take", () => {
  const recipe = shaped("Bread", [
    { label: "Make dough", lines: ["500 g flour", "300 ml water"] },
    { label: "Roll half" },
    { label: "Shape half" },
    { label: "Freeze", takes: [3] },
    { label: "Bake", takes: [2] },
  ]);
  const [make, roll, shape] = recipe.engineering!.actions;
  Object.assign(make.outputs[0], { quantity: "800", unit: "g" });
  const dough = { source: "output" as const, source_id: make.outputs[0].id };
  roll.inputs.push({ ...dough, quantity: "400" });
  shape.inputs.push({ ...dough, remainder: true });
  draw(recipe);
  expect(tells("Freeze", "Result 3 from Shape half (step 3)")).toBe("seen");
  expect(tells("Bake", "Result 2 from Roll half (step 2)")).toBe("seen");
});

test("a cell names what it takes when a step right before it goes elsewhere", () => {
  const recipe = shaped("Loaf", [
    { label: "Grease the tin", lines: ["100 g butter"] },
    { label: "Rub", lines: ["500 g flour"] },
    { label: "Knead", lines: ["200 ml milk"], takes: [2] },
    { label: "Bake", takes: [3, 1] },
  ]);
  const [grease, rub] = recipe.engineering!.actions;
  rub.inputs.push({ ...grease.inputs[0] });
  draw(recipe);
  expect(tells("Knead", "Result 2 from Rub (step 2)")).toBe("seen");
  expect(tells("Bake", "Result 1 from Grease the tin (step 1)")).toBe("seen");
  expect(tells("Bake", "Result 3 from Knead (step 3)")).toBe("heard");
});

test("a shared cell needs no words where all of it goes to one step", () => {
  const recipe = shaped("Butter", [
    { label: "Melt", lines: ["100 g butter"] },
    { label: "Brown" },
    { label: "Mix", takes: [1, 2] },
  ]);
  const [melt, brown] = recipe.engineering!.actions;
  brown.inputs.push({ ...melt.inputs[0] });
  draw(recipe);
  expect(tells("Mix", "Result 1 from Melt (step 1)")).toBe("heard");
  expect(tells("Mix", "Result 2 from Brown (step 2)")).toBe("heard");
});
