import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { held, inTurn, lost, refuse, sent, serve } from "./fakeServer";
import { NO_RUNS, renderEvaluations } from "./renderEvaluations";

const LEMON = "🍋 2 cups flour, sifted twice";
const LIST = "GET /challenges";
const PREVIEW = "POST /challenges/export/preview";
const EXPORT = "POST /challenges/export";

const summary = (challenge_id: string, changes = {}) => ({
  challenge_id,
  task: "measurement_spans",
  title: "Line " + challenge_id,
  state: "unverified",
  reasons: ["unfamiliar"],
  risk: "high",
  evidence_count: 1,
  call_count: 1,
  source_family: "url:https://a.example/" + challenge_id,
  source_available: true,
  sealed: false,
  version: "v1-" + challenge_id,
  ...changes,
});
const evidence = (id: string, changes = {}) => ({
  kind: "food_proposal",
  id: "evidence-" + id,
  reasons: ["unfamiliar"],
  source_family: "url:https://a.example/" + id,
  call_count: 1,
  source_available: true,
  recipe_id: "r",
  ingredient_id: "i",
  ...changes,
});
const suggested = {
  terms: [
    { field: "quantity", start: 2, end: 3, value: "2" },
    { field: "unit", start: 4, end: 8, value: "cup" },
    { field: "food", start: 9, end: 14, value: null },
  ],
  abstain: ["other"],
};
const line = (id: string, changes = {}) => ({
  ...summary(id, { title: LEMON }),
  input: { media_type: "text/plain", origin: null, text: LEMON },
  suggested_answer: suggested,
  recorded_answer: {
    terms: [
      {
        field: "other",
        start: 0,
        end: 1,
        kind: "unknown",
        value: null,
        reason: "unfamiliar",
      },
    ],
  },
  evidence: [evidence(id)],
  decision: null,
  earlier_decisions: [],
  ...changes,
});
const page = (id: string, changes = {}) => ({
  ...line(id),
  task: "recipe",
  title: "Oats",
  reasons: ["repeatedly_corrected"],
  input: {
    media_type: "text/html",
    origin: "https://a.example/",
    text: "<b>x</b>",
  },
  suggested_answer: {
    title: "Oats",
    ingredients: [
      { text: "3 cups oats", group: null },
      { text: "1 egg", group: "Top" },
    ],
    steps: [{ text: "Stir.", group: null }],
  },
  recorded_answer: null,
  ...changes,
});
const list = (...challenges: unknown[]) => ({
  challenges,
  challenges_truncated: false,
});
const decision = (changes = {}) => ({
  state: "verified",
  expected: suggested,
  reason: "Checked it",
  correction_origin: null,
  decided_by: "alice",
  decided_at: "2026-12-20T10:00:00+00:00",
  evidence_id: "evidence-one",
  ...changes,
});
const verified = (id: string, changes = {}) =>
  summary(id, { state: "verified", ...changes });
const entry = (case_id: string, changes = {}) => ({
  case_id,
  task: "measurement_spans",
  split: "challenge",
  source_family: "Family",
  input: { media_type: "text/plain", origin: null, text: LEMON, sha256: "h" },
  expected: suggested,
  recorded_answer: line("x").recorded_answer,
  verification: {
    review_level: "verified",
    correction_origin: null,
    verified_by: "[REDACTED]",
    verified_at: "2026-12-20",
    reason: "Checked it",
  },
  provenance: "Stockpot challenge: unfamiliar",
  license: null,
  versions: { dataset: "d", scorer: "s", redaction: "r" },
  digest: "digest-" + case_id,
  ...changes,
});
const preview = (ids: string[], changes = {}) => ({
  bundle: ids.length ? { entries: ids.map((id) => entry(id)) } : null,
  byte_size: 1234,
  preview_digest: ids.length ? "digest" : null,
  removals: ids.map((id) => ({
    kind: "case",
    id,
    path: "verification.verified_by",
    categories: ["username"],
    count: 1,
  })),
  exclusions: [],
  ...changes,
});

