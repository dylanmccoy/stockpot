import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import type { Reply } from "../src/platform/api";
import { button, call } from "./dinners";
import {
  devMode,
  inWebKit,
  openLibrary,
  register,
  SCREENS,
  settings,
  storedText,
  test,
} from "./fixtures";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";

const RUNS = "/evaluations";
type Tool = {
  title: string;
  opener: string;
  closer: string;
  address: string;
};
const EXPORT: Tool = {
  title: "Export cases",
  opener: "Export cases",
  closer: "Close export",
  address: RUNS + "/export",
};
const IMPORT: Tool = {
  title: "Import cases",
  opener: "Import cases",
  closer: "Close import",
  address: RUNS + "/import",
};
const TRAINING: Tool = {
  title: "Training examples",
  opener: "Export training examples",
  closer: "Close training examples",
  address: RUNS + "/training",
};
const CHALLENGES: Tool = {
  title: "Challenge cases",
  opener: "Review challenge cases",
  closer: "Close challenge cases",
  address: RUNS + "/challenges",
};
const TOOLS = [EXPORT, IMPORT, TRAINING, CHALLENGES];

const at = (page: Page) => new URL(page.url()).pathname;
const title = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });
const box = (page: Page, name: string | RegExp) =>
  page.getByRole("checkbox", { name });
const field = (page: Page, name: string | RegExp) =>
  page.getByRole("textbox", { name });
const file = (page: Page) => page.getByLabel(/^Bundle file/);
const FIXTURE = "../backend/tests/fixtures/bundle_v1.json";

// --- The most that the four pages can hold --------------------------------------------------
const ID = "c".repeat(128);
const FAMILY = "f".repeat(200);
const ORIGIN = "https://" + "o".repeat(120);
// Not “x”: WebKit adds up the kerning of each pair, and makes a word of 2000 of them no narrower than 360 px.
const LONG = "n".repeat(2000);
const SOURCE = "0a1b2c3d-3c1d-4e8a-9f60-7d2c41a5e913";
const TIME = "2026-12-20T10:00:00+00:00";
const KINDS = [
  "email",
  "phone",
  "secret_assignment",
  "bearer_token",
  "credential_url",
  "secret_query",
  "private_key",
  "identifier",
  "token",
  "username",
];

