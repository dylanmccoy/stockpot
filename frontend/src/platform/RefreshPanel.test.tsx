import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { Recipe } from "./api";
import {
  held,
  inTurn,
  lost,
  refuse,
  renderPanel,
  sent,
  serve,
} from "./fakeServer";
import { RefreshPanel } from "./RefreshPanel";

const LOAD = "GET /recipes/r/refresh";
const CHECK = "POST /recipes/r/refresh";
const MERGE = "POST /imports/p/merge";

const recipe: Recipe = {
  id: "r",
  revision_id: "v",
  number: 1,
  source_import_id: "i",
  document: { version: 1, title: "Cake", ingredients: [], steps: [] },
};

const props = { recipe, onChange: vi.fn(), onRefresh: vi.fn() };

const merged = {
  outcome: "merged",
  recipe: { ...recipe, revision_id: "v2" },
};
const proposal = {
  import: { id: "p", draft_id: "pv", state: "review" },
  preview: {
    base_revision: "v",
    conflicts: ["ingredients"],
    fields: [
      {
        field: "title",
        status: "unchanged",
        default: "household",
        choices: ["household"],
        incoming: ["Cake"],
        household: ["Cake"],
      },
      {
        field: "ingredients",
        status: "conflict",
        default: null,
        choices: ["incoming", "household"],
        incoming: ["120 g sugar"],
        household: ["150 g sugar"],
      },
      {
        field: "steps",
        status: "incoming",
        default: "incoming",
        choices: ["incoming", "household"],
        incoming: ["Bake for 40 minutes"],
        household: ["Bake for 30 minutes"],
      },
    ],
  },
};

it("requires a choice for competing edits before applying", async () => {
  serve({
    [LOAD]: { proposal: null },
    [CHECK]: { outcome: "proposed", ...proposal },
  });
  renderPanel(<RefreshPanel {...props} />);
  await screen.findByRole("button", { name: "Check the web page" });
  fireEvent.click(screen.getByRole("button", { name: "Check the web page" }));

  const apply = await screen.findByRole("button", {
    name: "Apply the changes",
  });
  expect(apply).toHaveAttribute("aria-disabled", "true");
  expect(screen.getByText("Choose for: Ingredients")).toBeInTheDocument();
  fireEvent.click(screen.getAllByLabelText("Keep yours")[0]);
  expect(apply).toBeEnabled();
});

it("applies the chosen fields with the reviewed head and base revision", async () => {
  const onChange = vi.fn();
  const calls = serve({
    [LOAD]: { proposal: null },
    [CHECK]: { outcome: "proposed", ...proposal },
    [MERGE]: merged,
  });
  renderPanel(<RefreshPanel {...props} onChange={onChange} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Check the web page" }),
  );
  await screen.findByRole("form", { name: "Changes from the web page" });
  fireEvent.click(screen.getAllByLabelText("Take the web page")[0]);
  fireEvent.click(screen.getByRole("button", { name: "Apply the changes" }));

  await waitFor(() =>
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ revision_id: "v2" }),
    ),
  );
  expect(sent(calls, MERGE)[0].body).toMatchObject({
    draft_id: "pv",
    base_revision: "v",
    choices: { ingredients: "incoming", steps: "incoming" },
  });
});

it("cancels a proposal without changing the saved recipe", async () => {
  const onChange = vi.fn();
  const calls = serve({ [LOAD]: { proposal }, "POST /imports/p/reject": {} });
  renderPanel(<RefreshPanel {...props} onChange={onChange} />);
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  await screen.findByText("Cancelled. Your recipe stays as it was.");
  expect(sent(calls, "POST /imports/p/reject")[0].body).toMatchObject({
    draft_id: "pv",
  });
  expect(onChange).not.toHaveBeenCalled();
});

it("reports an unchanged source without showing a proposal", async () => {
  serve({ [LOAD]: { proposal: null }, [CHECK]: { outcome: "unchanged" } });
  renderPanel(<RefreshPanel {...props} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Check the web page" }),
  );
  await screen.findByText("The web page is still the same.");
  expect(
    screen.queryByRole("form", { name: "Changes from the web page" }),
  ).toBeNull();
});