const clicked: string[] = [];
beforeEach(() => {
  clicked.length = 0;
  vi.stubGlobal(
    "URL",
    Object.assign(URL, {
      createObjectURL: () => "blob:file",
      revokeObjectURL: () => undefined,
    }),
  );
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    clicked.push(this.download);
  });
});
afterEach(() => vi.restoreAllMocks());

const user = () => userEvent.setup();
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const field = (name: string | RegExp) => screen.getByRole("textbox", { name });

async function openList(routes: Record<string, unknown>) {
  const calls = serve({ ...NO_RUNS, ...routes });
  const view = renderEvaluations();
  const person = user();
  await person.click(
    await screen.findByRole("button", { name: "Review challenge cases" }),
  );
  await waitFor(() => expect(sent(calls, LIST)).toHaveLength(1));
  return { calls, person, ...view };
}

async function openCase(item: { challenge_id: string }, routes = {}) {
  const id = item.challenge_id;
  const opened = await openList({
    [LIST]: list(summary(id)),
    ["GET /challenges/" + id]: item,
    ...routes,
  });
  await opened.person.click(
    await screen.findByRole("button", { name: `Review Line ${id}` }),
  );
  await screen.findByRole("heading", { name: `Review of Line ${id}` });
  return opened;
}
const reasonField = () => field("Reason for the decision about Line one");
const verify = () => button("Verify Line one with this answer");

test("fills in the recorded answer and saves offsets that count characters", async () => {
  const { calls, person } = await openCase(line("one"), {
    "POST /challenges/one/verify": {
      challenge_id: "one",
      state: "verified",
      version: "v2",
    },
  });
  expect(field("Part 1 words, as in the line")).toHaveValue("2");
  expect(field("Part 2 means")).toHaveValue("cup");
  expect(
    screen.getByRole("checkbox", { name: "Other must stay unknown" }),
  ).toBeChecked();
  expect(verify()).toHaveAccessibleDescription("Write the reason first.");
  await person.click(verify());
  expect(calls.filter((call) => call.method === "POST")).toHaveLength(0);

  // Corrected: another unit value, and a preparation that was unknown.
  await person.clear(field("Part 2 means"));
  await person.type(field("Part 2 means"), "cups");
  await person.click(button("Add a part to the answer"));
  await person.selectOptions(
    screen.getByRole("combobox", { name: "Part 4 is the" }),
    "Preparation",
  );
  await person.type(field("Part 4 words, as in the line"), "sifted twice");
  await person.click(
    screen.getByRole("checkbox", { name: "Other must stay unknown" }),
  );
  await person.type(reasonField(), "Read it");
  await person.click(verify());
  expect(await screen.findByText("Verified.")).toBeInTheDocument();
  const [call] = sent(calls, "POST /challenges/one/verify");
  expect(call.body).toEqual({
    operation_id: expect.any(String),
    version: "v1-one",
    reason: "Read it",
    expected: {
      terms: [
        { field: "quantity", start: 2, end: 3, value: "2" },
        { field: "unit", start: 4, end: 8, value: "cups" },
        { field: "food", start: 9, end: 14, value: null },
        { field: "preparation", start: 16, end: 28, value: null },
      ],
      abstain: [],
    },
  });
});

