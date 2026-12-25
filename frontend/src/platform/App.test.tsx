import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "./App";
import { carbonara } from "./connections.fixture";
import { pancakes } from "./placements.fixture";
import type { Document } from "./api";
import { summaryOf } from "./recipePage.fixture";
import { summarized } from "./recipes.fixture";
import {
  ALWAYS,
  inTurn,
  openRecipes,
  refuse,
  serve,
  signOut,
} from "./fakeServer";
import { forgetMealDrafts } from "./mealDrafts";
import { startSignIn, tabToken } from "./signIn";
import { dishOf, planOf, recipeOf } from "./mealGraph.fixture";

// The sign-in page asks this. Answer it apart from a test's queued replies.
vi.mock("./api", async (original) => ({
  ...(await original<object>()),
  registrationIsOpen: async () => true,
}));

// The fake server signs a cook in. These tests start signed out.
beforeEach(() => sessionStorage.clear());
afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

/** The editor loads the diagram layout, and the app what it asks for everyone. Answers them apart from a test's queued replies. */
function stubFetch(answer: (url: string, init: RequestInit) => unknown) {
  const layout = {
    recipe_id: "r1",
    version: 0,
    source_revision: null,
    rows: [],
    widths: {},
    labels: {},
  };
  const apart = (url: string, method = "GET") =>
    url.includes("/preferences/diagram-layout")
      ? layout
      : url.includes("/recipe-summaries/")
        ? summaryOf()
        : ALWAYS[method + " " + url.replace(/^\/api/, "")];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const body = apart(url, init?.method);
    return body
      ? Promise.resolve({ ok: true, status: 200, json: async () => body })
      : answer(url, init);
  });
}

test("sign out clears private library before another account signs in", async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ token: "alice" }) })
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        recipes: [summarized({ id: "a", document: { title: "Private soup" } })],
      }),
    })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ token: "bob" }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ recipes: [] }) });
  stubFetch(fetchMock);
  const user = userEvent.setup();
  render(<App />);
  await user.type(screen.getByLabelText("Username"), "alice");
  await user.type(screen.getByLabelText("Password"), "password123");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByRole("link", { name: "Private soup" });
  await signOut(user);
  await screen.findByLabelText("Username");
  await user.type(screen.getByLabelText("Username"), "bob");
  await user.type(screen.getByLabelText("Password"), "password123");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByRole("button", { name: "New recipe" });
  await waitFor(() => expect(screen.queryByText("Private soup")).toBeNull());
  expect(fetchMock.mock.calls[2][0]).toBe("/api/logout");
});

test("sign out clears private state when server revocation fails", async () => {
  sessionStorage.setItem("platform-token", "alice");
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        recipes: [summarized({ id: "a", document: { title: "Private soup" } })],
      }),
    })
    .mockRejectedValueOnce(new Error("offline"));
  stubFetch(fetchMock);
  const user = userEvent.setup();
  render(<App />);
  await openRecipes(user);
  await screen.findByRole("link", { name: "Private soup" });
  await signOut(user);
  await screen.findByLabelText("Username");
  expect(sessionStorage.getItem("platform-token")).toBeNull();
  expect(screen.queryByText("Private soup")).toBeNull();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "revocation could not be confirmed",
  );
});

test("401 during interchange preview clears session and shows sign-in", async () => {
  sessionStorage.setItem("platform-token", "expired");
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ recipes: [] }) })
    .mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({ detail: "Sign in required" }),
    });
  stubFetch(fetchMock);
  const user = userEvent.setup();
  render(<App />);
  await openRecipes(user);
  await user.click(screen.getByText("⋯ Advanced import"));
  await user.click(screen.getByRole("button", { name: "Import YAML / JSON" }));
  await user.type(
    screen.getByLabelText("Recipe YAML document"),
    "version: 1\ntitle: Soup",
  );
  await user.click(screen.getByRole("button", { name: "Validate preview" }));
  await screen.findByLabelText("Username");
  expect(sessionStorage.getItem("platform-token")).toBeNull();
  expect(screen.getByRole("alert")).toHaveTextContent("Sign in required");
});

test("a list that fails to load after an import says so and can be tried again", async () => {
  sessionStorage.setItem("platform-token", "alice");
  const saved = {
    id: "r1",
    revision_id: "rev1",
    number: 1,
    document: { version: 1, title: "Saved Soup", ingredients: [], steps: [] },
  };
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ recipes: [] }) })
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        valid: true,
        errors: [],
        mode: "import",
        summary: {
          title: "Saved Soup",
          ingredient_groups_count: 0,
          ingredients_count: 0,
          instruction_groups_count: 0,
          steps_count: 0,
          unresolved_count: 0,
          remapped_ids_count: 0,
        },
      }),
    })
    .mockResolvedValueOnce({ ok: true, json: async () => saved })
    .mockRejectedValueOnce(new Error("Library refresh failed"))
    .mockResolvedValue({
      ok: true,
      json: async () => ({ recipes: [summarized(saved)] }),
    });
  stubFetch((url, init) =>
    // What the recipe page asks for is not in the queue.
    /\/preferences\/|\/recipes\/r1/.test(url)
      ? Promise.resolve({ ok: true, json: async () => ({ version: 0 }) })
      : fetchMock(url, init),
  );
  const user = userEvent.setup();
  render(<App />);
  await openRecipes(user);
  await user.click(screen.getByText("⋯ Advanced import"));
  await user.click(screen.getByRole("button", { name: "Import YAML / JSON" }));
  await user.type(
    screen.getByLabelText("Recipe YAML document"),
    "version: 1\ntitle: Saved Soup",
  );
  await user.click(screen.getByRole("button", { name: "Validate preview" }));
  await user.click(screen.getByRole("button", { name: "Approve import" }));
  await screen.findByRole("heading", { name: "Saved Soup" });
  await openRecipes(user);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Library refresh failed",
  );
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("link", { name: "Saved Soup" })).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("grouped ordinary-editor conflict merge clears dangling removed group refs", async () => {
  sessionStorage.setItem("platform-token", "alice");
  const initial = {
    id: "r1",
    revision_id: "rev1",
    number: 1,
    step_details: [],
    document: {
      version: 1,
      title: "Soup",
      ingredient_groups: [{ id: "g1", title: "Base" }],
      ingredients: [{ id: "i1", text: "Salt", group: "g1", unresolved: false }],
      instruction_groups: [],
      steps: [],
    },
  };
  const latest = {
    id: "r1",
    revision_id: "rev2",
    number: 2,
    step_details: [],
    document: {
      version: 1,
      title: "Soup",
      ingredient_groups: [],
      ingredients: [{ id: "i1", text: "Salt", group: null, unresolved: false }],
      instruction_groups: [],
      steps: [],
    },
  };
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ recipes: [summarized(initial)] }),
    })
    .mockResolvedValueOnce({ ok: true, json: async () => initial })
    .mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: async () => ({ detail: { code: "recipe_changed" } }),
    })
    .mockResolvedValueOnce({ ok: true, json: async () => latest })
    .mockImplementationOnce(async (_url: string, init: RequestInit) => {
      const sent = JSON.parse(String(init.body));
      expect(sent.document.ingredient_groups).toEqual([]);
      expect(sent.document.ingredients[0].group).toBeNull();
      expect(sent.base_revision).toBe("rev2");
      return {
        ok: true,
        json: async () => ({ ...latest, revision_id: "rev3", number: 3 }),
      };
    })
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ recipes: [summarized(latest)] }),
    });
  stubFetch((url: string, init: RequestInit) =>
    url.endsWith("/preferences/display")
      ? Promise.resolve({ ok: true, json: async () => ({ mode: "original" }) })
      : url.includes("/preferences/recipe-view")
        ? Promise.resolve({
            ok: true,
            json: async () => ({
              version: 0,
              format: "traditional",
              recipe_id: "r1",
              recipe_override: null,
              effective: "traditional",
            }),
          })
        : url.endsWith("/preferences/kitchen-view")
          ? Promise.resolve({ ok: true, json: async () => ({ version: 0 }) })
          : url.endsWith("/cooking-plan")
            ? Promise.resolve({
                ok: true,
                json: async () => ({ revision_id: "rev1", requirements: [] }),
              })
            : fetchMock(url, init),
  );
  const user = userEvent.setup();
  render(<App />);
  await openRecipes(user);
  await user.click(await screen.findByRole("link", { name: "Soup" }));
  await user.click(screen.getByRole("button", { name: "Edit recipe" }));
  await user.click(screen.getByRole("button", { name: "Save recipe" }));
  await user.click(
    await screen.findByRole("button", {
      name: "Keep my draft against this revision",
    }),
  );
  await user.click(screen.getByRole("button", { name: "Save recipe" }));
  await screen.findByText("Revision 3");
});

