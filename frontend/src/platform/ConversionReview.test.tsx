import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import {
  ConversionReview,
  putBack,
  type Conflict,
  type Conversion,
} from "./ConversionReview";
import { type EngineeringAction, type Document, type Recipe } from "./api";
import * as fake from "./fakeServer";
import { refuse, renderPanel, type Call } from "./fakeServer";
import { clearPrivateDrafts } from "./draftStorage";

const saved: Document = {
  version: 1,
  title: "Butter sauce",
  ingredients: [{ id: "butter", text: "100 g butter" }],
  steps: [
    { id: "melt", text: "Melt 60 g butter." },
    { id: "stir", text: "Stir in the rest." },
  ],
};
const recipe: Recipe = {
  id: "r",
  revision_id: "v",
  number: 1,
  document: saved,
};
const proposal: Document = {
  ...saved,
  engineering: {
    complete: true,
    totals: [{ ingredient_id: "butter", quantity: "100", unit: "g" }],
    actions: [
      {
        id: "a",
        step_id: "melt",
        label: "Melt",
        prerequisites: [],
        outputs: [],
        inputs: [{ source: "ingredient", source_id: "butter", quantity: "60" }],
      },
      {
        id: "b",
        step_id: "stir",
        label: "Stir",
        prerequisites: ["a"],
        outputs: [],
        inputs: [
          { source: "ingredient", source_id: "butter", remainder: true },
        ],
      },
    ],
  },
};
const conversion: Conversion = {
  id: "c",
  recipe_id: "r",
  state: "review",
  version: 1,
  base_revision: "v",
  current_revision: "v",
  stale: false,
  source: saved,
  provenance: {
    method: "manual",
    revision_number: 1,
    import_method: "url",
    origin: "https://example.org/soup",
  },
  document: proposal,
  blockers: [],
  applied_revision: null,
  warnings: [
    {
      kind: "duration",
      field: "actions.a.active_minutes",
      subject: "Melt",
      message: "Timing is unknown.",
    },
  ],
  allocations: [
    {
      action_id: "b",
      source: "ingredient",
      source_id: "butter",
      remainder: true,
      quantity: "40",
    },
  ],
  passages: [],
};

let served: Call[][] = [];
function serve(handlers: Record<string, (body?: unknown) => unknown>) {
  served.push(fake.serve({ ...exchanges, ...handlers }));
}
// No prompt has been exported unless a test says so.
const exchanges = {
  "GET /recipes/r/prompt-exchanges": () => ({ prompt_exchanges: [] }),
};
const calls = (method: string) =>
  served.flat().filter((call) => call.method === method);
const show = (props: Partial<Parameters<typeof ConversionReview>[0]> = {}) =>
  renderPanel(
    <ConversionReview
      recipe={recipe}
      onClose={vi.fn()}
      onApproved={vi.fn()}
      {...props}
    />,
  );

beforeEach(() => {
  served = [];
});

test("opening creates nothing until the cook starts a draft", async () => {
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [],
    }),
    "POST /recipes/r/engineering-conversions": () => conversion,
  });
  const user = userEvent.setup();
  show();
  const start = await screen.findByRole("button", {
    name: "Start conversion draft",
  });
  expect(calls("POST")).toHaveLength(0);
  await user.click(start);
  await screen.findByRole("region", { name: "Source" });
  expect(calls("POST")[0].body).toMatchObject({
    base_revision: "v",
    document: {
      title: "Butter sauce",
      engineering: { complete: false, totals: [], actions: [] },
    },
  });
});

test("shows source beside the proposal with provenance, field flags and the remainder", async () => {
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [conversion],
    }),
  });
  show();
  const source = await screen.findByRole("region", { name: "Source" });
  expect(source).toHaveTextContent("Melt 60 g butter.");
  expect(source).toHaveTextContent("https://example.org/soup");
  const editor = screen.getByRole("group", { name: "Engineering actions" });
  expect(
    within(editor).getByText("Check: Timing is unknown."),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("region", { name: "Uncertain fields" }),
  ).toHaveTextContent("duration · Melt: Timing is unknown.");
  expect(
    screen.getByRole("region", { name: "Resolved amounts" }),
  ).toHaveTextContent("Stir · 100 g butter: remainder 40 g");
  expect(calls("POST")).toHaveLength(0);
});

test("saves edits before approval, keeps them across reload and reuses the retry key", async () => {
  let fail = true;
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [conversion],
    }),
    "PATCH /engineering-conversions/c": (body) => {
      if (fail) {
        fail = false;
        throw new TypeError("offline");
      }
      return {
        ...conversion,
        version: 2,
        document: (body as { document: Document }).document,
      };
    },
  });
  const user = userEvent.setup();
  const view = show();
  await screen.findByRole("region", { name: "Source" });
  await user.type(screen.getAllByLabelText("label")[0], " gently");
  expect(
    screen.getByRole("button", { name: "Approve and save recipe" }),
  ).toBeDisabled();
  view.unmount();
  show();
  await waitFor(() =>
    expect(screen.getAllByLabelText("label")[0]).toHaveValue("Melt gently"),
  );
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByRole("alert");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Draft saved.");
  const [first, second] = calls("PATCH");
  expect(second.body).toEqual(first.body);
  expect(
    screen.getByRole("button", { name: "Approve and save recipe" }),
  ).toBeEnabled();
});

