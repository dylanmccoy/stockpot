import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { RequestError, type Recipe } from "./api";
import { renderPanel, scripted } from "./fakeServer";
import { LayoutDiscards } from "./DiagramLayout";
import { alice, pancakes, withAction, without } from "./placements.fixture";
import { pageReply, recipePage, tab } from "./recipePage.fixture";
import type { StoredLayout } from "./useDiagramLayout";

const request = scripted();
beforeEach(() => {});

const recipe = (
  id = "r1",
  revision_id = "rev1",
  document = pancakes(),
): Recipe => ({
  id,
  revision_id,
  number: 1,
  document,
});

const stored = (changes: Partial<StoredLayout> = {}): StoredLayout => ({
  recipe_id: "r1",
  version: 0,
  source_revision: null,
  rows: [],
  widths: {},
  labels: {},
  ...changes,
});

type Sent = {
  operation_id: string;
  version: number;
  rows: string[];
  widths: object;
};

/** A stored layout per recipe; `failures` are thrown by successive saves or loads. */
function server(initial: Partial<StoredLayout> = {}) {
  const state = {
    layout: stored(initial),
    saves: [] as Sent[],
    saveFailures: [] as unknown[],
    loadFailures: [] as unknown[],
  };
  request.mockImplementation(async (path, method, body) => {
    if (path.startsWith("/preferences/recipe-view"))
      return { version: 1, format: "engineering", effective: "engineering" };
    if (path.endsWith("/cooking-plan")) return { revision_id: "rev1" };
    if (path.startsWith("/preferences/diagram-layout") && method === "PUT") {
      const sent = body as Sent;
      state.saves.push(sent);
      const failure = state.saveFailures.shift();
      if (failure) throw failure;
      state.layout = stored({
        ...state.layout,
        version: sent.version + 1,
        rows: sent.rows,
        widths: sent.widths as Record<string, number>,
      });
      return state.layout;
    }
    if (path.startsWith("/preferences/diagram-layout")) {
      const failure = state.loadFailures.shift();
      if (failure) throw failure;
      const id = new URLSearchParams(path.split("?")[1]).get("recipe_id")!;
      return id === state.layout.recipe_id
        ? state.layout
        : stored({ recipe_id: id });
    }
    return pageReply(path, body);
  });
  return state;
}

const view = (props: Partial<Parameters<typeof recipePage>[0]> = {}) =>
  recipePage({ recipe: recipe(), ...props });

async function open(props: Partial<Parameters<typeof recipePage>[0]> = {}) {
  const user = userEvent.setup();
  const rendered = renderPanel(view(props));
  await user.click(
    await screen.findByRole("button", { name: "Adjust layout" }),
  );
  await within(panel()).findByRole("heading", { name: "Branches" });
  return { user, ...rendered };
}

/** The page has notices of its own beside the diagram. */
const diagram = () => within(screen.getByRole("tabpanel"));
const panel = () => screen.getByRole("region", { name: "Arrange diagram" });
const button = (name: string) => screen.getByRole("button", { name });
const rowText = () =>
  within(screen.getByRole("table"))
    .getAllByRole("rowheader")
    .map((th) => th.querySelector("strong")!.textContent);
const AUTOMATIC = [
  "1 egg",
  "250 ml milk",
  "125 g flour",
  "20 g sugar",
  "1 lemon",
  "No ingredients",
];
const SWAPPED = [
  "125 g flour",
  "20 g sugar",
  "1 egg",
  "250 ml milk",
  "1 lemon",
  "No ingredients",
];

test("a branch moves by keyboard, keeps focus and writes nothing until saved", async () => {
  const state = server();
  const { user } = await open();
  expect(rowText()).toEqual(AUTOMATIC);
  button("Move branch Whisk dry up").focus();
  await user.keyboard("{Enter}");
  expect(rowText()).toEqual(SWAPPED);
  expect(button("Move branch Whisk dry up")).toHaveFocus();
  expect(diagram().getByRole("status")).toHaveTextContent(
    "Layout changes are not saved",
  );
  expect(state.saves).toHaveLength(0);
  await user.click(button("Save layout"));
  expect(state.saves).toHaveLength(1);
  expect(state.saves[0]).toMatchObject({
    recipe_id: "r1",
    base_revision: "rev1",
    version: 0,
    rows: ["flour", "sugar", "egg", "milk", "lemon", "heat"],
    widths: {},
  });
  expect(await screen.findByText("Layout saved.")).toBeInTheDocument();
  expect(screen.queryByText(/not saved/)).toBeNull();
  expect(button("Save layout")).toBeDisabled();
  expect(
    screen.getByText(/No layout changes to save or discard/),
  ).toBeInTheDocument();
});