test("late interchange save cannot populate another household", async () => {
  sessionStorage.setItem("platform-token", "alice");
  let finish!: (response: object) => void;
  const delayed = new Promise<object>((resolve) => {
    finish = resolve;
  });
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ recipes: [] }) })
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        valid: true,
        errors: [],
        mode: "import",
        summary: {
          title: "Private soup",
          ingredient_groups_count: 0,
          ingredients_count: 0,
          instruction_groups_count: 0,
          steps_count: 0,
          unresolved_count: 0,
          remapped_ids_count: 0,
        },
      }),
    })
    .mockReturnValueOnce(delayed)
    .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ token: "bob" }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ recipes: [] }) });
  stubFetch(fetchMock);
  const user = userEvent.setup();
  render(<App />);
  await openRecipes(user);
  await user.click(screen.getByText("⋯ Advanced import"));
  await user.click(screen.getByRole("button", { name: "Import YAML / JSON" }));
  await user.type(
    screen.getByLabelText("Recipe YAML document"),
    "version: 1\ntitle: Private soup",
  );
  await user.click(screen.getByRole("button", { name: "Validate preview" }));
  await user.click(screen.getByRole("button", { name: "Approve import" }));
  await signOut(user);
  await user.type(screen.getByLabelText("Username"), "bob");
  await user.type(screen.getByLabelText("Password"), "password123");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  // The next person gets an import of their own.
  await user.click(await screen.findByText("⋯ Advanced import"));
  await user.click(screen.getByRole("button", { name: "Import YAML / JSON" }));
  await screen.findByRole("button", { name: "Validate preview" });
  expect(screen.getByLabelText("Recipe YAML document")).toHaveValue("");
  await act(async () => {
    finish({
      ok: true,
      json: async () => ({
        id: "private",
        revision_id: "r",
        number: 1,
        document: {
          version: 1,
          title: "Private soup",
          ingredients: [],
          steps: [],
        },
      }),
    });
  });
  await waitFor(() =>
    expect(screen.queryByRole("heading", { name: "Private soup" })).toBeNull(),
  );
  expect(window.location.pathname).toBe("/recipes/import-text");
  expect(sessionStorage.getItem("platform-token")).toBe("bob");
});

test("a draft reopened after another device changed an output food does not choose the old one back", async () => {
  sessionStorage.setItem("platform-token", "alice");
  const sauce = (revision: string, number: number, food: string) => ({
    id: "r",
    revision_id: revision,
    number,
    document: {
      version: 1,
      title: "Sauce",
      ingredients: [],
      steps: [],
      outputs: [{ id: "o", label: "Jar", food_id: food }],
    },
  });
  let head = sauce("rev1", 1, "food:garlic");
  let sent:
    | { base_revision: string; document: { title: string; outputs: unknown } }
    | undefined;
  stubFetch(async (url: string, init: RequestInit) => {
    const reply = (body: unknown) => ({ ok: true, json: async () => body });
    if (init.method === "PUT") {
      sent = JSON.parse(String(init.body));
      return reply(head);
    }
    if (url.endsWith("/preferences/display"))
      return reply({ mode: "original" });
    if (url.includes("/catalog/foods/"))
      return reply({
        id: head.document.outputs[0].food_id,
        name: "Food",
        form: "",
      });
    if (url.endsWith("/dependencies")) return reply({});
    if (url.endsWith("/recipe-summaries"))
      return reply({ recipes: [summarized(head)] });
    if (url.endsWith("/recipes/r")) return reply(head);
    return reply([]);
  });
  const user = userEvent.setup();
  const edit = async () => {
    await openRecipes(user);
    await user.click(await screen.findByRole("link", { name: "Sauce" }));
    await user.click(
      await screen.findByRole("button", { name: "Edit recipe" }),
    );
  };
  const first = render(<App />);
  await edit();
  await user.type(screen.getByLabelText("Title"), " verde");
  first.unmount();

  head = sauce("rev2", 2, "food:onion");
  render(<App />);
  await edit();
  await user.click(
    await screen.findByRole("button", {
      name: "Keep my draft against this revision",
    }),
  );
  await user.click(screen.getByRole("button", { name: "Save recipe" }));
  await waitFor(() => expect(sent?.base_revision).toBe("rev2"));
  expect(sent!.document.title).toBe("Sauce verde");
  expect(sent!.document.outputs).toEqual([
    { id: "o", label: "Jar", food_id: "food:onion" },
  ]);
});

test("an output saved by a request whose reply was lost keeps its identity on the next save", async () => {
  sessionStorage.setItem("platform-token", "alice");
  let head: {
    id: string;
    revision_id: string;
    number: number;
    document: Record<string, unknown>;
  } = {
    id: "r",
    revision_id: "rev1",
    number: 1,
    document: { version: 1, title: "Sauce", ingredients: [], steps: [] },
  };
  const sent: Array<{
    operation_id: string;
    document: { title: string; outputs: Array<{ id: string }> };
  }> = [];
  stubFetch(async (url: string, init: RequestInit) => {
    const reply = (body: unknown) => ({ ok: true, json: async () => body });
    if (init.method === "PUT") {
      const body = JSON.parse(String(init.body));
      sent.push(body);
      if (sent.length === 1) {
        head = {
          ...head,
          revision_id: "rev2",
          number: 2,
          document: {
            ...body.document,
            outputs: [{ ...body.document.outputs[0], id: "stored" }],
          },
        };
        throw new TypeError("Connection lost");
      }
      return reply(head);
    }
    if (url.endsWith("/preferences/display"))
      return reply({ mode: "original" });
    if (url.endsWith("/dependencies")) return reply({});
    if (url.endsWith("/recipe-summaries"))
      return reply({ recipes: [summarized(head)] });
    if (url.endsWith("/recipes/r")) return reply(head);
    return reply([]);
  });
  const user = userEvent.setup();
  render(<App />);
  await openRecipes(user);
  await user.click(await screen.findByRole("link", { name: "Sauce" }));
  await user.click(await screen.findByRole("button", { name: "Edit recipe" }));
  await user.click(screen.getByRole("button", { name: "Add output" }));
  await user.type(screen.getByLabelText("Output label"), "Jar");
  await user.click(screen.getByRole("button", { name: "Save recipe" }));
  await screen.findByRole("alert");
  await user.type(screen.getByLabelText("Title"), " verde");
  await user.click(screen.getByRole("button", { name: "Save recipe" }));
  await user.click(
    await screen.findByRole("button", {
      name: "Keep my draft against this revision",
    }),
  );
  await user.click(screen.getByRole("button", { name: "Save recipe" }));
  await waitFor(() => expect(sent).toHaveLength(3));
  expect(sent[2].document.title).toBe("Sauce verde");
  expect(sent[2].document.outputs.map((o) => o.id)).toEqual(["stored"]);
});

/** A recipe server that saves the first edit, names its new lines and loses the reply. */
function losesFirstReply() {
  type Line = { id: string | null; text: string; group?: string | null };
  type Doc = {
    title: string;
    ingredients: Line[];
    steps: Line[];
    ingredient_groups?: Array<{ id: string; title: string }>;
  };
  let head = {
    id: "r",
    revision_id: "rev1",
    number: 1,
    document: {
      version: 1,
      title: "Soup",
      ingredients: [],
      steps: [],
    } as unknown as Doc,
  };
  const sent: Array<{
    operation_id: string;
    base_revision: string;
    document: Doc;
  }> = [];
  const replies = new Map<string, typeof head>();
  let named = 0;
  const name = (id: string | null) =>
    id && !id.startsWith("temp:") ? id : "stored" + ++named;
  stubFetch(async (url: string, init: RequestInit) => {
    const reply = (body: unknown) => ({ ok: true, json: async () => body });
    if (init.method === "PUT") {
      const body = JSON.parse(String(init.body)) as (typeof sent)[number];
      sent.push(body);
      const before = replies.get(body.operation_id);
      if (before) return reply(before);
      if (body.base_revision !== head.revision_id)
        return {
          ok: false,
          status: 409,
          json: async () => ({ detail: { code: "recipe_changed" } }),
        };
      const groups = (body.document.ingredient_groups ?? []).map((g) => ({
        ...g,
        was: g.id,
        id: name(g.id),
      }));
      const line = (l: Line) => ({
        ...l,
        id: name(l.id),
        group: groups.find((g) => g.was === l.group)?.id ?? null,
      });
      head = {
        ...head,
        revision_id: "rev" + (head.number + 1),
        number: head.number + 1,
        document: {
          ...body.document,
          ingredient_groups: groups.map(({ id, title }) => ({ id, title })),
          ingredients: body.document.ingredients.map(line),
          steps: body.document.steps.map(line),
        },
      };
      replies.set(body.operation_id, head);
      if (sent.length === 1) throw new TypeError("Connection lost");
      return reply(head);
    }
    if (url.endsWith("/preferences/display"))
      return reply({ mode: "original" });
    if (url.endsWith("/dependencies")) return reply({});
    if (url.endsWith("/recipe-summaries"))
      return reply({ recipes: [summarized(head)] });
    if (url.endsWith("/recipes/r")) return reply(head);
    return reply([]);
  });
  return { sent, head: () => head };
}