test("says what is wrong with an answer, and offers each place of repeated words", async () => {
  const text = "2 cups or 2 mugs";
  const { calls, person } = await openCase(
    line("one", {
      input: { media_type: "text/plain", origin: null, text },
      suggested_answer: {
        terms: [{ field: "quantity", start: 10, end: 11, value: "2" }],
        abstain: [],
      },
    }),
    {
      "POST /challenges/one/verify": {
        challenge_id: "one",
        state: "verified",
        version: "v2",
      },
    },
  );
  const which = screen.getByRole("combobox", {
    name: "Part 1 appears 2 times. Use the one",
  });
  expect(which).toHaveValue("10");
  const words = field("Part 1 words, as in the line");
  await person.clear(words);
  expect(verify()).toHaveAccessibleDescription(
    "Part 1 (Amount) needs words from the line.",
  );
  await person.type(words, "7");
  expect(verify()).toHaveAccessibleDescription(
    "Part 1 (Amount): “7” is not in the line.",
  );
  await person.clear(words);
  await person.type(words, "2");
  await person.clear(field("Part 1 means"));
  expect(verify()).toHaveAccessibleDescription(
    "Part 1 (Amount) needs what it means.",
  );
  await person.click(button("Remove part 1, Amount"));
  expect(button("Add a part to the answer")).toHaveFocus();
  expect(verify()).toHaveAccessibleDescription(
    "Name at least one part, or one that must stay unknown.",
  );
  await person.click(
    screen.getByRole("checkbox", { name: "Amount must stay unknown" }),
  );
  await person.type(reasonField(), "Two amounts");
  await person.click(verify());
  await screen.findByText("Verified.");
  expect(sent(calls, "POST /challenges/one/verify")[0].body.expected).toEqual({
    terms: [],
    abstain: ["quantity"],
  });
});

test("corrects the recipe of a page", async () => {
  const { calls, person } = await openCase(page("one"), {
    "POST /challenges/one/verify": {
      challenge_id: "one",
      state: "verified",
      version: "v2",
    },
  });
  await person.clear(field("Ingredient 1"));
  expect(verify()).toHaveAccessibleDescription(
    "Fill in or remove the empty lines of the answer.",
  );
  await person.type(field("Ingredient 1"), "2 cups oats");
  await person.clear(field("Group of ingredient 2 (optional)"));
  await person.click(button("Remove step 1"));
  await person.click(button("Add a step to the answer"));
  await person.type(field("Step 1"), "Bake.");
  await person.type(reasonField(), "Read the page");
  await person.click(verify());
  await screen.findByText("Verified.");
  expect(sent(calls, "POST /challenges/one/verify")[0].body.expected).toEqual({
    title: "Oats",
    ingredients: [
      { text: "2 cups oats", group: null },
      { text: "1 egg", group: null },
    ],
    steps: [{ text: "Bake.", group: null }],
  });
});

test("rejects a household preference, which cannot be verified", async () => {
  const { calls, person } = await openCase(line("one"), {
    "POST /challenges/one/reject": {
      challenge_id: "one",
      state: "rejected",
      version: "v2",
    },
  });
  await person.type(reasonField(), "We like more");
  await person.click(
    screen.getByRole("checkbox", { name: /our household prefers/ }),
  );
  expect(verify()).toHaveAccessibleDescription(
    "A household preference can only be rejected.",
  );
  await person.click(button("Reject Line one"));
  await screen.findByText("Rejected.");
  expect(sent(calls, "POST /challenges/one/reject")[0].body).toMatchObject({
    version: "v1-one",
    reason: "We like more",
    correction_origin: "household_preference",
  });
});

test("a refused decision keeps everything typed, and the newest version can still be sent", async () => {
  const ok = { challenge_id: "one", state: "verified", version: "v3" };
  const { calls, person } = await openCase(line("one"), {
    "GET /challenges/one": inTurn(line("one"), line("one", { version: "v2" })),
    "POST /challenges/one/verify": inTurn(
      refuse(409, {
        code: "challenge_changed",
        message: "This case changed.",
        version: "v2",
      }),
      lost,
      ok,
    ),
    "POST /challenges/one/assign-family": refuse(422, "Not a family name"),
  });
  await person.type(reasonField(), "Read it");
  await person.clear(field("Part 2 means"));
  await person.type(field("Part 2 means"), "mug");
  await person.type(field("Source family of Line one"), "two words");
  await person.click(verify());
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This case changed.",
  );
  await person.click(button("Assign the source family of Line one"));
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent("Not a family name"),
  );
  await person.click(button("Load the newest version of Line one"));
  await screen.findByText(/newest version\. What you typed is still here/);
  expect(reasonField()).toHaveValue("Read it");
  expect(field("Part 2 means")).toHaveValue("mug");
  expect(field("Source family of Line one")).toHaveValue("two words");

  // A lost reply is sent again with its key.
  await person.click(verify());
  await screen.findByRole("alert");
  await person.click(verify());
  await screen.findByText("Verified.");
  const [first, second, third] = sent(calls, "POST /challenges/one/verify");
  expect([first, second, third].map((call) => call.body.version)).toEqual([
    "v1-one",
    "v2",
    "v2",
  ]);
  expect(second.body.operation_id).toBe(third.body.operation_id);
  expect(second.body.operation_id).not.toBe(first.body.operation_id);
});

