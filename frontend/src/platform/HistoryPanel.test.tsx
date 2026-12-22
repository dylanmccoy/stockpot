import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { HistoryPanel } from "./HistoryPanel";
import { request, type Recipe } from "./api";

vi.mock("./api", () => ({ request: vi.fn() }));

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

beforeEach(() => {
  vi.mocked(request).mockReset();
  sessionStorage.setItem("platform-token", "alice");
});

it("ignores a delayed lifecycle response after sign-out", async () => {
  let resolve!: (r: Recipe) => void;
  const delayed = new Promise<Recipe>((r) => {
    resolve = r;
  });
  vi.mocked(request).mockImplementation((async (path: string) => {
    if (path.endsWith("/history")) return history;
    if (path.endsWith("/dependencies"))
      return {
        variants: [],
        preserved_imports: [],
        dependent_prompt_exchanges: [],
        confirmation: "c",
      };
    return delayed;
  }) as typeof request);
  const onChange = vi.fn();
  const view = render(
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
    expect(request).toHaveBeenCalledWith(
      "/recipes/r/archive",
      "POST",
      expect.anything(),
    ),
  );
  sessionStorage.setItem("platform-token", "bob");
  view.unmount();
  await act(async () => resolve({ ...recipe, archived: true }));
  expect(onChange).not.toHaveBeenCalled();
});

it("explains linked prompt exchanges and blocks permanent removal", async () => {
  vi.mocked(request).mockImplementation((async (path: string) => {
    if (path.endsWith("/history")) return history;
    if (path.endsWith("/dependencies"))
      return {
        variants: [],
        preserved_imports: [],
        dependent_prompt_exchanges: [{ id: "exchange", state: "validated" }],
        confirmation: "c",
      };
    throw new Error("Unexpected request");
  }) as typeof request);
  render(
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
  await screen.findByText("Linked prompt exchanges block removal (1).");
  fireEvent.click(screen.getByLabelText("Confirm permanent removal"));
  expect(
    screen.getByRole("button", { name: "Remove permanently" }),
  ).toBeDisabled();
});

it("explains an open conversion review and blocks permanent removal", async () => {
  vi.mocked(request).mockImplementation((async (path: string) => {
    if (path.endsWith("/history")) return history;
    if (path.endsWith("/dependencies"))
      return {
        variants: [],
        preserved_imports: [],
        dependent_prompt_exchanges: [],
        dependent_conversions: 1,
        confirmation: "c",
      };
    throw new Error("Unexpected request");
  }) as typeof request);
  render(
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
    "Open conversion reviews block removal (1). Finish or cancel them first.",
  );
  fireEvent.click(screen.getByLabelText("Confirm permanent removal"));
  expect(
    screen.getByRole("button", { name: "Remove permanently" }),
  ).toBeDisabled();
});

it("says that a source image is kept", async () => {
  vi.mocked(request).mockImplementation((async (path: string) => {
    if (path.endsWith("/history")) return history;
    if (path.endsWith("/dependencies"))
      return {
        variants: [],
        preserved_imports: [],
        preserved_images: ["i"],
        dependent_prompt_exchanges: [],
        confirmation: "c",
      };
    throw new Error("Unexpected request");
  }) as typeof request);
  render(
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
  vi.mocked(request).mockImplementation((async (path: string) => {
    if (path.endsWith("/history")) return history;
    if (path.endsWith("/dependencies"))
      return {
        variants: [],
        preserved_imports: [],
        dependent_prompt_exchanges: [],
        dependent_recipes: [
          { id: "a", title: "Lasagna", current: true },
          { id: "b", title: "Pasta", current: false },
        ],
        confirmation: "c",
      };
    throw new Error("Unexpected request");
  }) as typeof request);
  const onOpen = vi.fn();
  render(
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
  vi.mocked(request).mockResolvedValue({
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
  });
  render(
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
  vi.mocked(request).mockImplementation((async (path: string) => {
    if (path.endsWith("/history")) return history;
    return {
      variants: [],
      preserved_imports: [],
      dependent_prompt_exchanges: [],
      dependent_meals: [{ id: "m", name: "Steak dinner" }],
      confirmation: "c",
    };
  }) as typeof request);
  const props = {
    onChange: vi.fn(),
    onRemoved: vi.fn(),
    onOpen: vi.fn(),
    onClose: vi.fn(),
  };
  const view = render(<HistoryPanel recipe={recipe} {...props} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Archive recipe" }),
  );
  await screen.findByText("Steak dinner");
  view.unmount();
  render(<HistoryPanel recipe={{ ...recipe, archived: true }} {...props} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Preview permanent removal" }),
  );
  await screen.findByText("Steak dinner");
  fireEvent.click(screen.getByLabelText("Confirm permanent removal"));
  expect(
    screen.getByRole("button", { name: "Remove permanently" }),
  ).toBeDisabled();
});