async function openForEditing(user: ReturnType<typeof userEvent.setup>) {
  await openRecipes(user);
  await user.click(await screen.findByRole("link", { name: "Soup" }));
  await user.click(await screen.findByRole("button", { name: "Edit recipe" }));
}

test.each([
  ["on the same screen", false],
  ["after a reload", true],
])(
  "lines saved by a request whose reply was lost keep their identity %s",
  async (_, reload) => {
    sessionStorage.setItem("platform-token", "alice");
    const { sent, head } = losesFirstReply();
    const user = userEvent.setup();
    const page = render(<App />);
    await openForEditing(user);
    const addIngredient = screen.getByRole("button", {
      name: "Add ingredient",
    });
    const addStep = screen.getByRole("button", { name: "Add step" });
    await user.click(addIngredient);
    await user.type(screen.getByLabelText("Ingredient 1"), "Salt");
    await user.type(screen.getAllByLabelText("Group (optional)")[0], "Base");
    await user.click(addStep);
    await user.type(screen.getByLabelText("Step 1"), "Stir");
    await user.click(screen.getByRole("button", { name: "Save recipe" }));
    await screen.findByRole("alert");
    const stored = head().document;
    expect(stored.ingredients[0].id).toMatch(/^stored/);
    // Edits after the lost save, including a line above the one it named.
    await user.click(addIngredient);
    await user.type(screen.getByLabelText("Ingredient 2"), "Pepper");
    await user.click(screen.getAllByRole("button", { name: "Move up" })[1]);
    if (reload) {
      page.unmount();
      // The address opens the editor again.
      render(<App />);
    } else
      await user.click(screen.getByRole("button", { name: "Save recipe" }));
    await user.click(
      await screen.findByRole("button", {
        name: "Keep my draft against this revision",
      }),
    );
    await user.click(screen.getByRole("button", { name: "Save recipe" }));
    await screen.findByText("Revision 3");
    const last = sent[sent.length - 1];
    expect(last.base_revision).toBe("rev2");
    expect(last.document.ingredients.map((l) => l.text)).toEqual([
      "Pepper",
      "Salt",
    ]);
    expect(last.document.ingredients[1]).toMatchObject({
      id: stored.ingredients[0].id,
      group: stored.ingredient_groups![0].id,
    });
    expect(last.document.steps[0].id).toBe(stored.steps[0].id);
    expect(last.document.ingredient_groups).toEqual(stored.ingredient_groups);
  },
);

test("a save whose reply was lost needs no review after a reload when nothing changed since", async () => {
  sessionStorage.setItem("platform-token", "alice");
  const { sent } = losesFirstReply();
  const user = userEvent.setup();
  const page = render(<App />);
  await openForEditing(user);
  await user.type(screen.getByLabelText("Title"), " verde");
  await user.click(screen.getByRole("button", { name: "Save recipe" }));
  await screen.findByRole("alert");
  page.unmount();
  render(<App />);
  await openRecipes(user);
  await user.click(await screen.findByRole("link", { name: "Soup verde" }));
  await user.click(await screen.findByRole("button", { name: "Edit recipe" }));
  expect(await screen.findByLabelText("Title")).toHaveValue("Soup verde");
  expect(screen.queryByRole("button", { name: /Keep my draft/ })).toBeNull();
  expect(new Set(sent.map((body) => body.operation_id)).size).toBe(1);
});

test("the editor says when this tab could not store the draft", async () => {
  sessionStorage.setItem("platform-token", "alice");
  losesFirstReply();
  const user = userEvent.setup();
  render(<App />);
  await openForEditing(user);
  const promise = "Draft changes are stored in this tab until saved.";
  await user.type(screen.getByLabelText("Title"), "!");
  expect(screen.getByText(promise)).toBeVisible();
  const setItem = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw new DOMException("Full", "QuotaExceededError");
    });
  await user.type(screen.getByLabelText("Title"), "!");
  expect(screen.queryByText(promise)).toBeNull();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "This tab cannot keep a copy",
  );
  setItem.mockRestore();
  await user.type(screen.getByLabelText("Title"), "!");
  expect(screen.getByText(promise)).toBeVisible();
});

test("an ended session leaves the stock panel for sign-in", async () => {
  sessionStorage.setItem("platform-token", "alice");
  sessionStorage.setItem("stockpot.private-draft.recipe%3Anew/new", "private");
  stubFetch(async () => ({
    ok: false,
    status: 401,
    json: async () => ({ detail: "Sign in again" }),
  }));
  render(<App />);
  await userEvent.click(await screen.findByRole("link", { name: "Stock" }));
  expect(await screen.findByLabelText("Username")).toBeVisible();
  expect(screen.queryByRole("region", { name: "Food stock" })).toBeNull();
  // The sign-in and every private draft are gone.
  expect(sessionStorage).toHaveLength(0);
});

test("a late 401 from an earlier session neither signs out nor alarms the next person", async () => {
  sessionStorage.setItem("platform-token", "alice");
  let refuseLate: (value: unknown) => void = () => {};
  stubFetch(
    vi.fn(
      () =>
        new Promise((resolve) => {
          refuseLate = resolve;
        }),
    ),
  );
  render(<App />);
  await screen.findByRole("button", { name: "New recipe" });
  sessionStorage.setItem("platform-token", "bob");
  await act(async () =>
    refuseLate({
      ok: false,
      status: 401,
      json: async () => ({ detail: "Sign in required" }),
    }),
  );
  expect(sessionStorage.getItem("platform-token")).toBe("bob");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "New recipe" })).toBeEnabled();
});