test("assigns a family, follows the case it joined and takes it back", async () => {
  const joined = line("two", {
    source_family: "Family",
    evidence: [evidence("one"), evidence("two")],
    evidence_count: 2,
    version: "v2",
  });
  const { calls, person } = await openCase(line("one"), {
    "GET /challenges/two": joined,
    "POST /challenges/one/assign-family": {
      challenge_id: "two",
      state: "unverified",
      version: "v2",
    },
    "POST /challenges/two/assign-family": {
      challenge_id: "one",
      state: "unverified",
      version: "v3",
    },
  });
  expect(
    screen.queryByRole("button", { name: /^Take back/ }),
  ).not.toBeInTheDocument();
  await person.type(reasonField(), "Kept");
  await person.type(field("Source family of Line one"), " Family {Enter}");
  await screen.findByText("The source family was assigned.");
  expect(
    within(
      await screen.findByRole("list", { name: "Evidence for Line one" }),
    ).getAllByRole("listitem"),
  ).toHaveLength(2);
  expect(reasonField()).toHaveValue("Kept");
  await person.click(button("Take back the assigned family of Line one"));
  await screen.findByText("The assignment was taken back.");
  const bodies = calls
    .filter((call) => call.path.endsWith("/assign-family"))
    .map(({ path, body }) => [path, body.version, body.source_family]);
  expect(bodies).toEqual([
    ["/challenges/one/assign-family", "v1-one", "Family"],
    ["/challenges/two/assign-family", "v2", null],
  ]);
});

test("gives the reason when verify or export is off", async () => {
  const sealed = summary("sealed-case", { title: null, sealed: true });
  const { person } = await openList({
    [LIST]: list(
      verified("ready"),
      sealed,
      summary("new"),
      summary("no", { state: "rejected" }),
      verified("gone", { source_available: false }),
      verified("own", { source_family: "recipe:1" }),
    ),
    "GET /challenges/sealed-case": {
      ...line("sealed-case"),
      ...sealed,
      input: null,
      suggested_answer: null,
      recorded_answer: null,
      decision: decision({ expected: null }),
    },
    "GET /challenges/gone": line("gone", {
      input: null,
      suggested_answer: null,
      recorded_answer: null,
      source_available: false,
      decision: decision(),
    }),
  });
  const box = (name: string) => screen.getByRole("checkbox", { name });
  await waitFor(() => expect(box("Export Line ready")).toBeEnabled());
  for (const [name, why] of [
    ["sealed case sealed-c", "Held back for final testing"],
    ["Line new", "Verify it before you export it."],
    ["Line no", "Verify it before you export it."],
    ["Line gone", "Its source is gone or has changed."],
    ["Line own", "Assign it a source family before you export it."],
  ]) {
    expect(box("Export " + name)).toBeDisabled();
    expect(box("Export " + name)).toHaveAccessibleDescription(
      expect.stringContaining(why),
    );
  }
  expect(box("Export Line new")).toHaveAccessibleDescription(
    "Not verified · Unfamiliar wording · High risk · Seen 1 time · 1 call · " +
      "url:https://a.example/new Verify it before you export it.",
  );
  expect(button("Preview challenge file")).toHaveAccessibleDescription(
    "Choose at least one verified case to export.",
  );

  await person.click(button("Review sealed case sealed-c"));
  const blocked = await screen.findByRole("button", { name: /^Verify sealed/ });
  expect(blocked).toHaveAccessibleDescription(
    "This case is held back for final testing, so nobody can verify it.",
  );
  await person.click(button("Back to the challenge cases"));
  expect(button("Review sealed case sealed-c")).toHaveFocus();
  await person.click(button("Review Line gone"));
  expect(
    await screen.findByRole("button", { name: /^Verify Line gone/ }),
  ).toHaveAccessibleDescription(/source is gone or has changed/);
  expect(screen.getByText(/Verified by alice on/)).toHaveTextContent(
    "Reason: Checked it",
  );
});

