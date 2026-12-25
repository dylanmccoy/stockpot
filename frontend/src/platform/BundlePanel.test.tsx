import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { lost, refuse, sent, serve } from "./fakeServer";
import { NO_RUNS, renderEvaluations } from "./renderEvaluations";

const PREVIEW = "POST /evaluation-bundles/preview";
const EXPORT = "POST /evaluation-bundles/export";
const CHOICES = "GET /evaluation-bundles/choices";

const listed = (case_id: string, changes = {}) => ({
  case_id,
  title: "Title of " + case_id,
  split: "challenge",
  source_family: "family-" + case_id,
  license: "Synthetic fixture",
  available: true,
  code: null,
  reason: null,
  ...changes,
});
const source = (import_id: string, title = "Soup") => ({
  import_id,
  title,
  state: "review",
  media_type: "text/html",
  captured_at: "2026-12-20T10:00:00+00:00",
  byte_size: 20,
});
const choices = (changes = {}) => ({
  manifests: [
    {
      manifest_id: "p09",
      dataset_version: "1",
      sealed_count: 1,
      cases: [
        listed("one"),
        listed("two", { license: null }),
        listed("raw", { available: false, reason: "Not reviewed yet." }),
      ],
      cases_truncated: false,
    },
  ],
  imports: [source("import-a"), source("import-b", "Stew")],
  imports_truncated: false,
  case_limit: 500,
  import_limit: 10,
  byte_limit: 10_485_760,
  ...changes,
});
const entry = (case_id: string, changes = {}) => ({
  case_id,
  split: "challenge",
  source_family: "family-" + case_id,
  input: {
    media_type: "text/html",
    origin: null,
    text: `<b>Page of ${case_id}</b>`,
    sha256: "hash-" + case_id,
  },
  expected: {
    title: "Syrup",
    ingredients: [{ text: "1 cup sugar", group: "Base" }],
    steps: [],
  },
  verification: {
    review_level: "verified",
    correction_origin: null,
    verified_by: "curator",
    verified_at: "2026-12-18T00:00:00+00:00",
    reason: "Checked.",
  },
  provenance: null,
  license: "Synthetic fixture",
  versions: { dataset: "1", scorer: "s/1", redaction: "r/1" },
  digest: "digest-" + case_id,
  ...changes,
});
const preview = (cases: string[], imports: string[] = [], changes = {}) => ({
  bundle: {
    entries: cases.map((id) =>
      entry(id, id === "two" ? { license: null } : {}),
    ),
    attachments: imports.map((id) => ({
      media_type: "text/html",
      text: "Text of " + id,
      sha256: "hash-" + id,
    })),
  },
  attachment_import_ids: imports,
  byte_size: 3535,
  preview_digest: "digest",
  removals: [],
  exclusions: [],
  ...changes,
});
/** Answers with what was asked for. */
const echo = (body: Record<string, unknown>) =>
  preview(body.case_ids as string[], body.import_ids as string[]);
const file = () => new Response("the exact bytes");

let saved: Blob[];
beforeEach(() => {
  saved = [];
  vi.stubGlobal(
    "URL",
    Object.assign(URL, {
      createObjectURL: vi.fn((blob: Blob) => {
        saved.push(blob);
        return "blob:file";
      }),
      revokeObjectURL: vi.fn(),
    }),
  );
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
    () => undefined,
  );
});
afterEach(() => vi.restoreAllMocks());

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

async function open(routes: Record<string, unknown> = {}) {
  const calls = serve({
    ...NO_RUNS,
    [CHOICES]: choices(),
    [PREVIEW]: echo,
    [EXPORT]: file,
    ...routes,
  });
  const user = userEvent.setup();
  const view = renderEvaluations();
  await user.click(await screen.findByRole("button", { name: "Export cases" }));
  await screen.findByRole("checkbox", { name: /^one/ });
  return { calls, user, ...view };
}
const box = (name: RegExp | string) => screen.getByRole("checkbox", { name });
const button = (name: string) => screen.getByRole("button", { name });
const shown = () => screen.queryByRole("region", { name: "Bundle preview" });