/** Saves " gently" on the first label, on a server that loses only that reply. */
async function loseSave() {
  let latest = conversion;
  const replies = new Map<string, Conversion>();
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [latest],
    }),
    "GET /engineering-conversions/c": () => latest,
    "PATCH /engineering-conversions/c": (body) => {
      const { operation_id, version, document } = body as {
        operation_id: string;
        version: number;
        document: Document;
      };
      const before = replies.get(operation_id);
      if (before) return before;
      if (version !== latest.version)
        return refuse(409, {
          code: "engineering_conversion_changed",
          message: "This draft changed elsewhere.",
        });
      latest = { ...latest, version: version + 1, document };
      replies.set(operation_id, latest);
      if (replies.size === 1) return fake.lost();
      return latest;
    },
  });
  const user = userEvent.setup();
  const view = show();
  await screen.findByRole("region", { name: "Source" });
  await user.type(screen.getAllByLabelText("label")[0], " gently");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByRole("alert");
  return { user, view, latest: () => latest };
}
const elsewhere = () =>
  screen.queryByRole("group", { name: "Draft changed elsewhere" });

test("edits made after a lost save reply are saved after that save is confirmed", async () => {
  const { user, latest } = await loseSave();
  await user.type(screen.getAllByLabelText("label")[0], " now");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  expect(await screen.findByText("Draft saved.")).toBeVisible();
  expect(elsewhere()).toBeNull();
  const [first, second, third] = calls("PATCH");
  expect(second.body).toEqual(first.body);
  expect(third.body).toMatchObject({ version: 2 });
  expect(third.body).not.toHaveProperty("drafted_from");
  expect(latest().document.engineering?.actions[0].label).toBe(
    "Melt gently now",
  );
});

test("edits made after a lost save reply are still unsaved after a reload, with nothing to choose", async () => {
  const { user, view } = await loseSave();
  await user.type(screen.getAllByLabelText("label")[0], " now");
  view.unmount();
  show();
  expect(await screen.findByText("Draft · saved version 2")).toBeVisible();
  expect(screen.getAllByLabelText("label")[0]).toHaveValue("Melt gently now");
  expect(elsewhere()).toBeNull();
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Draft saved.");
  expect(calls("PATCH")[2].body).toMatchObject({ version: 2 });
  expect(calls("PATCH")[2].body).not.toHaveProperty("drafted_from");
});

test("a draft saved by a request whose reply was lost opens as saved", async () => {
  const { view } = await loseSave();
  view.unmount();
  show();
  expect(await screen.findByText("Draft · saved version 2")).toBeVisible();
  expect(screen.getAllByLabelText("label")[0]).toHaveValue("Melt gently");
  expect(elsewhere()).toBeNull();
  expect(
    screen.getByRole("button", { name: "Approve and save recipe" }),
  ).toBeEnabled();
});

test("approval of a changed source keeps the edits and explains the next step", async () => {
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [conversion],
    }),
    "POST /engineering-conversions/c/approve": () => {
      return refuse(409, {
        code: "recipe_changed",
        message: "This recipe changed.",
        current_revision: "w",
      });
    },
  });
  const user = userEvent.setup();
  show();
  await user.click(
    await screen.findByRole("button", { name: "Approve and save recipe" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The recipe changed since this draft was pinned",
  );
  expect(screen.getAllByLabelText("label")[0]).toHaveValue("Melt");
  expect(screen.getByRole("button", { name: "Cancel draft" })).toBeEnabled();
});

test("approval reloads the saved recipe", async () => {
  const approved = {
    ...recipe,
    revision_id: "w",
    number: 2,
    document: proposal,
  };
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [conversion],
    }),
    "POST /engineering-conversions/c/approve": () => ({
      ...conversion,
      state: "approved",
    }),
    "GET /recipes/r": () => approved,
  });
  const onApproved = vi.fn();
  const user = userEvent.setup();
  show({ onApproved });
  await user.click(
    await screen.findByRole("button", { name: "Approve and save recipe" }),
  );
  await waitFor(() => expect(onApproved).toHaveBeenCalledWith(approved));
  expect(calls("POST")[0].body).toMatchObject({ version: 1 });
});

test("a draft saved elsewhere lets the cook keep their edits", async () => {
  const other = { ...conversion, version: 2 };
  let patched = 0;
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [conversion],
    }),
    "PATCH /engineering-conversions/c": (body) => {
      if (!patched++)
        return refuse(409, {
          code: "engineering_conversion_changed",
          message: "x",
          version: 2,
        });
      return {
        ...other,
        version: 3,
        document: (body as { document: Document }).document,
      };
    },
    "GET /engineering-conversions/c": () => other,
  });
  const user = userEvent.setup();
  show();
  await screen.findByRole("region", { name: "Source" });
  await user.type(screen.getAllByLabelText("label")[0], " gently");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await user.click(
    await screen.findByRole("button", { name: "Keep my edits" }),
  );
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Draft saved.");
  expect(calls("PATCH")[1].body).toMatchObject({ version: 2 });
  expect(screen.getAllByLabelText("label")[0]).toHaveValue("Melt gently");
});

test("reloading before choosing still warns about the draft saved elsewhere", async () => {
  let current = conversion;
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [current],
    }),
  });
  const user = userEvent.setup();
  const view = show();
  await screen.findByRole("region", { name: "Source" });
  await user.type(screen.getAllByLabelText("label")[0], " gently");
  view.unmount();
  current = { ...conversion, version: 2 };
  const second = show();
  await screen.findByRole("button", { name: "Keep my edits" });
  second.unmount();
  show();
  await screen.findByRole("button", { name: "Keep my edits" });
  expect(screen.getByRole("button", { name: "Save draft" })).toBeDisabled();
});

test("a recipe that will not reload after approval is not reported as a failed save", async () => {
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [conversion],
    }),
    "POST /engineering-conversions/c/approve": () => ({
      ...conversion,
      state: "approved",
    }),
    "GET /recipes/r": () => {
      throw new TypeError("offline");
    },
  });
  const user = userEvent.setup();
  show();
  await user.click(
    await screen.findByRole("button", { name: "Approve and save recipe" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The recipe was saved but could not be reloaded",
  );
  expect(screen.getByRole("status")).toHaveTextContent("Approved and saved.");
  expect(
    screen.queryByRole("button", { name: "Start conversion draft" }),
  ).not.toBeInTheDocument();
});

