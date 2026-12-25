import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { held, inTurn, lost, refuse, sent, serve } from "./fakeServer";
import { NO_RUNS, renderEvaluations } from "./renderEvaluations";

const PREVIEW = "POST /training-exports/preview";
const DOWNLOAD = "POST /training-exports/download";
const CHOICES = "GET /training-exports/choices";
const ALLOW = "POST /training-consents/allow";
const REVOKE = "POST /training-consents/revoke";

const never = {
  code: "training_not_allowed",
  message: "Nobody in this household has allowed training use.",
};
const consent = (changes = {}) => ({
  state: "allowed",
  version: 1,
  decided_by: "alice",
  decided_at: "2026-12-20T10:00:00+00:00",
  reason: "We wrote it",
  ...changes,
});
const listed = (case_id: string, changes = {}) => ({
  case_id,
  title: "Title of " + case_id,
  split: "challenge",
  source_family: "family-" + case_id,
  license: "CC0-1.0",
  consent: consent(),
  reasons: [],
  ...changes,
});
const undecided = (case_id: string) =>
  listed(case_id, { consent: null, reasons: [never] });
const choices = (
  cases: unknown[] = [
    listed("one"),
    listed("two"),
    undecided("new"),
    listed("raw", {
      consent: null,
      license: null,
      reasons: [
        { code: "unreviewed", message: "Not reviewed yet." },
        { code: "license_missing", message: "No license is recorded." },
        never,
      ],
    }),
  ],
) => ({
  manifests: [
    {
      manifest_id: "p09",
      dataset_version: "1",
      sealed_count: 1,
      cases,
      cases_truncated: false,
    },
    {
      manifest_id: "other",
      dataset_version: "2",
      sealed_count: 0,
      cases: [undecided("new")],
      cases_truncated: false,
    },
  ],
  case_limit: 500,
  byte_limit: 10_485_760,
});
const line = (case_id: string, changes = {}) => ({
  schema: "stockpot-training-example/1",
  case_id,
  dataset_version: "1",
  redaction: "r/1",
  input: {
    media_type: "text/html",
    origin: null,
    text: `<b>Page of ${case_id}</b>`,
    sha256: "hash-" + case_id,
  },
  target: {
    title: "Syrup",
    ingredients: [{ text: "1 cup sugar", group: "Base" }],
    steps: [],
  },
  abstention: null,
  provenance: null,
  license: "CC0-1.0",
  ...changes,
});
const preview = (cases: string[], changes = {}) => ({
  lines: cases.map((id) => line(id)),
  byte_size: 2710,
  preview_digest: "digest",
  removals: [],
  exclusions: [],
  ...changes,
});
const echo = (body: Record<string, unknown>) =>
  preview(body.case_ids as string[]);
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
    [DOWNLOAD]: file,
    ...routes,
  });
  const user = userEvent.setup();
  const view = renderEvaluations();
  await user.click(
    await screen.findByRole("button", { name: "Export training examples" }),
  );
  await screen.findByRole("group", { name: "Training cases" });
  return { calls, user, ...view };
}
type User = ReturnType<typeof userEvent.setup>;
const box = (name: RegExp | string) => screen.getByRole("checkbox", { name });
const button = (name: string) => screen.getByRole("button", { name });
const shown = () => screen.queryByRole("region", { name: "Training preview" });

async function readyToDownload(routes: Record<string, unknown> = {}) {
  const panel = await open(routes);
  await panel.user.click(box(/^Use one/));
  await panel.user.click(button("Preview training examples"));
  await panel.user.click(
    await screen.findByRole("checkbox", { name: "I reviewed the example one" }),
  );
  return panel;
}

test("starts empty and clears the preview when the selection changes", async () => {
  const { user, calls } = await open();
  for (const choice of screen.getAllByRole("checkbox"))
    expect(choice).not.toBeChecked();
  expect(button("Preview training examples")).toHaveAccessibleDescription(
    "Choose at least one case to preview.",
  );
  await user.click(button("Preview training examples"));
  expect(sent(calls, PREVIEW)).toHaveLength(0);

  await user.click(box(/^Use one/));
  await user.click(button("Preview training examples"));
  await user.click(
    await screen.findByRole("checkbox", { name: "I reviewed the example one" }),
  );
  await user.click(box(/^Use two/));
  expect(shown()).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Download training examples" }),
  ).toBeNull();
  await user.click(button("Preview training examples"));
  expect(
    await screen.findByRole("checkbox", { name: "I reviewed the example one" }),
  ).not.toBeChecked();
});