test("starts empty and clears the preview when the selection changes", async () => {
  const { user, calls } = await open();
  for (const choice of screen.getAllByRole("checkbox"))
    expect(choice).not.toBeChecked();
  expect(button("Preview bundle")).toHaveAccessibleDescription(
    "Choose at least one case to preview.",
  );
  await user.click(button("Preview bundle"));
  expect(sent(calls, PREVIEW)).toHaveLength(0);

  await user.click(box(/^one/));
  await user.click(button("Preview bundle"));
  await user.click(
    await screen.findByRole("checkbox", { name: "I reviewed one" }),
  );
  expect(button("Download bundle")).toHaveAttribute("aria-disabled", "false");

  await user.click(box(/^two/));
  expect(shown()).toBeNull();
  await user.click(button("Preview bundle"));
  expect(
    await screen.findByRole("checkbox", { name: "I reviewed one" }),
  ).not.toBeChecked();
  await user.click(box(/^Attach Stew/));
  expect(shown()).toBeNull();
});

test("keeps the download off until everything is reviewed", async () => {
  const { user, calls } = await open();
  await user.click(box(/^one/));
  await user.click(box(/^two/));
  await user.click(button("Preview bundle"));
  await screen.findByRole("region", { name: "Bundle preview" });
  expect(button("Download bundle")).toHaveAccessibleDescription(
    "2 of 2 still to review.",
  );
  await user.click(box("I reviewed one"));
  await user.click(button("Download bundle"));
  expect(button("Download bundle")).toHaveAccessibleDescription(
    "1 of 2 still to review.",
  );
  expect(sent(calls, EXPORT)).toHaveLength(0);
  expect(screen.queryByRole("button", { name: /all/i })).toBeNull();

  await user.click(box("I reviewed two"));
  await user.click(button("Download bundle"));
  await waitFor(() => expect(saved).toHaveLength(1));
  // Blobs here differ between Node versions. The browser journey compares the bytes.
  expect(saved[0].size).toBe("the exact bytes".length);
  expect(sent(calls, EXPORT)[0].body).toEqual({
    manifest_id: "p09",
    case_ids: ["one", "two"],
    import_ids: [],
    preview_digest: "digest",
    reviewed_case_ids: ["one", "two"],
    reviewed_import_ids: [],
  });
  expect(screen.getByText(/went to your browser/)).toBeVisible();
  expect(
    screen.getByText(
      "The file is saved to this device. Stockpot sends it nowhere.",
    ),
  ).toBeVisible();
});

test("reviews a source apart from the cases", async () => {
  const { user, calls } = await open();
  await user.click(box(/^one/));
  await user.click(box(/^Attach Stew/));
  await user.click(button("Preview bundle"));
  expect(
    await screen.findByRole("region", { name: /^Text of the source Stew/ }),
  ).toHaveTextContent("Text of import-b");
  await user.click(box("I reviewed one"));
  expect(button("Download bundle")).toHaveAccessibleDescription(
    "1 of 2 still to review.",
  );
  await user.click(box(/^I reviewed the source Stew/));
  await user.click(button("Download bundle"));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(sent(calls, EXPORT)[0].body).toMatchObject({
    import_ids: ["import-b"],
    reviewed_import_ids: ["import-b"],
  });
});

test("shows pages as text, with removals and what was left out in words", async () => {
  const { user } = await open({
    [PREVIEW]: preview(["one"], ["import-a"], {
      removals: [
        {
          kind: "case",
          id: "one",
          path: "expected.ingredients[0].group",
          categories: ["email", "username"],
          count: 2,
        },
        {
          kind: "import",
          id: "import-a",
          path: "text",
          categories: ["token"],
          count: 1,
        },
      ],
      exclusions: [
        { kind: "case", id: "two", code: "sealed", message: "Held back." },
      ],
    }),
  });
  await user.click(box(/^one/));
  await user.click(button("Preview bundle"));
  const one = await screen.findByRole("article", { name: "Case one" });
  expect(
    within(one).getByRole("region", { name: "Input of one" }),
  ).toHaveTextContent("<b>Page of one</b>");
  expect(one).toHaveTextContent(
    "Group of ingredient 1: email address, username (2)",
  );
  expect(one).toHaveTextContent("1 cup sugar (group: Base)");
  expect(
    screen.getByRole("article", { name: /^Source Soup/ }),
  ).toHaveTextContent("Source text: session or access token (1)");
  expect(screen.getByText("two: Held back.")).toBeVisible();
});