test("an expired session signs out", async () => {
  serve({
    "GET /recipes/r/engineering-conversions": () => {
      return refuse(401, "Sign in required");
    },
  });
  const { signOut } = show();
  await waitFor(() => expect(signOut).toHaveBeenCalled());
});

const twoButters: Conversion = {
  ...conversion,
  source: {
    ...saved,
    ingredients: [
      ...saved.ingredients,
      { id: "butter2", text: "100 g butter" },
    ],
    steps: [
      { id: "melt", text: "Melt twenty grams of butter." },
      saved.steps[1],
    ],
  },
};

test("a cook chooses the occurrence and the passage that states an amount", async () => {
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [twoButters],
    }),
    "PATCH /engineering-conversions/c": (body) => ({
      ...twoButters,
      version: 2,
      passages: (body as { passages: unknown[] }).passages,
    }),
  });
  const user = userEvent.setup();
  show();
  const mark = await screen.findByRole("group", {
    name: "Mark the passage that states an amount",
  });
  const button = within(mark).getByRole("button", { name: "Mark passage" });
  await user.selectOptions(within(mark).getByLabelText("Source line"), "melt");
  expect(within(mark).getByLabelText("Passage")).toHaveValue(
    "Melt twenty grams of butter.",
  );
  expect(button).toBeDisabled(); // two identical names: the cook has to say which
  await user.selectOptions(within(mark).getByLabelText("Amount of"), "butter2");
  await user.clear(within(mark).getByLabelText("Passage"));
  await user.type(within(mark).getByLabelText("Passage"), "Thirty grams");
  expect(button).toBeDisabled();
  expect(mark).toHaveTextContent(
    "Copy the words exactly as the source has them.",
  );
  await user.clear(within(mark).getByLabelText("Passage"));
  await user.type(
    within(mark).getByLabelText("Passage"),
    "twenty grams of butter",
  );
  await user.click(button);
  expect(screen.getByRole("region", { name: "Source" })).toHaveTextContent(
    "Marked for ingredient 2, 100 g butter: “twenty grams of butter”",
  );
  expect(
    screen.getByRole("button", { name: "Approve and save recipe" }),
  ).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Draft saved.");
  expect(calls("PATCH")[0].body).toMatchObject({
    version: 1,
    passages: [
      {
        ingredient_id: "butter2",
        line_id: "melt",
        text: "twenty grams of butter",
      },
    ],
  });
});

test("a whole long step can be marked", async () => {
  // The server takes the whole step too: test_a_whole_step_of_any_length_can_be_marked.
  const long = "Melt twenty grams of butter. " + "Stir slowly. ".repeat(50);
  const step = long.trim();
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [
        {
          ...conversion,
          source: {
            ...saved,
            steps: [{ id: "melt", text: step }, saved.steps[1]],
          },
        },
      ],
    }),
    "PATCH /engineering-conversions/c": (body) => ({
      ...conversion,
      ...(body as object),
      version: 2,
    }),
  });
  const user = userEvent.setup();
  show();
  const mark = await screen.findByRole("group", {
    name: "Mark the passage that states an amount",
  });
  await user.selectOptions(within(mark).getByLabelText("Amount of"), "butter");
  await user.selectOptions(within(mark).getByLabelText("Source line"), "melt");
  expect(within(mark).getByLabelText("Passage")).toHaveValue(step);
  // Words can still be typed in it. Under a lower limit a browser takes none.
  expect(within(mark).getByLabelText("Passage")).toHaveAttribute(
    "maxlength",
    "4000",
  );
  await user.click(within(mark).getByRole("button", { name: "Mark passage" }));
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Draft saved.");
  expect(calls("PATCH")[0].body.passages).toEqual([
    { ingredient_id: "butter", line_id: "melt", text: step },
  ]);
});

test("a saved passage shows on reopening, and removing it survives a reload before saving", async () => {
  const marked = {
    ...twoButters,
    passages: [
      {
        ingredient_id: "butter",
        line_id: "melt",
        text: "twenty grams of butter",
      },
    ],
  };
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [marked],
    }),
  });
  const user = userEvent.setup();
  const view = show();
  expect(
    await screen.findByRole("region", { name: "Source" }),
  ).toHaveTextContent("“twenty grams of butter”");
  await user.click(
    screen.getByRole("button", {
      name: "Remove marked passage “twenty grams of butter”",
    }),
  );
  view.unmount();
  show();
  expect(
    await screen.findByRole("region", { name: "Source" }),
  ).not.toHaveTextContent("“twenty grams of butter”");
  expect(screen.getByRole("button", { name: "Save draft" })).toBeEnabled();
});

test("shows the saved version and how the last review ended", async () => {
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [{ ...conversion, version: 4 }],
    }),
  });
  const view = show();
  expect(
    await screen.findByText("Draft · saved version 4"),
  ).toBeInTheDocument();
  view.unmount();
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [{ ...conversion, state: "rejected" }],
    }),
  });
  show();
  expect(
    await screen.findByText("The last draft was rejected."),
  ).toBeInTheDocument();
});

test("a save that answers after sign-out or an account switch changes nothing", async () => {
  let finish: (value: unknown) => void = () => {};
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [conversion],
    }),
    "PATCH /engineering-conversions/c": () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  const user = userEvent.setup();
  show();
  await screen.findByRole("region", { name: "Source" });
  await user.type(screen.getAllByLabelText("label")[0], " gently");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  sessionStorage.setItem("platform-token", "bob");
  finish({ ...conversion, version: 2 });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Reject draft" })).toBeEnabled(),
  );
  expect(screen.queryByText("Draft saved.")).not.toBeInTheDocument();
  expect(screen.getByText("Draft · saved version 1")).toBeInTheDocument();
});