test("kitchen view opens and closes while another request is unanswered", async () => {
  sessionStorage.setItem("platform-token", "alice");
  const recipe = {
    id: "r1",
    revision_id: "rev1",
    number: 1,
    document: {
      version: 1,
      title: "Soup",
      ingredients: [],
      steps: [{ id: "s", text: "Simmer." }],
    },
  };
  const json = (body: unknown) =>
    Promise.resolve({ ok: true, json: async () => body });
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (url === "/api/recipe-summaries")
        return json({ recipes: [summarized(recipe)] });
      if (url === "/api/recipes/r1") return json(recipe);
      if (url === "/api/cook-sessions") return new Promise(() => {});
      if (url.includes("/recipe-summaries/")) return json(summaryOf());
      if (url.includes("kitchen-view"))
        return json({
          version: 0,
          density: "comfortable",
          text_size: 100,
          theme: "device",
          monochrome: false,
        });
      return json({ version: 0, format: "traditional", mode: "dev" });
    }),
  );
  const user = userEvent.setup();
  render(<App />);
  await openRecipes(user);
  await user.click(await screen.findByRole("link", { name: "Soup" }));
  await user.click(await screen.findByRole("button", { name: "Kitchen view" }));
  expect(screen.queryByRole("button", { name: "Library" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Exit kitchen view" }));
  expect(screen.getByRole("button", { name: "Kitchen view" })).toHaveFocus();
});

test("a recipe that was never imported says nothing about a saved source", async () => {
  sessionStorage.setItem("platform-token", "alice");
  const typed = {
    id: "r1",
    revision_id: "rev1",
    number: 1,
    document: {
      version: 1,
      title: "Typed soup",
      ingredients: [],
      steps: [{ id: "s", text: "Simmer." }],
    },
  };
  serve({
    "GET /recipe-summaries": { recipes: [summarized(typed)] },
    "GET /recipes/r1": typed,
  });
  const user = userEvent.setup();
  render(<App />);
  await openRecipes(user);
  await user.click(await screen.findByRole("link", { name: "Typed soup" }));
  expect(await screen.findByText("Simmer.")).toBeInTheDocument();
  expect(screen.queryByText(/No saved source/)).toBeNull();
  expect(
    screen.queryByRole("button", { name: /regeneration/ }),
  ).not.toBeInTheDocument();
});

test("late kitchen settings leave the next person’s theme", async () => {
  const recipe = {
    id: "r1",
    revision_id: "rev1",
    number: 1,
    document: { version: 1, title: "Soup", ingredients: [], steps: [] },
  };
  const settings = (theme: string) => ({
    version: 1,
    density: "comfortable",
    text_size: 100,
    theme,
    monochrome: false,
  });
  const json = (body: unknown) => ({ ok: true, json: async () => body });
  let late = () => {};
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: RequestInit) => {
      const token = new Headers(init.headers).get("Authorization");
      if (url === "/api/login") return Promise.resolve(json({ token: "bob" }));
      if (url === "/api/recipe-summaries")
        return Promise.resolve(json({ recipes: [summarized(recipe)] }));
      if (url === "/api/recipes/r1") return Promise.resolve(json(recipe));
      if (!url.includes("kitchen-view"))
        return Promise.resolve(
          json(
            ALWAYS["GET " + url.slice(4)] ?? {
              version: 0,
              format: "traditional",
            },
          ),
        );
      if (token === "Bearer bob")
        return Promise.resolve(json(settings("dark")));
      return new Promise((resolve) => {
        late = () => resolve(json(settings("light")));
      });
    }),
  );
  sessionStorage.setItem("platform-token", "alice");
  const user = userEvent.setup();
  render(<App />);
  const openSoup = async () =>
    user.click(await screen.findByRole("link", { name: "Soup" }));
  await openRecipes(user);
  await openSoup();
  await screen.findByText("⋯ More recipe actions");
  await signOut(user);
  await user.type(await screen.findByLabelText("Username"), "bob");
  await user.type(screen.getByLabelText("Password"), "password123");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  await openSoup();
  await user.click(await screen.findByRole("button", { name: "Kitchen view" }));
  const theme = () => document.documentElement.dataset.kitchenTheme;
  await waitFor(() => expect(theme()).toBe("dark"));
  await act(async () => late());
  expect(theme()).toBe("dark");
  expect(screen.getByRole("button", { name: "Dark" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("leaving the recipe with Back ends kitchen view", async () => {
  sessionStorage.setItem("platform-token", "alice");
  const recipe = {
    id: "r1",
    revision_id: "rev1",
    number: 1,
    document: {
      version: 1,
      title: "Soup",
      ingredients: [],
      steps: [{ id: "s", text: "Simmer." }],
    },
  };
  const json = (body: unknown) => ({ ok: true, json: async () => body });
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (url === "/api/recipe-summaries")
        return Promise.resolve(json({ recipes: [summarized(recipe)] }));
      if (url === "/api/recipes/r1") return Promise.resolve(json(recipe));
      if (url.includes("/recipe-summaries/"))
        return Promise.resolve(json(summaryOf()));
      if (url.includes("kitchen-view"))
        return Promise.resolve(
          json({
            version: 0,
            density: "comfortable",
            text_size: 100,
            theme: "device",
            monochrome: false,
          }),
        );
      return Promise.resolve(
        json({ version: 0, format: "traditional", mode: "dev" }),
      );
    }),
  );
  const user = userEvent.setup();
  render(<App />);
  await openRecipes(user);
  await user.click(await screen.findByRole("link", { name: "Soup" }));
  await user.click(await screen.findByRole("button", { name: "Kitchen view" }));
  expect(screen.queryByRole("link", { name: "Recipes" })).toBeNull();
  act(() => window.history.back());
  await screen.findByRole("button", { name: "New recipe" });
  expect(screen.getByRole("link", { name: "Recipes" })).toBeVisible();
  act(() => window.history.forward());
  expect(
    await screen.findByRole("button", { name: "Kitchen view" }),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Library" })).toBeVisible();
});

test("promotion saves an unsaved draft first and previews that revision", async () => {
  sessionStorage.setItem("platform-token", "alice");
  const document = {
    version: 1,
    title: "Lasagna",
    ingredients: [],
    instruction_groups: [{ id: "g", title: "Make the sauce" }],
    steps: [{ id: "step", text: "Simmer.", group: "g" }],
  };
  let recipe = { id: "r", revision_id: "r1", number: 1, document };
  const writes: Array<[string, Record<string, unknown>]> = [];
  stubFetch(
    vi.fn(async (path: string, init: RequestInit) => {
      const body = init.body ? JSON.parse(init.body as string) : undefined;
      if (body) writes.push([path, body]);
      let data: unknown = { recipes: [summarized(recipe)] };
      if (path === "/api/recipes/r" && init.method === "PUT") {
        recipe = {
          ...recipe,
          revision_id: "r2",
          number: 2,
          document: body.document,
        };
        data = recipe;
      } else if (path === "/api/recipes/r") data = recipe;
      else if (path.endsWith("/dependencies")) data = {};
      else if (path.endsWith("/preview"))
        data = {
          child_document: { ...document, title: "Make the sauce" },
          parent_document: { ...document, steps: [] },
          crossings: [],
          preview_digest: "digest",
        };
      return { ok: true, json: async () => data };
    }),
  );
  const user = userEvent.setup();
  render(<App />);
  await openRecipes(user);
  await user.click(await screen.findByRole("link", { name: "Lasagna" }));
  await user.click(await screen.findByRole("button", { name: /Edit recipe/ }));
  await user.type(screen.getByLabelText("Title"), " bake");
  await user.click(screen.getByRole("button", { name: "Promote a group" }));
  await user.click(screen.getByLabelText("Steps: Make the sauce"));
  await user.type(screen.getByLabelText("Amount this recipe takes"), "400");
  await user.type(screen.getByLabelText("Unit this recipe takes"), "g");

  await user.click(
    screen.getByRole("button", { name: "Save changes and preview" }),
  );

  await screen.findByRole("region", { name: "Proposed recipe" });
  const saved = writes.find(([, body]) => body.document);
  expect(saved?.[1]).toMatchObject({
    base_revision: "r1",
    document: { title: "Lasagna bake" },
  });
  expect(writes[writes.length - 1]?.[0]).toBe(
    "/api/recipes/r/promote-group/preview",
  );
  expect(writes[writes.length - 1]?.[1]).toMatchObject({ base_revision: "r2" });
  expect(screen.getByRole("heading", { name: "Edit recipe" })).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Preview promotion" }),
  ).toBeEnabled();
});

test.each([
  [
    "another account signs in",
    async (saved: object) => {
      sessionStorage.setItem("platform-token", "bob");
      return { ok: true, json: async () => saved };
    },
  ],
  [
    "the session is refused",
    async () => ({
      ok: false,
      status: 401,
      json: async () => ({ detail: "Sign in required" }),
    }),
  ],
])(
  "save-first stops before the preview when %s during the save",
  async (_, answer) => {
    sessionStorage.setItem("platform-token", "alice");
    const document = {
      version: 1,
      title: "Lasagna",
      ingredients: [],
      instruction_groups: [{ id: "g", title: "Make the sauce" }],
      steps: [{ id: "step", text: "Simmer.", group: "g" }],
    };
    const recipe = { id: "r", revision_id: "r1", number: 1, document };
    const paths: string[] = [];
    stubFetch(
      vi.fn(async (path: string, init: RequestInit) => {
        paths.push(path);
        let data: unknown = { recipes: [summarized(recipe)] };
        if (init.method === "PUT")
          return answer({ ...recipe, revision_id: "r2", number: 2 });
        if (path === "/api/recipes/r") data = recipe;
        else if (path.endsWith("/dependencies")) data = {};
        return { ok: true, json: async () => data };
      }),
    );
    const user = userEvent.setup();
    render(<App />);
    await openRecipes(user);
    await user.click(await screen.findByRole("link", { name: "Lasagna" }));
    await user.click(
      await screen.findByRole("button", { name: /Edit recipe/ }),
    );
    await user.type(screen.getByLabelText("Title"), " bake");
    await user.click(screen.getByRole("button", { name: "Promote a group" }));
    await user.click(screen.getByLabelText("Steps: Make the sauce"));
    await user.type(screen.getByLabelText("Amount this recipe takes"), "400");
    await user.type(screen.getByLabelText("Unit this recipe takes"), "g");

    await user.click(
      screen.getByRole("button", { name: "Save changes and preview" }),
    );
    await act(async () => {});

    expect(paths.filter((path) => path.endsWith("/preview"))).toEqual([]);
    expect(paths.filter((path) => path === "/api/recipes/r")).toHaveLength(2);
  },
);