it("recovers from a 409 by reloading the latest proposal", async () => {
  const calls = serve({
    [LOAD]: inTurn({ proposal }, { proposal: null }),
    [MERGE]: refuse(409, {
      code: "recipe_changed",
      message: "This recipe changed. Your edits are preserved.",
    }),
  });
  renderPanel(<RefreshPanel {...props} />);
  await screen.findByRole("form", { name: "Changes from the web page" });
  fireEvent.click(screen.getAllByLabelText("Keep yours")[0]);
  fireEvent.click(screen.getByRole("button", { name: "Apply the changes" }));
  await screen.findByRole("alert");
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Someone changed this recipe meanwhile, so nothing was applied.",
  );
  await waitFor(() =>
    expect(
      screen.queryByRole("form", { name: "Changes from the web page" }),
    ).toBeNull(),
  );
  expect(sent(calls, LOAD)).toHaveLength(2);
});

it.each([
  ["a lost reply", lost],
  ["a server fault", refuse(503)],
])("finishes a merge on retry after %s", async (_, failure) => {
  const onChange = vi.fn();
  // The merge was saved, so only the same key can replay its answer.
  const calls = serve({
    [LOAD]: { proposal },
    [MERGE]: inTurn(failure, merged),
  });
  renderPanel(<RefreshPanel {...props} onChange={onChange} />);
  fireEvent.click((await screen.findAllByLabelText("Take the web page"))[0]);
  const apply = screen.getByRole("button", { name: "Apply the changes" });
  fireEvent.click(apply);
  await screen.findByRole("alert");
  fireEvent.click(apply);

  await waitFor(() =>
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ revision_id: "v2" }),
    ),
  );
  const [first, second] = sent(calls, MERGE);
  expect(second.body).toEqual(first.body);
});

it("starts a new merge after a refusal", async () => {
  const calls = serve({ [LOAD]: { proposal }, [MERGE]: refuse(422) });
  renderPanel(<RefreshPanel {...props} />);
  fireEvent.click((await screen.findAllByLabelText("Take the web page"))[0]);
  const apply = screen.getByRole("button", { name: "Apply the changes" });
  fireEvent.click(apply);
  await screen.findByRole("alert");
  fireEvent.click(apply);
  await waitFor(() => expect(sent(calls, MERGE)).toHaveLength(2));
  const [first, second] = sent(calls, MERGE);
  expect(second.body.operation_id).not.toBe(first.body.operation_id);
});

it("signs out when the session has ended", async () => {
  serve({ [LOAD]: refuse(401, "Sign in again") });
  const { signOut } = renderPanel(<RefreshPanel {...props} />);
  await waitFor(() => expect(signOut).toHaveBeenCalledOnce());
});

it("keeps competing choices exclusive and enables apply once resolved", async () => {
  serve({ [LOAD]: { proposal } });
  renderPanel(<RefreshPanel {...props} />);
  const keep = (await screen.findAllByLabelText("Keep yours"))[0];
  const use = screen.getAllByLabelText("Take the web page")[0];
  keep.focus();
  fireEvent.keyDown(keep, { key: " " });
  fireEvent.click(keep);
  expect(keep).toBeChecked();
  expect(use).not.toBeChecked();
  expect(
    screen.getByRole("button", { name: "Apply the changes" }),
  ).toBeEnabled();
});

const regenerated = {
  import: { id: "g", draft_id: "gv", state: "review" },
  preview: {
    base_revision: "v",
    conflicts: ["ingredients"],
    fields: [
      {
        field: "ingredients",
        status: "conflict",
        default: null,
        choices: ["incoming", "household"],
        previous: ["20 g sugar"],
        incoming: ["30 g sugar"],
        household: ["25 g sugar"],
      },
    ],
  },
  blocked_reason: null,
};