test("signing out removes the unsaved conversion draft from the browser", async () => {
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [conversion],
    }),
  });
  const user = userEvent.setup();
  const view = show();
  await screen.findByRole("region", { name: "Source" });
  await user.type(screen.getAllByLabelText("label")[0], " gently");
  view.unmount();
  const stored = () =>
    Object.keys(sessionStorage)
      .map((key) => sessionStorage.getItem(key))
      .join();
  expect(stored()).toContain("Melt gently");
  clearPrivateDrafts();
  expect(stored()).not.toContain("Melt gently");
});

test("every control is named and state is said in words", async () => {
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [
        { ...conversion, stale: true, blockers: ["Add at least one action."] },
      ],
    }),
  });
  show();
  await screen.findByRole("region", { name: "Source" });
  for (const role of ["button", "textbox", "combobox", "checkbox"]) {
    for (const control of screen.queryAllByRole(role))
      expect(control).toHaveAccessibleName();
  }
  expect(screen.getByText(/so it cannot be approved/)).toBeInTheDocument();
  expect(
    screen.getByRole("region", { name: "Before approval" }),
  ).toHaveTextContent("Add at least one action.");
  expect(
    screen.getByRole("button", { name: "Approve and save recipe" }),
  ).toBeDisabled();
});

test("an approval that answers after the review closed updates nothing", async () => {
  let finish: (value: unknown) => void = () => {};
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [conversion],
    }),
    "POST /engineering-conversions/c/approve": () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  const onApproved = vi.fn();
  const user = userEvent.setup();
  const view = show({ onApproved });
  await user.click(
    await screen.findByRole("button", { name: "Approve and save recipe" }),
  );
  view.unmount();
  finish({ ...conversion, state: "approved" });
  await Promise.resolve();
  expect(onApproved).not.toHaveBeenCalled();
  expect(calls("GET").map((call) => call.path)).toEqual([
    "/recipes/r/engineering-conversions",
    "/engineering-conversions/c",
  ]);
  expect(
    screen.queryByRole("region", { name: "Prompt exchange" }),
  ).not.toBeInTheDocument();
});

test("the last state follows the draft that was just closed", async () => {
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [{ ...conversion, state: "rejected" }],
    }),
    "POST /recipes/r/engineering-conversions": () => conversion,
    "POST /engineering-conversions/c/cancel": () => ({
      ...conversion,
      state: "cancelled",
    }),
  });
  const user = userEvent.setup();
  show();
  await user.click(
    await screen.findByRole("button", { name: "Start conversion draft" }),
  );
  await user.click(await screen.findByRole("button", { name: "Cancel draft" }));
  expect(
    await screen.findByText("The last draft was cancelled."),
  ).toBeInTheDocument();
  expect(
    screen.queryByText("The last draft was rejected."),
  ).not.toBeInTheDocument();
});

test("marking the same passage twice keeps one", async () => {
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [twoButters],
    }),
  });
  const user = userEvent.setup();
  show();
  const mark = await screen.findByRole("group", {
    name: "Mark the passage that states an amount",
  });
  for (let i = 0; i < 2; i++) {
    await user.selectOptions(
      within(mark).getByLabelText("Amount of"),
      "butter",
    );
    await user.selectOptions(
      within(mark).getByLabelText("Source line"),
      "melt",
    );
    await user.click(
      within(mark).getByRole("button", { name: "Mark passage" }),
    );
  }
  expect(
    screen.getAllByRole("button", { name: /^Remove marked passage/ }),
  ).toHaveLength(1);
});

test("a marked passage is highlighted inside its whole source step", async () => {
  const text = "Melt twenty grams of butter in each tin.";
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [
        {
          ...twoButters,
          source: {
            ...twoButters.source,
            steps: [{ id: "melt", text }, saved.steps[1]],
          },
          passages: [
            {
              ingredient_id: "butter",
              line_id: "melt",
              text: "twenty grams of butter",
            },
            {
              ingredient_id: "butter2",
              line_id: "melt",
              text: "butter in each tin",
            },
          ],
        },
      ],
    }),
  });
  show();
  const source = await screen.findByRole("region", { name: "Source" });
  const marks = source.querySelectorAll("mark");
  expect([...marks].map((mark) => mark.textContent)).toEqual([
    "twenty grams of butter in each tin",
  ]);
  expect(marks[0]?.closest("li")).toHaveTextContent(text);
  expect(
    screen.getByRole("group", {
      name: "Mark the passage that states an amount",
    }),
  ).toHaveTextContent("check the rest of its step");
});

test("a conversion from an image names its image, attribution, capture time and pinned text", async () => {
  const provenance = {
    method: "manual",
    revision_number: 1,
    import_method: "image",
    origin: null,
    source_image_id: "image-1",
    attribution: "Nan’s card",
    captured_at: "2026-12-21T10:00:00Z",
    transcript_version: 4,
    approved_revision: "revision-1",
  };
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [{ ...conversion, provenance }],
    }),
  });
  show();
  const facts = await screen.findByLabelText("Image provenance");
  for (const value of [
    "image-1",
    "Nan’s card",
    new Date("2026-12-21T10:00:00Z").toLocaleString(),
    "4",
    "revision-1",
  ])
    expect(within(facts).getByText(value)).toBeVisible();
});