test("signing out clears the transcript and the image", async () => {
  sessionStorage.setItem("platform-token", "alice");
  const source = {
    id: "s",
    state: "review",
    version: 1,
    attribution: null,
    captured_at: "2026-12-21T10:00:00Z",
    recipe_id: null,
    recipe_removed: false,
    transcript_id: "t",
    origin: null,
    approved_version: null,
    recognition: null,
    local: {
      configured: false,
      images: false,
      destination: null,
      reason: "Local AI is not configured",
      can_recognize: false,
      worker: { alive: false },
    },
  };
  const reading = {
    document: { title: "", ingredients: [], steps: [] },
    unassigned: [],
    warnings: [],
  };
  const answers: Record<string, unknown> = {
    "/api/recipe-summaries": { recipes: [] },
    "/api/image-sources": { image_sources: [source] },
    "/api/image-sources/s": source,
    "/api/image-sources/s/transcript": { version: 1, text: "", reading },
    "/api/logout": { ok: true },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () => answers[url],
      blob: async () => new Blob(["private"]),
    })),
  );
  const revoke = vi.fn();
  Object.assign(URL, {
    createObjectURL: () => "blob:private",
    revokeObjectURL: revoke,
  });
  const user = userEvent.setup();
  render(<App />);
  await user.click(
    screen.getByRole("button", { name: "Recipe from an image" }),
  );
  await user.click(
    await screen.findByRole("button", { name: /No attribution/ }),
  );
  await user.type(
    await screen.findByLabelText("Transcription"),
    "Private soup",
  );
  expect(JSON.stringify({ ...sessionStorage })).toContain("Private soup");
  await signOut(user);
  await screen.findByLabelText("Username");
  expect(screen.queryByRole("img")).toBeNull();
  expect(revoke).toHaveBeenCalledWith("blob:private");
  expect(JSON.stringify({ ...sessionStorage })).toBe("{}");
});

test("signing out clears the pasted response", async () => {
  sessionStorage.setItem("platform-token", "alice");
  const recipe = {
    id: "r",
    revision_id: "v",
    number: 1,
    document: { version: 1, title: "Private soup", ingredients: [], steps: [] },
  };
  const exchange = {
    id: "e",
    purpose: "engineering",
    base_revision: "v",
    stale: false,
    state: "exported",
    draft_response: null,
    draft_format: null,
    conversion_id: null,
    prompt_sha256: "d",
  };
  const answers: Record<string, unknown> = {
    "/api/preferences/interface": { version: 1, mode: "dev" },
    "/api/recipe-summaries": { recipes: [summarized(recipe)] },
    "/api/recipes/r": recipe,
    "/api/recipes/r/engineering-conversions": { engineering_conversions: [] },
    "/api/recipes/r/prompt-exchanges": { prompt_exchanges: [exchange] },
    "/api/logout": { ok: true },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () => answers[url] ?? [],
    })),
  );
  const user = userEvent.setup();
  render(<App />);
  await openRecipes(user);
  await user.click(await screen.findByRole("link", { name: "Private soup" }));
  await user.click(
    await screen.findByRole("button", { name: "Convert to engineering" }),
  );
  await user.type(
    await screen.findByLabelText("Pasted response"),
    "Private answer",
  );
  await user.type(
    screen.getByLabelText("Instructions for the tool (optional)"),
    "Private note",
  );
  expect(JSON.stringify({ ...sessionStorage })).toContain("Private answer");
  await signOut(user);
  await screen.findByLabelText("Username");
  expect(JSON.stringify({ ...sessionStorage })).toBe("{}");
});

test("signing out from food stock signs the next person in to their own", async () => {
  sessionStorage.setItem("platform-token", "alice");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        url === "/api/login"
          ? { token: "bob" }
          : url === "/api/logout"
            ? { ok: true }
            : url.startsWith("/api/stock")
              ? { foods: [] }
              : { recipes: [] },
    })),
  );
  const user = userEvent.setup();
  render(<App />);
  await openRecipes(user);
  await user.click(await screen.findByRole("link", { name: "Stock" }));
  await signOut(user);
  await user.type(await screen.findByLabelText("Username"), "bob");
  await user.type(screen.getByLabelText("Password"), "password123");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  await user.click(await screen.findByRole("link", { name: "Stock" }));
  expect(
    await screen.findByRole("region", { name: "Food stock" }),
  ).toBeVisible();
});

test("signing out discards an unsaved diagram arrangement", async () => {
  const recipe = {
    id: "r1",
    revision_id: "rev1",
    number: 1,
    document: pancakes(),
  };
  const writes: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const reply = (body: unknown) => ({
      ok: true,
      status: 200,
      json: async () => body,
    });
    if (init.method === "PUT") writes.push(url);
    if (url.endsWith("/api/login")) return reply({ token: "alice" });
    if (url.endsWith("/api/recipe-summaries"))
      return reply({ recipes: [summarized(recipe)] });
    if (url.endsWith("/api/recipes/r1")) return reply(recipe);
    if (url.endsWith("/preferences/display"))
      return reply({ mode: "original" });
    if (url.includes("/preferences/recipe-view"))
      return reply({
        version: 1,
        format: "engineering",
        recipe_id: "r1",
        recipe_override: null,
        effective: "engineering",
      });
    if (url.includes("/preferences/diagram-layout"))
      return reply({
        recipe_id: "r1",
        version: 0,
        source_revision: null,
        rows: [],
        widths: {},
        labels: {},
      });
    if (url.endsWith("/cooking-plan"))
      return reply({ revision_id: "rev1", requirements: [] });
    return reply({ ok: true });
  });
  const user = userEvent.setup();
  render(<App />);
  async function open() {
    await user.type(screen.getByLabelText("Username"), "alice");
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await user.click(await screen.findByRole("link", { name: "Pancakes" }));
    await user.click(
      await screen.findByRole("button", { name: "Diagram options" }),
    );
    await user.click(screen.getByRole("button", { name: "Adjust layout" }));
  }
  await open();
  await user.click(
    await screen.findByRole("button", { name: "Move branch Whisk dry up" }),
  );
  expect(screen.getByText(/Layout changes are not saved/)).toBeInTheDocument();
  await signOut(user);
  await open();
  await screen.findByRole("button", { name: "Move branch Whisk dry up" });
  expect(screen.queryByText(/Layout changes are not saved/)).toBeNull();
  expect(writes).toEqual([]);
});

test("a moved connection survives a conflict and is cleared by signing out", async () => {
  sessionStorage.setItem("platform-token", "alice");
  const recipe = (revision_id: string, number: number) => ({
    id: "r1",
    revision_id,
    number,
    document: carbonara(),
  });
  const sent: Array<{ base_revision: string; document: Document }> = [];
  stubFetch(async (url: string, init: RequestInit = {}) => {
    const reply = (body: unknown, status = 200) => ({
      ok: status < 400,
      status,
      json: async () => body,
    });
    if (url.endsWith("/preferences/display"))
      return reply({ mode: "original" });
    if (url.includes("/preferences/recipe-view"))
      return reply({
        version: 0,
        format: "traditional",
        recipe_id: "r1",
        recipe_override: null,
        effective: "traditional",
      });
    if (url.endsWith("/api/recipe-summaries"))
      return reply({ recipes: [summarized(recipe("rev1", 1))] });
    if (init.method === "PUT") {
      sent.push(JSON.parse(String(init.body)));
      return reply({ detail: { code: "recipe_changed" } }, 409);
    }
    if (url.endsWith("/api/recipes/r1"))
      return reply(recipe(sent.length ? "rev2" : "rev1", sent.length ? 2 : 1));
    return reply({ ok: true });
  });
  const user = userEvent.setup();
  render(<App />);
  await openRecipes(user);
  await user.click(await screen.findByRole("link", { name: "Carbonara" }));
  // Reading mode offers no connection edits.
  await screen.findByRole("button", { name: "Edit recipe" });
  expect(screen.queryByRole("region", { name: "Edit connections" })).toBeNull();
  expect(screen.queryByLabelText("Connection source")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Edit recipe" }));
  await user.selectOptions(
    screen.getByLabelText("Connection source"),
    "Move Pasta water from Loosen yolks",
  );
  await user.selectOptions(
    screen.getByLabelText("Connection target"),
    "Finish pasta",
  );
  await user.click(screen.getByRole("button", { name: "Apply connection" }));
  await user.click(screen.getByRole("button", { name: "Save recipe" }));
  await user.click(
    await screen.findByRole("button", {
      name: "Keep my draft against this revision",
    }),
  );
  await user.click(screen.getByRole("button", { name: "Save recipe" }));
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[1].base_revision).toBe("rev2");
  const finish = sent[1].document.engineering!.actions.find(
    (a) => a.id === "finish",
  )!;
  expect(finish.inputs).toContainEqual({
    source: "output",
    source_id: "water",
    quantity: "150",
  });
  expect(JSON.stringify({ ...sessionStorage })).toContain("water");
  await signOut(user);
  expect(JSON.stringify({ ...sessionStorage })).not.toContain("water");
});

