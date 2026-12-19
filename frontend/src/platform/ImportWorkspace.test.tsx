import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { ImportWorkspace } from "./ImportWorkspace";
import { canonicalizeDraftGroups } from "./api";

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

test("grouped import conflict merge clears removed groups and trims duplicate temp titles", async () => {
  const initialDoc = {
    version: 1,
    title: "Bread",
    ingredient_groups: [{ id: "g1", title: "Dough" }],
    ingredients: [{ id: "i1", text: "Flour", group: "g1" }],
    instruction_groups: [],
    steps: [],
  };
  const latestDoc = {
    version: 1,
    title: "Bread",
    ingredient_groups: [],
    ingredients: [{ id: "i1", text: "Flour", group: null }],
    instruction_groups: [],
    steps: [],
  };
  const draft = {
    id: "import",
    state: "review",
    revision: "one",
    recipe_id: null,
    document: initialDoc,
    original_document: initialDoc,
    source: { digest: "digest", origin: null },
    evidence: { spans: [], warnings: [] },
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
      json: async () => ({ ...draft, revision: "two", document: latestDoc }),
    })
    .mockImplementationOnce(async (_url: string, init: RequestInit) => {
      const sent = JSON.parse(String(init.body));
      expect(sent.revision).toBe("two");
      expect(sent.document.ingredient_groups).toEqual([]);
      expect(sent.document.ingredients[0].group).toBeNull();
      return {
        ok: true,
        json: async () => ({ ...draft, revision: "three", document: sent.document }),
      };
    });
  vi.stubGlobal("fetch", fetchMock);
  const user = userEvent.setup();
  render(<ImportWorkspace onClose={() => {}} initialId="import" />);
  const title = await screen.findByLabelText("Reviewed title");
  await user.clear(title);
  await user.type(title, "My Bread");
  await user.click(
    screen.getByRole("button", { name: "Save review corrections" }),
  );
  await user.click(
    await screen.findByRole("button", {
      name: "Keep my edits against latest review",
    }),
  );
  await user.click(
    screen.getByRole("button", { name: "Save review corrections" }),
  );
  expect(fetchMock).toHaveBeenCalledTimes(4);
});

test("canonicalizeDraftGroups trims and merges duplicate temp group titles", () => {
  const result = canonicalizeDraftGroups({
    version: 1,
    title: "Bread",
    ingredient_groups: [
      { id: "g1", title: "Dough" },
      { id: "temp:dup", title: "Dough " },
    ],
    ingredients: [
      { id: "i1", text: "Flour", group: "g1" },
      { id: "i2", text: "Salt", group: "temp:dup" },
    ],
    instruction_groups: [],
    steps: [],
  });
  expect(result.ingredient_groups).toEqual([{ id: "g1", title: "Dough" }]);
  expect(result.ingredients.map((l) => l.group)).toEqual(["g1", "g1"]);
});