/** Answers each request of the four pages with as much as a reply can hold. */
async function fill(page: Page, line: string) {
  const reply = async (path: string, json: object) => {
    await page.route(
      (url) => url.pathname === "/api" + path,
      (route) => route.fulfill({ json }),
    );
  };
  const recipe: Reply<"ReviewedRecipe"> = {
    title: line,
    ingredients: [{ text: line, group: line }],
    steps: [{ text: line, group: null }],
  };
  const input: Reply<"CaseInput"> = {
    media_type: "text/html",
    origin: ORIGIN,
    text: `  <b>Two</b>\n\n${line}`,
    sha256: "a".repeat(64),
  };
  const entry: Reply<"BundleEntry"> = {
    case_id: ID,
    split: "challenge",
    source_family: FAMILY,
    input,
    expected: recipe,
    verification: {
      review_level: "verified",
      correction_origin: null,
      verified_by: line.slice(0, 200),
      verified_at: TIME,
      reason: line,
    },
    provenance: line,
    license: line,
    versions: { dataset: "p09-1", scorer: "s/1", redaction: "r/1" },
    digest: "b".repeat(64),
  };
  const removed = (id: string, kind: "case" | "import", path: string) => ({
    kind,
    id,
    path,
    categories: KINDS,
    count: 12,
  });

  const choices: Reply<"BundleChoices"> = {
    manifests: [
      {
        manifest_id: "p09",
        dataset_version: "p09-1",
        cases: [
          {
            case_id: ID,
            title: line,
            split: "challenge",
            source_family: FAMILY,
            license: line,
            available: true,
            code: null,
            reason: null,
          },
          {
            case_id: "unreviewed",
            title: null,
            split: "representative",
            source_family: "family",
            license: null,
            available: false,
            code: "not_verified",
            reason: "Nobody has verified it.",
          },
        ],
        cases_truncated: true,
        sealed_count: 3,
      },
    ],
    imports: [
      {
        import_id: SOURCE,
        title: line.slice(0, 200),
        media_type: "text/html",
        byte_size: 9,
        captured_at: TIME,
        state: "review",
      },
    ],
    imports_truncated: true,
    case_limit: 100,
    import_limit: 20,
    byte_limit: 10_485_760,
  };
  const bundle: Reply<"BundlePreview"> = {
    bundle: {
      format: "stockpot-evaluation-bundle",
      version: 1,
      entries: [entry],
      attachments: [{ media_type: "text/html", text: line, sha256: "h" }],
    },
    byte_size: 123_456,
    preview_digest: "digest",
    attachment_import_ids: [SOURCE],
    removals: [removed(ID, "case", "input.text")],
    exclusions: [
      {
        kind: "case",
        id: "gone",
        code: "gone",
        message: "It no longer exists.",
      },
    ],
  };
  await reply("/evaluation-bundles/choices", choices);
  await reply("/evaluation-bundles/preview", bundle);

  const listed: Reply<"ImportedDatasetList"> = {
    namespaces: [
      {
        namespace_id: SOURCE,
        dataset_version: "p09-1",
        byte_size: 9,
        case_count: 1,
        attachment_count: 1,
        created_at: TIME,
      },
    ],
    namespaces_truncated: true,
  };
  const checked: Reply<"CheckedBundle"> = {
    dataset_version: "p09-1",
    byte_size: 9,
    case_count: 1,
    attachment_count: 1,
    split_counts: { challenge: 1 },
    cases: [
      {
        case_id: ID,
        title: line,
        split: "challenge",
        source_family: FAMILY,
        license: null,
        verified_by: line.slice(0, 200),
        verified_at: TIME,
      },
    ],
  };
  const opened: Reply<"OpenedDataset"> = {
    ...listed.namespaces[0],
    entries: [entry],
    attachments: [{ media_type: "text/html", text: line, sha256: "h" }],
  };
  await reply("/evaluation-namespaces", listed);
  await reply("/evaluation-namespaces/" + SOURCE, opened);
  await reply("/evaluation-bundles/import/preview", checked);

  const training: Reply<"TrainingChoices"> = {
    manifests: [
      {
        manifest_id: "p09",
        dataset_version: "p09-1",
        cases: [
          {
            case_id: ID,
            title: line,
            split: "challenge",
            source_family: FAMILY,
            license: line,
            reasons: [],
            consent: {
              state: "allowed",
              version: 2,
              decided_by: "u".repeat(80),
              decided_at: TIME,
              reason: line.slice(0, 500),
            },
          },
          {
            case_id: "undecided",
            title: null,
            split: "challenge",
            source_family: "family",
            license: "CC0-1.0",
            reasons: [
              { code: "training_not_allowed", message: "Nobody allowed it." },
            ],
            consent: null,
          },
          {
            case_id: "unlicensed",
            title: null,
            split: "challenge",
            source_family: "family",
            license: null,
            reasons: [{ code: "no_license", message: "It has no license." }],
            consent: null,
          },
        ],
        cases_truncated: true,
        sealed_count: 3,
      },
    ],
    case_limit: 500,
    byte_limit: 10_485_760,
  };
  const examples: Reply<"TrainingPreview"> = {
    lines: [
      {
        schema: "stockpot-training-example/1",
        case_id: ID,
        dataset_version: "p09-1",
        redaction: "r/1",
        input,
        target: recipe,
        abstention: null,
        provenance: line,
        license: line,
      },
    ],
    byte_size: 123_456,
    preview_digest: "digest",
    removals: [],
    exclusions: [
      {
        case_id: "gone",
        reasons: [{ code: "gone", message: "It no longer exists." }],
      },
    ],
  };
  await reply("/training-exports/choices", training);
  await reply("/training-exports/preview", examples);

  const summary: Reply<"ChallengeSummary"> = {
    challenge_id: "one",
    task: "recipe",
    title: ID,
    state: "verified",
    reasons: ["disputed", "invalid", "unfamiliar", "repeatedly_corrected"],
    risk: "high",
    evidence_count: 2,
    call_count: 3,
    source_family: FAMILY,
    source_available: true,
    sealed: false,
    version: "v1",
  };
  const decision: Reply<"ChallengeDecision"> = {
    state: "rejected",
    expected: null,
    reason: line.slice(0, 500),
    correction_origin: "household_preference",
    decided_by: "u".repeat(80),
    decided_at: TIME,
    evidence_id: "import-1",
  };
  const under: Reply<"ChallengeCase"> = {
    ...summary,
    input: { media_type: "text/html", origin: ORIGIN, text: input.text },
    suggested_answer: recipe,
    recorded_answer: recipe,
    evidence: [
      {
        kind: "import",
        id: "import-1",
        reasons: ["repeatedly_corrected"],
        source_family: "other",
        call_count: 0,
        source_available: true,
      },
    ],
    decision: { ...decision, state: "verified", expected: recipe },
    earlier_decisions: [decision],
  };
  const other = (id: string, changes: object) => ({
    ...summary,
    challenge_id: id,
    title: id,
    source_family: "family",
    ...changes,
  });
  const cases: Reply<"ChallengeList"> = {
    challenges: [
      summary,
      other("sealed-case-id", { title: null, sealed: true }),
      other("unchecked", { state: "unverified" }),
      other("lost", { source_available: false }),
      other("unnamed", { source_family: "digest:1" }),
      other("two", { task: "measurement_spans", title: "A line" }),
    ],
    challenges_truncated: true,
  };
  const line_: Reply<"LineEntry"> = {
    ...entry,
    case_id: "two",
    task: "measurement_spans",
    input: { ...input, media_type: "text/plain", text: line },
    expected: {
      terms: [{ field: "food", start: 0, end: line.length, value: null }],
      abstain: ["unit"],
    },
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
  };
  const underLine: Reply<"ChallengeCase"> = {
    ...under,
    challenge_id: "two",
    task: "measurement_spans",
    title: "A line",
    state: "unverified",
    input: { media_type: "text/plain", origin: ORIGIN, text: line },
    suggested_answer: line_.expected,
    recorded_answer: line_.recorded_answer,
    decision: null,
    earlier_decisions: [],
  };
  const challenged: Reply<"ChallengePreview"> = {
    bundle: {
      format: "stockpot-challenges",
      version: 1,
      entries: [{ ...entry, case_id: "one" }, line_],
      attachments: [],
    },
    byte_size: 123_456,
    preview_digest: "digest",
    removals: [],
    exclusions: bundle.exclusions,
  };
  await reply("/challenges", cases);
  await reply("/challenges/one", under);
  await reply("/challenges/two", underLine);
  await reply("/challenges/export/preview", challenged);
}