test("shows the words of a decision only on the line it was made on", async () => {
  await openCase(
    line("one", {
      evidence: [
        evidence("lost", { source_available: false }),
        evidence("one"),
        evidence("two"),
      ],
      earlier_decisions: [
        decision(),
        decision({ evidence_id: "evidence-two", decided_by: "beth" }),
      ],
    }),
  );
  const [own, other] = screen
    .getAllByText(/^Verified by/)
    .map((node) => node.nextElementSibling);
  expect(own).toHaveTextContent("Unit “cups” at 4–8, meaning cup");
  expect(other).toHaveTextContent("Unit at 4–8, meaning cup");
});

test("filters the list and tells equal lines apart", async () => {
  const same = { title: "2 glugs milk" };
  const { calls, person } = await openList({
    [LIST]: list(
      summary("a", same),
      summary("b", same),
      summary("c", { ...same, source_family: "url:https://a.example/b" }),
    ),
    "GET /challenges?reason=disputed": list(),
    "GET /challenges?reason=disputed&state=verified": refuse(503, "Broken"),
  });
  expect(
    await screen.findByRole("button", {
      name: "Review 2 glugs milk from url:https://a.example/a",
    }),
  ).toBeVisible();
  expect(button("Review 2 glugs milk (b)")).toBeVisible();
  expect(button("Review 2 glugs milk (c)")).toBeVisible();
  await person.selectOptions(
    screen.getByRole("combobox", { name: /found because/ }),
    "Disputed",
  );
  await screen.findByText("No case matches these filters.");
  await person.selectOptions(
    screen.getByRole("combobox", { name: /in state/ }),
    "Verified",
  );
  expect(await screen.findByRole("alert")).toHaveTextContent("Broken");
  expect(
    calls
      .map((call) => call.path)
      .filter((path) => path.startsWith("/challenges")),
  ).toEqual([
    "/challenges",
    "/challenges?reason=disputed",
    "/challenges?reason=disputed&state=verified",
  ]);
});

test("previews, reviews and downloads the chosen cases", async () => {
  const { calls, person } = await openList({
    [LIST]: list(verified("one"), verified("two"), verified("old")),
    [PREVIEW]: preview(["one", "two"], {
      exclusions: [
        { kind: "case", id: "old", code: "source_missing", message: "Gone." },
      ],
    }),
    [EXPORT]: () => new Response("bytes"),
  });
  for (const id of ["one", "two", "old"])
    await person.click(
      await screen.findByRole("checkbox", { name: "Export Line " + id }),
    );
  await person.click(button("Preview challenge file"));
  const shown = await screen.findByRole("region", {
    name: "Challenge preview",
  });
  expect(
    within(shown).getByRole("heading", { name: "Challenge preview" }),
  ).toHaveFocus();
  expect(within(shown).getByText("Line old: Gone.")).toBeVisible();
  const first = within(shown).getByRole("article", { name: "Case Line one" });
  for (const words of [
    "Names and private notes are not detected.",
    "Verified by: username (1)",
    "Amount “2” at 2–3, meaning 2",
    "Must stay unknown: Other",
    "Other “🍋” at 0–1, kind unknown, unfamiliar",
    "digest-one",
  ])
    expect(first).toHaveTextContent(words);
  expect(
    within(shown).getByText(
      "The file is saved to this device. Stockpot sends it nowhere.",
    ),
  ).toBeVisible();
  const download = button("Download challenge file");
  expect(download).toHaveAccessibleDescription("2 of 2 still to review.");
  await person.click(download);
  expect(sent(calls, EXPORT)).toHaveLength(0);
  for (const id of ["one", "two"])
    await person.click(
      screen.getByRole("checkbox", { name: "I reviewed Line " + id }),
    );
  await person.click(download);
  await screen.findByText(/went to your browser’s downloads/);
  expect(clicked).toEqual(["stockpot-challenges-v1.json"]);
  expect(sent(calls, EXPORT)[0].body).toEqual({
    challenge_ids: ["one", "two"],
    preview_digest: "digest",
    reviewed_challenge_ids: ["one", "two"],
  });
});