const changed: Document = {
  ...saved,
  ingredients: [{ id: "butter", text: "80 g butter" }],
};
const stale: Conversion = { ...conversion, stale: true, current_revision: "w" };
const conflict: Conflict = {
  id: "allocation:butter",
  kind: "allocation",
  label: "100 g butter",
  reason: "The ingredient changed.",
  current: "80 g butter",
  resolution: null,
  previous: {
    total: { ingredient_id: "butter", quantity: "100", unit: "g" },
    shares: [
      { action_id: "a", label: "Melt", quantity: "60" },
      { action_id: "b", label: "Stir", remainder: true },
    ],
  },
};
const unlinked: Document = {
  ...changed,
  engineering: {
    complete: false,
    totals: [],
    actions: proposal.engineering!.actions.map((action) => ({
      ...action,
      inputs: [{ source: "ingredient" as const, source_id: "butter" }],
    })),
  },
};
const transferred: Conversion = {
  ...conversion,
  id: "t",
  base_revision: "w",
  current_revision: "w",
  source: changed,
  document: unlinked,
  origin_engineering_conversion_id: "c",
  conflicts: [conflict],
  blockers: ["Resolve every conflict."],
  provenance: { method: "manual", revision_number: 2 },
};
const comparison = {
  source: saved,
  corrected: proposal,
  latest: changed,
  preview_digest: "p",
  matches: [{ kind: "action", id: "a", label: "Melt" }],
  conflicts: [conflict],
};

test("a stale review is compared, cancelled, then carried to a new draft without touching the original", async () => {
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [stale],
    }),
    "GET /engineering-conversions/c": () => stale,
    "POST /engineering-conversions/c/transfer/preview": () => comparison,
    "POST /engineering-conversions/c/transfer": () => transferred,
  });
  const user = userEvent.setup();
  show();
  await user.click(
    await screen.findByRole("button", { name: "Compare with latest revision" }),
  );
  const panel = await screen.findByRole("region", {
    name: "Carry corrections to the latest revision",
  });
  expect(
    await within(panel).findByRole("region", { name: "Pinned source" }),
  ).toHaveTextContent("100 g butter");
  expect(
    within(panel).getByRole("region", { name: "Your corrections" }),
  ).toHaveTextContent("Melt");
  expect(
    within(panel).getByRole("region", { name: "Latest revision" }),
  ).toHaveTextContent("80 g butter");
  expect(panel).toHaveTextContent(
    "Conflict · 100 g butter: The ingredient changed.",
  );
  await user.click(
    within(panel).getByRole("button", { name: "Keep this draft" }),
  );
  expect(panel).not.toBeInTheDocument();
  expect(calls("POST")).toHaveLength(1);

  await user.click(
    screen.getByRole("button", { name: "Compare with latest revision" }),
  );
  await user.click(
    await screen.findByRole("button", { name: "Transfer to a new draft" }),
  );
  expect(
    await screen.findByText(/Corrections carried from the draft of revision 1/),
  ).toBeInTheDocument();
  expect(calls("POST")[2].body).toMatchObject({
    version: 1,
    target_revision: "w",
    preview_digest: "p",
  });
  expect(
    screen.getByRole("navigation", {
      name: "Conversion drafts of this recipe",
    }),
  ).toHaveTextContent("Revision 2 · draft · carried from revision 1");
  await user.click(
    screen.getByRole("button", { name: "Open the original draft" }),
  );
  expect(
    await screen.findByRole("button", { name: "Compare with latest revision" }),
  ).toBeInTheDocument();
});

test("unsaved edits are saved before comparing, and a newer revision asks for a new comparison", async () => {
  let previews = 0;
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [stale],
    }),
    "GET /engineering-conversions/c": () => stale,
    "POST /engineering-conversions/c/transfer/preview": () => {
      if (!previews++)
        return refuse(409, {
          code: "recipe_changed",
          message: "This recipe changed.",
          current_revision: "x",
        });
      return comparison;
    },
  });
  const user = userEvent.setup();
  const view = show();
  await screen.findByRole("region", { name: "Source" });
  await user.type(screen.getAllByLabelText("label")[0], " gently");
  expect(
    screen.getByRole("button", { name: "Compare with latest revision" }),
  ).toBeDisabled();
  expect(
    screen.getByText("Save your edits before comparing."),
  ).toBeInTheDocument();
  view.unmount();
  sessionStorage.clear();
  sessionStorage.setItem("platform-token", "alice");
  show();
  await user.click(
    await screen.findByRole("button", { name: "Compare with latest revision" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The recipe changed again",
  );
  expect(
    screen.getByRole("button", { name: "Transfer to a new draft" }),
  ).toBeDisabled();
  expect(
    screen.getByText(
      "Transfer needs a comparison of the newest versions first.",
    ),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Compare again" }));
  await screen.findByRole("region", { name: "Pinned source" });
  expect(calls("POST")[1].body).toMatchObject({ target_revision: "x" });
});

test("a transfer that answers after the account changed opens nothing", async () => {
  let finish: (value: unknown) => void = () => {};
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [stale],
    }),
    "GET /engineering-conversions/c": () => stale,
    "POST /engineering-conversions/c/transfer/preview": () => comparison,
    "POST /engineering-conversions/c/transfer": () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  const user = userEvent.setup();
  show();
  await user.click(
    await screen.findByRole("button", { name: "Compare with latest revision" }),
  );
  await screen.findByRole("region", { name: "Pinned source" });
  await user.click(
    screen.getByRole("button", { name: "Transfer to a new draft" }),
  );
  sessionStorage.setItem("platform-token", "bob");
  finish(transferred);
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Transfer to a new draft" }),
    ).toBeEnabled(),
  );
  expect(
    screen.queryByText(/Corrections carried from/),
  ).not.toBeInTheDocument();
});