const VIEWS = {
  export: async (page: Page) => {
    await page.goto(EXPORT.address);
    await box(page, /^c{128}/).check();
    await box(page, /^Attach /).check();
    await button(page, "Preview bundle").click();
    await expect(button(page, "Download bundle")).toBeVisible();
  },
  import: async (page: Page) => {
    await page.goto(IMPORT.address);
    await file(page).setInputFiles({
      name: "n".repeat(128) + ".json",
      mimeType: "application/json",
      buffer: Buffer.from("{}"),
    });
    await expect(button(page, "Import 1 case")).toBeVisible();
    await button(page, /^Open p09-1/).click();
    await expect(page.getByRole("article")).toHaveCount(2);
  },
  training: async (page: Page) => {
    await page.goto(TRAINING.address);
    await button(page, "Allow undecided for training").click();
    await box(page, /^Use c{128}/).check();
    await button(page, "Preview training examples").click();
    await expect(button(page, "Download training examples")).toBeVisible();
  },
  challenges: async (page: Page) => {
    await page.goto(CHALLENGES.address);
    await box(page, /^Export c{128}/).check();
    await button(page, "Preview challenge file").click();
    await expect(button(page, "Download challenge file")).toBeVisible();
  },
  review: async (page: Page) => {
    await page.goto(CHALLENGES.address);
    await button(page, /^Review c{128}/).click();
    await expect(field(page, "Title of the answer")).toBeVisible();
    for (const more of await page.locator("main summary").all())
      await more.click();
  },
  "review of a line": async (page: Page) => {
    await page.goto(CHALLENGES.address);
    await button(page, "Review A line").click();
    await expect(
      page.getByRole("group", { name: "Must stay unknown" }),
    ).toBeVisible();
    for (const more of await page.locator("main summary").all())
      await more.click();
  },
};
type View = keyof typeof VIEWS;
const NAMES = Object.keys(VIEWS) as View[];
/** One of the pages with as much on it as it can have. */
async function show(page: Page, view: View, line = LONG) {
  await register(page);
  await fill(page, line);
  await VIEWS[view](page);
}
const controls = (page: Page) =>
  page
    .locator("a, button, input, select, textarea, summary, main [tabindex='0']")
    .filter({ visible: true });
