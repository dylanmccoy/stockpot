import { alice, pancakes } from "./placements.fixture";
import { render, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { Document, EngineeringAction, Line } from "./api";
import { curry, shaped } from "./lanes.fixture";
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
  const region = screen.getByRole("region", {
    name: "Steps from top to bottom",
  });
  for (const label of [
    "Crisp pancetta",
    "Boil spaghetti",
    "Toss spaghetti",
    "Whisk sauce",
    "Emulsify sauce",
    "Bake crisps",
  ]) {
    expect(
      screen.getByRole("heading", { level: 4, name: label }),
    ).toBeInTheDocument();
  }
  expect(region).toHaveTextContent("80 g egg yolks");
  expect(region).toHaveTextContent("Pasta water from Boil spaghetti · 150 ml");
  expect(region).toHaveTextContent("Sauce from Whisk sauce");
  expect(region).toHaveTextContent("Crisp the pancetta. Reserve the fat [B].");
  expect(screen.getByRole("region", { name: "Other steps" })).toHaveTextContent(
    "Serve at once.",
  );
  expect(screen.queryByRole("table")).toBeNull();
});

test("shows a scaled reserve at both ends in vertical stages", () => {
  render(<VerticalStages document={carbonara()} scaled={scaled2} scale="2" />);
  const boil = screen.getByRole("article", { name: "Boil spaghetti" });
  const emulsify = screen.getByRole("article", { name: "Emulsify sauce" });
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

test("the saved order moves the branches and the ingredients, not the steps", () => {
  render(<VerticalStages document={pancakes()} rowOrder={alice().rows} />);
  const steps = screen.getAllByRole("article");
  expect(steps.map((a) => a.getAttribute("aria-label"))).toEqual(
    pancakes().engineering!.actions.map((a) => a.label),
  );
  const column = (label: string) =>
    screen
      .getByRole("article", { name: label })
      .closest("li")!
      .style.getPropertyValue("--area")
      .split(" / ")[1];
  expect(Number(column("Whisk dry"))).toBeLessThan(Number(column("Whisk wet")));
  const list = screen.getByRole("region", { name: "Ingredients" });
  expect(
    [...list.querySelectorAll("strong")].map((b) => b.textContent),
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

const step = (name: string) => screen.getByRole("article", { name });
const words = (element: Element) =>
  element.textContent!.replace(/\s+/g, " ").trim();
/** What a step says apart from what a press on its name opens. */
const closed = (name: string) => {
  const copy = step(name).cloneNode(true) as HTMLElement;
  copy.querySelector("summary + *")?.remove();
  return words(copy);
};
/** The branches as they are named, each with the number of its first step. */
const branches = () =>
  [...document.querySelectorAll("ol > li > p:first-child")].map(
    (name) => name.textContent,
  );

test("what a step shows", () => {
  const recipe = shaped("Roast", [
    { label: "Season", lines: ["1 lb chicken"], minutes: "2", waiting: "10" },
    { label: "Roast", takes: [1], minutes: "1/2", temperature: "200 °C" },
    { label: "Rest", takes: [2], minutes: "0", waiting: "5" },
    { label: "Serve", takes: [3] },
  ]);
  recipe.engineering!.actions[0].equipment = "Large bowl";
  recipe.engineering!.actions[0].cue = "evenly coated";
  render(<VerticalStages document={recipe} tools={false} />);
  expect(closed("Season")).toMatch(
    /1 lb chicken1 Season2 min \+ 10 min waiting Full step$/,
  );
  expect(closed("Roast")).toMatch(/2 Roast½ min · 200 °C/);
  expect(closed("Rest")).toMatch(/3 Rest5 min waiting/);
  expect(closed("Serve")).toMatch(/4 Serve Full step$/);
  const full = step("Season").querySelector("details")!;
  expect(full.open).toBe(false);
  expect(words(full.querySelector("summary + *")!)).toBe(
    "Season as written.Use: Large bowlLook for: evenly coatedMakes: Result 1",
  );
  // Without the tools there is nothing else to press.
  expect(screen.queryAllByRole("button")).toEqual([]);
  expect(screen.queryByRole("region", { name: "Ingredients" })).toBeNull();
});

test("a step says what it needs from further away", () => {
  const recipe = shaped("Dinner", [
    { label: "Make stock", makes: "Stock" },
    { label: "Rice", takes: [1], after: [1] },
    { label: "Sauce", takes: [1], after: [2] },
  ]);
  const { rerender } = render(
    <VerticalStages document={recipe} tools={false} />,
  );
  const need = (name: string, text: string) =>
    within(step(name)).getByText(text, { selector: "li" });
  // Whoever sees the line does not need the words.
  expect(need("Rice", "Stock from Make stock (step 1)")).toHaveClass("sr-only");
  expect(need("Sauce", "Stock from Make stock (step 1)")).not.toHaveClass(
    "sr-only",
  );
  expect(need("Sauce", "After Rice (step 2)")).toHaveClass("sr-only");
  rerender(<VerticalStages document={curry()} tools={false} />);
  // In one column the browned chicken is no longer right above.
  expect(
    need("Combine and simmer", "Browned chicken from Brown (step 3)"),
  ).toHaveClass("@min-[17rem]:sr-only");
});

test("what is set aside", () => {
  render(<VerticalStages document={curry()} tools={false} />);
  expect(branches()).toEqual(["Chicken", "Sauce"]);
  const aside = screen.getAllByText("Set aside");
  expect(aside.map((each) => each.closest("li"))).toEqual([
    step("Brown").closest("li"),
  ]);
});

test("a branch says its name again after another", () => {
  render(
    <VerticalStages
      document={shaped("Two", [
        { makes: "Dough" },
        { makes: "Filling" },
        { takes: [1], makes: "Dough" },
        { takes: [3, 2] },
      ])}
      tools={false}
    />,
  );
  expect(branches()).toEqual(["Dough", "Filling", "Dough, continued"]);
  expect(words(step("Step 3").closest("li")!)).toMatch(/^Dough, continued/);
});

test("nothing is left out", () => {
  const recipe = curry();
  recipe.ingredients.push({ id: "naan", text: "4 naan" });
  render(<VerticalStages document={recipe} tools={false} />);
  expect(
    screen.getByRole("region", { name: "Not used in a step" }),
  ).toHaveTextContent("4 naan");
  expect(screen.getByRole("region", { name: "Other steps" })).toHaveTextContent(
    "Heat the oil.",
  );
});

test("what is said about a line shows without the tools too", () => {
  const recipe = curry();
  const [salt] = recipe.engineering!.actions[0].inputs;
  recipe.ingredients.find(({ id }) => id === salt.source_id)!.interpretation = {
    requirements: ["salt", "pepper"].map((food) => ({
      choices: [{ food }],
    })),
  } as never;
  recipe.ingredients.push({ id: "saffron", text: "a pinch of saffron" });
  const shown = {
    document: recipe,
    notes: new Map([
      [
        salt.source_id,
        [{ text: "Omitted pepper", omitted: true, factor: "1" }],
      ],
    ]),
  };
  const scope = {
    ...{ owners: new Map(), scales: new Map(), points: new Set<string>() },
    remarks: new Map(),
    stock: new Map([[salt.source_id, ["Have 2 kg"]]]),
  };
  const { rerender } = render(
    <VerticalStages {...shown} scope={scope} tools={false} />,
  );
  expect(closed("Season")).toContain("Plan: Omitted pepper");
  expect(closed("Season")).toContain("Have 2 kg");

  const lineAt = (line: Line) => ({
    parts: [{ text: line.text }],
    added: line.id === "saffron" ? ["For 8 servings: 2 pinches"] : [],
    notes: [],
  });
  rerender(<VerticalStages {...shown} lineAt={lineAt} tools={false} />);
  expect(
    screen.getByRole("region", { name: "Not used in a step" }),
  ).toHaveTextContent("a pinch of saffronFor 8 servings: 2 pinches");
});
