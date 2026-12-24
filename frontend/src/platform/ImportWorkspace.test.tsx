import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { inTurn, lost, refuse, renderPanel, sent, serve } from "./fakeServer";
import { ImportWorkspace } from "./ImportWorkspace";
import { readPrivateDraft, writePrivateDraft } from "./draftStorage";
import {
  canonicalizeDraftGroups,
  originHeader,
  reconcileDraftWithLatest,
} from "./api";

// The panel reads on its own and has its own tests.
vi.mock("./LocalCheckPanel", () => ({ LocalCheckPanel: () => null }));

const LOAD = "GET /imports/import";
const SAVE = "PUT /imports/import";

test("a stale review keeps edits and offers the latest revision", async () => {
  const draft = {
    id: "import",
    state: "review",
    draft_id: "one",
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
  serve({
    [LOAD]: inTurn(draft, {
      ...draft,
      draft_id: "two",
      document: { ...draft.document, title: "Other soup" },
    }),
    [SAVE]: refuse(409, { code: "import_changed", message: "Conflict" }),
  });
  const user = userEvent.setup();
  renderPanel(<ImportWorkspace onClose={() => {}} initialId="import" />);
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
  const document = { version: 1, title: "Soup", ingredients: [], steps: [] };
  const draft = {
    id: "import",
    state: "review",
    draft_id: "one",
    recipe_id: null,
    document,
    original_document: document,
    source: { digest: "digest", origin: null },
    evidence: { spans: [], warnings: [] },
  };
  let finish!: (value: unknown) => void;
  const calls = serve({
    [LOAD]: draft,
    [SAVE]: () => new Promise((resolve) => (finish = resolve)),
  });
  const user = userEvent.setup();
  renderPanel(<ImportWorkspace onClose={() => {}} initialId="import" />);
  const title = await screen.findByLabelText("Reviewed title");
  await user.clear(title);
  await user.type(title, "Alice soup");
  await user.click(
    screen.getByRole("button", { name: "Save review corrections" }),
  );
  await waitFor(() => expect(calls).toHaveLength(2));
  sessionStorage.setItem("platform-token", "bob");
  writePrivateDraft("import:import", "one", "bob", {
    document: { ...document, title: "Bob soup" },
    pending: null,
  });
  await act(async () => finish({ ...draft, draft_id: "two" }));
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
    draft_id: "one",
    recipe_id: null,
    document: initialDoc,
    original_document: initialDoc,
    source: { digest: "digest", origin: null },
    evidence: { spans: [], warnings: [] },
  };
  const calls = serve({
    [LOAD]: inTurn(draft, { ...draft, draft_id: "two", document: latestDoc }),
    [SAVE]: inTurn(
      refuse(409, { code: "import_changed", message: "Conflict" }),
      ({ document }: { document: unknown }) => ({
        ...draft,
        draft_id: "three",
        document,
      }),
    ),
  });
  const user = userEvent.setup();
  renderPanel(<ImportWorkspace onClose={() => {}} initialId="import" />);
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
  await waitFor(() => expect(sent(calls, SAVE)).toHaveLength(2));
  expect(sent(calls, SAVE)[1].body).toMatchObject({
    draft_id: "two",
    document: { ingredient_groups: [], ingredients: [{ group: null }] },
  });
});

test("lines saved by a correction whose reply was lost keep their identity", async () => {
  const start = {
    ...review,
    document: { ...soup, steps: [{ id: "s1", text: "Simmer", group: null }] },
  };
  type Sent = { document: { ingredients: Array<{ id: string | null }> } };
  const saved = {
    ...start,
    draft_id: "two",
    document: {
      ...start.document,
      ingredients: [{ id: "stored", text: "Salt", group: null }],
    },
  };
  const calls = serve({
    [LOAD]: start,
    [SAVE]: inTurn(lost, saved, ({ document }: Sent) => ({
      ...saved,
      draft_id: "three",
      document,
    })),
  });
  const user = userEvent.setup();
  renderPanel(<ImportWorkspace onClose={() => {}} initialId="import" />);
  const save = await screen.findByRole("button", {
    name: "Save review corrections",
  });
  await user.click(screen.getAllByRole("button", { name: "Add line" })[0]);
  await user.type(screen.getByLabelText("Ingredient 1"), "Salt");
  await user.click(save);
  await screen.findByText("Failed to fetch");
  await user.type(screen.getByLabelText("Ingredient 1"), "y");
  await user.click(save);
  await user.click(
    await screen.findByRole("button", {
      name: "Keep my edits against latest review",
    }),
  );
  await user.click(save);
  await waitFor(() => expect(sent(calls, SAVE)).toHaveLength(3));
  expect(sent(calls, SAVE)[2].body).toMatchObject({
    draft_id: "two",
    document: { ingredients: [{ id: "stored", text: "Salty" }] },
  });
});