test("saving a recipe archived elsewhere gives the reason, not a newer revision", async () => {
  sessionStorage.setItem("platform-token", "alice");
  const recipe = {
    id: "r1",
    revision_id: "rev1",
    number: 1,
    document: carbonara(),
  };
  stubFetch(async (url: string, init: RequestInit = {}) => {
    const reply = (body: unknown, status = 200) => ({
      ok: status < 400,
      status,
      json: async () => body,
    });
    if (url.endsWith("/preferences/display"))
      return reply({ mode: "original" });
    if (url.includes("/preferences/recipe-view"))
      return reply({
        version: 0,
        format: "traditional",
        recipe_id: "r1",
        recipe_override: null,
        effective: "traditional",
      });
    if (url.endsWith("/api/recipe-summaries"))
      return reply({ recipes: [summarized(recipe)] });
    if (init.method === "PUT")
      return reply(
        {
          detail: {
            code: "recipe_archived",
            message: "Unarchive the recipe before editing",
          },
        },
        409,
      );
    if (url.endsWith("/api/recipes/r1")) return reply(recipe);
    return reply({ ok: true });
  });
  const user = userEvent.setup();
  render(<App />);
  await openRecipes(user);
  await user.click(await screen.findByRole("link", { name: "Carbonara" }));
  await user.click(await screen.findByRole("button", { name: "Edit recipe" }));
  await user.click(screen.getByRole("button", { name: "Save recipe" }));
  expect(
    await screen.findByText("Unarchive the recipe before editing"),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", {
      name: "Keep my draft against this revision",
    }),
  ).toBeNull();
  expect(screen.getByRole("button", { name: "Save recipe" })).toBeEnabled();
});

