import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { Recipe } from "./api";
import { inTurn, lost, refuse, renderPanel, sent, serve } from "./fakeServer";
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
  renderPanel(<RefreshPanel recipe={recipe} onChange={vi.fn()} />);
  await screen.findByRole("button", { name: "Check source" });
  fireEvent.click(screen.getByRole("button", { name: "Check source" }));

  const apply = await screen.findByRole("button", {
    name: "Apply selected changes",
  });
  expect(apply).toBeDisabled();
  expect(
    screen.getByText(/Choose a value for: Ingredients/),
  ).toBeInTheDocument();
  fireEvent.click(screen.getAllByLabelText("Keep household")[0]);
  expect(apply).toBeEnabled();
});

it("applies the chosen fields with the reviewed head and base revision", async () => {
  const onChange = vi.fn();
  const calls = serve({
    [LOAD]: { proposal: null },
    [CHECK]: { outcome: "proposed", ...proposal },
    [MERGE]: merged,
  });
  renderPanel(<RefreshPanel recipe={recipe} onChange={onChange} />);
  fireEvent.click(await screen.findByRole("button", { name: "Check source" }));
  await screen.findByRole("form", { name: "Source changes" });
  fireEvent.click(screen.getAllByLabelText("Use source")[0]);
  fireEvent.click(
    screen.getByRole("button", { name: "Apply selected changes" }),
  );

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
  renderPanel(<RefreshPanel recipe={recipe} onChange={onChange} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Cancel proposal" }),
  );
  await screen.findByText("Proposal cancelled. Saved recipe unchanged.");
  expect(sent(calls, "POST /imports/p/reject")[0].body).toMatchObject({
    draft_id: "pv",
  });
  expect(onChange).not.toHaveBeenCalled();
});

it("reports an unchanged source without showing a proposal", async () => {
  serve({ [LOAD]: { proposal: null }, [CHECK]: { outcome: "unchanged" } });
  renderPanel(<RefreshPanel recipe={recipe} onChange={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Check source" }));
  await screen.findByText("Source unchanged.");
  expect(screen.queryByRole("form", { name: "Source changes" })).toBeNull();
});

it("recovers from a 409 by reloading the latest proposal", async () => {
  const calls = serve({
    [LOAD]: inTurn({ proposal }, { proposal: null }),
    [MERGE]: refuse(409, {
      code: "recipe_changed",
      message: "This recipe changed. Your edits are preserved.",
    }),
  });
  renderPanel(<RefreshPanel recipe={recipe} onChange={vi.fn()} />);
  await screen.findByRole("form", { name: "Source changes" });
  fireEvent.click(screen.getAllByLabelText("Keep household")[0]);
  fireEvent.click(
    screen.getByRole("button", { name: "Apply selected changes" }),
  );
  await screen.findByRole("alert");
  expect(screen.getByRole("alert")).toHaveTextContent("This recipe changed");
  await waitFor(() =>
    expect(screen.queryByRole("form", { name: "Source changes" })).toBeNull(),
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
  renderPanel(<RefreshPanel recipe={recipe} onChange={onChange} />);
  fireEvent.click((await screen.findAllByLabelText("Use source"))[0]);
  const apply = screen.getByRole("button", { name: "Apply selected changes" });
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
  renderPanel(<RefreshPanel recipe={recipe} onChange={vi.fn()} />);
  fireEvent.click((await screen.findAllByLabelText("Use source"))[0]);
  const apply = screen.getByRole("button", { name: "Apply selected changes" });
  fireEvent.click(apply);
  await screen.findByRole("alert");
  fireEvent.click(apply);
  await waitFor(() => expect(sent(calls, MERGE)).toHaveLength(2));
  const [first, second] = sent(calls, MERGE);
  expect(second.body.operation_id).not.toBe(first.body.operation_id);
});

it("signs out when the session has ended", async () => {
  serve({ [LOAD]: refuse(401, "Sign in again") });
  const { signOut } = renderPanel(
    <RefreshPanel recipe={recipe} onChange={vi.fn()} />,
  );
  await waitFor(() => expect(signOut).toHaveBeenCalledOnce());
});

it("keeps competing choices exclusive and enables apply once resolved", async () => {
  serve({ [LOAD]: { proposal } });
  renderPanel(<RefreshPanel recipe={recipe} onChange={vi.fn()} />);
  const keep = (await screen.findAllByLabelText("Keep household"))[0];
  const use = screen.getAllByLabelText("Use source")[0];
  keep.focus();
  fireEvent.keyDown(keep, { key: " " });
  fireEvent.click(keep);
  expect(keep).toBeChecked();
  expect(use).not.toBeChecked();
  expect(
    screen.getByRole("button", { name: "Apply selected changes" }),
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
  renderPanel(<RefreshPanel recipe={recipe} onChange={vi.fn()} />);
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
  ).toBeDisabled();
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
  renderPanel(<RefreshPanel recipe={recipe} onChange={vi.fn()} />);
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
    ).toBeDisabled(),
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
    <RefreshPanel
      recipe={{ ...recipe, source_import_id: "s" }}
      onChange={vi.fn()}
    />,
  );
  const name = "Preview extraction regeneration";
  fireEvent.click(await screen.findByRole("button", { name }));
  await screen.findByText("The saved source was removed.");
  expect(screen.getByRole("button", { name })).toBeDisabled();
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
  renderPanel(<RefreshPanel recipe={recipe} onChange={vi.fn()} />);
  expect(
    await screen.findByRole("button", { name: "Apply regenerated fields" }),
  ).toBeDisabled();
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
    <RefreshPanel
      recipe={{ ...recipe, source_import_id: "s" }}
      onChange={vi.fn()}
    />,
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

it("labels both fields", async () => {
  const offered = (field: string, incoming: string) => ({
    field,
    status: "incoming",
    default: "incoming",
    choices: ["incoming", "household"],
    incoming: [incoming],
    household: [],
  });
  serve({
    [LOAD]: {
      proposal: {
        ...proposal,
        preview: {
          base_revision: "v",
          conflicts: [],
          fields: [
            offered("servings", "4"),
            offered("total_minutes", "90 min"),
          ],
        },
      },
    },
  });
  renderPanel(<RefreshPanel recipe={recipe} onChange={vi.fn()} />);
  const servings = await screen.findByRole("row", { name: /^Servings / });
  expect(servings).toHaveTextContent("Source changed4—");
  expect(screen.getByRole("row", { name: /^Total time / })).toHaveTextContent(
    "Source changed90 min—",
  );
});
