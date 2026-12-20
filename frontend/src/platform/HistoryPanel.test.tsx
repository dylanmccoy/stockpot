import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { HistoryPanel } from "./HistoryPanel";
import { request, type Recipe } from "./api";

vi.mock("./api", () => ({ request: vi.fn() }));

const recipe: Recipe = { id: "r", revision_id: "v", number: 1,
  document: { version: 1, title: "Soup", ingredients: [], steps: [] } };
const history = { current: "v", revisions: [{ id: "v", number: 1, actor: "alice",
  created_at: "today", reason: null, document: recipe.document, summary: [] }], related: [] };

beforeEach(() => { vi.mocked(request).mockReset(); sessionStorage.setItem("platform-token", "alice"); });

it("ignores a delayed lifecycle response after sign-out", async () => {
  let resolve!: (r: Recipe) => void;
  const delayed = new Promise<Recipe>(r => { resolve = r; });
  vi.mocked(request).mockImplementation((async (path: string) => {
    if (path.endsWith("/history")) return history;
    if (path.endsWith("/dependencies")) return { variants: [], preserved_imports: [], dependent_prompt_exchanges: [], confirmation: "c" };
    return delayed;
  }) as typeof request);
  const onChange = vi.fn();
  const view = render(<HistoryPanel recipe={recipe} onChange={onChange} onRemoved={vi.fn()}
    onOpen={vi.fn()} onClose={vi.fn()} />);
  await screen.findByLabelText("Revision to use");
  fireEvent.click(screen.getByRole("button", { name: "Archive recipe" }));
  fireEvent.click(await screen.findByRole("button", { name: "Confirm archive" }));
  await waitFor(() => expect(request).toHaveBeenCalledWith("/recipes/r/archive", "POST", expect.anything()));
  sessionStorage.setItem("platform-token", "bob");
  view.unmount();
  await act(async () => resolve({ ...recipe, archived: true }));
  expect(onChange).not.toHaveBeenCalled();
});


it("explains linked prompt exchanges and blocks permanent removal", async () => {
  vi.mocked(request).mockImplementation((async (path: string) => {
    if (path.endsWith("/history")) return history;
    if (path.endsWith("/dependencies")) return { variants: [], preserved_imports: [],
      dependent_prompt_exchanges: [{ id: "exchange", state: "validated" }], confirmation: "c" };
    throw new Error("Unexpected request");
  }) as typeof request);
  render(<HistoryPanel recipe={{ ...recipe, archived: true }} onChange={vi.fn()} onRemoved={vi.fn()}
    onOpen={vi.fn()} onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Preview permanent removal" }));
  await screen.findByText("Linked prompt exchanges block removal (1).");
  fireEvent.click(screen.getByLabelText("Confirm permanent removal"));
  expect(screen.getByRole("button", { name: "Remove permanently" })).toBeDisabled();
});

it("names the recipes that link this one and blocks permanent removal", async () => {
  vi.mocked(request).mockImplementation((async (path: string) => {
    if (path.endsWith("/history")) return history;
    if (path.endsWith("/dependencies")) return { variants: [], preserved_imports: [], dependent_prompt_exchanges: [],
      dependent_recipes: [{ id: "a", title: "Lasagna", current: true }, { id: "b", title: "Pasta", current: false }],
      confirmation: "c" };
    throw new Error("Unexpected request");
  }) as typeof request);
  const onOpen = vi.fn();
  render(<HistoryPanel recipe={{ ...recipe, archived: true }} onChange={vi.fn()} onRemoved={vi.fn()}
    onOpen={onOpen} onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Preview permanent removal" }));
  await screen.findByText("Removal is blocked while other recipes link to this one.");
  expect(screen.getByRole("button", { name: "Pasta (earlier revision)" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Lasagna" }));
  expect(onOpen).toHaveBeenCalledWith("a");
  fireEvent.click(screen.getByLabelText("Confirm permanent removal"));
  expect(screen.getByRole("button", { name: "Remove permanently" })).toBeDisabled();
});
