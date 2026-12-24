import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { Recipe } from "./api";
import { inTurn, lost, refuse, renderPanel, sent, serve } from "./fakeServer";
import { HistoryPanel } from "./HistoryPanel";

const recipe: Recipe = {
  id: "r",
  revision_id: "v",
  number: 1,
  document: { version: 1, title: "Soup", ingredients: [], steps: [] },
};
const history = {
  current: "v",
  revisions: [
    {
      id: "v",
      number: 1,
      actor: "alice",
      created_at: "today",
      reason: null,
      document: recipe.document,
      summary: [],
    },
  ],
  related: [],
};

const nothing = {
  variants: [],
  preserved_imports: [],
  dependent_prompt_exchanges: [],
};
const routes = (dependencies: object = {}, blocked_reason?: string) => ({
  "GET /recipes/r/history": history,
  "GET /recipes/r/dependencies": { ...nothing, ...dependencies },
  "POST /recipes/r/purge/preview": {
    ...nothing,
    ...dependencies,
    blocked_reason: blocked_reason ?? null,
    preview_digest: "c",
  },
});

it("ignores a delayed lifecycle response after sign-out", async () => {
  let resolve!: (r: Recipe) => void;
  const calls = serve({
    ...routes(),
    "POST /recipes/r/archive": () => new Promise((r) => (resolve = r)),
  });
  const onChange = vi.fn();
  const view = renderPanel(
    <HistoryPanel
      recipe={recipe}
      onChange={onChange}
      onRemoved={vi.fn()}
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  await screen.findByLabelText("Revision to use");
  fireEvent.click(screen.getByRole("button", { name: "Archive recipe" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Confirm archive" }),
  );
  await waitFor(() =>
    expect(sent(calls, "POST /recipes/r/archive")).toHaveLength(1),
  );
  sessionStorage.setItem("platform-token", "bob");
  view.unmount();
  await act(async () => resolve({ ...recipe, archived: true }));
  expect(onChange).not.toHaveBeenCalled();
});

it("creates a variant from the chosen revision", async () => {
  const variant = { ...recipe, id: "variant" };
  const calls = serve({
    ...routes(),
    "POST /recipes/r/variants": variant,
  });
  const onChange = vi.fn();
  renderPanel(
    <HistoryPanel
      recipe={recipe}
      onChange={onChange}
      onRemoved={vi.fn()}
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  await screen.findByLabelText("Revision to use");
  fireEvent.click(screen.getByRole("button", { name: "Create variant" }));
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(variant));
  expect(sent(calls, "POST /recipes/r/variants")).toMatchObject([
    { body: { base_revision: "v", revision_id: "v" } },
  ]);
});

it("explains unfinished prompt exchanges and blocks permanent removal", async () => {
  serve(
    routes(
      {
        dependent_prompt_exchanges: [{ id: "exchange", state: "validated" }],
      },
      "Prompt exchanges still depend on this recipe",
    ),
  );
  renderPanel(
    <HistoryPanel
      recipe={{ ...recipe, archived: true }}
      onChange={vi.fn()}
      onRemoved={vi.fn()}
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Preview permanent removal" }),
  );
  await screen.findByText(
    "Unfinished prompt exchanges block removal (1). Unarchive the recipe, then use Convert to engineering to finish or discard them.",
  );
  fireEvent.click(screen.getByLabelText("Confirm permanent removal"));
  expect(
    screen.getByRole("button", { name: "Remove permanently" }),
  ).toBeDisabled();
});

it("explains an open conversion review and blocks permanent removal", async () => {
  serve(
    routes(
      { dependent_engineering_conversion_count: 1 },
      "Finish the conversion draft",
    ),
  );
  renderPanel(
    <HistoryPanel
      recipe={{ ...recipe, archived: true }}
      onChange={vi.fn()}
      onRemoved={vi.fn()}
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Preview permanent removal" }),
  );
  await screen.findByText(
    "Open conversion drafts block removal (1). Finish or cancel them first.",
  );
  fireEvent.click(screen.getByLabelText("Confirm permanent removal"));
  expect(
    screen.getByRole("button", { name: "Remove permanently" }),
  ).toBeDisabled();
});

it("gives the reason removal is blocked and confirms with the preview's digest", async () => {
  const blocked = "Cook records retain this recipe and its revision";
  const calls = serve({
    ...routes(),
    "POST /recipes/r/purge/preview": inTurn(
      { ...nothing, blocked_reason: blocked, preview_digest: "c" },
      { ...nothing, blocked_reason: null, preview_digest: "d" },
    ),
    "POST /recipes/r/purge": { removed: "r" },
  });
  const onRemoved = vi.fn();
  renderPanel(
    <HistoryPanel
      recipe={{ ...recipe, archived: true }}
      onChange={vi.fn()}
      onRemoved={onRemoved}
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  const preview = screen.getByRole("button", {
    name: "Preview permanent removal",
  });
  fireEvent.click(preview);
  await screen.findByText(blocked + ".");
  fireEvent.click(screen.getByLabelText("Confirm permanent removal"));
  expect(
    screen.getByRole("button", { name: "Remove permanently" }),
  ).toBeDisabled();
  fireEvent.click(preview);
  await waitFor(() => expect(screen.queryByText(blocked + ".")).toBeNull());
  fireEvent.click(screen.getByLabelText("Confirm permanent removal"));
  fireEvent.click(screen.getByRole("button", { name: "Remove permanently" }));
  await waitFor(() => expect(onRemoved).toHaveBeenCalledOnce());
  expect(sent(calls, "POST /recipes/r/purge/preview")[0].body).toEqual({
    base_revision: "v",
  });
  expect(sent(calls, "POST /recipes/r/purge")[0].body).toMatchObject({
    preview_digest: "d",
  });
});

it("says that a source image is kept", async () => {
  serve(routes({ preserved_image_count: ["i"] }));
  renderPanel(
    <HistoryPanel
      recipe={{ ...recipe, archived: true }}
      onChange={vi.fn()}
      onRemoved={vi.fn()}
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Preview permanent removal" }),
  );
  await screen.findByText(
    "Its source image and transcription stay until you remove them.",
  );
});

it("names the recipes that link this one and blocks permanent removal", async () => {
  serve(
    routes(
      {
        dependent_recipes: [
          { id: "a", title: "Lasagna", current: true },
          { id: "b", title: "Pasta", current: false },
        ],
      },
      "Other recipes link to this recipe",
    ),
  );
  const onOpen = vi.fn();
  renderPanel(
    <HistoryPanel
      recipe={{ ...recipe, archived: true }}
      onChange={vi.fn()}
      onRemoved={vi.fn()}
      onOpen={onOpen}
      onClose={vi.fn()}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Preview permanent removal" }),
  );
  await screen.findByText(
    "Removal is blocked while other recipes link to this one.",
  );
  expect(
    screen.getByRole("button", { name: "Pasta (earlier revision)" }),
  ).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Lasagna" }));
  expect(onOpen).toHaveBeenCalledWith("a");
  fireEvent.click(screen.getByLabelText("Confirm permanent removal"));
  expect(
    screen.getByRole("button", { name: "Remove permanently" }),
  ).toBeDisabled();
});

it("reads link and output changes as sentences, without household identifiers", async () => {
  const link = {
    id: "u",
    label: "Sauce · Red sauce",
    recipe_id: "secret-recipe",
    revision_id: "secret-1",
    output_id: "secret-output",
    amount: "100",
    unit: "g",
  };
  serve({
    "GET /recipes/r/history": {
      ...history,
      revisions: [
        {
          ...history.revisions[0],
          summary: [
            {
              kind: "replaced",
              field: "components",
              before: link,
              after: { ...link, revision_id: "secret-2" },
            },
            {
              kind: "added",
              field: "outputs",
              after: {
                id: "o",
                label: "Tray",
                yield: { amount: "2", unit: "kg" },
              },
            },
            {
              kind: "removed",
              field: "outputs",
              before: { id: "p", label: "Crumbs" },
            },
          ],
        },
      ],
    },
  });
  renderPanel(
    <HistoryPanel
      recipe={recipe}
      onChange={vi.fn()}
      onRemoved={vi.fn()}
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  const changes = (await screen.findByText(/Revision 1 by alice/))
    .parentElement!;
  expect(changes).toHaveTextContent(
    "100 g of Sauce · Red sauce to 100 g of Sauce · Red sauce (link details changed)",
  );
  expect(changes).toHaveTextContent("Tray — 2 kg");
  expect(changes).toHaveTextContent("Crumbs — yield unknown");
  expect(changes).not.toHaveTextContent("secret");
});

it("names the meals that use a recipe in both previews and blocks its removal", async () => {
  serve(
    routes(
      { dependent_meals: [{ id: "m", name: "Steak dinner" }] },
      "Replace it in its meals",
    ),
  );
  const props = {
    onChange: vi.fn(),
    onRemoved: vi.fn(),
    onOpen: vi.fn(),
    onClose: vi.fn(),
  };
  const view = renderPanel(<HistoryPanel recipe={recipe} {...props} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Archive recipe" }),
  );
  await screen.findByText("Steak dinner");
  view.unmount();
  renderPanel(
    <HistoryPanel recipe={{ ...recipe, archived: true }} {...props} />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Preview permanent removal" }),
  );
  await screen.findByText("Steak dinner");
  fireEvent.click(screen.getByLabelText("Confirm permanent removal"));
  expect(
    screen.getByRole("button", { name: "Remove permanently" }),
  ).toBeDisabled();
});

it("repeats an unanswered change and signs out when the session has ended", async () => {
  const onChange = vi.fn();
  const calls = serve({
    ...routes(),
    "POST /recipes/r/archive": inTurn(lost, refuse(401, "Sign in again")),
  });
  const { signOut } = renderPanel(
    <HistoryPanel
      recipe={recipe}
      onChange={onChange}
      onRemoved={vi.fn()}
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Archive recipe" }),
  );
  const confirm = await screen.findByRole("button", {
    name: "Confirm archive",
  });
  await waitFor(() => expect(confirm).toBeEnabled());
  fireEvent.click(confirm);
  await screen.findByRole("alert");
  expect(signOut).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  await waitFor(() => expect(signOut).toHaveBeenCalledOnce());
  const [first, second] = sent(calls, "POST /recipes/r/archive");
  expect(second.body).toEqual(first.body);
  expect(onChange).not.toHaveBeenCalled();
});

it.each([
  [{ dependent_cook_session_count: 2 }, "Abandon them", "block removal (2)"],
  [{ abandoned_cook_session_count: 1 }, undefined, "are removed with it (1)"],
  [{ finished_prompt_exchange_count: 2 }, undefined, "are removed with it (2)"],
  [
    { challenge_review_count: 3 },
    undefined,
    "reviews of those examples are removed too (3)",
  ],
])("says what removal does to other records: %o", async (counts, why, text) => {
  serve(routes(counts, why));
  renderPanel(
    <HistoryPanel
      recipe={{ ...recipe, archived: true }}
      onChange={vi.fn()}
      onRemoved={vi.fn()}
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Preview permanent removal" }),
  );
  expect(
    await screen.findByText(/cook sessions|prompt exchanges|reviews of those/i),
  ).toHaveTextContent(text);
  fireEvent.click(screen.getByLabelText("Confirm permanent removal"));
  expect(
    screen.getByRole<HTMLButtonElement>("button", {
      name: "Remove permanently",
    }).disabled,
  ).toBe(!!why);
});

it("names servings and total time and shows their numbers", async () => {
  serve({
    ...routes(),
    "GET /recipes/r/history": {
      ...history,
      revisions: [
        {
          ...history.revisions[0],
          summary: [
            { kind: "replaced", field: "servings", before: 4, after: 6 },
            { kind: "added", field: "total_minutes", after: 90 },
            { kind: "removed", field: "servings", before: 6 },
          ],
        },
      ],
    },
  });
  renderPanel(
    <HistoryPanel
      recipe={recipe}
      onChange={vi.fn()}
      onRemoved={vi.fn()}
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  await screen.findByLabelText("Revision to use");
  fireEvent.click(screen.getByText(/Revision 1 by alice/));
  expect(
    screen
      .getAllByRole("listitem")
      .map((item) => item.textContent)
      .slice(0, 3),
  ).toEqual([
    "replaced Servings 4 to 6",
    "added Total time 90 min",
    "removed Servings 6",
  ]);
});
