import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { RefreshPanel } from "./RefreshPanel";
import type * as ApiModule from "./api";
import { request, RequestError, type Recipe } from "./api";

vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  request: vi.fn(),
}));

const recipe: Recipe = {
  id: "r",
  revision_id: "v",
  number: 1,
  source_import_id: "i",
  document: { version: 1, title: "Cake", ingredients: [], steps: [] },
};

const proposal = {
  import: { id: "p", revision: "pv", state: "review" },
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

beforeEach(() => {
  vi.mocked(request).mockReset();
  sessionStorage.setItem("platform-token", "alice");
});

it("requires a choice for competing edits before applying", async () => {
  vi.mocked(request).mockResolvedValueOnce({ proposal: null } as never);
  render(<RefreshPanel recipe={recipe} onChange={vi.fn()} />);
  await screen.findByRole("button", { name: "Check source" });
  vi.mocked(request).mockResolvedValueOnce({
    outcome: "proposed",
    ...proposal,
  } as never);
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
  vi.mocked(request).mockResolvedValueOnce({ proposal: null } as never);
  render(<RefreshPanel recipe={recipe} onChange={onChange} />);
  vi.mocked(request).mockResolvedValueOnce({
    outcome: "proposed",
    ...proposal,
  } as never);
  fireEvent.click(await screen.findByRole("button", { name: "Check source" }));
  await screen.findByRole("form", { name: "Source changes" });
  fireEvent.click(screen.getAllByLabelText("Use source")[0]);
  vi.mocked(request).mockResolvedValueOnce({
    outcome: "merged",
    recipe: { ...recipe, revision_id: "v2" },
  } as never);
  fireEvent.click(
    screen.getByRole("button", { name: "Apply selected changes" }),
  );

  await waitFor(() =>
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ revision_id: "v2" }),
    ),
  );
  const [path, method, body] =
    vi.mocked(request).mock.calls[vi.mocked(request).mock.calls.length - 1]!;
  expect(path).toBe("/imports/p/merge");
  expect(method).toBe("POST");
  expect(body).toMatchObject({
    revision: "pv",
    base_revision: "v",
    choices: { ingredients: "incoming", steps: "incoming" },
  });
});

it("cancels a proposal without changing the saved recipe", async () => {
  const onChange = vi.fn();
  vi.mocked(request).mockResolvedValueOnce({ proposal } as never);
  render(<RefreshPanel recipe={recipe} onChange={onChange} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Cancel proposal" }),
  );
  await screen.findByText("Proposal cancelled. Saved recipe unchanged.");
  expect(request).toHaveBeenLastCalledWith(
    "/imports/p/reject",
    "POST",
    expect.objectContaining({ revision: "pv" }),
  );
  expect(onChange).not.toHaveBeenCalled();
});

it("reports an unchanged source without showing a proposal", async () => {
  vi.mocked(request).mockResolvedValueOnce({ proposal: null } as never);
  render(<RefreshPanel recipe={recipe} onChange={vi.fn()} />);
  vi.mocked(request).mockResolvedValueOnce({ outcome: "unchanged" } as never);
  fireEvent.click(await screen.findByRole("button", { name: "Check source" }));
  await screen.findByText("Source unchanged.");
  expect(screen.queryByRole("form", { name: "Source changes" })).toBeNull();
});

it("recovers from a 409 by reloading the latest proposal", async () => {
  vi.mocked(request).mockResolvedValueOnce({ proposal } as never);
  render(<RefreshPanel recipe={recipe} onChange={vi.fn()} />);
  await screen.findByRole("form", { name: "Source changes" });
  fireEvent.click(screen.getAllByLabelText("Keep household")[0]);
  vi.mocked(request).mockRejectedValueOnce(
    new RequestError("This recipe changed. Your edits are preserved.", 409),
  );
  vi.mocked(request).mockResolvedValueOnce({ proposal: null } as never);
  fireEvent.click(
    screen.getByRole("button", { name: "Apply selected changes" }),
  );
  await screen.findByRole("alert");
  expect(screen.getByRole("alert")).toHaveTextContent("This recipe changed");
  await waitFor(() =>
    expect(screen.queryByRole("form", { name: "Source changes" })).toBeNull(),
  );
  expect(request).toHaveBeenLastCalledWith("/recipes/r/refresh");
});