test("a refused export drops the review, and a missing case the choice", async () => {
  const { person } = await openList({
    [LIST]: list(verified("one")),
    [PREVIEW]: inTurn(preview(["one"]), refuse(404, "Not found")),
    [EXPORT]: refuse(409, { code: "preview_changed", message: "It changed." }),
  });
  const box = await screen.findByRole("checkbox", { name: "Export Line one" });
  await person.click(box);
  await person.click(button("Preview challenge file"));
  await person.click(
    await screen.findByRole("checkbox", { name: "I reviewed Line one" }),
  );
  await person.click(button("Download challenge file"));
  expect(await screen.findByRole("alert")).toHaveTextContent("It changed.");
  expect(
    screen.queryByRole("region", { name: "Challenge preview" }),
  ).not.toBeInTheDocument();
  expect(clicked).toEqual([]);
  await person.click(button("Preview challenge file"));
  await screen.findByText(/A chosen case no longer exists/);
  expect(
    screen.getByRole("checkbox", { name: "Export Line one" }),
  ).not.toBeChecked();
  expect(button("Preview challenge file")).toHaveFocus();
  await person.click(screen.getByRole("checkbox", { name: "Export Line one" }));
  await person.click(button("Leave out Line one"));
  expect(screen.getByRole("heading", { name: "Challenge file" })).toHaveFocus();
});

test("a case that an assignment seals loses its name too", async () => {
  const sealed = {
    ...line("one"),
    title: null,
    sealed: true,
    input: null,
    suggested_answer: null,
    recorded_answer: null,
  };
  const { person } = await openCase(line("one"), {
    "GET /challenges/one": inTurn(line("one"), sealed),
    "POST /challenges/one/assign-family": {
      challenge_id: "one",
      state: "unverified",
      version: "v2",
    },
  });
  await person.type(field("Source family of Line one"), "Kept-Back");
  await person.click(button("Assign the source family of Line one"));
  expect(
    await screen.findByRole("heading", { name: "Review of sealed case one" }),
  ).toHaveFocus();
  expect(screen.queryByText(/Line one/)).not.toBeInTheDocument();
});

test("a chosen case that is sealed meanwhile leaves the choice", async () => {
  const { person } = await openList({
    [LIST]: inTurn(
      list(verified("one"), verified("two")),
      list(verified("one", { title: null, sealed: true }), verified("two")),
    ),
  });
  for (const id of ["one", "two"])
    await person.click(
      await screen.findByRole("checkbox", { name: "Export Line " + id }),
    );
  await person.click(button("Refresh challenge cases"));
  await screen.findByText(/A chosen case is held back now/);
  expect(screen.queryByText(/Line one/)).not.toBeInTheDocument();
  expect(button("Leave out Line two")).toBeVisible();
});