test.each(["new", "existing"])(
  "cancelling cannot lose track of a save on its way (%s recipe)",
  async (kind) => {
    sessionStorage.setItem("platform-token", "alice");
    const soup = {
      id: "r",
      revision_id: "rev1",
      number: 1,
      document: { version: 1, title: "Soup", ingredients: [], steps: [] },
    };
    let library = kind === "new" ? [] : [soup];
    let answer!: () => void;
    stubFetch(async (url: string, init: RequestInit) => {
      const reply = (body: unknown) => ({ ok: true, json: async () => body });
      if (init.method === "PUT" || init.method === "POST") {
        const { document } = JSON.parse(String(init.body)) as typeof soup;
        const saved = { ...soup, revision_id: "rev2", number: 2, document };
        library = [saved];
        await new Promise<void>((resolve) => (answer = resolve));
        return reply(saved);
      }
      if (url.endsWith("/preferences/display"))
        return reply({ mode: "original" });
      if (url.endsWith("/dependencies")) return reply({});
      if (url.endsWith("/recipe-summaries"))
        return reply({ recipes: library.map((each) => summarized(each)) });
      if (url.endsWith("/recipes/r")) return reply(library[0]);
      return reply([]);
    });
    const user = userEvent.setup();
    render(<App />);
    if (kind === "existing") await openForEditing(user);
    else {
      await openRecipes(user);
      await user.click(
        await screen.findByRole("button", { name: "New recipe" }),
      );
    }
    await user.type(screen.getByLabelText("Title"), " verde");
    await user.click(screen.getByRole("button", { name: "Save recipe" }));
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(cancel).toBeDisabled();
    await user.click(cancel);
    answer();
    // The page shows what was saved, and so does the library.
    expect(await screen.findByText("Revision 2")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Library" }));
    expect(await screen.findByRole("link", { name: /verde$/ })).toBeVisible();
  },
);

/** A signed-in cook with one saved dinner on screen, opened to read. */
async function openDinner(routes: Record<string, unknown> = {}) {
  forgetMealDrafts();
  sessionStorage.setItem("platform-token", "alice");
  const saved = {
    id: "a",
    recipe_id: "steak",
    revision_id: "steak-1",
    included: true,
    factor: "4",
    selections: {},
    component_choices: [],
  };
  const revision = { revision_id: "steak-1", number: 1, title: "Steak" };
  const review = (body: Record<string, unknown>) => ({
    multiplier: "1",
    ready: true,
    dishes: ((body.dishes as Array<typeof saved>) ?? [saved]).map((dish) => ({
      ...dish,
      effective_factor: dish.factor,
      flags: [],
      reviewed: revision,
      current: revision,
      requirements: [],
      incompatible: [],
      incompatible_components: [],
    })),
  });
  const list = {
    id: "list",
    recipe_id: null,
    revision_id: null,
    plan_version: null,
    version: 1,
    created_at: "2026-12-23T10:00:00Z",
    meal: {
      id: "dinner",
      version: 1,
      name: "Steak dinner",
      multiplier: "1",
      dishes: [{ ...saved, position: 1 }],
      recipes: [{ recipe_id: "steak", ...revision }],
    },
    lines: [
      {
        id: "butter",
        food_id: "food:butter",
        food: "Butter",
        original: "10 g butter",
        unit: "g",
        shortfall: "30",
        package_size: null,
        packages: null,
        purchase_amount: "30",
        default_version: 0,
        tracking: "quantity",
        selected: false,
        optional: false,
        estimated: false,
        uncertain: false,
        contributions: [],
      },
    ],
  };
  const calls = serve({
    "GET /recipes": { recipes: [] },
    "GET /meals": {
      meals: [
        { id: "dinner", version: 1, name: "Steak dinner", dish_count: 1 },
      ],
    },
    "GET /groceries?kind=meal": { grocery_lists: [] },
    "POST /meals/groceries": list,
    "GET /meals/dinner": {
      ...review({}),
      id: "dinner",
      version: 1,
      name: "Steak dinner",
    },
    "POST /meals/review": review,
    "POST /meals/preview": (body: { dishes: Array<typeof saved> }) => ({
      ...review(body),
      plan: planOf(
        body.dishes.map((dish) =>
          dishOf(
            dish.id,
            recipeOf("Steak", { butter: "10 g butter" }, ["Sear"]),
            dish.factor,
          ),
        ),
      ),
      preview_digest: "digest",
    }),
    "GET /preferences/recipe-view": { version: 0, format: "engineering" },
    "GET /preferences/kitchen-view": {
      version: 0,
      density: "comfortable",
      text_size: 100,
      theme: "device",
      monochrome: false,
    },
    ...routes,
  });
  const user = userEvent.setup();
  render(<App />);
  const click = (name: string | RegExp) =>
    user.click(screen.getByRole("button", { name }));
  await user.click(await screen.findByRole("link", { name: "Meals" }));
  await user.click(
    await screen.findByRole("button", { name: /^Steak dinner/ }),
  );
  await screen.findByText("Ready to use.");
  return { user, click, calls };
}
const read = async (click: (name: string) => Promise<void>) => {
  await click("Read the meal");
  await screen.findByRole("table");
};
/** A device that grants the wake lock, and counts those still held. */
function wakeLock() {
  const wake = { held: 0 };
  vi.stubGlobal("navigator", {
    onLine: true,
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    clipboard: navigator.clipboard,
    wakeLock: {
      async request() {
        wake.held++;
        return {
          released: false,
          addEventListener: () => undefined,
          release: async () => void wake.held--,
        };
      },
    },
  });
  return wake;
}
const kitchenButton = () =>
  screen.queryByRole("button", { name: "Kitchen view" });

test("kitchen view for a meal needs it open to read, names it and hides its controls", async () => {
  const { click } = await openDinner();
  expect(kitchenButton()).toBeNull();
  await read(click);
  await click("Kitchen view");
  expect(screen.getByRole("heading", { name: "Steak dinner" })).toBeVisible();
  expect(
    screen.getByRole("list", { name: "Planned amounts" }),
  ).toHaveTextContent("dish 1: Steak · 4×");
  const left = screen
    .getAllByRole("button")
    .filter((b) => !b.closest(".print-controls, article, table"))
    .map((b) => b.textContent);
  expect(left).toEqual([
    "Exit kitchen view",
    "Fullscreen",
    "Keep screen awake",
    "Comfortable",
    "Compact",
    "100%",
    "125%",
    "150%",
    "200%",
    "Same as device",
    "Light",
    "Dark",
    "Monochrome",
    "Traditional",
    "Engineering",
    "Auto",
    "Table",
    "Vertical",
    "Show availability",
  ]);
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();

  await click("Exit kitchen view");
  expect(kitchenButton()).toHaveFocus();
  await click("Read the meal");
  expect(kitchenButton()).toBeNull();
  // Opening it again does not bring kitchen view back.
  await read(click);
  expect(screen.getByRole("button", { name: "Save meal" })).toBeVisible();
});

test("leaving kitchen view keeps portion and grocery edits", async () => {
  const { user, click } = await openDinner();
  await user.type(
    screen.getByLabelText("Factor for dish 1: Steak"),
    "{Backspace}6",
  );
  await click("Show totals");
  const create = screen.getByRole("button", { name: "Create grocery list" });
  await waitFor(() => expect(create).toBeEnabled());
  await user.click(create);
  const bought = await screen.findByLabelText(/^Purchase amount/);
  await user.type(bought, "5");
  await read(click);
  await click("Kitchen view");
  expect(bought).not.toBeVisible();
  await click("Exit kitchen view");
  expect(screen.getByLabelText("Factor for dish 1: Steak")).toHaveValue("6");
  expect(screen.getByLabelText(/^Purchase amount/)).toBe(bought);
  expect(bought).toHaveValue("305");
});

test.each([
  ["a late Start", { id: "cooking" }],
  ["an expired session", refuse(401)],
])(
  "%s closes a meal's kitchen view and releases the lock",
  async (_, answer) => {
    const wake = wakeLock();
    let release = (_reply: unknown) => {};
    const { user, click } = await openDinner({
      "POST /cook-sessions": () =>
        new Promise((resolve) => {
          release = resolve;
        }),
      "GET /cook-sessions/cooking": () => new Promise(() => {}),
    });
    await click("Show totals");
    const start = screen.getByRole("button", { name: "Start cooking" });
    await waitFor(() => expect(start).toBeEnabled());
    await user.click(start);
    await read(click);
    await click("Kitchen view");
    await user.click(
      await screen.findByRole("button", { name: "Keep screen awake" }),
    );
    await screen.findByText("The screen is staying awake.");
    expect(wake.held).toBe(1);
    await act(async () => release(answer));
    await waitFor(() => expect(wake.held).toBe(0));
    expect(screen.queryByRole("button", { name: /kitchen view/i })).toBeNull();
    expect(document.documentElement.dataset.kitchen).toBeUndefined();
  },
);

test("a meal's kitchen view explains missing fullscreen and wake lock", async () => {
  const { click } = await openDinner();
  await read(click);
  await click("Kitchen view");
  expect(
    screen.getByText("This browser cannot keep the screen awake."),
  ).toBeVisible();
  expect(
    screen.getByText(/^This browser cannot show fullscreen/),
  ).toBeVisible();
  expect(
    within(screen.getByRole("region", { name: "Meal to read" })).getByRole(
      "table",
    ),
  ).toBeVisible();
});

const REFUSED = "Insert or cancel the pasted lines before saving.";
/** Opens the editor on a saved carbonara, or on a new recipe. Returns the documents sent. */
async function editing(
  user: ReturnType<typeof userEvent.setup>,
  saved?: Document,
  routes: Record<string, unknown> = {},
) {
  startSignIn("alice");
  const recipe = { id: "r1", revision_id: "v1", number: 1, document: saved };
  const writes: Document[] = [];
  const write = (body: Record<string, unknown>) => {
    const document = body.document as Document;
    writes.push(document);
    return { ...recipe, revision_id: "v2", number: 2, document };
  };
  serve({
    "GET /recipe-summaries": {
      recipes: saved ? [summarized({ ...recipe, document: saved })] : [],
    },
    "GET /recipes/r1": recipe,
    "PUT /recipes/r1": write,
    "POST /recipes": write,
    ...routes,
  });
  render(<App />);
  await openRecipes(user);
  if (!saved)
    await user.click(await screen.findByRole("button", { name: "New recipe" }));
  else {
    await user.click(await screen.findByRole("link", { name: saved.title }));
    await user.click(
      await screen.findByRole("button", { name: "Edit recipe" }),
    );
  }
  return writes;
}

test.each([
  ["ingredients", "2 lemons\n1 cup sugar", ["2 lemons", "1 cup sugar"]],
  ["steps", "Squeeze\n\nServe", ["Squeeze", "Serve"]],
] as const)("saving waits for pasted %s", async (field, text, expected) => {
  const user = userEvent.setup();
  const writes = await editing(user);
  const press = (name: string) =>
    user.click(screen.getByRole("button", { name }));
  await user.type(screen.getByLabelText("Title"), "Lemonade");
  await press("Paste " + field);
  await user.click(screen.getByLabelText("One item per line"));
  await user.paste(text);

  await press("Save recipe");
  expect(await screen.findByRole("alert")).toHaveTextContent(REFUSED);
  await user.type(screen.getByLabelText("Title"), "{Enter}");
  expect(await screen.findByRole("alert")).toHaveTextContent(REFUSED);
  expect(writes).toEqual([]);
  expect(screen.getByLabelText("One item per line")).toHaveValue(text);

  await press("Insert lines");
  await press("Save recipe");
  await screen.findByRole("heading", { name: "Lemonade" });
  expect(screen.queryByText(REFUSED)).toBeNull();
  expect(writes).toHaveLength(1);
  expect(writes[0][field].map((line) => line.text)).toEqual(expected);
});

test.each([
  ["a blank paste box", " {Enter} ", null],
  ["a cancelled paste", "2 lemons", "Cancel paste"],
])("%s does not hold up saving", async (_, text, then) => {
  const user = userEvent.setup();
  const writes = await editing(user);
  await user.type(screen.getByLabelText("Title"), "Lemonade");
  await user.click(screen.getByRole("button", { name: "Paste ingredients" }));
  await user.type(screen.getByLabelText("One item per line"), text);
  if (then) await user.click(screen.getByRole("button", { name: then }));
  await user.click(screen.getByRole("button", { name: "Save recipe" }));
  await screen.findByRole("heading", { name: "Lemonade" });
  expect(writes.map((document) => document.ingredients)).toEqual([[]]);
});

test("cancelling the editor leaves with text in the paste box", async () => {
  const user = userEvent.setup();
  const writes = await editing(user, carbonara());
  await user.click(screen.getByRole("button", { name: "Paste ingredients" }));
  await user.type(screen.getByLabelText("One item per line"), "2 lemons");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await user.click(await screen.findByRole("button", { name: "Edit recipe" }));
  expect(screen.queryByLabelText("One item per line")).toBeNull();
  expect(screen.queryByText("2 lemons")).toBeNull();
  expect(writes).toEqual([]);
});

test("saving to preview a promotion waits for pasted lines", async () => {
  const user = userEvent.setup();
  const writes = await editing(user, {
    version: 1,
    title: "Lasagna",
    ingredients: [],
    instruction_groups: [{ id: "g", title: "Make the sauce" }],
    steps: [{ id: "step", text: "Simmer.", group: "g" }],
  });
  await user.type(screen.getByLabelText("Title"), " bake");
  await user.click(screen.getByRole("button", { name: "Promote a group" }));
  await user.click(screen.getByLabelText("Steps: Make the sauce"));
  await user.type(screen.getByLabelText("Amount this recipe takes"), "400");
  await user.type(screen.getByLabelText("Unit this recipe takes"), "g");
  await user.click(screen.getByRole("button", { name: "Paste steps" }));
  await user.type(screen.getByLabelText("One item per line"), "Serve");
  await user.click(
    screen.getByRole("button", { name: "Save changes and preview" }),
  );
  expect(await screen.findByText(REFUSED)).toBeVisible();
  expect(writes).toEqual([]);
  expect(screen.getByLabelText("One item per line")).toHaveValue("Serve");
  expect(screen.getByLabelText("Steps: Make the sauce")).toBeChecked();
});

const EVIDENCE = "Unresolved evidence (one item per line)";
/** Opens a saved lasagna with its sauce chosen for promotion and nothing else changed. */
async function promoting(user: ReturnType<typeof userEvent.setup>) {
  const document: Document = {
    version: 1,
    title: "Lasagna",
    ingredients: [
      {
        id: "salt",
        text: "Salt",
        interpretation: { requirements: [], unresolved: ["Salt"] },
      },
    ],
    instruction_groups: [{ id: "g", title: "Make the sauce" }],
    steps: [{ id: "step", text: "Simmer.", group: "g" }],
  };
  const preview = vi.fn(() => ({
    child_document: { ...document, title: "Make the sauce" },
    parent_document: { ...document, steps: [] },
    crossings: [],
    preview_digest: "digest",
  }));
  const promote = vi.fn(() => ({ id: "r1" }));
  const writes = await editing(user, document, {
    "POST /recipes/r1/promote-group/preview": preview,
    "POST /recipes/r1/promote-group": promote,
  });
  const press = (name: string) =>
    user.click(screen.getByRole("button", { name }));
  await press("Promote a group");
  await user.click(screen.getByLabelText("Steps: Make the sauce"));
  await user.type(screen.getByLabelText("Amount this recipe takes"), "400");
  await user.type(screen.getByLabelText("Unit this recipe takes"), "g");
  return {
    press,
    writes,
    promote,
    async preview() {
      await press("Preview promotion");
      await screen.findByRole("region", { name: "Proposed recipe" });
    },
    async paste(text: string) {
      await press("Paste ingredients");
      await user.type(screen.getByLabelText("One item per line"), text);
    },
    async review() {
      await press("Review interpretation");
      await user.type(await screen.findByLabelText(EVIDENCE), " to taste");
    },
  };
}

test.each([
  ["pasted lines", "before"],
  ["pasted lines", "after"],
  ["an open ingredient review", "before"],
  ["an open ingredient review", "after"],
])("promoting waits for %s typed %s the preview", async (what, when) => {
  const user = userEvent.setup();
  const pasting = what === "pasted lines";
  const page = await promoting(user);
  const type = () => (pasting ? page.paste("2 lemons") : page.review());
  if (when === "before") await type();
  await page.preview();
  if (when === "after") await type();

  await page.press("Promote group");
  const refused = pasting
    ? REFUSED
    : "Apply or cancel the open ingredient review before saving.";
  expect(await screen.findByText(refused)).toBeVisible();
  expect(page.promote).not.toHaveBeenCalled();
  expect(page.writes).toEqual([]);
  if (pasting)
    expect(screen.getByLabelText("One item per line")).toHaveValue("2 lemons");
  else expect(screen.getByLabelText(EVIDENCE)).toHaveValue("Salt to taste");
  expect(screen.getByLabelText("Steps: Make the sauce")).toBeChecked();

  // Once cancelled, the promotion on screen can go ahead.
  await page.press(pasting ? "Cancel paste" : "Cancel review");
  await page.press("Promote group");
  await screen.findByText("Group promoted into a linked recipe.");
  expect(screen.queryByText(refused)).toBeNull();
  expect(page.promote).toHaveBeenCalledOnce();
});

test("inserting the pasted lines lets a promotion save and go ahead", async () => {
  const user = userEvent.setup();
  const page = await promoting(user);
  await page.preview();
  await page.paste("2 lemons");
  await page.press("Promote group");
  await screen.findByText(REFUSED);
  await page.press("Insert lines");
  await page.press("Save changes and preview");
  await screen.findByRole("region", { name: "Proposed recipe" });
  expect(page.writes[0].ingredients.map((line) => line.text)).toEqual([
    "Salt",
    "2 lemons",
  ]);
  await page.press("Promote group");
  await screen.findByText("Group promoted into a linked recipe.");
  expect(page.promote).toHaveBeenCalledOnce();
});

test("a blank paste box does not hold up a promotion", async () => {
  const user = userEvent.setup();
  const page = await promoting(user);
  await page.paste(" {Enter} ");
  await page.preview();
  await page.press("Promote group");
  await screen.findByText("Group promoted into a linked recipe.");
  expect(page.promote).toHaveBeenCalledOnce();
});

test("a reference typed with Enter stays in the editor until it is saved", async () => {
  const user = userEvent.setup();
  const writes = await editing(user, carbonara());
  const reference = screen.getAllByLabelText("reference")[1];
  await user.clear(reference);
  await user.type(reference, "ZZ{Enter}");
  expect(screen.getByRole("heading", { name: "Edit recipe" })).toBeVisible();
  expect(writes).toEqual([]);
  expect(screen.getByLabelText("Step 2")).toHaveValue(
    "Loosen the yolks with [ZZ].",
  );
  await user.click(screen.getByRole("button", { name: "Save recipe" }));
  await screen.findByRole("button", { name: "Edit recipe" });
  expect(writes).toHaveLength(1);
  const [boil, loosen] = writes[0].engineering!.actions;
  expect(boil.outputs[1].reference).toBe("ZZ");
  expect(loosen.inputs[1].reference).toBe("ZZ");
  expect(writes[0].steps[0].text).toBe(
    "Boil the spaghetti. Reserve pasta water [ZZ].",
  );
});

const SHARED = "stockpot.sign-in";
const inTab = () => ({ ...sessionStorage });
/** Types into a new recipe, which leaves a private draft in this tab. */
async function draftSoup(user: ReturnType<typeof userEvent.setup>) {
  await openRecipes(user);
  await user.click(screen.getByRole("button", { name: "New recipe" }));
  await typeSoup(user);
}
async function typeSoup(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText("Title"), "Private soup");
  expect(JSON.stringify(inTab())).toContain("Private soup");
}