test("a conflict is put back or discarded, survives a reload and is saved with the draft", async () => {
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [transferred],
    }),
    "PATCH /engineering-conversions/t": (body) => ({
      ...transferred,
      version: 2,
      blockers: [],
      document: (body as { document: Document }).document,
      conflicts: [{ ...conflict, resolution: "repaired" }],
    }),
  });
  const user = userEvent.setup();
  const view = show();
  const conflicts = await screen.findByRole("region", { name: "Conflicts" });
  expect(conflicts).toHaveTextContent(
    "Conflict · 100 g butter: The ingredient changed.",
  );
  expect(conflicts).toHaveTextContent(
    "Your correction: Total 100 g, Melt 60, Stir remainder",
  );
  expect(conflicts).toHaveTextContent("Latest version: 80 g butter");
  expect(
    screen.getByRole("button", { name: "Approve and save recipe" }),
  ).toBeDisabled();
  await user.click(
    screen.getByRole("button", { name: "Discard 100 g butter" }),
  );
  expect(conflicts).toHaveTextContent("Marked discarded.");
  await user.click(
    screen.getByRole("button", { name: "Put back 100 g butter" }),
  );
  view.unmount();
  show();
  expect(
    await screen.findByRole("region", { name: "Conflicts" }),
  ).toHaveTextContent("Marked repaired.");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Draft saved.");
  const sent = calls("PATCH")[0].body as {
    document: Document;
    resolutions: unknown;
  };
  expect(sent.resolutions).toEqual({ "allocation:butter": "repaired" });
  expect(sent.document.engineering!.totals).toEqual([
    { ingredient_id: "butter", quantity: "100", unit: "g" },
  ]);
  expect(
    sent.document.engineering!.actions.map((action) => action.inputs[0]),
  ).toMatchObject([{ quantity: "60", remainder: false }, { remainder: true }]);
});

test("two actions of one step come back in their order", () => {
  const act = (
    id: string,
    prerequisites: string[] = [],
  ): EngineeringAction => ({
    ...proposal.engineering!.actions[1],
    ...{ id, label: id, step_id: saved.steps[0].id!, prerequisites },
    inputs: [],
    outputs: [{ id: "made by " + id, label: id }],
  });
  const chop = act("chop");
  const melt = act("warm", ["chop"]);
  const stir = {
    ...act("whisk"),
    inputs: [{ source: "output" as const, source_id: "made by warm" }],
  };
  const other = act("other");
  const back = (missing: EngineeringAction, ...there: EngineeringAction[]) =>
    putBack(
      {
        ...{ id: "action:" + missing.id, kind: "action", label: missing.id },
        ...{ reason: "", current: "removed", resolution: null },
        previous: missing,
      },
      {
        ...saved,
        engineering: { complete: false, totals: [], actions: there },
      },
      [],
      saved,
    )!.document.engineering!.actions.map(({ id }) => id);
  // Before the first that needs it, by its order or by its result.
  expect(back(chop, other, melt, stir)).toEqual([
    "other",
    "chop",
    "warm",
    "whisk",
  ]);
  expect(back(melt, chop, other, stir)).toEqual([
    "chop",
    "other",
    "warm",
    "whisk",
  ]);
  expect(back(stir, chop, melt, other)).toEqual([
    "chop",
    "warm",
    "other",
    "whisk",
  ]);
  // Two that came back without what stands between them did not know their order yet.
  expect(back(melt, stir, other, chop)).toEqual([
    "chop",
    "warm",
    "whisk",
    "other",
  ]);
  // What a later step needs says nothing about the order in this one.
  const later = { ...melt, step_id: saved.steps[1].id! };
  expect(back(chop, later, other)).toEqual(["warm", "other", "chop"]);
});

test("putting back restores an action or passage only while every part still has its place", () => {
  const rest = proposal.engineering!.actions[1];
  const empty: Document = {
    ...saved,
    engineering: { complete: false, totals: [], actions: [] },
  };
  const action = {
    id: "action:b",
    kind: "action" as const,
    label: "Stir",
    reason: "",
    current: "removed",
    previous: rest,
    resolution: null,
  };
  expect(
    putBack(action, empty, [], saved)!.document.engineering!.actions,
  ).toEqual([rest]);
  // A removed step or ingredient never moves the action elsewhere or drops a use.
  expect(
    putBack(action, empty, [], { ...saved, steps: [saved.steps[0]] }),
  ).toBeNull();
  expect(putBack(action, empty, [], { ...saved, ingredients: [] })).toBeNull();
  // A share waits for its action, and an action that uses an ingredient twice gets each share once.
  expect(putBack(conflict, empty, [], changed)).toBeNull();
  const twice = {
    ...conflict,
    previous: {
      total: null,
      shares: [
        { action_id: "a", label: "Melt", quantity: "60" },
        { action_id: "a", label: "Melt", remainder: true },
      ],
    },
  };
  const melt = {
    ...proposal.engineering!.actions[0],
    inputs: [
      { source: "ingredient" as const, source_id: "butter", reference: "A" },
      { source: "ingredient" as const, source_id: "butter" },
    ],
  };
  const linked: Document = {
    ...changed,
    engineering: { complete: false, totals: [], actions: [melt] },
  };
  expect(
    putBack(twice, linked, [], changed)!.document.engineering!.actions[0]
      .inputs,
  ).toMatchObject([
    { quantity: "60", remainder: false, reference: "A" },
    { remainder: true },
  ]);
  // A lost link is not rebuilt, and a share with no amount leaves the draft's amount alone.
  const once: Document = {
    ...linked,
    engineering: {
      complete: false,
      totals: [],
      actions: [{ ...melt, inputs: [melt.inputs[1]] }],
    },
  };
  expect(putBack(twice, once, [], changed)).toBeNull();
  const bare = {
    ...twice,
    previous: { total: null, shares: [{ action_id: "a", label: "Melt" }] },
  };
  const measured: Document = {
    ...once,
    engineering: {
      complete: false,
      totals: [],
      actions: [{ ...melt, inputs: [{ ...melt.inputs[1], quantity: "20" }] }],
    },
  };
  expect(
    putBack(bare, measured, [], changed)!.document.engineering!.actions[0]
      .inputs[0],
  ).toMatchObject({ quantity: "20" });
  const passage = { ingredient_id: "butter", line_id: "melt", text: "60 g" };
  const marked = {
    ...action,
    id: "passage:butter:melt:0",
    kind: "passage" as const,
    previous: passage,
  };
  expect(putBack(marked, empty, [], saved)!.passages).toEqual([passage]);
  expect(putBack(marked, empty, [passage], saved)!.passages).toEqual([passage]);
  expect(
    putBack(marked, empty, [], { ...saved, steps: [saved.steps[1]] }),
  ).toBeNull();
});