test("says when no license is recorded", async () => {
  const { user } = await open();
  expect(box(/^two/)).toHaveAccessibleDescription(/No license recorded/);
  await user.click(box(/^two/));
  await user.click(button("Preview bundle"));
  expect(
    await screen.findByRole("article", { name: "Case two" }),
  ).toHaveTextContent("No license recorded");
});

test("says why a case cannot be chosen, and when nothing is left", async () => {
  const { user } = await open({
    [PREVIEW]: {
      ...preview([]),
      bundle: null,
      preview_digest: null,
      exclusions: [
        {
          kind: "case",
          id: "one",
          code: "unsupported_case",
          message: "It does not fit.",
        },
      ],
    },
  });
  expect(box(/^raw/)).toBeDisabled();
  expect(box(/^raw/)).toHaveAccessibleDescription(/Not reviewed yet\./);
  expect(screen.getByText(/1 held back for final testing/)).toBeVisible();
  await user.click(box(/^one/));
  await user.click(button("Preview bundle"));
  expect(await screen.findByText(/nothing to download/)).toBeVisible();
  expect(screen.getByText("one: It does not fit.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Download bundle" })).toBeNull();
});

type User = ReturnType<typeof userEvent.setup>;

async function readyToDownload(routes: Record<string, unknown> = {}) {
  const panel = await open(routes);
  await panel.user.click(box(/^one/));
  await panel.user.click(box(/^Attach Soup/));
  await panel.user.click(button("Preview bundle"));
  await panel.user.click(
    await screen.findByRole("checkbox", { name: "I reviewed one" }),
  );
  await panel.user.click(box(/^I reviewed the source Soup/));
  return panel;
}

test.each([
  ["cancelling", (user: User) => user.click(button("Cancel preview"))],
  ["changing the selection", (user: User) => user.click(box(/^two/))],
  ["taking a review back", (user: User) => user.click(box("I reviewed one"))],
  ["closing", (user: User) => user.click(button("Close export"))],
  [
    "signing in as someone else",
    async () => sessionStorage.setItem("platform-token", "bob"),
  ],
])("%s drops a download on its way", async (_, leave) => {
  const reply = deferred<Response>();
  const { user } = await readyToDownload({ [EXPORT]: () => reply.promise });
  await user.click(button("Download bundle"));
  expect(button("Download bundle")).toHaveAccessibleDescription(
    "Preparing the file…",
  );
  await leave(user);
  await act(async () => reply.resolve(file()));
  expect(saved).toHaveLength(0);
});

test("cancelling keeps the selection and moves the focus back", async () => {
  const { user, calls } = await readyToDownload();
  await user.click(button("Cancel preview"));
  expect(shown()).toBeNull();
  expect(box(/^one/)).toBeChecked();
  expect(button("Preview bundle")).toHaveFocus();
  expect(sent(calls, EXPORT)).toHaveLength(0);
});

test("a late preview never replaces a newer selection", async () => {
  const slow = deferred<unknown>();
  let asked = 0;
  const { user } = await open({
    [PREVIEW]: (body: Record<string, unknown>) =>
      asked++ ? echo(body) : slow.promise,
  });
  await user.click(box(/^one/));
  await user.click(button("Preview bundle"));
  await user.click(box(/^two/));
  await act(async () => slow.resolve(preview(["one"])));
  expect(shown()).toBeNull();
  await user.click(button("Preview bundle"));
  expect(
    await screen.findByRole("article", { name: "Case two" }),
  ).toBeVisible();
});

