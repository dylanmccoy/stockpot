import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import type { Document } from "./api";
import { carbonara } from "./connections.fixture";
import { DiagramConnections } from "./DiagramConnections";
import { EngineeringEditor } from "./EngineeringEditor";

const changes = vi.fn();

function setup(initial: Document = carbonara(), saved?: Document) {
  let current = initial;
  function Editor() {
    const [doc, setDoc] = useState(initial);
    current = doc;
    return (
      <>
        <label>
          Recipe title
          <input
            value={doc.title}
            onChange={(e) => setDoc({ ...doc, title: e.target.value })}
          />
        </label>
        <DiagramConnections
          document={doc}
          saved={saved}
          onChange={(next) => {
            changes();
            setDoc(next);
          }}
        />
        <EngineeringEditor document={doc} onChange={setDoc} />
      </>
    );
  }
  changes.mockClear();
  render(<Editor />);
  return { user: userEvent.setup(), doc: () => current };
}
// For each field it looks at, jsdom goes through the whole page for its label. The editor below
// has many fields, so a search of the whole page took most of the time of these tests.
const connections = () =>
  within(screen.getByRole("region", { name: "Edit connections" }));
const source = () => connections().getByLabelText("Connection source");
const target = () => connections().getByLabelText("Connection target");
const card = (name: string) => connections().getByRole("group", { name });
const proposed = () =>
  screen.queryByRole("group", { name: "Proposed connection" });
const inputs = (doc: Document, id: string) =>
  doc.engineering!.actions.find((a) => a.id === id)!.inputs;
const MOVE = "Move Pasta water from Loosen yolks";

test("choosing a source marks each action, with the reason for a refusal", async () => {
  const { user } = setup();
  await user.selectOptions(source(), "Pasta water");
  expect(card("Finish pasta")).toHaveTextContent(
    "Cannot connect: Pasta water is already used by Loosen yolks.",
  );
  await user.selectOptions(source(), MOVE);
  expect(card("Finish pasta")).toHaveTextContent("Can connect");
  expect(card("Loosen yolks")).toHaveTextContent(
    "Cannot connect: Loosen yolks already uses Pasta water.",
  );
  await user.selectOptions(target(), "Loosen yolks");
  expect(screen.getByRole("alert")).toHaveTextContent(
    "already uses Pasta water",
  );
  expect(screen.queryByRole("button", { name: "Apply connection" })).toBeNull();
});

test("a new ingredient link is previewed and only applied on request", async () => {
  const { user, doc } = setup();
  await user.selectOptions(source(), "Black pepper");
  await user.selectOptions(target(), "Finish pasta");
  expect(proposed()).toHaveTextContent("Adds: Black pepper → Finish pasta");
  expect(doc()).toEqual(carbonara());
  await user.click(screen.getByRole("button", { name: "Apply connection" }));
  expect(inputs(doc(), "finish")).toContainEqual({
    source: "ingredient",
    source_id: "pepper",
  });
  expect(changes).toHaveBeenCalledTimes(1);
});

test("moving the reserve previews the removed link and the selector editor follows", async () => {
  const { user, doc } = setup();
  await user.selectOptions(source(), MOVE);
  await user.selectOptions(target(), "Finish pasta");
  expect(proposed()).toHaveTextContent("Removes: Pasta water → Loosen yolks");
  expect(proposed()).toHaveTextContent(
    "Adds: Pasta water (150 ml) → Finish pasta",
  );
  expect(proposed()).toHaveTextContent(
    "Step 2 still mentions [A]. Its wording is unchanged.",
  );
  await user.click(screen.getByRole("button", { name: "Apply connection" }));
  expect(inputs(doc(), "loosen")).toHaveLength(1);
  const finish = screen
    .getAllByRole("group", { name: "Finish pasta" })
    .slice(-1)[0];
  const linked = within(finish).getAllByLabelText(
    "Linked source",
  ) as HTMLSelectElement[];
  expect(linked.map((s) => s.value)).toContain("output:water");
  expect(source()).toHaveFocus();
});

test.each(["escape", "cancel"])(
  "%s leaves the graph unchanged",
  async (way) => {
    const { user, doc } = setup();
    await user.selectOptions(source(), MOVE);
    await user.selectOptions(target(), "Finish pasta");
    if (way === "escape") await user.keyboard("{Escape}");
    else
      await user.click(
        screen.getByRole("button", { name: "Cancel connection" }),
      );
    expect(proposed()).toBeNull();
    expect(source()).toHaveValue("");
    expect(doc()).toEqual(carbonara());
    expect(changes).not.toHaveBeenCalled();
  },
);

test("a rejected move keeps the links and an unsaved title", async () => {
  const { user, doc } = setup();
  await user.type(screen.getByLabelText("Recipe title"), " tonight");
  await user.selectOptions(source(), "Tossed spaghetti");
  await user.selectOptions(target(), "Boil spaghetti");
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Toss spaghetti already depends on Boil spaghetti",
  );
  expect(doc()).toEqual({ ...carbonara(), title: "Carbonara tonight" });
});

test("a title edit keeps the preview and a graph edit discards it", async () => {
  const { user } = setup();
  await user.selectOptions(source(), MOVE);
  await user.selectOptions(target(), "Finish pasta");
  await user.type(screen.getByLabelText("Recipe title"), "!");
  expect(proposed()).not.toBeNull();
  await user.selectOptions(
    screen.getAllByLabelText("Linked source")[0],
    "ingredient:pepper",
  );
  expect(proposed()).toBeNull();
});