test("a refused move explains itself and leaves the order alone", async () => {
  server();
  const { user } = await open();
  await user.click(button("Move branch Slice lemon up"));
  expect(diagram().getByRole("alert")).toHaveTextContent(
    "Slice lemon needs Mix batter first, so it must stay below it.",
  );
  await user.click(button("Move 125 g flour (ingredient 3) up"));
  expect(diagram().getByRole("alert")).toHaveTextContent(
    "Whisk wet must keep its ingredients together.",
  );
  expect(rowText()).toEqual(AUTOMATIC);
  expect(button("Move 1 egg (ingredient 1) up")).toBeEnabled();
});

test("a typed width applies on Enter and a narrow one is refused", async () => {
  const state = server();
  const { user } = await open();
  const field = screen.getByRole("spinbutton", { name: "Phase 1 width" });
  await user.type(field, "14{Enter}");
  const header = screen.getByRole("columnheader", { name: "Phase 1" });
  expect(header.style.getPropertyValue("--stage-width")).toBe("14rem");
  await user.clear(field);
  await user.type(field, "5{Enter}");
  expect(diagram().getByRole("alert")).toHaveTextContent(
    "Phase 1 stays at 14. Enter a whole number from 12 to 40.",
  );
  expect(field).toHaveValue(14);
  expect(header.style.getPropertyValue("--stage-width")).toBe("14rem");
  await user.clear(field);
  await user.tab();
  expect(header.style.getPropertyValue("--stage-width")).toBe("");
  await user.type(
    screen.getByRole("spinbutton", { name: "Phase 3 width" }),
    "20",
  );
  await user.tab();
  await user.click(button("Save layout"));
  expect(state.saves[0].widths).toEqual({ zest: 20, cook: 20 });
});

test("the saved layout survives switching format and layout", async () => {
  server({ version: 1, source_revision: "rev1", ...alice() });
  const user = userEvent.setup();
  renderPanel(view());
  await waitFor(() => expect(rowText()[0]).toBe("No ingredients"));
  await user.click(button("Vertical"));
  await user.click(tab("Recipe"));
  await user.click(tab("Diagram"));
  await user.click(button("Table"));
  expect(rowText()).toEqual([
    "No ingredients",
    "125 g flour",
    "20 g sugar",
    "1 egg",
    "250 ml milk",
    "1 lemon",
  ]);
  expect(
    screen
      .getByRole("columnheader", { name: "Phase 3" })
      .style.getPropertyValue("--stage-width"),
  ).toBe("20rem");
});

