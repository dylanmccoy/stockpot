import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { held, inTurn, lost, refuse, sent, serve } from "./fakeServer";
import {
  bundleFile as file,
  NO_RUNS,
  renderEvaluations,
} from "./renderEvaluations";

const PREVIEW = "POST /evaluation-bundles/import/preview";
const IMPORT = "POST /evaluation-bundles/import";
const LIST = "GET /evaluation-namespaces";
const ID = "0a1b2c3d-3c1d-4e8a-9f60-7d2c41a5e913";

const checked = {
  dataset_version: "p09-1",
  byte_size: 3535,
  case_count: 2,
  attachment_count: 0,
  split_counts: { representative: 1, challenge: 1, regression: 0 },
  cases: ["one", "two"].map((case_id) => ({
    case_id,
    title: "Title of " + case_id,
    split: "challenge",
    source_family: "family-" + case_id,
    license: case_id === "two" ? null : "Synthetic fixture",
    verified_by: "curator",
    verified_at: "2026-12-18T00:00:00+00:00",
  })),
};
const reply = {
  namespace_id: ID,
  dataset_version: "p09-1",
  case_count: 2,
  attachment_count: 0,
};
const summary = {
  ...reply,
  byte_size: 3535,
  created_at: "2026-12-23T10:00:00+00:00",
};
const listing = (...namespaces: object[]) => ({
  namespaces,
  namespaces_truncated: false,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

async function open(routes: Record<string, unknown> = {}) {
  const calls = serve({
    ...NO_RUNS,
    [LIST]: listing(),
    [PREVIEW]: checked,
    [IMPORT]: reply,
    ...routes,
  });
  const user = userEvent.setup();
  const view = renderEvaluations();
  await user.click(await screen.findByRole("button", { name: "Import cases" }));
  return { calls, user, ...view };
}

const picker = () => screen.getByLabelText(/^Bundle file/);
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const cases = () => screen.findByRole("region", { name: "Cases in the file" });

/** The bytes and key of every request to one route. */
const uploads = (route: string) =>
  vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => "POST /" + String(url).slice(5) === route)
    .map(([, init]) => ({
      text: new TextDecoder().decode(init!.body as ArrayBuffer),
      key: (init!.headers as Record<string, string>)["X-Operation-Key"],
    }));

test("imports the bytes that were previewed", async () => {
  const { user } = await open({
    [LIST]: inTurn(listing(), listing(), listing(summary)),
  });
  const chosen = file("the exact bytes");
  await user.upload(picker(), chosen);
  expect(within(await cases()).getAllByRole("listitem")).toHaveLength(2);
  expect(uploads(IMPORT)).toEqual([]);

  // The file on the device changes after the preview.
  chosen.arrayBuffer = async () => new TextEncoder().encode("other").buffer;
  await user.click(button("Import 2 cases"));
  const done = await screen.findByText(/^Imported p09-1, 2 cases, 0a1b2c3d\./);
  expect(done).toHaveFocus();
  expect(uploads(PREVIEW)).toEqual([{ text: "the exact bytes" }]);
  expect(uploads(IMPORT)).toEqual([
    { text: "the exact bytes", key: expect.stringMatching(/.{36}/) },
  ]);
  expect(
    await screen.findByRole("button", {
      name: "Open p09-1, 2 cases, 0a1b2c3d",
    }),
  ).toBeVisible();
  expect(
    screen.queryByRole("region", { name: "Cases in the file" }),
  ).toBeNull();
});

test("says what the digests do not prove", async () => {
  const { user } = await open();
  await user.upload(picker(), file("a"));
  const shown = await cases();
  expect(shown).toHaveTextContent(
    "The digests in the file match its contents. They do not show who made it. Its license and verification are claims in the file that Stockpot has not checked.",
  );
  const [one, two] = within(shown).getAllByRole("listitem");
  expect(one).toHaveTextContent(
    "The file says curator verified it at 2026-12-18T00:00:00+00:00.",
  );
  expect(one).toHaveTextContent("Synthetic fixture");
  expect(two).toHaveTextContent("No license recorded");
  expect(shown).toHaveTextContent(
    "2 cases and 0 sources from p09-1, 3,535 bytes. By split: 1 representative, 1 challenge, 0 regression.",
  );
});

test("another file or cancelling clears the preview", async () => {
  const { user, calls } = await open({
    [PREVIEW]: inTurn(checked, { ...checked, case_count: 1 }, checked),
  });
  await user.upload(picker(), file("a"));
  await cases();
  await user.upload(picker(), file("b", "other.json"));
  expect(await screen.findByText("Cases in other.json")).toHaveFocus();
  expect(button("Import 1 case")).toBeVisible();

  await user.click(button("Cancel import"));
  expect(
    screen.queryByRole("region", { name: "Cases in the file" }),
  ).toBeNull();
  expect(picker()).toHaveFocus();
  expect(button("Import bundle")).toHaveAttribute("aria-disabled", "true");
  await user.click(button("Import bundle"));
  expect(sent(calls, IMPORT)).toEqual([]);
  expect(screen.getByText("Choose a bundle file to import.")).toBeVisible();
});

test("a lost reply is retried with the same key", async () => {
  const { user } = await open({ [IMPORT]: inTurn(lost, lost, lost, reply) });
  await user.upload(picker(), file("a"));
  await cases();
  await user.click(button("Import 2 cases"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "bundle.json could not be imported. The server gave no answer. Import again before you leave this screen. If the first import was saved, it is then not saved twice.",
  );
  await user.click(button("Import 2 cases"));
  await waitFor(() => expect(uploads(IMPORT)).toHaveLength(2));

  // The same file chosen again, even after closing, is still the same import.
  await user.click(button("Close import"));
  await user.click(button("Import cases"));
  for (const name of ["again.json", "third.json"]) {
    await user.upload(picker(), file("a", name));
    await cases();
    await user.click(button("Import 2 cases"));
    await waitFor(() =>
      expect(uploads(IMPORT)).toHaveLength(name === "again.json" ? 3 : 4),
    );
  }
  expect(await screen.findByText(/^Imported p09-1/)).toBeVisible();
  const keys = uploads(IMPORT).map((upload) => upload.key);
  expect(new Set(keys).size).toBe(1);

  // Once it is settled, importing the file again is a new import.
  await user.upload(picker(), file("a"));
  await cases();
  await user.click(button("Import 2 cases"));
  await waitFor(() => expect(uploads(IMPORT)).toHaveLength(5));
  expect(uploads(IMPORT)[4].key).not.toBe(keys[0]);
});

test("every import without an answer keeps its own key", async () => {
  const { user } = await open({ [IMPORT]: inTurn(lost, lost, reply, reply) });
  for (const [index, content] of ["a", "b", "a", "b"].entries()) {
    await user.upload(picker(), file(content));
    await cases();
    await user.click(button("Import 2 cases"));
    await waitFor(() => expect(uploads(IMPORT)).toHaveLength(index + 1));
  }
  const keys = uploads(IMPORT).map((upload) => upload.key);
  expect(keys[2]).toBe(keys[0]);
  expect(keys[3]).toBe(keys[1]);
  expect(keys[1]).not.toBe(keys[0]);
});

test("lists problems in words", async () => {
  const { user } = await open({
    [PREVIEW]: inTurn(
      refuse(422, {
        message: "This file cannot be imported.",
        fields: [
          { field: "entries[0].split", message: "This must be challenge." },
          { field: "", message: "Something else." },
        ],
        fields_truncated: true,
      }),
      checked,
    ),
    [IMPORT]: refuse(422, {
      message: "This file cannot be imported.",
      fields: [{ field: "entries[0]", message: "Held back." }],
      fields_truncated: false,
    }),
  });
  await user.upload(picker(), file("a"));
  const problems = await screen.findByRole("region", {
    name: "Problems in the file",
  });
  expect(
    within(problems)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual([
    "entries[0].split: This must be challenge.",
    "Whole file: Something else.",
  ]);
  expect(problems).toHaveTextContent("Only the first 2 problems are listed.");
  expect(button("Import bundle")).toHaveAccessibleDescription(
    "This file has problems, so it cannot be imported.",
  );

  // A file can also become unusable between the preview and the import.
  await user.upload(picker(), file("b"));
  await cases();
  await user.click(button("Import 2 cases"));
  expect(await screen.findByText(/Held back\./)).toBeVisible();
  expect(
    screen.queryByRole("region", { name: "Cases in the file" }),
  ).toBeNull();
});

test("a file over the limit is not sent", async () => {
  const { user, calls } = await open();
  const large = file("a");
  Object.defineProperty(large, "size", { value: 10 * 1024 * 1024 + 1 });
  await user.upload(picker(), large);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "bundle.json is larger than 10 MiB, so it cannot be imported.",
  );
  expect(sent(calls, PREVIEW)).toEqual([]);
});

test("a preview without an answer can be tried again", async () => {
  const { user } = await open({ [PREVIEW]: inTurn(lost, checked) });
  await user.upload(picker(), file("a"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "bundle.json could not be checked.",
  );
  await user.click(button("Check bundle.json again"));
  expect(await cases()).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("late replies change nothing", async () => {
  const first = deferred<object>();
  const second = deferred<object>();
  const { user, calls } = await open({
    [PREVIEW]: inTurn(
      () => first.promise,
      checked,
      () => second.promise,
    ),
  });
  await user.upload(picker(), file("a"));
  expect(screen.getByText("Checking the file…")).toBeVisible();
  await user.upload(picker(), file("b", "newer.json"));
  await cases();
  await act(async () => first.resolve({ ...checked, case_count: 9 }));
  expect(screen.getByText("Cases in newer.json")).toBeVisible();
  expect(button("Import 2 cases")).toBeVisible();

  // Closed, then opened again.
  await user.upload(picker(), file("c"));
  await user.click(button("Close import"));
  expect(button("Import cases")).toHaveFocus();
  await user.click(button("Import cases"));
  await act(async () => second.resolve(checked));
  expect(
    screen.queryByRole("region", { name: "Cases in the file" }),
  ).toBeNull();
  expect(sent(calls, IMPORT)).toEqual([]);
});

test.each(["another file", "cancelling", "closing", "another account"])(
  "a late import reply changes nothing after %s",
  async (how) => {
    const late = deferred<object>();
    const { user, signOut } = await open({ [IMPORT]: () => late.promise });
    await user.upload(picker(), file("a"));
    await cases();
    await user.click(button("Import 2 cases"));
    expect(screen.getByText("Importing…")).toBeVisible();
    if (how === "another file") {
      await user.upload(picker(), file("b", "newer.json"));
      await screen.findByText("Cases in newer.json");
    } else if (how === "cancelling") await user.click(button("Cancel import"));
    else if (how === "closing") await user.click(button("Close import"));
    else sessionStorage.setItem("platform-token", "bob");
    if (how === "another file" || how === "cancelling")
      expect(
        screen.getByText(
          "The import of bundle.json had already been sent, so it may be saved. Refresh the imported cases to see.",
        ),
      ).toBeVisible();
    await act(async () => late.resolve(reply));
    expect(screen.queryByText(/^Imported p09-1/)).toBeNull();
    expect(signOut).not.toHaveBeenCalled();
  },
);

const entry = {
  case_id: "one",
  split: "challenge",
  source_family: "family-one",
  input: {
    media_type: "text/html",
    origin: "https://synthetic.invalid/r",
    text: "<b>Page</b>\n<script>alert(1)</script>",
    sha256: "input-hash",
  },
  expected: {
    title: "<i>Syrup</i>",
    ingredients: [{ text: "1 cup <u>sugar</u>", group: null }],
    steps: [],
  },
  verification: {
    review_level: "verified",
    correction_origin: null,
    verified_by: "<b>curator</b>",
    verified_at: "2026-12-18T00:00:00+00:00",
    reason: "Checked.",
  },
  provenance: null,
  license: "<a href='x'>Free</a>",
  versions: { dataset: "p09-1", scorer: "s/1", redaction: "r/1" },
  digest: "digest-one",
};

test("shows page text as text", async () => {
  const { user, container } = await open({
    [LIST]: listing(summary),
    ["GET /evaluation-namespaces/" + ID]: {
      ...summary,
      entries: [entry],
      attachments: [
        { media_type: "text/plain", text: "<b>Source</b>", sha256: "h" },
      ],
    },
  });
  const opener = await screen.findByRole("button", {
    name: "Open p09-1, 2 cases, 0a1b2c3d",
  });
  await user.click(opener);
  const opened = await screen.findByRole("region", {
    name: "Opened imported cases",
  });
  expect(within(opened).getByRole("heading", { level: 2 })).toHaveFocus();
  for (const shown of [
    "<i>Syrup</i>",
    "1 cup <u>sugar</u>",
    "<b>curator</b>",
    "<a href='x'>Free</a>",
    "Stockpot has not checked its license or verification.",
  ])
    expect(opened).toHaveTextContent(shown);
  expect(
    within(opened).getByRole("region", { name: "Imported input of one" })
      .textContent,
  ).toBe(entry.input.text);
  expect(
    within(opened).getByRole("region", { name: "Text of imported source 1" })
      .textContent,
  ).toBe("<b>Source</b>");
  expect(container.querySelector("b, i, u, a, script")).toBeNull();

  await user.click(button("Close p09-1, 2 cases, 0a1b2c3d"));
  expect(
    screen.queryByRole("region", { name: "Opened imported cases" }),
  ).toBeNull();
  expect(screen.getByRole("heading", { name: "Imported cases" })).toHaveFocus();
});

test("says when the imported cases cannot be listed", async () => {
  const { user } = await open({
    [LIST]: inTurn(refuse(503), refuse(503), listing()),
  });
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The imported cases could not be listed.",
  );
  expect(screen.queryByText("Nothing imported yet.")).toBeNull();
  await user.click(button("Refresh imported cases"));
  expect(await screen.findByText("Nothing imported yet.")).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("says where imported cases are replayed", async () => {
  await open({
    [LIST]: { namespaces: [summary], namespaces_truncated: true },
  });
  expect(
    await screen.findByText(
      "Only the latest 1 imports are listed and can be replayed in “Evaluation runs”.",
    ),
  ).toBeVisible();
  expect(
    screen.getByText(
      "They can be replayed offline in “Evaluation runs” and are used for nothing else. They cannot be changed or deleted.",
    ),
  ).toBeVisible();
});

test("says that imported cases are opening", async () => {
  const other = { ...summary, namespace_id: "ffffffff" + ID.slice(8) };
  const slow = held();
  const { user } = await open({
    [LIST]: listing(summary, other),
    ["GET /evaluation-namespaces/" + ID]: slow.route,
    ["GET /evaluation-namespaces/" + other.namespace_id]: refuse(503),
  });
  const items = async () =>
    within(
      (await screen.findByRole("button", { name: /^Open .*0a1b2c3d/ })).closest(
        "ul",
      )!,
    ).getAllByRole("listitem");
  const [first, second] = await items();
  await user.click(within(first).getByRole("button"));
  expect(first).toHaveTextContent("Opening…");
  expect(second).not.toHaveTextContent("Opening…");
  // Only the last one asked for counts, and a failure stands beside it.
  await user.click(within(second).getByRole("button"));
  expect(await within(second).findByRole("alert")).toHaveTextContent(
    "p09-1, 2 cases, ffffffff could not be opened.",
  );
  expect(screen.queryByText(/Opening…/)).toBeNull();
  await slow.answer({ ...summary, entries: [entry], attachments: [] });
  expect(
    screen.queryByRole("region", { name: "Opened imported cases" }),
  ).toBeNull();
});

test("closing one import keeps the failure of another", async () => {
  const other = { ...summary, namespace_id: "ffffffff" + ID.slice(8) };
  const { user } = await open({
    [LIST]: listing(summary, other),
    ["GET /evaluation-namespaces/" + ID]: {
      ...summary,
      entries: [entry],
      attachments: [],
    },
    ["GET /evaluation-namespaces/" + other.namespace_id]: refuse(503),
  });
  await user.click(
    await screen.findByRole("button", { name: /^Open .*0a1b2c3d/ }),
  );
  await screen.findByRole("region", { name: "Opened imported cases" });
  await user.click(button(/^Open .*ffffffff/));
  await screen.findByText(/ffffffff could not be opened/);
  await user.click(button(/^Close .*0a1b2c3d/));
  expect(screen.getByText(/ffffffff could not be opened/)).toBeVisible();
});
