import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { RequestError } from "./api";
import { renderPanel, scripted } from "./fakeServer";
import { InterchangePanel } from "./InterchangePanel";

const request = scripted();

test("invalid preview shows field path and hint and preserves failed input", async () => {
  request.mockResolvedValueOnce({
    valid: false,
    errors: [
      {
        path: "ingredients[0].group",
        message: "Unknown ingredient group 'g999'.",
        hint: "Add a group with id 'g999' to ingredient_groups or remove this reference.",
      },
    ],
  });
  const onSaved = vi.fn();
  const onCancel = vi.fn();
  const badYaml =
    "version: 1\ntitle: Bad\ningredients:\n  - id: i1\n    group: g999\n    original: Salt\n";

  const user = userEvent.setup();
  renderPanel(
    <InterchangePanel
      mode="import"
      initialFormat="yaml"
      initialContent={badYaml}
      onSaved={onSaved}
      onCancel={onCancel}
    />,
  );

  const approve = screen.getByRole("button", { name: "Approve import" });
  expect(approve).toBeDisabled();

  await user.click(screen.getByRole("button", { name: "Validate preview" }));
  await screen.findByText("ingredients[0].group");
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Unknown ingredient group 'g999'.",
  );
  expect(screen.getByRole("alert")).toHaveTextContent("Hint:");
  expect(
    (screen.getByLabelText("Recipe YAML document") as HTMLTextAreaElement)
      .value,
  ).toBe(badYaml);
  expect(approve).toBeDisabled();
  expect(onSaved).not.toHaveBeenCalled();
});

test("valid edit preview enables approve and no-op message appears", async () => {
  const savedRecipe = { id: "r1", revision_id: "rev1", number: 1 };
  request
    .mockResolvedValueOnce({
      valid: true,
      errors: [],
      mode: "edit",
      conflict: false,
      summary: {
        title: "Soup",
        unchanged: true,
        ingredient_groups: { added: 0, removed: 0, kept: 0 },
        ingredients: { added: 0, removed: 0, kept: 1 },
        instruction_groups: { added: 0, removed: 0, kept: 0 },
        steps: { added: 0, removed: 0, kept: 1 },
        unresolved_count: 0,
      },
    })
    .mockResolvedValueOnce(savedRecipe);
  const onSaved = vi.fn().mockResolvedValue(undefined);
  const user = userEvent.setup();

  renderPanel(
    <InterchangePanel
      mode="edit"
      initialFormat="yaml"
      initialContent="version: 1\ntitle: Soup\n"
      recipeId="r1"
      baseRevision="rev1"
      onSaved={onSaved}
      onCancel={vi.fn()}
    />,
  );

  await user.click(screen.getByRole("button", { name: "Validate preview" }));
  await screen.findByText(/will not create a new revision/i);
  await user.click(screen.getByRole("button", { name: "Approve save" }));
  expect(onSaved).toHaveBeenCalledWith(savedRecipe);
});

test("stale 409 conflict preserves edited content", async () => {
  const edited = "version: 1\ntitle: My local edit\n";
  request
    .mockResolvedValueOnce({
      valid: true,
      errors: [],
      mode: "edit",
      conflict: false,
      summary: {
        title: "My local edit",
        unchanged: false,
        ingredient_groups: { added: 0, removed: 0, kept: 0 },
        ingredients: { added: 0, removed: 0, kept: 0 },
        instruction_groups: { added: 0, removed: 0, kept: 0 },
        steps: { added: 0, removed: 0, kept: 0 },
        unresolved_count: 0,
      },
    })
    .mockRejectedValueOnce(
      new RequestError("This recipe changed.", 409, { code: "recipe_changed" }),
    );
  const user = userEvent.setup();

  renderPanel(
    <InterchangePanel
      mode="edit"
      initialFormat="yaml"
      initialContent={edited}
      recipeId="r1"
      baseRevision="rev1"
      onSaved={vi.fn()}
      onCancel={vi.fn()}
    />,
  );

  await user.click(screen.getByRole("button", { name: "Validate preview" }));
  await user.click(screen.getByRole("button", { name: "Approve save" }));
  await screen.findByText(/Your edits are preserved/i);
  expect(
    (screen.getByLabelText("Recipe YAML document") as HTMLTextAreaElement)
      .value,
  ).toBe(edited);
});

test("cancel invokes callback without saving", async () => {
  const onCancel = vi.fn();
  const user = userEvent.setup();

  renderPanel(
    <InterchangePanel
      mode="import"
      initialFormat="json"
      initialContent='{"version": 1, "title": "Cancel me"}'
      onSaved={vi.fn()}
      onCancel={onCancel}
    />,
  );

  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(request).not.toHaveBeenCalled();
});