it("compares previous, proposed and household values", async () => {
  serve({ [LOAD]: { proposal: null, regenerated } });
  renderPanel(<RefreshPanel {...props} />);
  const form = await screen.findByRole("form", {
    name: "Regenerated extraction",
  });
  for (const text of ["20 g sugar", "30 g sugar", "25 g sugar"])
    expect(form).toHaveTextContent(text);
  expect(
    screen.getByRole("columnheader", { name: "Previous" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Apply regenerated fields" }),
  ).toHaveAttribute("aria-disabled", "true");
  expect(
    screen.getByRole("radio", { name: "Keep household Ingredients" }),
  ).not.toBeChecked();
});

it("a conflict keeps the field choices", async () => {
  const reason = "A newer source was applied to this recipe.";
  serve({
    [LOAD]: inTurn(
      { proposal: null, regenerated },
      {
        proposal: null,
        regenerated: { ...regenerated, blocked_reason: reason },
      },
    ),
    "POST /imports/g/merge": refuse(409, reason),
  });
  renderPanel(<RefreshPanel {...props} />);
  const kept = await screen.findByRole("radio", {
    name: "Keep household Ingredients",
  });
  fireEvent.click(kept);
  fireEvent.click(
    screen.getByRole("button", { name: "Apply regenerated fields" }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Apply regenerated fields" }),
    ).toHaveAttribute("aria-disabled", "true"),
  );
  expect(kept).toBeChecked();
  expect(screen.getAllByText(reason).length).toBeGreaterThan(0);
});

it("a removed source disables regeneration with its reason", async () => {
  serve({
    [LOAD]: { proposal: null },
    "GET /imports/s": refuse(404, "Import not found"),
  });
  renderPanel(
    <RefreshPanel {...props} recipe={{ ...recipe, source_import_id: "s" }} />,
  );
  const name = "Preview extraction regeneration";
  fireEvent.click(await screen.findByRole("button", { name }));
  await screen.findByText("The saved source was removed.");
  expect(screen.getByRole("button", { name })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
});

it("states, reasons and names are text", async () => {
  serve({
    [LOAD]: {
      proposal: null,
      regenerated: {
        ...regenerated,
        blocked_reason: "The recipe is archived. Unarchive it first.",
      },
    },
  });
  renderPanel(<RefreshPanel {...props} />);
  expect(
    await screen.findByRole("button", { name: "Apply regenerated fields" }),
  ).toHaveAttribute("aria-disabled", "true");
  expect(
    screen.getByText("The recipe is archived. Unarchive it first."),
  ).toBeVisible();
  expect(
    screen.getByText("Source and household both changed. Choose one."),
  ).toBeVisible();
  for (const choice of ["Use regenerated", "Keep household"])
    expect(
      screen.getByRole("radio", { name: `${choice} Ingredients` }),
    ).toBeInTheDocument();
});

it("a refused regeneration keeps the field choices", async () => {
  serve({
    [LOAD]: { proposal: null, regenerated },
    "GET /imports/s": { draft_id: "r" },
    "POST /imports/s/regenerate/preview": {
      selected: { index: 0, title: "Glaze" },
      input_digest: "d",
      preview_digest: "shown",
      previous_version: null,
      previous_result: null,
      current_version: { extractor: "recipe-cards/2" },
      blocked_reason: null,
    },
    "POST /imports/s/regenerate": refuse(409, {
      code: "preview_changed",
      message: "The saved source or recipe changed.",
    }),
  });
  renderPanel(
    <RefreshPanel {...props} recipe={{ ...recipe, source_import_id: "s" }} />,
  );
  const kept = await screen.findByRole("radio", {
    name: "Keep household Ingredients",
  });
  fireEvent.click(kept);
  fireEvent.click(
    screen.getByRole("button", { name: "Preview extraction regeneration" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Regenerate extraction" }),
  );
  await screen.findByText("The saved source or recipe changed.");
  expect(kept).toBeChecked();
});

const field = (name: string, over: object) => ({
  ...{ field: name, status: "incoming", default: "incoming" },
  ...{ choices: ["incoming", "household"], previous: [] },
  ...{ incoming: [], household: [], ...over },
});
const KEEP = { default: "household", choices: ["household"] };
/** An open proposal with these fields. */
const about = (...fields: object[]) => ({
  proposal: {
    ...proposal,
    preview: { base_revision: "v", conflicts: [], fields },
  },
});
const group = (name: string) => screen.findByRole("group", { name });
const radio = (part: HTMLElement, name: string) =>
  within(part).getByRole("radio", { name });

it("what the web page changed, in words", async () => {
  const flour = ["200 g flour", "2 eggs"];
  serve({
    [LOAD]: about(
      field("title", { ...KEEP, status: "unchanged" }),
      field("servings", { incoming: ["4"] }),
      field("ingredients", {
        ...{ incoming: [...flour, "1 cup sugar"], status: "conflict" },
        ...{ household: [...flour, "2 cups sugar"], default: null },
      }),
      field("steps", {
        ...{ ...KEEP, status: "household" },
        ...{ incoming: ["Bake"], household: ["Bake", "Rest"] },
      }),
      field("engineering", { incoming: ["Mix"], household: ["Mix"] }),
      field("total_minutes", {
        ...KEEP,
        status: "same",
        household: ["90 min"],
      }),
    ),
  });
  renderPanel(<RefreshPanel {...props} />, undefined, "chef");
  const servings = await group("Servings");
  expect(servings).toHaveTextContent(
    "The web page changed this.Take the web page4Keep yoursNot given",
  );
  expect(radio(servings, "Take the web page")).toBeChecked();
  expect(screen.queryByRole("group", { name: "Title" })).toBeNull();
  const ingredients = await group("Ingredients");
  expect(ingredients).toHaveTextContent(
    "Take the web page1 cup sugarKeep yours2 cups sugar2 other lines have the same words.",
  );
  for (const each of within(ingredients).getAllByRole("radio"))
    expect(each).not.toBeChecked();
  expect(await group("Steps")).toHaveTextContent(
    "Only your household changed this, so it stays.The web pageLeaves this outYour recipeRest1 other line has the same words.",
  );
  expect(within(await group("Steps")).queryByRole("radio")).toBeNull();
  expect(await group("Diagram")).toHaveTextContent(
    "The words are the same. Their order or details differ.",
  );
  expect(await group("Total time")).toHaveTextContent(
    "The web page and your recipe say the same now.90 min",
  );
  expect(
    screen.getByRole("button", { name: "Apply the changes" }),
  ).toHaveAccessibleDescription("Choose for: Ingredients");
  // Reading the saved copy again is for dev mode.
  expect(screen.queryByText(/regenerat/i)).toBeNull();
});

it("someone else saved", async () => {
  // Bob changed the steps too. Alice never chose for them, so she has to now.
  const mine = field("ingredients", {
    ...{ status: "conflict", default: null },
    ...{ incoming: ["1 cup sugar"], household: ["2 cups sugar"] },
  });
  const steps = { incoming: ["Bake"], household: ["Boil"] };
  const calls = serve({
    [LOAD]: inTurn(
      about(mine, field("steps", steps)),
      about(
        mine,
        field("steps", { ...steps, status: "conflict", default: null }),
      ),
    ),
    [MERGE]: refuse(409, { code: "recipe_changed", message: "Changed" }),
  });
  const onRefresh = vi.fn();
  renderPanel(
    <RefreshPanel {...props} onRefresh={onRefresh} />,
    undefined,
    "chef",
  );
  fireEvent.click(radio(await group("Ingredients"), "Keep yours"));
  const apply = screen.getByRole("button", { name: "Apply the changes" });
  fireEvent.click(apply);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /^Someone changed this recipe meanwhile, so nothing was applied/,
  );
  expect(onRefresh).toHaveBeenCalledOnce();
  expect(radio(await group("Ingredients"), "Keep yours")).toBeChecked();
  expect(radio(await group("Steps"), "Take the web page")).not.toBeChecked();
  expect(apply).toHaveAccessibleDescription("Choose for: Steps");
  expect(sent(calls, MERGE)[0].body).toMatchObject({
    choices: { ingredients: "household", steps: "incoming" },
  });
});

it.each([
  "This recipe did not come from a web page, so there is no page to check.",
  "The page could not be fetched",
])("a page without an answer: %s", async (message) => {
  const calls = serve({
    [LOAD]: { proposal: null },
    [CHECK]: refuse(422, { message, fallback: "paste" }),
  });
  const onChange = vi.fn();
  renderPanel(<RefreshPanel {...props} onChange={onChange} />);
  await waitFor(() => expect(sent(calls, LOAD)).toHaveLength(1));
  expect(sent(calls, CHECK)).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Check the web page" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(message);
  expect(onChange).not.toHaveBeenCalled();
});

it("a page that changed, but not the recipe, and a lost reply", async () => {
  const calls = serve({
    [LOAD]: { proposal: null },
    [CHECK]: inTurn(lost, { outcome: "no_source_change" }),
  });
  renderPanel(<RefreshPanel {...props} />);
  const check = await screen.findByRole("button", {
    name: "Check the web page",
  });
  fireEvent.click(check);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /^The server gave no answer/,
  );
  fireEvent.click(check);
  await screen.findByText("The web page changed, but not this recipe.");
  const [first, second] = sent(calls, CHECK);
  expect(second.body).toEqual(first.body);
});

it("each state of the web page check", async () => {
  const slow = held();
  serve({
    [LOAD]: inTurn(refuse(503, "The database is busy")),
    [CHECK]: slow.route,
  });
  renderPanel(<RefreshPanel {...props} />, undefined, "chef");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The database is busy",
  );
  fireEvent.click(screen.getByRole("button", { name: "Check the web page" }));
  const checking = await screen.findByRole("button", { name: "Checking…" });
  expect(checking).toHaveAttribute("aria-disabled", "true");
  expect(screen.queryByRole("alert")).toBeNull();
  await slow.answer({ outcome: "unchanged" });
  await screen.findByText("The web page is still the same.");
});

it("a line that stands twice on one side is shown", async () => {
  const twice = {
    incoming: ["oil", "3 eggs", "oil"],
    household: ["oil", "2 eggs"],
  };
  serve({
    [LOAD]: about(
      field("ingredients", twice),
      field("steps", { incoming: ["Stir"], household: ["Stir", "Stir"] }),
    ),
  });
  renderPanel(<RefreshPanel {...props} />, undefined, "chef");
  expect(await group("Ingredients")).toHaveTextContent(
    "Take the web page3 eggsoilKeep yours2 eggs1 other line has the same words.",
  );
  expect(await group("Steps")).toHaveTextContent(
    "Take the web pageLeaves this outKeep yoursStir1 other line has the same words.",
  );
});

it("someone else saved, and their version did not arrive", async () => {
  serve({
    [LOAD]: inTurn(about(field("servings", { incoming: ["4"] })), lost),
    [MERGE]: refuse(409, { code: "recipe_changed", message: "Changed" }),
  });
  renderPanel(<RefreshPanel {...props} />, undefined, "chef");
  await group("Servings");
  fireEvent.click(screen.getByRole("button", { name: "Apply the changes" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Their version could not load yet, so this still compares with the old one.",
  );
});

it("the focus goes to what it says when the pressed button goes", async () => {
  serve({
    [LOAD]: about(field("servings", { incoming: ["4"] })),
    "POST /imports/p/reject": { state: "rejected" },
  });
  renderPanel(<RefreshPanel {...props} />, undefined, "chef");
  await group("Servings");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  const said = await screen.findByText(
    "Cancelled. Your recipe stays as it was.",
  );
  await waitFor(() => expect(said.parentElement).toHaveFocus());
});

it("lines with the same words in another order", async () => {
  serve({
    [LOAD]: about(
      field("ingredients", {
        ...{ incoming: ["2 eggs", "1 lemon", "200 g flour"] },
        ...{ household: ["200 g flour", "2 eggs"] },
      }),
    ),
  });
  renderPanel(<RefreshPanel {...props} />, undefined, "chef");
  expect(await group("Ingredients")).toHaveTextContent(
    "2 other lines have the same words, in another order.",
  );
});

it("only the form that was pressed says that it works", async () => {
  const slow = held();
  serve({
    [LOAD]: {
      ...about(field("servings", { incoming: ["4"] })),
      regenerated: { ...regenerated, blocked_reason: null },
    },
    "POST /imports/g/reject": slow.route,
  });
  renderPanel(<RefreshPanel {...props} />);
  await group("Servings");
  fireEvent.click(
    screen.getByRole("button", { name: "Cancel regeneration proposal" }),
  );
  const again = within(
    screen.getByRole("form", { name: "Regenerated extraction" }),
  );
  expect(
    await again.findByRole("button", { name: "Cancelling…" }),
  ).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Apply the changes" }),
  ).toBeVisible();
  await slow.answer({ state: "rejected" });
});

it.each([
  ["Changes from the web page", "Apply the changes", "p"],
  ["Regenerated extraction", "Apply regenerated fields", "g"],
])("while one form works, the other takes no press · %s", async (...form) => {
  const [works, apply, id] = form;
  const slow = held();
  const servings = field("servings", { incoming: ["4"] });
  serve({
    [LOAD]: {
      ...about(servings),
      regenerated: { ...regenerated, blocked_reason: null },
    },
    [`POST /imports/${id}/merge`]: slow.route,
  });
  renderPanel(<RefreshPanel {...props} />);
  await group("Servings");
  for (const radio of screen.getAllByRole("radio", { name: /^Use regen/ }))
    fireEvent.click(radio);
  const buttons = (own: boolean) =>
    screen
      .getAllByRole("form")
      .filter((each) => (each.getAttribute("aria-label") === works) === own)
      .flatMap((each) => within(each).getAllByRole("button"));
  const off = (each: HTMLElement) =>
    each.matches(":disabled, [aria-disabled=true]");
  expect(buttons(false).map(off)).toEqual([false, false]);
  fireEvent.click(screen.getByRole("button", { name: apply }));
  await screen.findByRole("button", { name: "Applying…" });
  expect(buttons(false).map(off)).toEqual([true, true]);
  await slow.answer({ outcome: "kept", recipe: null });
  await waitFor(() => expect(buttons(false).map(off)).toEqual([false, false]));
});

it("a diagram that no longer fits keeps the choices", async () => {
  const why =
    "Your diagram uses “200 g sugar”, and it is not clear which line that is after these changes. Nothing was saved. Keep your ingredients, or change the diagram first.";
  const onChange = vi.fn();
  const calls = serve({
    [LOAD]: { proposal },
    [MERGE]: inTurn(
      refuse(422, { code: "diagram_does_not_fit", message: why }),
      merged,
    ),
  });
  renderPanel(<RefreshPanel {...props} onChange={onChange} />);
  await screen.findByRole("form", { name: "Changes from the web page" });
  fireEvent.click(screen.getAllByLabelText("Take the web page")[0]);
  fireEvent.click(screen.getByRole("button", { name: "Apply the changes" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(why);
  expect(onChange).not.toHaveBeenCalled();
  // What it asks for is one press away, and the steps still come from the page.
  expect(screen.getAllByLabelText("Take the web page")[0]).toBeChecked();
  fireEvent.click(screen.getAllByLabelText("Keep yours")[0]);
  fireEvent.click(screen.getByRole("button", { name: "Apply the changes" }));
  await waitFor(() => expect(onChange).toHaveBeenCalled());
  expect(sent(calls, MERGE).map(({ body }) => body.choices)).toMatchObject([
    { ingredients: "incoming", steps: "incoming" },
    { ingredients: "household", steps: "incoming" },
  ]);
});