const background = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor);

for (const view of NAMES) {
  test(`does not scroll sideways · ${view}`, async ({ page }) => {
    await show(page, view);
    // Nothing scrolls by itself or is cut off either, except down in the text of a page.
    const cut = () =>
      page.evaluate(() =>
        [...document.querySelectorAll("main, main *")]
          .filter(
            (box) =>
              !box.closest("select, input, textarea, .sr-only") &&
              box.clientWidth > 0 &&
              box.scrollWidth > box.clientWidth + 1,
          )
          .map((box) => `${box.tagName} ${box.textContent?.slice(0, 40)}`),
      );
    for (const width of [390, 768, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await expectNoSideways(page);
      expect(await cut(), String(width)).toEqual([]);
    }
    await page.setViewportSize(SCREENS.phone);
    await page.addStyleTag({ content: "html { font-size: 200%; }" });
    await expectNoSideways(page);
    expect(await cut(), "200%").toEqual([]);
  });

  test(`contrast, focus, names, target sizes and no motion · ${view}`, async ({
    page,
  }) => {
    test.slow();
    await page.emulateMedia({ reducedMotion: "reduce" });
    // axe cannot measure a text that is taller than the screen.
    await show(page, view, "Two cups of lentils.");
    for (const viewport of Object.values(SCREENS)) {
      await page.setViewportSize(viewport);
      await expectReadable(page);
      await expectTouchable(page);
      // After Tab each focus counts as one by keyboard. In WebKit no other key does that.
      await page.keyboard.press("Tab");
      for (const control of await controls(page).all()) {
        await expect(control).toHaveAccessibleName(/\S/);
        if (await control.evaluate((one) => one.matches(":disabled"))) continue;
        await control.focus();
        expect(
          await control.evaluate((one) => getComputedStyle(one).outlineStyle),
        ).toBe("solid");
      }
    }
    for (const control of await controls(page).all()) {
      await control.hover({ force: true });
      expect(await page.evaluate(() => document.getAnimations().length)).toBe(
        0,
      );
    }
  });
}

test("the pages follow the device", async ({ signedInPage: page }) => {
  for (const { address, title: name } of TOOLS) {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(address);
    await expect(title(page, name)).toBeVisible();
    await expect.poll(() => background(page)).toBe("rgb(255, 255, 255)");
    await page.emulateMedia({ colorScheme: "dark" });
    await expect.poll(() => background(page)).toBe("rgb(27, 18, 12)");
  }
});

test("each button opens its tool", async ({ signedInPage: page }) => {
  for (const { opener, address, title: name } of TOOLS) {
    await page.goto(RUNS);
    await button(page, opener).click();
    await expect(title(page, name)).toBeFocused();
    await expect.poll(() => at(page)).toBe(address);
    await expect(page).toHaveTitle(name + " · Stockpot");
  }
});

test("closing returns to the button and Back does not open it again", async ({
  signedInPage: page,
}) => {
  // The runs come late, and what they add must not push the button away.
  await page.route("**/api/evaluation-runs", async (route) => {
    const reply = await route.fetch();
    await new Promise((done) => setTimeout(done, 300));
    await route.fulfill({ response: reply });
  });
  for (const { opener, closer, address } of TOOLS) {
    await openLibrary(page);
    await button(page, "Evaluation runs").click();
    await button(page, opener).click();
    await button(page, closer).click();
    await expect(button(page, opener)).toBeFocused();
    await expect.poll(() => at(page)).toBe(RUNS);
    await expect(button(page, "Start run")).toBeVisible();
    await expect(button(page, opener)).toBeFocused();
    await expect(button(page, opener)).toBeInViewport();
    await page.goBack();
    await expect(page).toHaveURL(/\/recipes$/);
    // Opened by a link, it leads to the runs all the same.
    await page.goto(address);
    await button(page, closer).click();
    await expect(button(page, opener)).toBeFocused();
    await expect.poll(() => at(page)).toBe(RUNS);
    await expect(button(page, "Start run")).toBeVisible();
  }
});

test("a link opens after signing in", async ({ page }) => {
  const name = "linked_" + randomUUID();
  await page.goto("/");
  await page.getByLabel("Username").fill(name);
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await button(page, "Register").click();
  await devMode(page);
  for (const { address, title: heading } of TOOLS) {
    await settings(page).click();
    await button(page, "Sign out").click();
    await expect(page.getByLabel("Username")).toBeVisible();
    await page.goto(address);
    await page.getByLabel("Username").fill(name);
    await page.getByLabel("Password").fill("password123");
    await button(page, "Sign in").click();
    await expect(title(page, heading)).toBeVisible();
    expect(at(page)).toBe(address);
  }
});

test("a case under review has no address", async ({ page }) => {
  await show(page, "review", "Lentils");
  expect(at(page)).toBe(CHALLENGES.address);
  await expect(page).toHaveTitle("Challenge cases · Stockpot");
  await page.reload();
  await expect(button(page, "Refresh challenge cases")).toBeVisible();
  await expect(page.getByRole("heading", { name: /^Review of/ })).toHaveCount(
    0,
  );
});

test("opening a tool closes the run", async ({ signedInPage: page }) => {
  await call(page, "POST", "/evaluation-runs", {
    manifest_id: "p09",
    baseline: "platform_cards",
  });
  await page.goto(RUNS);
  const run = button(page, /^Open platform_cards/);
  const opened = page.getByRole("region", { name: "Opened run" });
  await run.click();
  await expect(opened).toBeVisible();
  await button(page, EXPORT.opener).click();
  await button(page, EXPORT.closer).click();
  await expect(run).toBeVisible();
  await expect(opened).toHaveCount(0);
});

/** Each sentence is on the page as it stands, with nothing pressed open. */
async function says(page: Page, sentences: string[]) {
  for (const sentence of sentences)
    await expect
      .soft(page.locator("main"))
      .toContainText(sentence, { useInnerText: true });
}
const REMOVED =
  "email address, phone number, password or key, access token, password in a link, key in a link, private key, ID, session or access token, username (12)";
const PREVIEWED = [
  "Names and private notes are not detected.",
  "Left out",
  "It no longer exists.",
  "123,456 bytes. Everything the file will hold is shown below.",
  "still to review.",
];

test("every warning is on its page · export", async ({ page }) => {
  await show(page, "export", "Lentils");
  await says(page, [
    ...PREVIEWED,
    "Choose verified cases, read exactly what the file will hold, then download it.",
    "A source is the page or text an import was made from. It can hold private wording, so each one needs its own review.",
    "Not available. Nobody has verified it.",
    "Not listed: 3 held back for final testing.",
    "No license recorded",
    "Showing the first 2 cases.",
    "Only the latest sources are listed.",
    "This name is shown here only. The file holds the text below.",
    "Removed:",
    "Input: " + REMOVED,
    "Nothing matched the removal patterns.",
    "The file is saved to this device. Stockpot sends it nowhere.",
  ]);
});

test("every warning is on its page · import", async ({ page }) => {
  await show(page, "import", "Lentils");
  await says(page, [
    "It is checked first, and nothing is saved until you import it. Either every case is imported or none.",
    `The file says Lentils verified it at ${TIME}.`,
    "The digests in the file match its contents. They do not show who made it. Its license and verification are claims in the file that Stockpot has not checked.",
    "They can be replayed offline in “Evaluation runs” and are used for nothing else. They cannot be changed or deleted.",
    "Only the latest 1 imports are listed and can be replayed in “Evaluation runs”.",
    "Everything below is what the file says. Stockpot has not checked its license or verification.",
    "License, by the file",
    "Provenance, by the file",
    "Review level, by the file",
    "Verified by, by the file",
    "Verified at, by the file",
    "Reason, by the file",
  ]);
  await page.route("**/api/evaluation-bundles/import", (route) =>
    route.abort(),
  );
  await button(page, "Import 1 case").click();
  await says(page, [
    "Import again before you leave this screen. If the first import was saved, it is then not saved twice.",
  ]);
  await button(page, "Cancel import").click();
  await says(page, [
    "had already been sent, so it may be saved. Refresh the imported cases to see.",
  ]);
});

test("every warning is on its page · training", async ({ page }) => {
  await show(page, "training", "Lentils");
  await says(page, [
    ...PREVIEWED,
    "Every case stays out until someone in this household allows it for training. Then choose cases, read exactly what the file will hold and download it.",
    "Left out. Nobody allowed it.",
    "It cannot be allowed. It has no license.",
    "No training decision yet.",
    "(decision 2). Reason: Lentils",
    "Not listed: 3 held back for final testing.",
    "No license recorded",
    "Showing the first 3 cases.",
    "Nothing matched the removal patterns.",
    "Your household sees this reason. The file does not hold it. A later change to the case needs a new decision.",
    "The file is saved to this device. Stockpot sends it nowhere and trains nothing with it. Stockpot records who made the file, from which cases and when, without their text.",
  ]);
  await page.route("**/api/training-consents/revoke", (route) =>
    route.fulfill({
      json: {
        consent: {
          state: "revoked",
          version: 3,
          decided_by: "me",
          decided_at: TIME,
          reason: null,
        },
      },
    }),
  );
  await button(page, /^Revoke training use of c/).click();
  await says(page, [
    `The preview was closed, because the decision about ${ID} changes it.`,
  ]);
});

test("every warning is on its page · challenges", async ({ page }) => {
  await show(page, "challenges", "Lentils");
  await says(page, [
    ...PREVIEWED,
    "Nothing here changes a recipe or how Stockpot reads one.",
    "Held back for final testing, so it is not exported.",
    "Verify it before you export it.",
    "Its source is gone or has changed.",
    "Assign it a source family before you export it.",
    "Nothing matched the removal patterns.",
    "The file is saved to this device. Stockpot sends it nowhere.",
  ]);
  const nothing: Reply<"ChallengePreview"> = {
    bundle: null,
    byte_size: 0,
    preview_digest: null,
    removals: [],
    exclusions: [],
  };
  await page.route("**/api/challenges/export/preview", (route) =>
    route.fulfill({ json: nothing }),
  );
  await button(page, "Preview challenge file").click();
  await says(page, ["No case is left, so there is nothing to download."]);
});

test("every warning is on its page · review", async ({ page }) => {
  await register(page);
  await fill(page, "Lentils");
  await page.goto(CHALLENGES.address);
  await button(page, /^Review c{128}/).click();
  await box(page, /^This is what our household prefers/).check();
  await says(page, [
    "This is filled in to start from, and it may be wrong. Check it against the source and correct it.",
    "This is what our household prefers, not what the source says",
    "(what this household prefers, not what the source says)",
    "A household preference can only be rejected.",
    "Give sources that copy each other the same name. Every case from this source moves with it. If a case held back for final testing has that name, these cases also leave evaluation bundles and training examples.",
    "Leave everything empty if this page holds no recipe.",
  ]);
  const sealed: Reply<"ChallengeCase"> = {
    challenge_id: "one",
    task: "measurement_spans",
    title: null,
    state: "unverified",
    reasons: ["disputed"],
    risk: "high",
    evidence_count: 1,
    call_count: 0,
    source_family: "family",
    source_available: true,
    sealed: true,
    version: "v2",
    input: null,
    suggested_answer: null,
    recorded_answer: null,
    evidence: [],
    decision: null,
    earlier_decisions: [],
  };
  const answer = (json: Reply<"ChallengeCase">) =>
    page.route("**/api/challenges/one", (route) => route.fulfill({ json }));
  const review = async () => {
    await button(page, "Back to the challenge cases").click();
    await button(page, /^Review c{128}/).click();
  };
  await answer(sealed);
  await review();
  await says(page, [
    "This source also belongs to a case held back for final testing. Its text and answers are hidden, and it stays out of every file. If the family is wrong, take the assignment back below.",
    "This case is held back for final testing, so nobody can verify it.",
  ]);
  await answer({
    ...sealed,
    sealed: false,
    title: "lentils",
    input: { media_type: "text/plain", origin: null, text: "2 cups lentils" },
    suggested_answer: { terms: [], abstain: [] },
  });
  await review();
  await says(page, ["The right answer admits that it cannot read these."]);
});

test("nothing in a preview is folded", async ({ page }) => {
  await register(page);
  await fill(page, LONG);
  for (const view of ["export", "training", "challenges"] as const) {
    await VIEWS[view](page);
    await expect(page.getByRole("article").first()).toBeVisible();
    await expect(page.locator("main details")).toHaveCount(0);
  }
});

test("choosing and previewing save nothing", async ({ page }) => {
  await register(page);
  await fill(page, "Lentils");
  const sent: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() !== "GET" && !path.endsWith("/preview"))
      sent.push(path);
  });
  await VIEWS.export(page);
  await box(page, /^I reviewed c/).check();
  await VIEWS.import(page);
  await VIEWS.training(page);
  await box(page, /^I reviewed the example/).check();
  await field(page, /^Why undecided/).fill("We wrote it");
  await VIEWS.challenges(page);
  await VIEWS.review(page);
  await field(page, "Title of the answer").fill("Another");
  await field(page, /^Reason for the decision/).fill("Read it");
  await field(page, /^Source family of/).fill("Family/Lentils");
  expect(sent).toEqual([]);
  expect(await storedText(page)).not.toMatch(/Another|Read it|Family|wrote it/);
});