test("kitchen view draws the saved layout without its controls", async () => {
  server({ version: 1, source_revision: "rev1", ...alice() });
  renderPanel(view({ kitchen: true }));
  await waitFor(() => expect(rowText()[0]).toBe("No ingredients"));
  expect(screen.queryByRole("button", { name: "Adjust layout" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Arrange diagram" })).toBeNull();
});

test("a stale save keeps the arrangement and offers both versions", async () => {
  const state = server();
  const { user } = await open();
  await user.click(button("Move branch Whisk dry up"));
  state.saveFailures.push(
    new RequestError("Layout changed", 409, {
      code: "layout_changed",
      message: "Layout changed",
      version: 2,
    }),
  );
  state.layout = stored({
    version: 2,
    source_revision: "rev1",
    rows: [],
    widths: { wet: 30 },
  });
  await user.click(button("Save layout"));
  expect(await diagram().findByRole("alert")).toHaveTextContent(
    "saved elsewhere",
  );
  expect(rowText()).toEqual(SWAPPED);
  await user.click(button("Save mine instead"));
  expect(state.saves[1]).toMatchObject({ version: 2, widths: {} });
  expect(await screen.findByText("Layout saved.")).toBeInTheDocument();
  expect(rowText()).toEqual(SWAPPED);
});

test("loading the saved layout after a conflict discards the arrangement", async () => {
  const state = server();
  const { user } = await open();
  await user.click(button("Move branch Whisk dry up"));
  state.saveFailures.push(
    new RequestError("Layout changed", 409, {
      code: "layout_changed",
      message: "Layout changed",
    }),
  );
  state.layout = stored({
    version: 1,
    source_revision: "rev1",
    rows: [],
    widths: { wet: 30 },
  });
  await user.click(button("Save layout"));
  await user.click(
    await screen.findByRole("button", { name: "Load the saved layout" }),
  );
  await waitFor(() => expect(rowText()).toEqual(AUTOMATIC));
  expect(screen.getByRole("spinbutton", { name: "Phase 1 width" })).toHaveValue(
    30,
  );
});

test("a changed recipe offers a reload and saves against the new revision", async () => {
  const state = server();
  const onReload = vi.fn();
  const { user, rerender } = await open({ onReload });
  await user.click(button("Move branch Whisk dry up"));
  state.saveFailures.push(
    new RequestError("Changed", 409, { code: "recipe_changed" }),
  );
  await user.click(button("Save layout"));
  await user.click(
    await screen.findByRole("button", { name: "Reload recipe" }),
  );
  expect(onReload).toHaveBeenCalled();
  rerender(view({ onReload, recipe: recipe("r1", "rev2") }));
  expect(rowText()).toEqual(SWAPPED);
  expect(screen.queryByRole("button", { name: "Reload recipe" })).toBeNull();
  await user.click(button("Save layout"));
  expect(state.saves[1]).toMatchObject({ base_revision: "rev2" });
});

test("a lost save is retried with the same key", async () => {
  const state = server();
  const { user } = await open();
  await user.click(button("Move branch Whisk dry up"));
  state.saveFailures.push(new TypeError("Connection lost"));
  await user.click(button("Save layout"));
  await user.click(
    await screen.findByRole("button", { name: "Retry layout save" }),
  );
  expect(state.saves[1]).toEqual(state.saves[0]);
  expect(await screen.findByText("Layout saved.")).toBeInTheDocument();
});

test("reset saves the automatic arrangement at once", async () => {
  const state = server({ version: 1, source_revision: "rev1", ...alice() });
  const { user } = await open();
  await user.click(button("Reset to automatic"));
  expect(state.saves[0]).toMatchObject({ version: 1, rows: [], widths: {} });
  await waitFor(() => expect(rowText()).toEqual(AUTOMATIC));
  expect(button("Reset to automatic")).toBeDisabled();
});

test("placements a revision lacks are named and removed by the next save", async () => {
  const state = server({
    version: 1,
    source_revision: "rev1",
    ...alice(),
    labels: { heat: "Heat pan" },
  });
  const { user } = await open({
    recipe: recipe("r1", "rev2", without("heat")),
  });
  const notice =
    "Not used in this version: Heat pan · row position and phase width. Your next layout save removes them.";
  expect(diagram().getByRole("status")).toHaveTextContent(notice);
  expect(within(panel()).getByText(notice)).toBeInTheDocument();
  await user.click(button("Save layout"));
  expect(state.saves[0]).toMatchObject({
    rows: ["flour", "sugar", "egg", "milk", "lemon"],
    widths: { wet: 14, dry: 14, zest: 20, cook: 20 },
  });
  await waitFor(() =>
    expect(screen.queryByText(/Not used in this version/)).toBeNull(),
  );
});

test("a saved position that now breaks a rule is dropped with its reason", async () => {
  server({ version: 1, source_revision: "rev1", ...alice() });
  const document = withAction("dry", { prerequisites: ["wet"] });
  await open({ recipe: recipe("r1", "rev2", document) });
  expect(diagram().getByRole("status")).toHaveTextContent(
    "125 g flour · row position (Whisk dry needs Whisk wet first)",
  );
});

test("a layout that cannot load shows the automatic diagram and a retry", async () => {
  const state = server();
  state.loadFailures.push(new RequestError("Down", 500));
  const user = userEvent.setup();
  const { rerender } = renderPanel(view());
  await screen.findByRole("tabpanel", { name: "Diagram" });
  // Said with the panel closed, and in kitchen view, where the diagram is read.
  expect(await diagram().findByRole("alert")).toHaveTextContent(
    "Your saved layout could not load, so the automatic layout is shown.",
  );
  rerender(view({ kitchen: true }));
  expect(button("Retry layout load")).toBeInTheDocument();
  rerender(view());
  await user.click(button("Adjust layout"));
  expect(panel()).toHaveTextContent(
    "Adjusting is unavailable until your saved layout loads.",
  );
  expect(rowText()).toEqual(AUTOMATIC);
  await user.click(button("Retry layout load"));
  expect(
    await screen.findByRole("heading", { name: "Branches" }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("identically worded ingredients have different control names", async () => {
  server();
  const document = pancakes();
  document.ingredients[1].text = "1 egg";
  await open({ recipe: recipe("r1", "rev1", document) });
  expect(button("Move 1 egg (ingredient 1) up")).toBeInTheDocument();
  expect(button("Move 1 egg (ingredient 2) up")).toBeInTheDocument();
});

test("an unsaved arrangement and a late reply stay with their recipe", async () => {
  server();
  const { user, rerender } = await open();
  await user.click(button("Move branch Whisk dry up"));
  let finish!: (value: unknown) => void;
  const real = request.getMockImplementation()!;
  request.mockImplementation((path, method, body) =>
    method === "PUT"
      ? new Promise((resolve) => (finish = resolve))
      : real(path, method, body),
  );
  await user.click(button("Save layout"));
  rerender(view({ recipe: recipe("r2") }));
  await act(async () => finish(stored({ version: 1, ...alice() })));
  await waitFor(() => expect(rowText()).toEqual(AUTOMATIC));
  expect(screen.queryByText("Layout saved.")).toBeNull();
  expect(screen.queryByText(/not saved/)).toBeNull();
});

test("the editor previews the placements a draft leaves out", async () => {
  server({
    version: 1,
    source_revision: "rev1",
    ...alice(),
    labels: { heat: "Heat pan" },
  });
  const { rerender } = renderPanel(
    <LayoutDiscards recipeId="r1" document={pancakes()} />,
  );
  await act(async () => {});
  expect(screen.queryByRole("status")).toBeNull();
  rerender(<LayoutDiscards recipeId="r1" document={without("heat")} />);
  expect(screen.getByRole("status")).toHaveTextContent(
    "Saving this recipe leaves out these diagram placements: Heat pan · row position and phase width.",
  );
});

/** Hold the next save open, so the test chooses when and how it ends. */
function holdSaves() {
  const held: { fail: (error: unknown) => void } = { fail: () => {} };
  const real = request.getMockImplementation()!;
  request.mockImplementationOnce(
    (path, method, body) =>
      new Promise((_, reject) => {
        void real(path, method, body);
        held.fail = reject;
      }),
  );
  return held;
}

test("a change or discard made during a save that fails is not undone by a retry", async () => {
  const state = server();
  const { user } = await open();
  await user.click(button("Move branch Whisk dry up"));
  let held = holdSaves();
  await user.click(button("Save layout"));
  await user.click(button("Move 1 lemon (ingredient 5) down"));
  const moved = rowText();
  await act(async () => held.fail(new TypeError("Connection lost")));
  expect(
    screen.getByText("Save failed. Save again to apply your layout."),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Retry layout save" }),
  ).toBeNull();
  expect(rowText()).toEqual(moved);

  held = holdSaves();
  await user.click(button("Save layout"));
  await user.click(button("Discard changes"));
  await act(async () => held.fail(new TypeError("Connection lost")));
  expect(
    screen.queryByRole("button", { name: "Retry layout save" }),
  ).toBeNull();
  expect(state.saves).toHaveLength(2);
});

test("a conflicting reset keeps the unsaved arrangement", async () => {
  const state = server();
  const { user } = await open();
  await user.click(button("Move branch Whisk dry up"));
  state.saveFailures.push(
    new RequestError("Layout changed", 409, {
      code: "layout_changed",
      message: "Layout changed",
    }),
  );
  state.layout = stored({
    version: 1,
    source_revision: "rev1",
    widths: { wet: 20 },
  });
  await user.click(button("Reset to automatic"));
  expect(await diagram().findByRole("alert")).toHaveTextContent(
    "saved elsewhere",
  );
  expect(rowText()).toEqual(SWAPPED);
});

test("a saved layout that cannot reload after a conflict keeps the arrangement", async () => {
  const state = server();
  const { user } = await open();
  await user.click(button("Move branch Whisk dry up"));
  state.saveFailures.push(
    new RequestError("Layout changed", 409, {
      code: "layout_changed",
      message: "Layout changed",
    }),
  );
  state.layout = stored({
    version: 1,
    source_revision: "rev1",
    widths: { wet: 20 },
  });
  state.loadFailures.push(new TypeError("Down"), new TypeError("Down"));
  await user.click(button("Save layout"));
  await user.click(
    await screen.findByRole("button", { name: "Load the saved layout" }),
  );
  expect(
    await screen.findByText(/could not load. Your arrangement is kept/),
  ).toBeInTheDocument();
  expect(rowText()).toEqual(SWAPPED);
  await user.click(button("Load the saved layout"));
  await waitFor(() => expect(rowText()).toEqual(AUTOMATIC));
  expect(screen.getByRole("spinbutton", { name: "Phase 1 width" })).toHaveValue(
    20,
  );
});

test("a save refused because the recipe changed meanwhile says so", async () => {
  const state = server();
  const { user, rerender } = await open();
  await user.click(button("Move branch Whisk dry up"));
  state.saveFailures.push(new TypeError("Connection lost"));
  await user.click(button("Save layout"));
  rerender(view({ recipe: recipe("r1", "rev2") }));
  state.saveFailures.push(
    new RequestError("Changed", 409, { code: "recipe_changed" }),
  );
  await user.click(
    await screen.findByRole("button", { name: "Retry layout save" }),
  );
  expect(
    screen.getByText(
      "Save failed. The recipe changed. Save again to apply your layout.",
    ),
  ).toBeInTheDocument();
  expect(rowText()).toEqual(SWAPPED);
});

test("a move refused twice does not take focus back later", async () => {
  server();
  const { user } = await open();
  await user.click(button("Move 125 g flour (ingredient 3) up"));
  await user.click(button("Move 125 g flour (ingredient 3) up"));
  await user.type(
    screen.getByRole("spinbutton", { name: "Phase 1 width" }),
    "14",
  );
  await user.tab();
  expect(
    screen.getByRole("spinbutton", { name: "Phase 2 width" }),
  ).toHaveFocus();
});

/** Hold the next request of one method open until the test answers it. */
function holdReply(method: "GET" | "PUT", pathStart: string) {
  const held: { answer: (value: unknown) => void } = { answer: () => {} };
  const real = request.getMockImplementation()!;
  let waiting = true;
  request.mockImplementation((path, sent = "GET", body) => {
    if (!waiting || sent !== method || !path.startsWith(pathStart))
      return real(path, sent, body);
    waiting = false;
    return new Promise((resolve) => (held.answer = resolve));
  });
  return held;
}

test("a layout reply for another account changes nothing", async () => {
  server();
  sessionStorage.setItem("platform-token", "alice");
  const held = holdReply("GET", "/preferences/diagram-layout");
  renderPanel(view());
  // The page waits two seconds for the layout, and then goes on without it.
  await screen.findByRole("table", {}, { timeout: 4000 });
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => held.answer(stored({ version: 1, ...alice() })));
  expect(rowText()).toEqual(AUTOMATIC);
  sessionStorage.clear();
});

test("a save reply that arrives after a new revision is drawn for that revision", async () => {
  server();
  const { user, rerender } = await open();
  await user.click(button("Move branch Whisk dry up"));
  const held = holdReply("PUT", "/preferences/diagram-layout");
  await user.click(button("Save layout"));
  rerender(view({ recipe: recipe("r1", "rev2", without("heat")) }));
  await act(async () =>
    held.answer(stored({ version: 1, source_revision: "rev1", ...alice() })),
  );
  expect(rowText()).toEqual([
    "125 g flour",
    "20 g sugar",
    "1 egg",
    "250 ml milk",
    "1 lemon",
  ]);
});

test("the editor preview signs out when the session has ended", async () => {
  const state = server();
  state.loadFailures.push(new RequestError("Signed out", 401));
  const { signOut } = renderPanel(
    <LayoutDiscards recipeId="r1" document={pancakes()} />,
  );
  await waitFor(() => expect(signOut).toHaveBeenCalled());
});

test("moving back to what was saved is not an unsaved change", async () => {
  // The saved order is the automatic one written out, as an edit can leave it.
  server({
    version: 1,
    source_revision: "rev1",
    rows: ["egg", "milk", "flour", "sugar", "lemon", "heat"],
  });
  const { user } = await open();
  await user.click(button("Move 250 ml milk (ingredient 2) up"));
  expect(diagram().getByRole("status")).toHaveTextContent("not saved");
  await user.click(button("Move 250 ml milk (ingredient 2) down"));
  expect(screen.queryByText(/not saved/)).toBeNull();
});