test("a late reply changes nothing", async () => {
  const held: Array<(value: unknown) => void> = [];
  const hold = () => new Promise((resolve) => held.push(resolve));
  const { person } = await openList({
    [LIST]: list(summary("one"), summary("two"), verified("three")),
    "GET /challenges/one": hold,
    "GET /challenges/two": line("two"),
    "POST /challenges/two/reject": hold,
    [PREVIEW]: hold,
  });
  await person.click(
    await screen.findByRole("button", { name: "Review Line one" }),
  );
  await person.click(button("Review Line two"));
  await screen.findByRole("heading", { name: "Review of Line two" });
  await act(async () => held[0](line("one")));
  expect(
    screen.getByRole("heading", { name: "Review of Line two" }),
  ).toBeVisible();

  // A decision still on its way when the case is left.
  await person.type(field("Reason for the decision about Line two"), "No");
  await person.click(button("Reject Line two"));
  expect(button("Reject Line two")).toHaveAccessibleDescription("Working…");
  await person.click(button("Back to the challenge cases"));
  await act(async () =>
    held[1]({ challenge_id: "two", state: "rejected", version: "v2" }),
  );
  expect(screen.queryByText("Rejected.")).not.toBeInTheDocument();
  expect(button("Review Line one")).toBeVisible();

  // A preview for a choice that is gone, and one for another account.
  const box = () => screen.getByRole("checkbox", { name: "Export Line three" });
  await person.click(box());
  await person.click(button("Preview challenge file"));
  await person.click(box());
  await act(async () => held[2](preview(["three"])));
  expect(screen.queryByRole("article")).not.toBeInTheDocument();
  await person.click(box());
  await person.click(button("Preview challenge file"));
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => held[3](preview(["three"])));
  expect(screen.queryByRole("article")).not.toBeInTheDocument();
});

test("closing returns the focus and forgets the choice", async () => {
  const { person } = await openList({ [LIST]: list(verified("one")) });
  await person.click(
    await screen.findByRole("checkbox", { name: "Export Line one" }),
  );
  await person.click(button("Close challenge cases"));
  expect(button("Review challenge cases")).toHaveFocus();
  await person.click(button("Review challenge cases"));
  expect(
    await screen.findByRole("checkbox", { name: "Export Line one" }),
  ).not.toBeChecked();
});

test("each list says that it loads, is empty or failed", async () => {
  const slow = held();
  const { person } = await openList({
    [LIST]: inTurn(slow.route, refuse(503, "Broken"), list()),
  });
  const empty =
    "No case yet. Disputed, invalid, costly and corrected results appear here.";
  expect(screen.getByText("Loading challenge cases…")).toBeVisible();
  expect(screen.queryByText(empty)).not.toBeInTheDocument();
  await slow.answer(refuse(503, "Not now."));
  expect(await screen.findByRole("alert")).toHaveTextContent("Not now.");
  expect(screen.queryByText("Loading challenge cases…")).toBeNull();
  expect(screen.queryByText(empty)).not.toBeInTheDocument();
  await person.click(button("Refresh challenge cases"));
  expect(await screen.findByText(/Broken/)).toBeVisible();
  await person.click(button("Refresh challenge cases"));
  expect(await screen.findByText(empty)).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("a case that cannot be opened says so beside it", async () => {
  const { person } = await openList({
    [LIST]: list(summary("one"), summary("two")),
    "GET /challenges/two": refuse(503, "Not now."),
  });
  await person.click(
    await screen.findByRole("button", { name: "Review Line two" }),
  );
  const problem = await screen.findByRole("alert");
  expect(problem).toHaveTextContent("Line two could not be opened. Not now.");
  expect(problem.parentElement).toContainElement(button("Review Line two"));
});

test("the filters and the choice stay during a review", async () => {
  const { person } = await openList({
    [LIST]: list(verified("one"), summary("two")),
    "GET /challenges?state=verified": list(verified("one")),
    "GET /challenges/one": line("one", { state: "verified" }),
  });
  const state = () => screen.getByRole("combobox", { name: /in state/ });
  await person.click(
    await screen.findByRole("checkbox", { name: "Export Line one" }),
  );
  await person.selectOptions(state(), "Verified");
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: /Line two/ })).toBeNull(),
  );
  await person.click(button("Review Line one"));
  await screen.findByRole("heading", { name: "Review of Line one" });
  // Closing the page now would lose what is typed, so only the way back is offered.
  expect(
    screen.queryByRole("button", { name: "Close challenge cases" }),
  ).not.toBeInTheDocument();
  await person.click(button("Back to the challenge cases"));
  expect(button("Review Line one")).toHaveFocus();
  expect(state()).toHaveValue("verified");
  expect(
    screen.getByRole("checkbox", { name: "Export Line one" }),
  ).toBeChecked();
  expect(button("Close challenge cases")).toBeVisible();
});