test("a refused download keeps what still exists selected", async () => {
  const { user } = await readyToDownload({
    [CHOICES + "?import_id=import-a"]: choices({
      imports: [source("import-b", "Stew")],
    }),
    [EXPORT]: refuse(404, "One of these cases or sources was not found."),
  });
  await user.click(button("Download bundle"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The bundle could not be downloaded. One of these cases or sources was not found.",
  );
  expect(
    await screen.findByText(/^No longer available, so not selected: Soup/),
  ).toBeVisible();
  expect(shown()).toBeNull();
  expect(saved).toHaveLength(0);
  expect(box(/^one/)).toBeChecked();
  expect(screen.queryByRole("checkbox", { name: /^Attach Soup/ })).toBeNull();
  expect(button("Preview bundle")).toHaveFocus();
});

test("a refusal names the source as the list does", async () => {
  const { user } = await open({
    [CHOICES + "?import_id=import-a"]: choices(),
    [PREVIEW]: refuse(422, "A private key starts in source import-a.text."),
  });
  await user.click(box(/^one/));
  await user.click(box(/^Attach Soup/));
  await user.click(button("Preview bundle"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /starts in source Soup, saved .+\.text\./,
  );
});

test("an export that cannot be built clears the review", async () => {
  const { user } = await readyToDownload({
    [CHOICES + "?import_id=import-a"]: refuse(503, "Not now."),
    [EXPORT]: refuse(503, "The registered manifest cannot be read"),
  });
  await user.click(button("Download bundle"));
  await act(async () => undefined);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The bundle could not be downloaded. The registered manifest cannot be read",
  );
  expect(shown()).toBeNull();
});

test("a changed preview asks for another review", async () => {
  const { user } = await readyToDownload({
    [CHOICES + "?import_id=import-a"]: choices(),
    [EXPORT]: refuse(409, {
      code: "preview_changed",
      message: "This bundle changed.",
    }),
  });
  await user.click(button("Download bundle"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This bundle changed.",
  );
  expect(shown()).toBeNull();
  expect(box(/^Attach Soup/)).toBeChecked();
  await user.click(button("Preview bundle"));
  expect(
    await screen.findByRole("checkbox", { name: "I reviewed one" }),
  ).not.toBeChecked();
});

test("a lost reply keeps the review for another try", async () => {
  let tries = 0;
  const { user } = await readyToDownload({
    [EXPORT]: () => (tries++ ? file() : lost()),
  });
  await user.click(button("Download bundle"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "could not be downloaded",
  );
  expect(box("I reviewed one")).toBeChecked();
  await user.click(button("Download bundle"));
  await waitFor(() => expect(saved).toHaveLength(1));
});

test("sources that share a name stay apart", async () => {
  const { user } = await open({
    [CHOICES]: choices({
      imports: [source("aaaaaaaa-1"), source("bbbbbbbb-2")],
    }),
  });
  await user.click(box(/^Attach Soup.*\(bbbbbbbb\)$/));
  expect(box(/^Attach Soup.*\(aaaaaaaa\)$/)).not.toBeChecked();
});

test.each([
  ["keeps a chosen source that still exists", true],
  ["drops a chosen source that is gone", false],
])("a list that is cut short %s", async (_, exists) => {
  const newer = [source("new", "Pie")];
  const { user } = await readyToDownload({
    [CHOICES + "?import_id=import-a"]: choices({
      imports: exists ? [...newer, source("import-a")] : newer,
      imports_truncated: true,
    }),
    [EXPORT]: refuse(404, "One of these cases or sources was not found."),
  });
  await user.click(button("Download bundle"));
  expect(
    await screen.findByRole("checkbox", { name: /^Attach Pie/ }),
  ).toBeVisible();
  if (exists) expect(box(/^Attach Soup/)).toBeChecked();
  else
    expect(
      screen.getByText(/^No longer available, so not selected: Soup/),
    ).toBeVisible();
});

test("a failed list can be read again, and a 401 signs out", async () => {
  let reads = 0;
  serve({
    ...NO_RUNS,
    [CHOICES]: () =>
      [() => refuse(503, "Not now."), () => choices()][reads++](),
    [PREVIEW]: refuse(401),
  });
  const user = userEvent.setup();
  const { signOut } = renderEvaluations();
  await user.click(await screen.findByRole("button", { name: "Export cases" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Not now.");
  await user.click(button("Retry loading cases"));
  await user.click(await screen.findByRole("checkbox", { name: /^one/ }));
  await user.click(button("Preview bundle"));
  await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
});

test("closing returns to its button and forgets the selection", async () => {
  const { user } = await open();
  await user.click(box(/^one/));
  await user.click(button("Close export"));
  expect(button("Export cases")).toHaveFocus();
  await user.click(button("Export cases"));
  expect(
    await screen.findByRole("checkbox", { name: /^one/ }),
  ).not.toBeChecked();
  expect(Object.keys(sessionStorage)).toEqual(["platform-token"]);
});