test("approval 422 structured errors preserve input and preview shows group counts", async () => {
  const yamlWithSauce =
    "version: 1\ntitle: Soup\ningredient_groups:\n  - id: temp:sauce\n    title: Sauce\ningredients:\n  - group: temp:sauce\n    original: salt\n";
  request
    .mockResolvedValueOnce({
      valid: true,
      errors: [],
      mode: "edit",
      conflict: false,
      summary: {
        title: "Soup",
        unchanged: false,
        ingredient_groups: { added: 1, removed: 0, kept: 0 },
        ingredients: { added: 1, removed: 0, kept: 0 },
        instruction_groups: { added: 0, removed: 0, kept: 0 },
        steps: { added: 0, removed: 0, kept: 0 },
        unresolved_count: 0,
      },
    })
    .mockRejectedValueOnce(
      new RequestError("Invalid integer value.", 422, {
        message: "Invalid integer value.",
        errors: [
          {
            path: "line 2, col 8",
            message: "Invalid integer value.",
            hint: "Use a finite base-10 integer or quote the value as text.",
          },
        ],
      }),
    );
  const onSaved = vi.fn();
  const user = userEvent.setup();

  renderPanel(
    <InterchangePanel
      mode="edit"
      initialFormat="yaml"
      initialContent={yamlWithSauce}
      recipeId="r1"
      baseRevision="rev1"
      onSaved={onSaved}
      onCancel={vi.fn()}
    />,
  );

  await user.click(screen.getByRole("button", { name: "Validate preview" }));
  await screen.findByText(/Ingredient groups: 0 kept, 1 added, 0 removed/i);
  await user.click(screen.getByRole("button", { name: "Approve save" }));
  await screen.findByText("line 2, col 8");
  expect(screen.getByRole("alert")).toHaveTextContent("Invalid integer value.");
  expect(screen.getByRole("alert")).toHaveTextContent("Hint:");
  expect(
    (screen.getByLabelText("Recipe YAML document") as HTMLTextAreaElement)
      .value,
  ).toBe(yamlWithSauce);
  expect(onSaved).not.toHaveBeenCalled();
});

test("export mode supports copy, clipboard fallback, and download", async () => {
  const user = userEvent.setup();
  const originalClipboard = Object.getOwnPropertyDescriptor(
    navigator,
    "clipboard",
  );
  const writeText = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("denied"));
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  const createUrl = vi.fn(() => "blob:ok");
  const revokeUrl = vi.fn();
  Object.defineProperty(URL, "createObjectURL", {
    value: createUrl,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    value: revokeUrl,
    configurable: true,
    writable: true,
  });
  const clickSpy = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => {});

  const view = renderPanel(
    <InterchangePanel
      mode="export"
      initialFormat="json"
      initialContent='{"version": 1, "title": "Toast"}'
      recipeTitle="Toast"
      onSaved={vi.fn()}
      onCancel={vi.fn()}
    />,
  );

  await user.click(screen.getByRole("button", { name: "Copy" }));
  await screen.findByText("Copied to clipboard.");
  await user.click(screen.getByRole("button", { name: "Copy" }));
  await screen.findByText(/Clipboard unavailable/i);
  await user.click(screen.getByRole("button", { name: "Download .json" }));
  await screen.findByText("Downloaded toast.json.");

  expect(clickSpy).toHaveBeenCalledTimes(1);
  expect(createUrl).toHaveBeenCalledTimes(1);
  expect(revokeUrl).toHaveBeenCalledTimes(1);
  view.unmount();
  renderPanel(
    <InterchangePanel
      mode="export"
      initialFormat="yaml"
      initialContent={"version: 1\ntitle: Toast\n"}
      recipeTitle="Toast"
      onSaved={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Download .yaml" }));
  await screen.findByText("Downloaded toast.yaml.");
  expect(createUrl).toHaveBeenCalledTimes(2);
  Object.defineProperty(URL, "createObjectURL", {
    value: originalCreate,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    value: originalRevoke,
    configurable: true,
    writable: true,
  });
  if (originalClipboard) {
    Object.defineProperty(navigator, "clipboard", originalClipboard);
  }
  clickSpy.mockRestore();
});

test("edit mode guards missing recipe identity before issuing PUT", async () => {
  request.mockResolvedValueOnce({
    valid: true,
    errors: [],
    mode: "edit",
    conflict: false,
    summary: {
      title: "Soup",
      unchanged: false,
      ingredient_groups: { added: 0, removed: 0, kept: 0 },
      ingredients: { added: 0, removed: 0, kept: 0 },
      instruction_groups: { added: 0, removed: 0, kept: 0 },
      steps: { added: 0, removed: 0, kept: 0 },
      unresolved_count: 0,
    },
  });
  const user = userEvent.setup();

  renderPanel(
    <InterchangePanel
      mode="edit"
      initialFormat="yaml"
      initialContent="version: 1\ntitle: Soup\n"
      onSaved={vi.fn()}
      onCancel={vi.fn()}
    />,
  );

  await user.click(screen.getByRole("button", { name: "Validate preview" }));
  await user.click(screen.getByRole("button", { name: "Approve save" }));
  await screen.findByText(/Missing recipe identity or base revision/i);
  expect(request).toHaveBeenCalledTimes(1);
});