test("no decision is offered while a lost correction is being confirmed", async () => {
  const saved = {
    ...review,
    draft_id: "two",
    document: { ...soup, title: "Soup verde" },
  };
  let answer!: (reply: unknown) => void;
  serve({
    [LOAD]: inTurn(review, saved),
    [SAVE]: inTurn(lost, () => new Promise((resolve) => (answer = resolve))),
  });
  const user = userEvent.setup();
  const page = renderPanel(
    <ImportWorkspace onClose={() => {}} initialId="import" />,
  );
  await user.type(await screen.findByLabelText("Reviewed title"), " verde");
  await user.click(
    screen.getByRole("button", { name: "Save review corrections" }),
  );
  await screen.findByText("Failed to fetch");
  page.unmount();
  renderPanel(<ImportWorkspace onClose={() => {}} initialId="import" />);
  await waitFor(() => expect(answer).toBeDefined());
  expect(screen.queryByRole("button", { name: "Reject import" })).toBeNull();
  answer(saved);
  expect(await screen.findByLabelText("Reviewed title")).toHaveValue(
    "Soup verde",
  );
  expect(screen.queryByText("Newer review available")).toBeNull();
});

test("the screen cannot be left while a correction is on its way", async () => {
  let answer!: (reply: unknown) => void;
  serve({
    [LOAD]: review,
    [SAVE]: () => new Promise((resolve) => (answer = resolve)),
  });
  const onClose = vi.fn();
  const user = userEvent.setup();
  renderPanel(<ImportWorkspace onClose={onClose} initialId="import" />);
  await user.type(await screen.findByLabelText("Reviewed title"), " verde");
  await user.click(
    screen.getByRole("button", { name: "Save review corrections" }),
  );
  const back = screen.getByRole("button", { name: "Back to library" });
  expect(back).toBeDisabled();
  await user.click(back);
  expect(onClose).not.toHaveBeenCalled();
  answer({
    ...review,
    draft_id: "two",
    document: { ...soup, title: "Soup verde" },
  });
  await waitFor(() => expect(back).toBeEnabled());
  expect(
    screen.getByRole("heading", { name: "Review Soup verde" }),
  ).toBeVisible();
});

test("keeping edits takes an output food the reader never changed from the latest review", async () => {
  const jar = (food_id: string) => ({
    ...soup,
    outputs: [{ id: "o", label: "Jar", food_id }],
  });
  const calls = serve({
    [LOAD]: inTurn(
      { ...review, document: jar("food:garlic") },
      { ...review, draft_id: "two", document: jar("food:onion") },
    ),
    [SAVE]: inTurn(
      refuse(409, { code: "import_changed", message: "Conflict" }),
      { ...review, draft_id: "three" },
    ),
  });
  const user = userEvent.setup();
  renderPanel(<ImportWorkspace onClose={() => {}} initialId="import" />);
  await user.type(await screen.findByLabelText("Reviewed title"), " verde");
  const save = screen.getByRole("button", { name: "Save review corrections" });
  await user.click(save);
  await user.click(
    await screen.findByRole("button", {
      name: "Keep my edits against latest review",
    }),
  );
  await user.click(save);
  await waitFor(() => expect(sent(calls, SAVE)).toHaveLength(2));
  expect(sent(calls, SAVE)[1].body.document).toMatchObject({
    title: "Soup verde",
    outputs: [{ id: "o", label: "Jar", food_id: "food:onion" }],
  });
});

const soup = { version: 1, title: "Soup", ingredients: [], steps: [] };
const review = {
  id: "import",
  state: "review",
  draft_id: "one",
  recipe_id: null,
  document: soup,
  original_document: soup,
  source: { digest: "digest", origin: null },
  evidence: {
    spans: [],
    warnings: [],
    selected: 0,
    candidates: [{ title: "Soup" }, { title: "Bread" }],
  },
};