test("a lost download keeps the review", async () => {
  const { calls, person } = await openList({
    [LIST]: list(verified("one")),
    [PREVIEW]: preview(["one"]),
    [EXPORT]: inTurn(lost, () => new Response("bytes")),
  });
  await person.click(
    await screen.findByRole("checkbox", { name: "Export Line one" }),
  );
  await person.click(button("Preview challenge file"));
  const reviewed = await screen.findByRole("checkbox", {
    name: "I reviewed Line one",
  });
  await person.click(reviewed);
  await person.click(button("Download challenge file"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The server gave no answer.",
  );
  expect(reviewed).toBeChecked();
  expect(clicked).toEqual([]);
  await person.click(button("Download challenge file"));
  await screen.findByText(/went to your browser’s downloads/);
  expect(clicked).toEqual(["stockpot-challenges-v1.json"]);
  const [first, second] = sent(calls, EXPORT);
  expect(second.body).toEqual(first.body);
});

const MAYBE =
  "It may have been saved. Sending it again does not save it twice.";
test.each([
  ["reject", "Reason for the decision about Line one", "Reject Line one"],
  [
    "assign-family",
    "Source family of Line one",
    "Assign the source family of Line one",
  ],
])(
  "a decision without an answer says that it may be saved · %s",
  async (action, typed, press) => {
    const { calls, person } = await openCase(line("one"), {
      ["POST /challenges/one/" + action]: inTurn(
        lost,
        refuse(422, "Say more."),
        lost,
      ),
    });
    await person.type(field(typed), "My words");
    await person.click(button(press));
    const problem = await screen.findByRole("alert");
    expect(problem).toHaveTextContent("The server gave no answer. " + MAYBE);
    expect(problem.parentElement).toContainElement(button(press));
    await person.click(button(press));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("Say more."),
    );
    expect(screen.getByRole("alert")).not.toHaveTextContent(MAYBE);
    expect(field(typed)).toHaveValue("My words");
    const [first, second] = sent(calls, "POST /challenges/one/" + action);
    expect(second.body).toEqual(first.body);
  },
);

test("a busy database says itself whether it saved", async () => {
  const words =
    "The database is busy. This attempt saved nothing, and trying again is safe.";
  const busy = () => refuse(503, { code: "busy", message: words });
  const { person } = await openCase(line("one"), {
    "POST /challenges/one/reject": inTurn(busy, lost, busy),
  });
  await person.type(reasonField(), "No");
  const reject = async (says: string) => {
    await person.click(button("Reject Line one"));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(says),
    );
  };
  await reject(words);
  await reject("The server gave no answer. " + MAYBE);
  // The try before may still have been saved.
  await reject(words + " " + MAYBE);
});

test("a case sealed by its assignment leaves the choice, even if the list fails", async () => {
  const { person } = await openList({
    [LIST]: inTurn(list(verified("one"), verified("two")), refuse(503)),
    "GET /challenges/one": inTurn(line("one"), {
      ...line("one"),
      title: null,
      sealed: true,
      input: null,
      suggested_answer: null,
      recorded_answer: null,
    }),
    "POST /challenges/one/assign-family": {
      challenge_id: "one",
      state: "unverified",
      version: "v2",
    },
  });
  await person.click(
    await screen.findByRole("checkbox", { name: "Export Line one" }),
  );
  await person.click(button("Review Line one"));
  await person.type(
    await screen.findByRole("textbox", { name: "Source family of Line one" }),
    "Kept-Back",
  );
  await person.click(button("Assign the source family of Line one"));
  await screen.findByRole("heading", { name: "Review of sealed case one" });
  await person.click(button("Back to the challenge cases"));
  expect(screen.getByText(/A chosen case is held back now/)).toBeVisible();
  expect(screen.queryByText(/Line one/)).not.toBeInTheDocument();
});
