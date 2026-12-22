import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { emptyAction } from "./RecipeActionEditor";
import { DiagramConnections } from "./DiagramConnections";
import { canConnect, connectDiagram } from "./diagramConnectionRules";
import { buildRecipeCreate, type RecipeFormState } from "./RecipeForm";

const fixture = (): RecipeFormState => ({
  title: "Cake",
  cuisine: "",
  servings: "",
  prepTime: "",
  cookTime: "",
  sourceUrl: "",
  notes: "",
  tags: [],
  ingredients: [
    {
      uid: "flour",
      serverId: null,
      item: "Flour",
      quantity: "100",
      unit: "g",
      note: "",
      origin: "manual",
      pristine: false,
      raw: "",
    },
  ],
  steps: [
    {
      uid: "mix",
      serverId: null,
      text: "Mix flour",
      action: {
        ...emptyAction(),
        label: "Mix",
        outputName: "Batter",
        ingredientUids: ["flour"],
        allocations: [
          {
            source: "ingredient",
            uid: "flour",
            mode: "amount",
            amount: "50",
            unit: "g",
          },
        ],
        mentions: [{ source: "ingredient", uid: "flour", start: 4, end: 9 }],
      },
    },
    {
      uid: "cook",
      serverId: null,
      text: "Cook batter",
      action: {
        ...emptyAction(),
        label: "Cook",
        outputName: "Cake",
        inputStepUids: ["mix"],
      },
    },
    {
      uid: "serve",
      serverId: null,
      text: "Serve cake",
      action: {
        ...emptyAction(),
        label: "Serve",
        allocations: [
          {
            source: "ingredient",
            uid: "flour",
            mode: "amount",
            amount: "20",
            unit: "g",
          },
        ],
      },
    },
  ],
});

function Editor() {
  const [state, setState] = useState(fixture);
  return (
    <DiagramConnections
      state={state}
      onConnect={(s, t) => setState((old) => connectDiagram(old, s, t))}
    />
  );
}

describe("visual connections", () => {
  it("moves an allocation without duplicating stale entries and flags affected instructions", () => {
    const state = fixture();
    const next = connectDiagram(
      state,
      { kind: "ingredient", uid: "flour", fromStep: "mix" },
      "serve",
    );
    expect(state.steps[0].action?.ingredientUids).toEqual(["flour"]);
    expect(next.steps[0].action?.ingredientUids).toEqual([]);
    expect(next.steps[0].action?.repairNeeds).toHaveLength(1);
    expect(next.steps[2].action?.repairNeeds).toHaveLength(1);
    expect(next.steps[2].action?.allocations).toHaveLength(1);
    expect(buildRecipeCreate(next).steps[2]).toMatchObject({
      text: "Serve cake",
      action: {
        ingredient_positions: [0],
        allocations: [{ source: "ingredient", source_position: 0, amount: 50 }],
      },
    });
  });

  it("rejects duplicate, unavailable and cyclic connections without changing the draft", () => {
    const state = fixture();
    expect(canConnect(state, { kind: "ingredient", uid: "flour" }, "mix")).toBe(
      false,
    );
    expect(connectDiagram(state, { kind: "result", uid: "cook" }, "mix")).toBe(
      state,
    );
    expect(
      canConnect(state, { kind: "ingredient", uid: "missing" }, "serve"),
    ).toBe(false);
  });

  it("previews the correct cell and cancels without changing the draft", async () => {
    const user = userEvent.setup();
    render(<Editor />);
    const table = screen.getByRole("table", { name: "Inputs and actions" });
    const row = within(table).getByRole("rowheader", {
      name: /Ingredient 1 — Flour/,
    }).parentElement!;
    const cells = within(row).getAllByRole("cell");
    const dataTransfer = {
      setData: () => {},
      effectAllowed: "",
      dropEffect: "",
    };
    fireEvent.dragStart(cells[0], { dataTransfer });
    fireEvent.dragOver(cells[2], { dataTransfer });
    expect(
      within(cells[2]).getByText(/Preview: move from Step 1/),
    ).toBeInTheDocument();
    fireEvent.drop(cells[2], { dataTransfer });
    expect(
      screen.getByRole("dialog", { name: "Review moved connection" }),
    ).toHaveTextContent("Mix flour");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(within(cells[0]).getByText("Connected")).toBeInTheDocument();
    expect(within(cells[2]).queryByText("Connected")).not.toBeInTheDocument();
  });

  it("rejects drops on a different input row", () => {
    const state = fixture();
    state.ingredients.push({
      ...state.ingredients[0],
      uid: "salt",
      item: "Salt",
    });
    const onConnect = vi.fn();
    render(<DiagramConnections state={state} onConnect={onConnect} />);
    const flour = screen.getByRole("rowheader", {
      name: /Ingredient 1 — Flour/,
    });
    const salt = screen.getByRole("rowheader", { name: /Ingredient 2 — Salt/ });
    const wrongCell = within(salt.parentElement!).getAllByRole("cell")[2];
    const dataTransfer = {
      setData: () => {},
      effectAllowed: "",
      dropEffect: "",
    };
    fireEvent.dragStart(flour, { dataTransfer });
    fireEvent.dragOver(wrongCell, { dataTransfer });
    expect(
      within(wrongCell).queryByText(/Valid target/),
    ).not.toBeInTheDocument();
    fireEvent.drop(wrongCell, { dataTransfer });
    expect(onConnect).not.toHaveBeenCalled();
  });

  it("moves with a keyboard selector and restores focus to the destination", async () => {
    const user = userEvent.setup();
    render(<Editor />);
    await user.selectOptions(
      screen.getByLabelText("Move Ingredient 1 — Flour from step 1"),
      "serve",
    );
    await user.click(screen.getByRole("button", { name: "Move connection" }));
    const moved = screen.getByLabelText(
      "Move Ingredient 1 — Flour from step 3",
    );
    expect(moved).toHaveFocus();
    expect(moved.parentElement?.parentElement).toHaveTextContent("Connected");
  });
});