test("downloads what was reviewed", async () => {
  const { user, calls } = await open();
  await user.click(box(/^Use one/));
  await user.click(box(/^Use two/));
  await user.click(button("Preview training examples"));
  await screen.findByRole("region", { name: "Training preview" });
  await user.click(box("I reviewed the example one"));
  await user.click(button("Download training examples"));
  expect(button("Download training examples")).toHaveAccessibleDescription(
    "1 of 2 still to review.",
  );
  expect(sent(calls, DOWNLOAD)).toHaveLength(0);
  await user.click(box("I reviewed the example two"));
  await user.click(button("Download training examples"));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(sent(calls, DOWNLOAD)[0].body).toEqual({
    operation_id: expect.any(String),
    manifest_id: "p09",
    case_ids: ["one", "two"],
    preview_digest: "digest",
    reviewed_case_ids: ["one", "two"],
  });
  expect(screen.getByText(/went to your browser/)).toBeVisible();
});

test("says what is left out, what is removed and where the file goes", async () => {
  const { user } = await open({
    [PREVIEW]: preview([], {
      lines: [
        line("one"),
        line("two", { target: null, abstention: { reason: "no_recipe" } }),
      ],
      removals: [
        {
          case_id: "one",
          path: "target.ingredients[0].group",
          categories: ["email", "username"],
          count: 2,
        },
      ],
      exclusions: [
        {
          case_id: "raw",
          reasons: [
            { code: "regression", message: "Kept for checks." },
            { code: "license_missing", message: "No license is recorded." },
          ],
        },
      ],
    }),
  });
  expect(box(/^Use raw/)).toBeDisabled();
  expect(box(/^Use raw/)).toHaveAccessibleDescription(
    /Left out\. Not reviewed yet\. No license is recorded\. Nobody/,
  );
  expect(
    screen.getByText(
      "No training decision yet. It cannot be allowed. Not reviewed yet. No license is recorded.",
    ),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Allow raw for training" }),
  ).toBeNull();
  expect(
    screen.getAllByText(
      /^Training use allowed by alice on .+\(decision 1\)\. Reason: We wrote it$/,
    ),
  ).toHaveLength(2);
  expect(screen.getByText(/1 held back for final testing/)).toBeVisible();

  await user.click(box(/^Use one/));
  await user.click(button("Preview training examples"));
  const one = await screen.findByRole("article", { name: "Example one" });
  expect(
    within(one).getByRole("region", { name: "Example input of one" }),
  ).toHaveTextContent("<b>Page of one</b>");
  expect(one).toHaveTextContent(
    "Group of ingredient 1: email address, username (2)",
  );
  expect(one).toHaveTextContent("Names and private notes are not detected.");
  expect(one).toHaveTextContent("1 cup sugar (group: Base)");
  const two = screen.getByRole("article", { name: "Example two" });
  expect(two).toHaveTextContent("this page holds no recipe");
  expect(two).not.toHaveTextContent("Target");
  expect(
    screen.getByText("raw: Kept for checks. No license is recorded."),
  ).toBeVisible();
  expect(
    screen.getByText(
      /saved to this device.+sends it nowhere and trains nothing/,
    ),
  ).toBeVisible();
});

test("says when nothing is left", async () => {
  const { user } = await open({
    [PREVIEW]: preview([], {
      preview_digest: null,
      exclusions: [{ case_id: "one", reasons: [never] }],
    }),
  });
  await user.click(box(/^Use one/));
  await user.click(button("Preview training examples"));
  expect(await screen.findByText(/nothing to download/)).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Download training examples" }),
  ).toBeNull();
});

