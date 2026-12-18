import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { ImportWorkspace } from "./ImportWorkspace";

afterEach(() => vi.unstubAllGlobals());

test("a stale review keeps edits and offers the latest revision", async () => {
  const draft = {
    id: "import",
    state: "review",
    revision: "one",
    recipe_id: null,
    document: { version: 1, title: "Soup", ingredients: [], steps: [] },
    original_document: {
      version: 1,
      title: "Soup",
      ingredients: [],
      steps: [],
    },
    source: { digest: "digest", origin: null },
    evidence: {
      spans: [{ locator: 0, text: "<script>bad()</script>" }],
      warnings: [],
    },
  };
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, json: async () => draft })
    .mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: async () => ({ detail: "Conflict" }),
    })
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        ...draft,
        revision: "two",
        document: { ...draft.document, title: "Other soup" },
      }),
    });
  vi.stubGlobal("fetch", fetchMock);
  const user = userEvent.setup();
  render(<ImportWorkspace onClose={() => {}} initialId="import" />);
  const title = await screen.findByLabelText("Reviewed title");
  await user.clear(title);
  await user.type(title, "My soup");
  await user.click(
    screen.getByRole("button", { name: "Save review corrections" }),
  );
  await screen.findByText("Other soup");
  expect(title).toHaveValue("My soup");
  await user.click(
    screen.getByRole("button", { name: "Keep my edits against latest review" }),
  );
  expect(title).toHaveValue("My soup");
  expect(screen.queryByText("Other soup")).toBeNull();
});