test("a cycle made with the prerequisite checkboxes is named before saving", async () => {
  const { user } = setup();
  const boil = screen
    .getAllByRole("group", { name: "Boil spaghetti" })
    .slice(-1)[0];
  await user.click(
    within(boil).getByRole("checkbox", { name: "Toss spaghetti" }),
  );
  expect(
    screen.getByRole("list", { name: "Connection problems" }),
  ).toHaveTextContent(
    "These actions depend on each other in a cycle: Boil spaghetti → Toss spaghetti → Boil spaghetti.",
  );
});

test("a missing input is offered for replacement first", async () => {
  const broken = carbonara(false);
  inputs(broken, "toss")[1] = { source: "output", source_id: "gone" };
  const { user, doc } = setup(broken, carbonara());
  await user.selectOptions(source(), "Sauce");
  await user.selectOptions(target(), "Toss spaghetti");
  expect(connections().getByLabelText("Missing input")).toHaveValue("1");
  await user.click(screen.getByRole("button", { name: "Apply connection" }));
  expect(inputs(doc(), "toss")).toEqual([
    { source: "output", source_id: "drained" },
    { source: "output", source_id: "sauce" },
  ]);
  expect(
    screen.queryByRole("list", { name: "Connection problems" }),
  ).toBeNull();
});

test("an unreadable amount is refused", async () => {
  const { user, doc } = setup();
  await user.selectOptions(source(), "Black pepper");
  await user.selectOptions(target(), "Finish pasta");
  await user.type(
    connections().getByLabelText("Connection amount (optional)"),
    "1/0",
  );
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Use a nonnegative number or fraction.",
  );
  expect(doc()).toEqual(carbonara());
});

test("a drop proposes the same edit and waits for Apply", async () => {
  const { user, doc } = setup();
  const data: Record<string, string> = {};
  const dataTransfer = {
    setData: (type: string, value: string) => {
      data[type] = value;
    },
    getData: (type: string) => data[type] ?? "",
    get types() {
      return Object.keys(data);
    },
  };
  const reserve = within(card("Loosen yolks")).getByText(
    "Pasta water (150 ml)",
  );
  fireEvent.dragStart(reserve, { dataTransfer });
  fireEvent.drop(card("Finish pasta"), { dataTransfer });
  expect(proposed()).toHaveTextContent("Removes: Pasta water → Loosen yolks");
  expect(proposed()).toHaveFocus();
  expect(doc()).toEqual(carbonara());
  await user.click(screen.getByRole("button", { name: "Apply connection" }));
  expect(inputs(doc(), "finish")).toHaveLength(2);
});

test("a leftover marker is pointed out even when the new step mentions it too", async () => {
  const doc = carbonara();
  doc.steps[3].text = "Finish with [A].";
  const { user } = setup(doc);
  await user.selectOptions(source(), MOVE);
  await user.selectOptions(target(), "Finish pasta");
  expect(proposed()).toHaveTextContent(
    "Step 2 still mentions [A]. Its wording is unchanged.",
  );
});

test("a drag shows the allowed targets until it ends", async () => {
  setup();
  const dataTransfer = { setData: vi.fn(), getData: () => "", types: [] };
  const tossed = within(
    screen.getByRole("list", { name: "Draggable sources" }),
  ).getByText("Tossed spaghetti");
  fireEvent.dragStart(tossed, { dataTransfer });
  await waitFor(() =>
    expect(card("Boil spaghetti")).toHaveTextContent(
      "Cannot connect: That would create a cycle",
    ),
  );
  expect(card("Finish pasta")).toHaveTextContent(
    "Cannot connect: Finish pasta already uses Tossed spaghetti.",
  );
  fireEvent.dragEnd(tossed, { dataTransfer });
  expect(card("Boil spaghetti")).not.toHaveTextContent("connect");
  expect(source()).toHaveValue("");
});

test("identically worded ingredients have different names", () => {
  const twins = carbonara();
  twins.ingredients.push({ id: "pepper2", text: "Black pepper" });
  setup(twins);
  expect(
    within(source()).getByRole("option", { name: "Black pepper (line 3)" }),
  ).toBeInTheDocument();
  expect(
    within(source()).getByRole("option", { name: "Black pepper (line 4)" }),
  ).toBeInTheDocument();
});

test("a recipe without a graph shows no connection editor", () => {
  setup({ version: 1, title: "Toast", ingredients: [], steps: [] });
  expect(screen.queryByRole("region", { name: "Edit connections" })).toBeNull();
});

test("the rest of a line is connected as the rest, not as an amount", async () => {
  const start = carbonara();
  inputs(start, "loosen")[0].quantity = "50";
  const { user, doc } = setup(start);
  await user.selectOptions(source(), "80 g egg yolks");
  await user.selectOptions(target(), "Finish pasta");
  await user.click(connections().getByLabelText("Connect the rest"));
  await user.click(screen.getByRole("button", { name: "Apply connection" }));
  expect(inputs(doc(), "finish")).toContainEqual({
    source: "ingredient",
    source_id: "yolks",
    remainder: true,
  });
});

test("the rest cannot be connected once a fraction takes all of a line", async () => {
  const start = carbonara();
  inputs(start, "loosen")[0] = {
    source: "ingredient",
    source_id: "yolks",
    fraction: "1",
  };
  const { user } = setup(start);
  await user.selectOptions(source(), "80 g egg yolks");
  await user.selectOptions(target(), "Finish pasta");
  await user.click(screen.getByLabelText("Connect the rest"));
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Nothing is left of 80 g egg yolks for a remainder.",
  );
  expect(screen.queryByRole("button", { name: "Apply connection" })).toBeNull();
});