test("a tab that missed a change of person starts clean", async () => {
  startSignIn("alice");
  const calls = serve({ "GET /recipe-summaries": { recipes: [] } });
  const user = userEvent.setup();
  const first = render(<App />);
  // Frozen while another tab changed person, then shown again.
  for (const [next, shown] of [
    ["bob", "Save recipe"],
    [null, "Sign in"],
  ] as const) {
    await draftSoup(user);
    if (next) localStorage.setItem(SHARED, next);
    else localStorage.removeItem(SHARED);
    window.dispatchEvent(new Event("pageshow"));
    // Without waiting, because a press could come at once.
    expect(screen.queryByDisplayValue("Private soup")).toBeNull();
    expect(JSON.stringify(inTab())).not.toContain("Private soup");
    expect(tabToken()).toBe(next);
    expect(await screen.findByRole("button", { name: shown })).toBeEnabled();
    expect(screen.queryByDisplayValue("Private soup")).toBeNull();
  }
  // Closed meanwhile, then reopened with its old tab storage.
  first.unmount();
  startSignIn("alice");
  const second = render(<App />);
  // The address of the new recipe stayed.
  await typeSoup(user);
  const kept = inTab();
  second.unmount();
  localStorage.setItem(SHARED, "bob");
  Object.entries(kept).forEach(([k, v]) => sessionStorage.setItem(k, v));
  render(<App />);
  expect(screen.queryByDisplayValue("Private soup")).toBeNull();
  expect(await screen.findByLabelText("Title")).toHaveValue("");
  expect(tabToken()).toBe("bob");
  expect(calls.every(({ method }) => method === "GET")).toBe(true);
});

test("a renewal keeps unsaved edits", async () => {
  startSignIn("alice");
  vi.stubGlobal("fetch", vi.fn());
  const user = userEvent.setup();
  render(<App />);
  await draftSoup(user);
  // The server renews the same token, so nothing changes hands.
  for (const name of ["storage", "pageshow", "focus"])
    window.dispatchEvent(new Event(name));
  expect(screen.getByLabelText("Title")).toHaveValue("Private soup");
});

test("a request of the previous person does not hold up the next", async () => {
  startSignIn("alice");
  const fetchMock = vi.fn(() => new Promise(() => {}));
  stubFetch(fetchMock);
  render(<App />);
  await screen.findByText("Loading your recipes…");
  expect(fetchMock).toHaveBeenCalledTimes(1);
  localStorage.setItem(SHARED, "bob");
  act(() => void window.dispatchEvent(new Event("storage")));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
});

test("a join code registers without the registration code, also with Enter", async () => {
  const calls = serve({
    "POST /register": inTurn(
      refuse(403, { code: "invalid_join_code", message: "Not accepted" }),
      { token: "carol" },
    ),
    "GET /recipe-summaries": { recipes: [] },
  });
  sessionStorage.clear();
  const user = userEvent.setup();
  render(<App />);
  await user.type(screen.getByLabelText("Username"), "carol");
  await user.type(screen.getByLabelText("Password"), "password123");
  await user.type(screen.getByLabelText("Join code"), "7k3m-q9zt{Enter}");
  expect(await screen.findByRole("alert")).toHaveTextContent("Not accepted");
  expect(screen.getByLabelText("Username")).toHaveValue("carol");
  expect(screen.getByLabelText("Join code")).toHaveValue("7k3m-q9zt");
  await user.click(screen.getByRole("button", { name: "Register" }));
  await screen.findByRole("button", { name: "New recipe" });
  expect(calls[1].body).toEqual({
    username: "carol",
    password: "password123",
    join_code: "7k3m-q9zt",
  });
  expect(localStorage.getItem(SHARED)).toBe("carol");
});

test("signing out clears this browser before the server answers", async () => {
  startSignIn("alice");
  let answer: (value: unknown) => void = () => {};
  const fetchMock = vi.fn(() => new Promise((resolve) => (answer = resolve)));
  stubFetch(fetchMock);
  const user = userEvent.setup();
  render(<App />);
  await draftSoup(user);
  await signOut(user);
  expect(sessionStorage).toHaveLength(0);
  expect(localStorage).toHaveLength(0);
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/logout",
    expect.objectContaining({ headers: { Authorization: "Bearer alice" } }),
  );
  await user.type(screen.getByLabelText("Username"), "bob");
  await act(async () => answer({ ok: false }));
  expect(screen.getByRole("alert")).toHaveTextContent("could not be confirmed");
  expect(screen.getByLabelText("Username")).toHaveValue("bob");
});