test("a reload keeps only what was saved", async ({ signedInPage: page }) => {
  await page.goto(TRAINING.address);
  await button(page, "Allow rep_grouped_bread for training").click();
  await field(page, /^Why rep_grouped_bread/).fill("Saved reason");
  await button(page, "Save consent for rep_grouped_bread").click();
  await box(page, /^Use rep_grouped_bread/).check();
  await button(page, "Allow chal_temp_conflict for training").click();
  await field(page, /^Why chal_temp_conflict/).fill("Typed reason");
  expect(await storedText(page)).not.toMatch(/reason|rep_grouped/i);
  await page.reload();
  await expect(page.getByText(/Reason: Saved reason$/)).toBeVisible();
  await expect(box(page, /^Use rep_grouped_bread/)).toBeEnabled();
  await expect(box(page, /^Use rep_grouped_bread/)).not.toBeChecked();
  await expect(field(page, /^Why chal/)).toHaveCount(0);
});

test("an import left on its way is listed", async ({ signedInPage: page }) => {
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route("**/api/evaluation-bundles/import", async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(IMPORT.address);
  await file(page).setInputFiles(FIXTURE);
  const sent = page.waitForRequest("**/api/evaluation-bundles/import");
  const answered = page.waitForResponse("**/api/evaluation-bundles/import");
  await button(page, "Import 2 cases").click();
  await sent;
  await button(page, IMPORT.closer).click();
  const offered = page
    .getByRole("combobox", { name: "Manifest", exact: true })
    .getByRole("option", { name: /^Imported/ });
  await expect(button(page, "Start run")).toBeVisible();
  await expect(offered).toHaveCount(0);
  release();
  await (await answered).finished();
  await button(page, "Refresh runs").click();
  await expect(offered).toHaveCount(1);
});

for (const [view, path, press, tool] of [
  ["export", "/evaluation-bundles/export", "Download bundle", EXPORT],
  [
    "training",
    "/training-exports/download",
    "Download training examples",
    TRAINING,
  ],
  ["challenges", "/challenges/export", "Download challenge file", CHALLENGES],
] as const)
  test(`leaving drops a download on its way · ${view}`, async ({ page }) => {
    await show(page, view, "Lentils");
    for (const mark of await box(page, /^I reviewed/).all()) await mark.check();
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    let downloads = 0;
    page.on("download", () => downloads++);
    await page.route("**/api" + path, async (route) => {
      await held;
      await route.fulfill({ body: "bytes" });
    });
    const answered = page.waitForResponse("**/api" + path);
    await button(page, press).click();
    await expect(page.getByText("Preparing the file…")).toBeVisible();
    await button(page, tool.closer).click();
    await expect(button(page, tool.opener)).toBeFocused();
    release();
    await (await answered).finished();
    // eslint-disable-next-line no-restricted-syntax -- Nothing shows that no download starts.
    await page.waitForTimeout(300);
    expect(downloads).toBe(0);
  });

test("offline keeps what is on screen", async ({
  signedInPage: page,
  context,
}) => {
  const problem = page.locator("main").getByRole("alert");
  await page.goto(EXPORT.address);
  await box(page, /^rep_grouped_bread/).check();
  await context.setOffline(true);
  await button(page, "Preview bundle").click();
  await expect(problem).toContainText("The bundle could not be previewed.");
  await expect(box(page, /^rep_grouped_bread/)).toBeChecked();
  await context.setOffline(false);
  await button(page, "Preview bundle").click();
  await expect(button(page, "Download bundle")).toBeVisible();
  await expect(problem).toHaveCount(0);

  await page.goto(TRAINING.address);
  await button(page, "Allow rep_grouped_bread for training").click();
  const why = field(page, /^Why rep_grouped_bread/);
  await why.fill("We wrote it");
  await context.setOffline(true);
  await button(page, "Save consent for rep_grouped_bread").click();
  await expect(problem).toContainText("was not confirmed");
  await expect(why).toHaveValue("We wrote it");
  await context.setOffline(false);
  await button(page, "Save consent for rep_grouped_bread").click();
  await expect(page.getByText(/Reason: We wrote it$/)).toBeVisible();

  await page.goto(IMPORT.address);
  await expect(page.getByText("Nothing imported yet.")).toBeVisible();
  // Without a network the WebKit of Playwright reads no file from memory either, which a phone does.
  // So there only the server is out of reach.
  const webkit = inWebKit(page);
  if (webkit) await page.route("**/api/**", (route) => route.abort());
  else await context.setOffline(true);
  await file(page).setInputFiles(FIXTURE);
  await expect(problem).toContainText("bundle_v1.json could not be checked.");
  if (webkit) await page.unroute("**/api/**");
  else await context.setOffline(false);
  await button(page, "Check bundle_v1.json again").click();
  await expect(button(page, "Import 2 cases")).toBeVisible();

  await fill(page, "Lentils");
  await VIEWS.review(page);
  const reason = field(page, /^Reason for the decision/);
  await reason.fill("Read it");
  await context.setOffline(true);
  await button(page, /^Reject c/).click();
  await expect(problem).toContainText("It may have been saved.");
  await expect(reason).toHaveValue("Read it");
  await context.setOffline(false);
});

test("a button that is off says why, looks off and keeps the focus", async ({
  signedInPage: page,
}) => {
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") sent.push(request.url());
  });
  for (const [address, press, why] of [
    [EXPORT.address, "Preview bundle", "Choose at least one case to preview."],
    [IMPORT.address, "Import bundle", "Choose a bundle file to import."],
    [
      TRAINING.address,
      "Preview training examples",
      "Choose at least one case to preview.",
    ],
    [CHALLENGES.address, "Preview challenge file", /./],
  ] as const) {
    await page.goto(address);
    const control = button(page, press);
    await expect(control).toHaveAccessibleDescription(why);
    await expect(control).toHaveCSS("border-style", "dashed");
    await control.focus();
    await page.keyboard.press("Enter");
    // eslint-disable-next-line no-restricted-syntax -- Neither key does anything here.
    await page.keyboard.press("Space");
    await control.click({ force: true });
    await expect(control).toBeFocused();
    await expect(control).toBeDisabled();
  }
  expect(sent).toEqual([]);
});