test.each([
  [
    "an ID another result holds",
    { outputs: [] },
    { outputs: [{ id: "b", label: "Sauce" }] },
  ],
  ["a step's ID", { outputs: [{ id: "melt", label: "Sauce" }] }, {}],
  [
    "an inline name in use",
    { outputs: [{ id: "x", label: "X", reference: "A" }] },
    { outputs: [{ id: "y", label: "Y", reference: "A" }] },
  ],
  [
    "a fraction with no total",
    {
      inputs: [{ source: "ingredient", source_id: "butter", fraction: "1/2" }],
    },
    {},
  ],
  ["a dependency cycle", { prerequisites: ["a"] }, { prerequisites: ["b"] }],
  [
    "an ingredient reading's ID",
    { outputs: [{ id: "reading", label: "Sauce" }] },
    {},
  ],
] as const)("an action is not put back over %s", (_, mine, other) => {
  const read: Document = {
    ...saved,
    ingredients: [
      {
        ...saved.ingredients[0],
        interpretation: {
          requirements: [{ id: "reading", choices: [] }],
        } as unknown as Document["ingredients"][0]["interpretation"],
      },
    ],
  };
  const base = { prerequisites: [], inputs: [], outputs: [] };
  const previous = {
    ...base,
    id: "b",
    step_id: "stir",
    label: "Stir",
    ...mine,
  };
  const draft: Document = {
    ...saved,
    engineering: {
      complete: false,
      totals: [],
      actions: [
        {
          ...base,
          id: "a",
          step_id: "melt",
          label: "Melt",
          ...other,
        } as EngineeringAction,
      ],
    },
  };
  const action = {
    id: "action:b",
    kind: "action" as const,
    label: "Stir",
    reason: "",
    current: null,
    previous,
    resolution: null,
  };
  expect(putBack(action, draft, [], read)).toBeNull();
});

test("a closed review is listed and read only", async () => {
  const approved: Conversion = {
    ...conversion,
    id: "old",
    state: "approved",
    provenance: {
      method: "manual_exchange",
      revision_number: 1,
      exchange_id: "e",
      prompt_version: "engineering-exchange/1",
      prompt_sha256: "sent",
      response_digest: "got",
    },
  };
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [approved],
    }),
    "GET /engineering-conversions/old": () => approved,
  });
  const user = userEvent.setup();
  show();
  await user.click(
    await screen.findByRole("button", {
      name: "Revision 1 · approved · from a pasted response",
    }),
  );
  expect(
    await screen.findByText("Draft approved · read only"),
  ).toBeInTheDocument();
  const facts = screen.getByLabelText("Response provenance");
  for (const value of ["engineering-exchange/1", "sent", "got"])
    expect(within(facts).getByText(value)).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Save draft" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("group", { name: "Engineering actions" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("region", { name: "Final actions" }),
  ).toHaveTextContent("Stir");
  await user.click(screen.getByRole("button", { name: "Back to new draft" }));
  expect(
    screen.getByRole("button", { name: "Start conversion draft" }),
  ).toBeEnabled();
  expect(screen.queryByText("Draft approved · read only")).toBeNull();
});

test("a comparison that went out of date has to be made again", async () => {
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [stale],
    }),
    "GET /engineering-conversions/c": () => stale,
    "POST /engineering-conversions/c/transfer/preview": () => comparison,
    "POST /engineering-conversions/c/transfer": () => {
      return refuse(409, {
        code: "preview_changed",
        message: "The comparison changed. Compare the versions again.",
      });
    },
  });
  const user = userEvent.setup();
  show();
  await user.click(
    await screen.findByRole("button", { name: "Compare with latest revision" }),
  );
  await screen.findByRole("region", { name: "Pinned source" });
  await user.click(
    screen.getByRole("button", { name: "Transfer to a new draft" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The comparison changed. Compare the versions again.",
  );
  expect(
    screen.getByRole("button", { name: "Compare again" }),
  ).toBeInTheDocument();
});

test("a comparison and its conflict show the author's decimals", async () => {
  const decimal: Document = {
    ...proposal,
    engineering: {
      ...proposal.engineering!,
      totals: [{ ingredient_id: "butter", quantity: "59147/250", unit: "g" }],
    },
  };
  const view: Conversion = {
    ...stale,
    document: decimal,
    allocations: [
      {
        action_id: "a",
        source: "ingredient",
        source_id: "butter",
        remainder: false,
        quantity: "59147/250",
      },
    ],
    conflicts: [
      {
        ...conflict,
        previous: {
          total: {
            ingredient_id: "butter",
            quantity: "59147/250",
            unit: "g",
          },
          shares: [{ action_id: "a", label: "Melt", quantity: "1/2" }],
        },
      },
    ],
  };
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [view],
    }),
    "GET /engineering-conversions/c": () => view,
    "POST /engineering-conversions/c/transfer/preview": () => ({
      ...comparison,
      corrected: decimal,
    }),
  });
  const user = userEvent.setup();
  show();
  expect(
    await screen.findByRole("region", { name: "Conflicts" }),
  ).toHaveTextContent("Your correction: Total 236.588 g, Melt 0.5");
  expect(
    screen.getByRole("region", { name: "Resolved amounts" }),
  ).toHaveTextContent("236.588 g");
  await user.click(
    screen.getByRole("button", { name: "Compare with latest revision" }),
  );
  expect(
    await screen.findByRole("region", { name: "Your corrections" }),
  ).toHaveTextContent("Total 236.588 g");
});