test("edit preview names a number the edit leaves out or changes", async () => {
  const none = { added: 0, removed: 0, kept: 0 };
  request.mockResolvedValueOnce({
    valid: true,
    errors: [],
    mode: "edit",
    conflict: false,
    summary: {
      title: "Soup",
      unchanged: false,
      ingredient_groups: none,
      ingredients: none,
      instruction_groups: none,
      steps: none,
      number_changes: [
        { kind: "removed", field: "servings", before: 4 },
        { kind: "replaced", field: "total_minutes", before: 90, after: 60 },
      ],
      unresolved_count: 0,
    },
  });
  renderPanel(
    <InterchangePanel
      mode="edit"
      initialFormat="yaml"
      initialContent="version: 1"
      recipeId="r"
      baseRevision="v"
      onSaved={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Validate preview" }),
  );
  expect(await screen.findByText("removed Servings 4")).toBeVisible();
  expect(
    screen.getByText("replaced Total time 90 min to 60 min"),
  ).toBeVisible();
});

test("edit preview names the actions and allocations an edit would disconnect", async () => {
  request.mockResolvedValueOnce({
    valid: false,
    mode: "edit",
    errors: [
      {
        path: "engineering",
        message: "Unknown input source",
        hint: "Repair the links.",
      },
    ],
    broken_links: ["Melt loses its allocation of 100 g butter"],
  });
  const user = userEvent.setup();
  renderPanel(
    <InterchangePanel
      mode="edit"
      initialFormat="yaml"
      initialContent="version: 1"
      recipeId="r"
      baseRevision="v"
      onSaved={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Validate preview" }));
  expect(
    await screen.findByRole("region", { name: "Links this edit breaks" }),
  ).toHaveTextContent("Melt loses its allocation of 100 g butter");
});

test("an import preview counts linked recipes that need relinking", async () => {
  request.mockResolvedValueOnce({
    valid: true,
    errors: [],
    mode: "import",
    conflict: false,
    summary: {
      title: "Lasagna",
      ingredient_groups_count: 0,
      ingredients_count: 1,
      instruction_groups_count: 0,
      steps_count: 1,
      unresolved_count: 0,
      remapped_ids_count: 3,
      unlinked_components_count: 2,
    },
  });
  const user = userEvent.setup();
  renderPanel(
    <InterchangePanel
      mode="import"
      initialFormat="yaml"
      initialContent={"version: 1\ntitle: Lasagna\n"}
      onSaved={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Validate preview" }));
  expect(
    await screen.findByText("Linked recipes to relink after saving: 2"),
  ).toBeVisible();
});

test("a recipe archived elsewhere is not reported as changed", async () => {
  request
    .mockResolvedValueOnce({
      valid: true,
      errors: [],
      mode: "edit",
      conflict: false,
    })
    .mockRejectedValueOnce(
      new RequestError("Unarchive the recipe before editing", 409, {
        code: "recipe_archived",
      }),
    );
  const user = userEvent.setup();
  renderPanel(
    <InterchangePanel
      mode="edit"
      initialFormat="yaml"
      initialContent="title: Mine"
      recipeId="r1"
      baseRevision="rev1"
      onSaved={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Validate preview" }));
  await user.click(screen.getByRole("button", { name: "Approve save" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Unarchive the recipe before editing",
  );
  // Once it is unarchived, the same save can be sent again.
  expect(screen.getByRole("button", { name: "Approve save" })).toBeEnabled();
});

test("an import preview counts the fresh IDs and the unresolved lines", async () => {
  request.mockResolvedValueOnce({
    valid: true,
    errors: [],
    mode: "import",
    summary: {
      title: "Soup",
      ingredient_groups_count: 0,
      ingredients_count: 3,
      instruction_groups_count: 0,
      steps_count: 1,
      remapped_ids_count: 4,
      unresolved_count: 2,
    },
  });
  const user = userEvent.setup();
  renderPanel(
    <InterchangePanel
      mode="import"
      initialFormat="yaml"
      initialContent={"version: 1\ntitle: Soup\n"}
      onSaved={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Validate preview" }));
  expect(
    await screen.findByText("Fresh IDs to assign: 4 remapped"),
  ).toBeVisible();
  expect(
    screen.getByText("Unresolved lines: 2 (excluded from calculations)"),
  ).toBeVisible();
});