test.each([
  ["cancelling", (user: User) => user.click(button("Cancel training preview"))],
  ["changing the selection", (user: User) => user.click(box(/^Use two/))],
  [
    "taking a review back",
    (user: User) => user.click(box("I reviewed the example one")),
  ],
  ["closing", (user: User) => user.click(button("Close training examples"))],
  [
    "signing in as someone else",
    async () => sessionStorage.setItem("platform-token", "bob"),
  ],
  [
    "revoking",
    async (user: User) => {
      await user.click(button("Revoke training use of one"));
      await screen.findByText(
        "The preview was closed, because the decision about one changes it.",
      );
      expect(shown()).toBeNull();
    },
  ],
])("%s drops a download on its way", async (_, leave) => {
  const reply = deferred<Response>();
  const { user } = await readyToDownload({
    [DOWNLOAD]: () => reply.promise,
    [REVOKE]: { consent: consent({ state: "revoked", version: 2 }) },
  });
  await user.click(button("Download training examples"));
  expect(button("Download training examples")).toHaveAccessibleDescription(
    "Preparing the file…",
  );
  await leave(user);
  await act(async () => reply.resolve(file()));
  expect(saved).toHaveLength(0);
});

test("a decision about another case leaves a download on its way", async () => {
  const reply = deferred<Response>();
  const { user } = await readyToDownload({
    [DOWNLOAD]: () => reply.promise,
    [ALLOW]: { consent: consent() },
  });
  await user.click(button("Download training examples"));
  await user.click(button("Allow new for training"));
  await user.type(screen.getByRole("textbox"), "Mine");
  await user.click(button("Save consent for new"));
  await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
  await act(async () => reply.resolve(file()));
  expect(saved).toHaveLength(1);
  expect(box("I reviewed the example one")).toBeChecked();
});

test("a list without a previewed case closes the preview", async () => {
  const { user } = await open({
    [CHOICES]: inTurn(choices(), choices([listed("two")])),
  });
  await user.click(box(/^Use one/));
  await user.click(box(/^Use two/));
  await user.click(button("Preview training examples"));
  await screen.findByRole("region", { name: "Training preview" });
  await user.click(button("Refresh training cases"));
  expect(
    await screen.findByText("No longer available, so not selected: one."),
  ).toBeVisible();
  expect(shown()).toBeNull();
  expect(box(/^Use two/)).toBeChecked();
});

test("a late preview never replaces a newer selection", async () => {
  const slow = deferred<unknown>();
  const { user } = await open({ [PREVIEW]: inTurn(() => slow.promise, echo) });
  await user.click(box(/^Use one/));
  await user.click(button("Preview training examples"));
  await user.click(box(/^Use two/));
  await act(async () => slow.resolve(preview(["one"])));
  expect(shown()).toBeNull();
});

test("allows a case with a reason, then revokes it", async () => {
  const allowed = listed("new", { consent: consent({ reason: "Mine" }) });
  const gone = listed("new", {
    consent: consent({ state: "revoked", version: 2, reason: null }),
    reasons: [{ code: "training_revoked", message: "It was revoked." }],
  });
  const { user, calls } = await open({
    [CHOICES]: inTurn(
      choices([undecided("new")]),
      choices([allowed]),
      choices([gone]),
    ),
    [ALLOW]: { consent: allowed.consent },
    [REVOKE]: { consent: gone.consent },
  });
  expect(box(/^Use new/)).toBeDisabled();
  await user.click(button("Allow new for training"));
  const why = screen.getByRole("textbox", {
    name: "Why new may be used for training",
  });
  expect(why).toHaveFocus();
  expect(button("Save consent for new")).toHaveAccessibleDescription(
    "Write a reason first.",
  );
  await user.click(button("Save consent for new"));
  expect(sent(calls, ALLOW)).toHaveLength(0);
  await user.type(why, "Mine");
  await user.click(button("Save consent for new"));
  const decision = await screen.findByText(/Reason: Mine$/);
  expect(decision).toHaveFocus();
  expect(sent(calls, ALLOW)[0].body).toEqual({
    operation_id: expect.any(String),
    manifest_id: "p09",
    case_id: "new",
    version: 0,
    reason: "Mine",
  });
  await waitFor(() => expect(box(/^Use new/)).toBeEnabled());

  await user.click(button("Revoke training use of new"));
  expect(
    await screen.findByText(/^Training use revoked by alice/),
  ).toHaveFocus();
  expect(sent(calls, REVOKE)[0].body).toMatchObject({ version: 1 });
  expect(sent(calls, REVOKE)[0].body).not.toHaveProperty("reason");
  await waitFor(() => expect(box(/^Use new/)).toBeDisabled());
});