test("a dialog asks before edits go", async () => {
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [conversion],
    }),
    "POST /engineering-conversions/c/reject": () => ({
      ...conversion,
      state: "rejected",
    }),
  });
  const user = userEvent.setup();
  show();
  await screen.findByRole("region", { name: "Source" });
  await user.selectOptions(
    screen.getByLabelText("Why (optional)"),
    "Something is missing",
  );
  const label = screen.getAllByLabelText("label")[0];
  await user.clear(label);
  await user.type(label, "Foam");
  const box = vi.spyOn(window, "confirm");
  for (const name of ["Cancel draft", "Reject draft"]) {
    await user.click(screen.getByRole("button", { name }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Your unsaved edits go with it.");
    await user.click(
      within(dialog).getByRole("button", { name: "Keep the draft" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getAllByLabelText("label")[0]).toHaveValue("Foam");
  }
  expect(calls("POST")).toEqual([]);
  await user.click(screen.getByRole("button", { name: "Reject draft" }));
  await user.click(
    within(await screen.findByRole("dialog")).getByRole("button", {
      name: "Reject draft",
    }),
  );
  await waitFor(() => expect(calls("POST")).toHaveLength(1));
  expect(calls("POST")[0].body).toMatchObject({
    version: 1,
    reason: "missing_content",
  });
  expect(box).not.toHaveBeenCalled();
});

test("a draft saved elsewhere can take the place of the edits", async () => {
  const other = {
    ...conversion,
    version: 2,
    document: { ...proposal, title: "Brown butter sauce" },
  };
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [conversion],
    }),
    "PATCH /engineering-conversions/c": () =>
      refuse(409, {
        code: "engineering_conversion_changed",
        message: "x",
        version: 2,
      }),
    "GET /engineering-conversions/c": () => other,
  });
  const user = userEvent.setup();
  show();
  await screen.findByRole("region", { name: "Source" });
  await user.type(screen.getAllByLabelText("label")[0], " gently");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await user.click(
    await screen.findByRole("button", { name: "Use the saved draft" }),
  );
  expect(elsewhere()).toBeNull();
  expect(screen.getAllByLabelText("label")[0]).toHaveValue("Melt");
  expect(screen.getByText("Draft · saved version 2")).toBeVisible();
  expect(screen.getByRole("button", { name: "Save draft" })).toBeDisabled();
});

test("a conflict is marked repaired by hand, and nothing else changes", async () => {
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [transferred],
    }),
    "PATCH /engineering-conversions/t": (body) => ({
      ...transferred,
      version: 2,
      document: (body as { document: Document }).document,
      conflicts: [{ ...conflict, resolution: "repaired" }],
    }),
  });
  const user = userEvent.setup();
  show();
  const conflicts = await screen.findByRole("region", { name: "Conflicts" });
  await user.click(
    screen.getByRole("button", { name: "Mark repaired 100 g butter" }),
  );
  expect(conflicts).toHaveTextContent("Marked repaired.");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Draft saved.");
  expect(calls("PATCH")[0].body).toMatchObject({
    document: transferred.document,
    resolutions: { "allocation:butter": "repaired" },
  });
});

test("closing changes nothing", async () => {
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [conversion],
    }),
  });
  const onClose = vi.fn();
  const user = userEvent.setup();
  show({ onClose });
  await screen.findByRole("region", { name: "Source" });
  await user.click(
    screen.getByRole("button", { name: "Close engineering conversion" }),
  );
  expect(onClose).toHaveBeenCalledOnce();
  expect(calls("POST")).toEqual([]);
  expect(calls("PATCH")).toEqual([]);
});

test.each([
  ["the prompt exchange, if no draft hides it", [], "tool"],
  ["the title, while a draft is open", [conversion], "title"],
])("the menu leads to %s", async (_, drafts, place) => {
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: drafts,
    }),
  });
  const titleRef = createRef<HTMLHeadingElement>();
  renderPanel(
    <>
      <h1 ref={titleRef} tabIndex={-1}>
        Convert a recipe
      </h1>
      <ConversionReview
        recipe={recipe}
        prompt
        titleRef={titleRef}
        onClose={vi.fn()}
        onApproved={vi.fn()}
      />
    </>,
  );
  const comesBack =
    /prompt exchange .* comes back once this draft is approved, rejected or cancelled/;
  await waitFor(() =>
    expect(
      place === "title"
        ? titleRef.current
        : screen.queryByRole("heading", {
            name: "Use an outside tool by hand",
          }),
    ).toHaveFocus(),
  );
  expect(screen.queryAllByText(comesBack)).toHaveLength(
    place === "title" ? 1 : 0,
  );
});

test("drafts that could not be read are asked for again", async () => {
  let fail = true;
  serve({
    "GET /recipes/r/engineering-conversions": () => {
      if (fail) throw new TypeError("offline");
      return { engineering_conversions: [conversion] };
    },
  });
  const user = userEvent.setup();
  show();
  await screen.findByRole("alert");
  expect(
    screen.queryByRole("button", { name: "Start conversion draft" }),
  ).toBeNull();
  fail = false;
  await user.click(
    screen.getByRole("button", { name: "Load the drafts again" }),
  );
  expect(await screen.findByRole("region", { name: "Source" })).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});