test.describe("on a phone", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });
  test("a page of 1 MB can be read to its end", async ({ page }) => {
    test.slow();
    await show(
      page,
      "import",
      "A line of a page that is very long indeed.\n".repeat(24_000),
    );
    const text = page.getByRole("region", { name: /^Imported input of/ });
    const left = () =>
      text.evaluate(
        (node) => node.scrollHeight - node.scrollTop - node.clientHeight,
      );
    await text.evaluate((node) => node.scrollIntoView({ block: "center" }));
    // Playwright moves a finger only in Chromium.
    if (!inWebKit(page)) {
      const { x, y, width, height } = (await text.boundingBox())!;
      const before = await left();
      const cdp = await page.context().newCDPSession(page);
      const touch = (type: "touchStart" | "touchMove" | "touchEnd", up = 0) =>
        cdp.send("Input.dispatchTouchEvent", {
          type,
          touchPoints:
            type === "touchEnd"
              ? []
              : [{ x: x + width / 2, y: y + height / 2 + 100 - up }],
        });
      await touch("touchStart");
      for (let up = 20; up <= 200; up += 20) await touch("touchMove", up);
      await touch("touchEnd");
      await expect.poll(left).toBeLessThan(before - 100);
    }
    await text.focus();
    await page.keyboard.press("End");
    await expect.poll(left).toBeLessThanOrEqual(1);
  });
});