test("a refusal keeps the reason and the selection", async () => {
  const theirs = listed("new", {
    consent: consent({ state: "revoked", version: 2, decided_by: "carol" }),
    reasons: [{ code: "training_revoked", message: "It was revoked." }],
  });
  const { user, calls } = await open({
    [CHOICES]: inTurn(
      choices([listed("one"), listed("two"), undecided("new")]),
      choices([listed("one"), theirs]),
    ),
    [ALLOW]: refuse(409, {
      code: "training_consent_changed",
      message: "Someone decided since.",
      version: 2,
    }),
  });
  await user.click(box(/^Use one/));
  await user.click(box(/^Use two/));
  await user.click(button("Allow new for training"));
  await user.type(screen.getByRole("textbox"), "Mine");
  await user.click(button("Save consent for new"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The decision about new was not confirmed. Someone decided since.",
  );
  expect(
    await screen.findByText(/^Training use revoked by carol/),
  ).toBeVisible();
  expect(screen.getByRole("textbox")).toHaveValue("Mine");
  expect(box(/^Use one/)).toBeChecked();
  expect(
    screen.getByText("No longer available, so not selected: two."),
  ).toBeVisible();
  // The next try starts from the decision that is now on screen.
  await user.click(button("Save consent for new"));
  await waitFor(() => expect(sent(calls, ALLOW)).toHaveLength(2));
  expect(sent(calls, ALLOW)[1].body).toMatchObject({
    version: 2,
    reason: "Mine",
  });
});

test("a refused download asks for another preview and keeps the selection", async () => {
  const { user } = await readyToDownload({
    [DOWNLOAD]: refuse(409, {
      code: "training_consent_changed",
      message: "Training use is not allowed now.",
      case_ids: ["one"],
    }),
  });
  await user.click(button("Download training examples"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The examples could not be downloaded. Training use is not allowed now.",
  );
  expect(shown()).toBeNull();
  expect(saved).toHaveLength(0);
  expect(box(/^Use one/)).toBeChecked();
  expect(button("Preview training examples")).toHaveFocus();
});

test.each([
  ["a lost reply", lost],
  ["an unavailable server", () => refuse(503, "Not now.")],
])("%s keeps the review and the key for another try", async (_, failure) => {
  const { user, calls } = await readyToDownload({
    [DOWNLOAD]: inTurn(failure, file),
  });
  await user.click(button("Download training examples"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "could not be downloaded",
  );
  expect(box("I reviewed the example one")).toBeChecked();
  await user.click(button("Download training examples"));
  await waitFor(() => expect(saved).toHaveLength(1));
  await user.click(button("Download training examples"));
  await waitFor(() => expect(saved).toHaveLength(2));
  const keys = sent(calls, DOWNLOAD).map((call) => call.body.operation_id);
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).not.toBe(keys[1]);
});

test("a download without an answer keeps its key through another review", async () => {
  const { user, calls } = await readyToDownload({
    [DOWNLOAD]: inTurn(lost, file),
  });
  await user.click(button("Download training examples"));
  await screen.findByRole("alert");
  await user.click(button("Cancel training preview"));
  await user.click(button("Preview training examples"));
  for (let clicks = 0; clicks < 3; clicks++)
    await user.click(
      await screen.findByRole("checkbox", {
        name: "I reviewed the example one",
      }),
    );
  await user.click(button("Download training examples"));
  await waitFor(() => expect(saved).toHaveLength(1));
  const [first, second] = sent(calls, DOWNLOAD);
  expect(second.body).toEqual(first.body);
});

test("a decision that was saved is shown even if the list then fails", async () => {
  const { user } = await open({
    [CHOICES]: inTurn(choices(), () => refuse(503, "Not now.")),
    [REVOKE]: { consent: consent({ state: "revoked", version: 2 }) },
  });
  await user.click(button("Revoke training use of one"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The decision was saved. The cases could not be reloaded. Not now.",
  );
  expect(screen.getByText(/^Training use revoked by alice/)).toBeVisible();
  expect(box(/^Use one/)).toBeDisabled();
  expect(button("Allow one for training")).toBeVisible();
});

test("a decision without an answer is sent again with the same key", async () => {
  const { user, calls } = await open({
    [REVOKE]: inTurn(lost, {
      consent: consent({ state: "revoked", version: 2 }),
    }),
  });
  await user.click(button("Revoke training use of one"));
  expect(await screen.findByRole("alert")).toHaveTextContent("not confirmed");
  await user.click(button("Revoke training use of one"));
  await waitFor(() => expect(sent(calls, REVOKE)).toHaveLength(2));
  const [first, second] = sent(calls, REVOKE);
  expect(second.body).toEqual(first.body);
});

test("a change of dataset closes the form and its selection", async () => {
  const { user } = await open();
  await user.click(box(/^Use one/));
  await user.click(button("Allow new for training"));
  await user.type(screen.getByRole("textbox"), "For p09");
  await user.selectOptions(screen.getByRole("combobox"), "other");
  expect(screen.queryByRole("textbox")).toBeNull();
  await user.click(button("Allow new for training"));
  expect(screen.getByRole("textbox")).toHaveValue("");
  await user.click(button("Cancel allowing new"));
  expect(screen.getByText("No training decision yet.")).toHaveFocus();
  await user.selectOptions(screen.getByRole("combobox"), "p09");
  expect(box(/^Use one/)).not.toBeChecked();
});

test("a failed list can be read again, and a 401 signs out", async () => {
  serve({
    ...NO_RUNS,
    [CHOICES]: inTurn(() => refuse(503, "Not now."), choices()),
    [PREVIEW]: refuse(401),
  });
  const user = userEvent.setup();
  const { signOut } = renderEvaluations();
  await user.click(
    await screen.findByRole("button", { name: "Export training examples" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent("Not now.");
  await user.click(button("Refresh training cases"));
  await user.click(await screen.findByRole("checkbox", { name: /^Use one/ }));
  await user.click(button("Preview training examples"));
  await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
});

test("closing returns to its button and keeps nothing", async () => {
  const { user } = await open();
  await user.click(box(/^Use one/));
  await user.click(button("Close training examples"));
  expect(button("Export training examples")).toHaveFocus();
  await user.click(button("Export training examples"));
  expect(
    await screen.findByRole("checkbox", { name: /^Use one/ }),
  ).not.toBeChecked();
  expect(Object.keys(sessionStorage)).toEqual(["platform-token"]);
});

test("says that a decision is being saved", async () => {
  const slow = held();
  const { user } = await open({ [ALLOW]: slow.route });
  await user.click(button("Allow new for training"));
  await user.type(screen.getByRole("textbox"), "Ours");
  await user.click(button("Save consent for new"));
  expect(button("Save consent for new")).toHaveAccessibleDescription("Saving…");
  await slow.answer(refuse(503, "Not now."));
  expect(await screen.findByRole("alert")).toHaveTextContent("Not now.");
  expect(screen.queryByText("Saving…")).toBeNull();
  expect(screen.getByRole("textbox")).toHaveValue("Ours");
});

test("a late failure never stands beside a case of another dataset", async () => {
  const slow = held();
  const both = choices();
  both.manifests[1].cases = [undecided("new")];
  const { user } = await open({ [CHOICES]: both, [ALLOW]: slow.route });
  await user.click(button("Allow new for training"));
  await user.type(screen.getByRole("textbox"), "Ours");
  await user.click(button("Save consent for new"));
  await user.selectOptions(screen.getByRole("combobox"), "other");
  await slow.answer(refuse(503, "Not now."));
  const problem = await screen.findByRole("alert");
  expect(problem).toHaveTextContent(
    "The decision about new was not confirmed.",
  );
  expect(
    screen.getByRole("group", { name: "Training cases" }),
  ).not.toContainElement(problem);
});

test("only the case of the decision says that it is being saved", async () => {
  const slow = held();
  const { user } = await open({
    "POST /training-consents/revoke": slow.route,
  });
  const [first, other] = screen.getAllByRole("button", { name: /^Revoke/ });
  await user.click(first);
  expect(first).toHaveAccessibleDescription("Saving…");
  expect(other).toHaveAccessibleDescription("Another decision is being saved.");
  expect(screen.getAllByText("Saving…")).toHaveLength(1);
  await slow.answer(refuse(503, "Not now."));
  expect(other).toHaveAccessibleDescription("");
});