test.each([
  ["choosing another recipe", "Bread", "POST /imports/import/candidate"],
  ["rejecting", "Reject import", "POST /imports/import/reject"],
])("%s repeats its key after a lost reply", async (_, name, route) => {
  const calls = serve({
    [LOAD]: review,
    [route]: inTurn(lost, { ...review, draft_id: "two" }),
  });
  renderPanel(<ImportWorkspace onClose={() => {}} initialId="import" />);
  const button = await screen.findByRole("button", { name });
  await userEvent.click(button);
  await screen.findByRole("alert");
  await userEvent.click(button);
  await waitFor(() => expect(sent(calls, route)).toHaveLength(2));
  const [first, second] = sent(calls, route);
  expect(second.body).toEqual(first.body);
});

test("an ended session signs out from a load and from an upload", async () => {
  serve({
    "GET /imports": refuse(401, "Sign in again"),
    "POST /imports/url": refuse(401, "Sign in again"),
  });
  const user = userEvent.setup();
  const { signOut } = renderPanel(<ImportWorkspace onClose={() => {}} />);
  await user.click(screen.getByRole("button", { name: "Load saved imports" }));
  await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
  await user.type(
    screen.getByLabelText("Public recipe URL"),
    "https://example.com/soup",
  );
  await user.click(
    screen.getByRole("button", { name: "Fetch URL for review" }),
  );
  await waitFor(() => expect(signOut).toHaveBeenCalledTimes(2));
});

test("a source imported before offers its earlier import", async () => {
  serve({
    "POST /imports/url": inTurn(
      refuse(409, {
        code: "imported_before",
        matches: [{ id: "import", title: "Soup" }],
        matches_truncated: true,
      }),
      refuse(422, {
        code: "invalid_request",
        message: "Part of this request is missing or not valid.",
        fields: [{ field: "url", message: "bad" }],
      }),
    ),
  });
  const user = userEvent.setup();
  renderPanel(<ImportWorkspace onClose={() => {}} />);
  await user.type(
    screen.getByLabelText("Public recipe URL"),
    "https://example.com/soup",
  );
  const fetchUrl = screen.getByRole("button", { name: "Fetch URL for review" });
  await user.click(fetchUrl);
  expect(
    await screen.findByRole("button", { name: /Open existing import Soup/ }),
  ).toBeVisible();
  expect(
    screen.getByText("Only the first 1 earlier imports are shown."),
  ).toBeVisible();
  await user.click(fetchUrl);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "URL import failed. Paste the page instead.",
  );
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

test("a source still being read is never sent for the next person", async () => {
  const calls = serve({ "GET /imports": { imports: [] } });
  let finish: (bytes: ArrayBuffer) => void = () => {};
  // jsdom can neither read a blob nor hash one.
  const arrayBuffer = () => new Promise((resolve) => (finish = resolve));
  Object.assign(Blob.prototype, { arrayBuffer });
  const digest = async () => new ArrayBuffer(32);
  vi.stubGlobal("crypto", {
    subtle: { digest },
    randomUUID: () => "key",
  });
  const user = userEvent.setup();
  renderPanel(<ImportWorkspace onClose={() => {}} initialId={null} />);
  await user.type(screen.getByLabelText("Paste source"), "Alice’s soup");
  await user.click(screen.getByRole("button", { name: "Capture for review" }));
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => finish(new ArrayBuffer(8)));
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(sent(calls, "POST /imports")).toEqual([]);
  delete (Blob.prototype as Partial<Blob>).arrayBuffer;
});

test("sends null for a draft without the fields and shows what the page gave", async () => {
  const document = { version: 1, title: "Soup", ingredients: [], steps: [] };
  const draft = {
    id: "import",
    state: "review",
    draft_id: "one",
    recipe_id: null,
    document,
    original_document: document,
    source: { digest: "digest", origin: null },
    evidence: { spans: [], warnings: [] },
  };
  const read = { ...document, servings: 4, total_minutes: 90 };
  const calls = serve({
    [LOAD]: draft,
    [SAVE]: { ...draft, draft_id: "two", document: read },
  });
  const user = userEvent.setup();
  renderPanel(<ImportWorkspace onClose={() => {}} initialId="import" />);
  await screen.findByText("Servings: not given · Total time: not given");
  await user.type(screen.getByLabelText("Reviewed title"), "!");
  await user.click(
    screen.getByRole("button", { name: "Save review corrections" }),
  );
  await screen.findByText("Servings: 4 · Total time: 90 min");
  expect(sent(calls, SAVE)[0].body.document).toMatchObject({
    title: "Soup!",
    servings: null,
    total_minutes: null,
  });
});