const mergeKeys = () =>
  vi
    .mocked(request)
    .mock.calls.filter(([path]) => path === "/imports/p/merge")
    .map(([, , body]) => (body as { operation_id: string }).operation_id);

it.each([
  ["a lost reply", new TypeError("Failed to fetch")],
  ["a server fault", new RequestError("Request failed", 503)],
])("finishes a merge on retry after %s", async (_, failure) => {
  const onChange = vi.fn();
  vi.mocked(request).mockResolvedValueOnce({ proposal } as never);
  render(<RefreshPanel recipe={recipe} onChange={onChange} />);
  fireEvent.click((await screen.findAllByLabelText("Use source"))[0]);
  const apply = screen.getByRole("button", { name: "Apply selected changes" });

  // The merge was saved, so only the same key can replay its answer.
  vi.mocked(request).mockRejectedValueOnce(failure);
  fireEvent.click(apply);
  await screen.findByRole("alert");
  vi.mocked(request).mockResolvedValueOnce({
    outcome: "merged",
    recipe: { ...recipe, revision_id: "v2" },
  } as never);
  fireEvent.click(apply);

  await waitFor(() =>
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ revision_id: "v2" }),
    ),
  );
  const keys = mergeKeys();
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
});

it("starts a new merge after a refusal", async () => {
  vi.mocked(request).mockResolvedValueOnce({ proposal } as never);
  render(<RefreshPanel recipe={recipe} onChange={vi.fn()} />);
  fireEvent.click((await screen.findAllByLabelText("Use source"))[0]);
  const apply = screen.getByRole("button", { name: "Apply selected changes" });
  vi.mocked(request).mockRejectedValue(new RequestError("Refused", 422));
  fireEvent.click(apply);
  await screen.findByRole("alert");
  fireEvent.click(apply);
  await waitFor(() => expect(mergeKeys()).toHaveLength(2));
  const [first, second] = mergeKeys();
  expect(second).not.toBe(first);
});

it("keeps competing choices exclusive and enables apply once resolved", async () => {
  vi.mocked(request).mockResolvedValueOnce({ proposal } as never);
  render(<RefreshPanel recipe={recipe} onChange={vi.fn()} />);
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
  import: { id: "g", revision: "gv", state: "review" },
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
  vi.mocked(request).mockResolvedValueOnce({
    proposal: null,
    regenerated,
  } as never);
  render(<RefreshPanel recipe={recipe} onChange={vi.fn()} />);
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
  vi.mocked(request)
    .mockResolvedValueOnce({ proposal: null, regenerated } as never)
    .mockRejectedValueOnce(
      new RequestError("A newer source was applied to this recipe.", 409),
    )
    .mockResolvedValueOnce({
      proposal: null,
      regenerated: {
        ...regenerated,
        blocked_reason: "A newer source was applied to this recipe.",
      },
    } as never);
  render(<RefreshPanel recipe={recipe} onChange={vi.fn()} />);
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
  expect(
    screen.getAllByText("A newer source was applied to this recipe.").length,
  ).toBeGreaterThan(0);
});

it("a removed source disables regeneration with its reason", async () => {
  vi.mocked(request)
    .mockResolvedValueOnce({ proposal: null } as never)
    .mockRejectedValueOnce(new RequestError("Import not found", 404));
  render(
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
  vi.mocked(request).mockResolvedValueOnce({
    proposal: null,
    regenerated: {
      ...regenerated,
      blocked_reason: "The recipe is archived. Restore it first.",
    },
  } as never);
  render(<RefreshPanel recipe={recipe} onChange={vi.fn()} />);
  expect(
    await screen.findByRole("button", { name: "Apply regenerated fields" }),
  ).toBeDisabled();
  expect(
    screen.getByText("The recipe is archived. Restore it first."),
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
  sessionStorage.setItem("platform-token", "alice");
  vi.mocked(request)
    .mockResolvedValueOnce({ proposal: null, regenerated } as never)
    .mockResolvedValueOnce({ revision: "r" } as never)
    .mockResolvedValueOnce({
      selected: { index: 0, title: "Glaze" },
      input_digest: "d",
      previous_id: null,
      previous_version: null,
      previous_result: null,
      current_version: { extractor: "recipe-cards/2" },
      base_revision: "v",
      blocked_reason: null,
    } as never)
    .mockRejectedValueOnce(
      new RequestError("The saved source or recipe changed.", 409),
    );
  render(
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
