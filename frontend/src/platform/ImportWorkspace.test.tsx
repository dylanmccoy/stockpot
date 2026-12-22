import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { ImportWorkspace } from "./ImportWorkspace";
import {
  clearPrivateDrafts,
  readPrivateDraft,
  writePrivateDraft,
} from "./draftStorage";
import {
  canonicalizeDraftGroups,
  originHeader,
  reconcileDraftWithLatest,
} from "./api";

// These tests script fetch responses in order. The panel reads on its own and has its own tests.
vi.mock("./LocalCheckPanel", () => ({ LocalCheckPanel: () => null }));

afterEach(() => {
  vi.unstubAllGlobals();
  clearPrivateDrafts();
  sessionStorage.clear();
});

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

test("a late correction response cannot clear a different sign-in's draft", async () => {
  sessionStorage.setItem("platform-token", "alice");
  const document = { version: 1, title: "Soup", ingredients: [], steps: [] };
  const draft = {
    id: "import",
    state: "review",
    revision: "one",
    recipe_id: null,
    document,
    original_document: document,
    source: { digest: "digest", origin: null },
    evidence: { spans: [], warnings: [] },
  };
  let finish!: (value: unknown) => void;
  const delayed = new Promise((resolve) => {
    finish = resolve;
  });
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, json: async () => draft })
    .mockImplementationOnce(() => delayed);
  vi.stubGlobal("fetch", fetchMock);
  const user = userEvent.setup();
  render(<ImportWorkspace onClose={() => {}} initialId="import" />);
  const title = await screen.findByLabelText("Reviewed title");
  await user.clear(title);
  await user.type(title, "Alice soup");
  await user.click(
    screen.getByRole("button", { name: "Save review corrections" }),
  );
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  sessionStorage.setItem("platform-token", "bob");
  writePrivateDraft("import:import", "one", "bob", {
    document: { ...document, title: "Bob soup" },
    pending: null,
  });
  finish({ ok: true, json: async () => ({ ...draft, revision: "two" }) });
  await screen.findByRole("alert");
  expect(
    readPrivateDraft<{ document: { title: string } }>(
      "import:import",
      "one",
      "bob",
    )?.value.document.title,
  ).toBe("Bob soup");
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
        json: async () => ({
          ...draft,
          revision: "three",
          document: sent.document,
        }),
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

test("reconcileDraftWithLatest preserves draft-added temp groups and merges matching titles", () => {
  const reconciled = reconcileDraftWithLatest(
    {
      version: 1,
      title: "Soup",
      ingredient_groups: [
        { id: "temp:sauce", title: "Sauce" },
        { id: "temp:base-dup", title: "Base " },
      ],
      ingredients: [
        { id: "i1", text: "Water", group: "temp:base-dup" },
        { id: "i2", text: "Salt", group: "temp:sauce" },
      ],
      instruction_groups: [],
      steps: [],
    },
    {
      version: 1,
      title: "Soup (renamed remotely)",
      ingredient_groups: [{ id: "g-base", title: "Base" }],
      ingredients: [{ id: "i1", text: "Water", group: "g-base" }],
      instruction_groups: [],
      steps: [],
    },
  );
  expect(reconciled.ingredient_groups).toEqual([
    { id: "g-base", title: "Base" },
    { id: "temp:sauce", title: "Sauce" },
  ]);
  expect(reconciled.ingredients.map((l) => l.group)).toEqual([
    "g-base",
    "temp:sauce",
  ]);
});

test("an origin in any script fits in a header", () => {
  const sent = (origin: string) =>
    new Headers(originHeader(origin)).get("X-Source-Origin");
  expect(sent("https://example.com/寿司")).toBe(
    "https://example.com/%E5%AF%BF%E5%8F%B8",
  );
  expect(sent(" https://example.com/soup?x=1 ")).toBe(
    "https://example.com/soup?x=1",
  );
  expect(sent("  ")).toBeNull();
  expect(() => sent("example.com/soup")).toThrow("Enter the full web address");
});
