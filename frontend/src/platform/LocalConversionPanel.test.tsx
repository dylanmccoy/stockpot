import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ConversionReview, type Conversion } from "./ConversionReview";
import { type Document, type EngineeringAction, type Recipe } from "./api";
import * as fake from "./fakeServer";
import { refuse, renderPanel, type Call } from "./fakeServer";
import { clearPrivateDrafts } from "./draftStorage";
import {
  statusText,
  type Generation,
  type LocalQueue,
} from "./LocalConversionPanel";

const saved: Document = {
  version: 1,
  title: "Butter sauce",
  ingredient_groups: [{ id: "g", title: "Base" }],
  ingredients: [{ id: "butter", text: "100 g butter", group: "g" }],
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
const melt: EngineeringAction = {
  id: "a",
  step_id: "melt",
  label: "Melt",
  prerequisites: [],
  outputs: [],
  inputs: [{ source: "ingredient", source_id: "butter", quantity: "60" }],
};
const empty: Document = {
  ...saved,
  engineering: { complete: false, totals: [], actions: [] },
};
const local: LocalQueue = {
  configured: true,
  destination: "http://127.0.0.1:8700",
  reason: null,
  can_generate: true,
  worker: { alive: true },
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
  provenance: { method: "manual", revision_number: 3 },
  document: empty,
  blockers: [],
  applied_revision: null,
  warnings: [],
  allocations: [],
  passages: [],
  conflicts: [],
  generation: null,
  generated: null,
  local,
};
const generation = (changes: Partial<Generation> = {}): Generation => ({
  ...fake.job(changes.state ?? "queued"),
  attempt: 1,
  input_version: 1,
  source_digest: "d".repeat(64),
  versions: {
    workflow: "conversion-graph/1",
    prompt: "1",
    schema: "1",
    validator: "1",
  },
  outcome: null,
  provider_status: null,
  requested: null,
  execution: null,
  retries_left: 3,
  ...changes,
});
const applied: Conversion = {
  ...conversion,
  version: 2,
  document: {
    ...saved,
    engineering: { complete: false, totals: [], actions: [melt] },
  },
  generation: generation({ state: "complete", outcome: "applied" }),
  generated: {
    job_id: "j",
    attempt: 1,
    input_version: 1,
    source_digest: "d".repeat(64),
    versions: {
      workflow: "conversion-graph/1",
      prompt: "1",
      schema: "1",
      validator: "1",
    },
    requested: { model_policy: "default", priority: 0 },
  },
};

let served: Call[][] = [];
function serve(handlers: Record<string, (body?: unknown) => unknown>) {
  served.push(
    fake.serve({
      "GET /recipes/r/prompt-exchanges": () => ({ prompt_exchanges: [] }),
      ...handlers,
    }),
  );
}
const calls = (method: string) =>
  served.flat().filter((call) => call.method === method);
const show = () =>
  renderPanel(
    <ConversionReview recipe={recipe} onClose={vi.fn()} onApproved={vi.fn()} />,
  );
const opening = (view: Conversion) => ({
  "GET /recipes/r/engineering-conversions": () => ({
    engineering_conversions: [view],
  }),
});
const panel = () => screen.findByRole("region", { name: "Local conversion" });
const ask = () =>
  screen.getByRole("button", { name: "Request a local conversion" });
const poll = () => act(() => vi.advanceTimersByTimeAsync(3000));
const fakeClock = () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
};

beforeEach(() => {
  served = [];
});
afterEach(() => {
  vi.useRealTimers();
});

test("opening tests nothing", async () => {
  serve(opening(conversion));
  show();
  await panel();
  expect(calls("POST")).toHaveLength(0);
});

test("testing the connection shows whether the queue answers", async () => {
  let up = true;
  serve({
    ...opening(conversion),
    "POST /engineering-conversions/c/availability": () =>
      up
        ? {
            destination: local.destination,
            available: true,
            message:
              "The queue answered. This does not show that a model is ready.",
          }
        : {
            destination: local.destination,
            available: false,
            message: "The queue cannot be reached.",
          },
  });
  const user = userEvent.setup();
  show();
  await user.click(
    await screen.findByRole("button", {
      name: "Test connection to the local queue",
    }),
  );
  expect(
    await screen.findByText(/^Available\. The queue answered\./),
  ).toBeInTheDocument();
  up = false;
  await user.click(
    screen.getByRole("button", { name: "Test connection to the local queue" }),
  );
  expect(
    await screen.findByText("Not available. The queue cannot be reached."),
  ).toBeInTheDocument();
});

test("shows source, destination and what is sent before the button", async () => {
  serve(opening(conversion));
  show();
  const region = await panel();
  expect(region).toHaveTextContent("Destination: http://127.0.0.1:8700");
  expect(region).toHaveTextContent("Selected source · revision 3");
  expect(region).toHaveTextContent("sent to it unredacted");
  expect(region).toHaveTextContent(
    "Sent: the title, the group titles, the ingredient lines and the steps",
  );
  expect(region).toHaveTextContent("Groups: Base");
  expect(
    within(region).getByRole("list", { name: "Ingredient lines to send" }),
  ).toHaveTextContent("100 g butter");
  expect(
    within(region).getByRole("list", { name: "Steps to send" }),
  ).toHaveTextContent("Melt 60 g butter.");
  const sent = within(region).getByRole("list", { name: "Steps to send" });
  expect(
    sent.compareDocumentPosition(ask()) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

test("a request shows its progress in the review and applies the answer to a clean draft", async () => {
  let server = { ...conversion, generation: generation() };
  serve({
    ...opening(conversion),
    "POST /engineering-conversions/c/generate": () => server,
    "GET /engineering-conversions/c": () => server,
  });
  const user = fakeClock();
  show();
  await panel();
  await user.click(ask());
  expect(await screen.findByText("Queued to send.")).toBeInTheDocument();
  expect(calls("POST")[0].body).toMatchObject({
    version: 1,
    operation_id: expect.any(String),
  });
  server = {
    ...conversion,
    generation: generation({ state: "submitted", provider_status: "running" }),
  };
  await poll();
  expect(screen.getByText("Running at the local queue.")).toBeInTheDocument();
  expect(
    screen.getByText("Saving a change now means this answer will not be used."),
  ).toBeInTheDocument();
  server = applied as typeof server;
  await poll();
  expect(
    screen.getByText("The local answer updated this draft."),
  ).toBeInTheDocument();
  expect(screen.getAllByLabelText("label")[0]).toHaveValue("Melt");
  expect(
    screen.getByText("Where the local answer came from"),
  ).toBeInTheDocument();
  const provenance = screen.getByText("Source digest").closest("dl")!;
  for (const value of ["d".repeat(64), "default"])
    expect(provenance).toHaveTextContent(value);
  for (const name of [
    "Draft version",
    "Attempt",
    "Prompt version",
    "Schema version",
    "Validator version",
  ])
    expect(within(provenance).getByText(name)).toBeInTheDocument();
});

test("a retry after a lost response keeps its key", async () => {
  let lost = true;
  serve({
    ...opening(conversion),
    "POST /engineering-conversions/c/generate": () => {
      if (lost) {
        lost = false;
        throw new TypeError("offline");
      }
      return { ...conversion, generation: generation() };
    },
  });
  const user = userEvent.setup();
  show();
  await panel();
  await user.click(ask());
  await screen.findByRole("alert");
  await user.click(ask());
  await screen.findByText("Queued to send.");
  const [first, second] = calls("POST");
  expect(second.body).toEqual(first.body);
});

test("cancelling names the running request", async () => {
  const running = {
    ...conversion,
    generation: generation({ state: "submitted" }),
  };
  serve({
    ...opening(running),
    "GET /engineering-conversions/c": () => running,
    "POST /engineering-conversions/c/generate/cancel": () => ({
      ...running,
      generation: generation({ state: "submitted", cancelling: true }),
    }),
  });
  const user = userEvent.setup();
  show();
  await user.click(
    await screen.findByRole("button", { name: "Cancel the local request" }),
  );
  expect(
    await screen.findByText(
      "Cancelling. Nothing from this request will be used.",
    ),
  ).toBeInTheDocument();
  expect(calls("POST")[0].body).toMatchObject({ job_id: "j" });
  expect(
    screen.queryByRole("button", { name: "Cancel the local request" }),
  ).not.toBeInTheDocument();
});

test("unknown model and compute", async () => {
  serve(
    opening({
      ...conversion,
      generation: generation({
        state: "complete",
        outcome: "abstained",
        execution: {
          reported_model: "recipe-small",
          queue_seconds: 12,
          compute_seconds: null,
        },
      }),
    }),
  );
  show();
  const region = await panel();
  expect(region).toHaveTextContent(
    "Executed model: unknown (queue reported recipe-small)",
  );
  expect(region).toHaveTextContent("Queue delay: 12 s. Compute time: unknown.");
});

test("an abstention shows no answer", async () => {
  serve(
    opening({
      ...conversion,
      generation: generation({ state: "complete", outcome: "abstained" }),
    }),
  );
  show();
  expect(await screen.findByText(/^No answer\./)).toHaveAttribute(
    "role",
    "status",
  );
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(
    screen.queryByText("Where the local answer came from"),
  ).not.toBeInTheDocument();
});

test.each<[Partial<Generation>, string]>([
  [
    { problem: "queue_unreachable" },
    "Waiting for the local queue to be reachable.",
  ],
  [{ state: "sending" }, "Sending to the local queue."],
  [
    { state: "submitted", problem: "poll_failed" },
    "Cannot reach the local queue. Still waiting.",
  ],
  [{ state: "submitted" }, "Waiting in the local queue."],
  [
    { state: "uncertain" },
    "Needs attention. The queue may already hold this request. Asking again may run it twice.",
  ],
  [
    { state: "needs_attention", reason: "Limit reached." },
    "Needs attention. Limit reached.",
  ],
  [
    {
      state: "failed",
      problem: "invalid_result",
      reason: "The answer is not the expected shape.",
    },
    "The answer was rejected. The answer is not the expected shape.",
  ],
  [
    {
      state: "failed",
      problem: "rejected",
      reason: "The local queue refused the request.",
    },
    "The request failed. The local queue refused the request.",
  ],
  [{ state: "cancelled" }, "Request cancelled. Nothing from it was used."],
  [
    { state: "cancelled", problem: "remote_unconfirmed" },
    "Request cancelled. The queue did not confirm that it stopped. Nothing from it will be used.",
  ],
  [
    { state: "superseded" },
    "The answer was not used because the draft or the recipe changed. Ask again if you still want one.",
  ],
])("status text %#", (changes, expected) => {
  expect(statusText(generation(changes))).toBe(expected);
});

test.each([
  "Local AI is not configured",
  "Local AI checks are turned off",
  "The recipe changed. Transfer your corrections to the latest version first.",
  "A request is already running.",
  "This draft has used its 3 retries.",
])("disabled beside its reason: %s", async (reason) => {
  serve(
    opening({
      ...conversion,
      local: {
        ...local,
        reason,
        can_generate: false,
        configured: !reason.startsWith("Local AI"),
      },
    }),
  );
  show();
  await panel();
  expect(ask()).toBeDisabled();
  expect(ask()).toHaveAccessibleDescription("Request unavailable: " + reason);
});

test("unsaved edits disable a request with their reason", async () => {
  serve(opening(applied));
  const user = userEvent.setup();
  show();
  await panel();
  await user.type(screen.getAllByLabelText("label")[0], " gently");
  expect(ask()).toHaveAccessibleDescription(
    "Request unavailable: Save the draft first.",
  );
});

test("a proposal never replaces unsaved edits", async () => {
  const running = {
    ...applied,
    generation: generation({ state: "submitted", input_version: 2 }),
  };
  const newer: Conversion = {
    ...applied,
    version: 3,
    document: {
      ...saved,
      engineering: {
        complete: false,
        totals: [],
        actions: [{ ...melt, label: "Brown" }],
      },
    },
    generation: generation({
      state: "complete",
      outcome: "applied",
      input_version: 2,
    }),
    generated: { ...applied.generated!, input_version: 2 },
  };
  let server: Conversion = running;
  serve({
    ...opening(running),
    "GET /engineering-conversions/c": () => server,
  });
  const user = fakeClock();
  show();
  await panel();
  await user.type(screen.getAllByLabelText("label")[0], " gently");
  server = newer;
  await poll();
  const choice = screen.getByRole("group", { name: "Draft changed elsewhere" });
  expect(choice).toHaveTextContent(
    "The local answer updated the saved draft. Your edits are still here.",
  );
  expect(screen.getAllByLabelText("label")[0]).toHaveValue("Melt gently");
  expect(ask()).toHaveAccessibleDescription(
    "Request unavailable: Choose which saved draft to keep first.",
  );
  await user.click(
    within(choice).getByRole("button", { name: "Keep my edits" }),
  );
  expect(screen.getAllByLabelText("label")[0]).toHaveValue("Melt gently");
});

test("late responses are dropped after the account changes", async () => {
  const running = {
    ...conversion,
    generation: generation({ state: "submitted" }),
  };
  let finish: (value: Conversion) => void = () => {};
  serve({
    ...opening(running),
    "GET /engineering-conversions/c": () =>
      new Promise<Conversion>((resolve) => {
        finish = resolve;
      }),
  });
  fakeClock();
  show();
  await panel();
  await poll();
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => finish(applied));
  expect(
    screen.queryByText("The local answer updated this draft."),
  ).not.toBeInTheDocument();
  expect(screen.getByText("Waiting in the local queue.")).toBeInTheDocument();
});

test("a poll that answers after the review closed updates nothing", async () => {
  const running = {
    ...conversion,
    generation: generation({ state: "submitted" }),
  };
  let finish: (value: Conversion) => void = () => {};
  serve({
    ...opening(running),
    "GET /engineering-conversions/c": () =>
      new Promise<Conversion>((resolve) => {
        finish = resolve;
      }),
  });
  fakeClock();
  const view = show();
  await panel();
  await poll();
  view.unmount();
  await act(async () => finish(applied));
  expect(
    screen.queryByRole("region", { name: "Local conversion" }),
  ).not.toBeInTheDocument();
});

test("sign out clears the private draft after a proposal was applied", async () => {
  serve(opening(applied));
  const user = userEvent.setup();
  show();
  await panel();
  await user.type(screen.getAllByLabelText("label")[0], " gently");
  const stored = () =>
    Object.keys(sessionStorage)
      .map((key) => sessionStorage.getItem(key))
      .join();
  expect(stored()).toContain("Melt gently");
  clearPrivateDrafts();
  expect(stored()).not.toContain("Melt gently");
});

test("an expired session during a poll signs out", async () => {
  const running = {
    ...conversion,
    generation: generation({ state: "submitted" }),
  };
  serve({
    ...opening(running),
    "GET /engineering-conversions/c": () => {
      return refuse(401, "no");
    },
  });
  fakeClock();
  const { signOut } = show();
  await panel();
  await poll();
  await waitFor(() => expect(signOut).toHaveBeenCalled());
});

const conflicted: Conversion = {
  ...applied,
  document: {
    ...saved,
    engineering: {
      complete: true,
      totals: [],
      actions: [{ ...melt, label: "Brown" }],
    },
  },
  blockers: [
    "Resolve the conflict in Melt slowly: You changed this and the new answer differs.",
  ],
  conflicts: [
    {
      id: "generated:action:a#0000aaaa",
      kind: "action",
      label: "Melt slowly",
      reason: "You changed this and the new answer differs.",
      resolution: null,
      previous: { ...melt, label: "Melt slowly" },
      current: { ...melt, label: "Brown" },
    },
  ],
};

test.each([
  ["Keep mine for Melt slowly", "Brown", "discarded"],
  ["Use generated for Melt slowly", "Melt slowly", "repaired"],
])("keep mine or use generated: %s", async (button, label, resolution) => {
  serve({
    ...opening(conflicted),
    "PATCH /engineering-conversions/c": (body) => ({
      ...conflicted,
      version: 3,
      blockers: [],
      document: (body as { document: Document }).document,
      conflicts: [{ ...conflicted.conflicts![0], resolution }],
    }),
  });
  const user = userEvent.setup();
  show();
  const conflicts = await screen.findByRole("region", { name: "Conflicts" });
  expect(conflicts).toHaveTextContent("Your version: Brown");
  expect(conflicts).toHaveTextContent("Generated version: Melt slowly");
  await user.click(within(conflicts).getByRole("button", { name: button }));
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Draft saved.");
  const sent = calls("PATCH")[0].body as {
    document: Document;
    resolutions: unknown;
  };
  expect(sent.resolutions).toEqual({
    "generated:action:a#0000aaaa": resolution,
  });
  expect(
    sent.document.engineering!.actions.map((action) => action.label),
  ).toEqual([label]);
});

const labelValues = () =>
  screen
    .queryAllByLabelText("label")
    .map((field) => (field as HTMLInputElement).value);

test("keeping mine after trying the generated value gives the correction back", async () => {
  serve(opening(conflicted));
  const user = userEvent.setup();
  show();
  const conflicts = await screen.findByRole("region", { name: "Conflicts" });
  await user.click(
    within(conflicts).getByRole("button", {
      name: "Use generated for Melt slowly",
    }),
  );
  await user.click(
    within(conflicts).getByRole("button", {
      name: "Use generated for Melt slowly",
    }),
  );
  expect(labelValues()).toEqual(["Melt slowly"]);
  await user.click(
    within(conflicts).getByRole("button", {
      name: "Keep mine for Melt slowly",
    }),
  );
  expect(labelValues()).toEqual(["Brown"]);
  expect(conflicts).toHaveTextContent("Marked discarded.");
});

test("keeping mine after adding a withheld action takes it out again", async () => {
  serve(
    opening({
      ...conflicted,
      conflicts: [
        {
          id: "generated:action:n#2222cccc",
          kind: "action",
          label: "Melt",
          reason:
            "This step already has your own action or correction, so the new one was not added.",
          resolution: null,
          previous: { ...melt, id: "n" },
          current: "\u201cBrown\u201d",
          beside: true,
        },
      ],
    }),
  );
  const user = userEvent.setup();
  show();
  await user.click(
    await screen.findByRole("button", { name: "Add Melt as well" }),
  );
  await user.click(screen.getByRole("button", { name: "Keep mine for Melt" }));
  expect(labelValues()).toEqual(["Brown"]);
});

test("keeping mine after trying generated amounts gives the draft's amounts back", async () => {
  const graph = {
    complete: false,
    totals: [{ ingredient_id: "butter", quantity: "110", unit: "g" }],
    actions: [melt],
  };
  const view: Conversion = {
    ...applied,
    document: { ...saved, engineering: graph },
    conflicts: [
      {
        id: "generated:allocation:butter#3333dddd",
        kind: "allocation",
        label: "100 g butter",
        reason: "You changed this and the new answer differs.",
        resolution: null,
        current: "100 g butter",
        previous: {
          total: { ingredient_id: "butter", quantity: "120", unit: "g" },
          shares: [{ action_id: "a", label: "Melt", quantity: "50" }],
        },
      },
    ],
  };
  serve({
    ...opening(view),
    "PATCH /engineering-conversions/c": () => ({ ...view, version: 3 }),
  });
  const user = userEvent.setup();
  show();
  await user.click(
    await screen.findByRole("button", {
      name: "Use generated for 100 g butter",
    }),
  );
  await user.click(
    screen.getByRole("button", { name: "Keep mine for 100 g butter" }),
  );
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(calls("PATCH")).toHaveLength(1));
  expect(
    (calls("PATCH")[0].body as { document: Document }).document.engineering,
  ).toEqual(graph);
});

test("choices about the same amount are undone newest first, giving the draft back", async () => {
  const mine = {
    ...melt,
    inputs: [{ source: "ingredient", source_id: "butter", quantity: "70" }],
  } as EngineeringAction;
  const graph = {
    complete: false,
    totals: [{ ingredient_id: "butter", quantity: "110", unit: "g" }],
    actions: [mine],
  };
  const total = { ingredient_id: "butter", quantity: "120", unit: "g" };
  const view: Conversion = {
    ...applied,
    document: { ...saved, engineering: graph },
    conflicts: [
      {
        id: "generated:action:a#1111aaaa",
        kind: "action",
        label: "Melt",
        resolution: null,
        current: mine,
        reason: "You changed this and the new answer differs.",
        previous: melt,
      },
      {
        id: "generated:allocation:butter#2222bbbb",
        kind: "allocation",
        label: "100 g butter",
        resolution: null,
        reason: "You changed this and the new answer differs.",
        current: "100 g butter",
        previous: {
          total,
          shares: [{ action_id: "a", label: "Melt", quantity: "50" }],
        },
      },
    ],
  };
  serve({
    ...opening(view),
    "PATCH /engineering-conversions/c": () => ({ ...view, version: 3 }),
  });
  const user = userEvent.setup();
  show();
  await user.click(
    await screen.findByRole("button", { name: "Use generated for Melt" }),
  );
  await user.click(
    screen.getByRole("button", { name: "Use generated for 100 g butter" }),
  );
  expect(
    screen.getByRole("button", { name: "Keep mine for Melt" }),
  ).toBeDisabled();
  expect(screen.getByRole("region", { name: "Conflicts" })).toHaveTextContent(
    "Press “Keep mine” for 100 g butter first",
  );
  await user.click(
    screen.getByRole("button", { name: "Keep mine for 100 g butter" }),
  );
  await user.click(screen.getByRole("button", { name: "Keep mine for Melt" }));
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(calls("PATCH")).toHaveLength(1));
  expect(
    (calls("PATCH")[0].body as { document: Document }).document.engineering,
  ).toEqual(graph);
});

/** The generated value of `conflicted`, as a save returns it. */
const kept: EngineeringAction = {
  ...melt,
  label: "Melt slowly",
  optional: false,
  inputs: [
    {
      ...melt.inputs[0],
      quantity: "120/2",
      remainder: false,
      scale_mode: "proportional",
    },
  ],
};
/** `conflicted` with “Use generated” saved, while the draft holds `action`. */
const savedAs = (action: EngineeringAction): Conversion => ({
  ...conflicted,
  document: {
    ...saved,
    engineering: { complete: true, totals: [], actions: [action] },
  },
  conflicts: [{ ...conflicted.conflicts![0], resolution: "repaired" }],
});

test("a saved generated value is not called discarded", async () => {
  serve(opening(savedAs(kept)));
  show();
  expect(
    await screen.findByRole("button", { name: "Keep mine for Melt slowly" }),
  ).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Use generated for Melt slowly" }),
  ).toBeDisabled();
  expect(screen.getByRole("region", { name: "Conflicts" })).toHaveTextContent(
    "The generated value is saved.",
  );
});

test.each([
  ["Keep mine", "Brown", "discarded"],
  ["Use generated", "Melt slowly", "repaired"],
])(
  "a saved “Use generated” the draft does not hold offers both choices again: %s",
  async (button, label, resolution) => {
    const view = savedAs({ ...melt, label: "Brown" });
    serve({
      ...opening(view),
      "PATCH /engineering-conversions/c": () => ({ ...view, version: 3 }),
    });
    const user = userEvent.setup();
    show();
    const conflicts = await screen.findByRole("region", { name: "Conflicts" });
    expect(conflicts).not.toHaveTextContent("The generated value is saved.");
    expect(conflicts).not.toHaveTextContent("Marked repaired.");
    expect(conflicts).toHaveTextContent(
      "“Use generated” was saved, but this draft holds something else.",
    );
    await user.click(
      within(conflicts).getByRole("button", {
        name: button + " for Melt slowly",
      }),
    );
    expect(conflicts).toHaveTextContent("Marked " + resolution);
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(calls("PATCH")).toHaveLength(1));
    expect(calls("PATCH")[0].body).toMatchObject({
      resolutions: { "generated:action:a#0000aaaa": resolution },
      document: { engineering: { actions: [{ label }] } },
    });
  },
);

test("editing a saved generated value by hand offers both choices again", async () => {
  serve(opening(savedAs(kept)));
  const user = userEvent.setup();
  show();
  const mine = await screen.findByRole("button", {
    name: "Keep mine for Melt slowly",
  });
  expect(mine).toBeDisabled();
  const label = screen.getByLabelText("label");
  await user.type(label, "!");
  expect(mine).toBeEnabled();
  expect(
    screen.getByRole("button", { name: "Use generated for Melt slowly" }),
  ).toBeEnabled();
  await user.type(label, "{Backspace}");
  expect(mine).toBeDisabled();
});

test.each([
  ["held", "60", { quantity: "120", unit: "g" }, true],
  ["another share", "70", { quantity: "120", unit: "g" }, false],
  ["another total", "60", { quantity: "110", unit: "g" }, false],
  ["no total", "60", null, false],
])(
  "a saved generated amount counts only while the draft holds it: %s",
  async (_, quantity, total, holds) => {
    const input = { ...melt.inputs[0], quantity };
    serve(
      opening({
        ...applied,
        document: {
          ...saved,
          engineering: {
            complete: false,
            totals: total ? [{ ingredient_id: "butter", ...total }] : [],
            actions: [{ ...melt, inputs: [input] }],
          },
        },
        conflicts: [
          {
            id: "generated:allocation:butter#1111aaaa",
            kind: "allocation",
            label: "100 g butter",
            reason: "You changed this and the new answer differs.",
            resolution: "repaired",
            current: "100 g butter",
            previous: {
              total: { ingredient_id: "butter", quantity: "240/2", unit: "g" },
              shares: [{ action_id: "a", label: "Melt", quantity: "60" }],
            },
          },
        ],
      }),
    );
    show();
    const mine = await screen.findByRole("button", {
      name: "Keep mine for 100 g butter",
    });
    expect((mine as HTMLButtonElement).disabled).toBe(holds);
  },
);

test.each([true, false])(
  "saving my own draft over a newer one names the version it started from: %s",
  async (generated) => {
    const running = {
      ...conversion,
      generation: generation({ state: "submitted" }),
    };
    const next: Conversion = {
      ...applied,
      generation: generated ? applied.generation : null,
      generated: generated ? applied.generated : null,
    };
    serve({
      ...opening(running),
      "GET /engineering-conversions/c": () => next,
      "PATCH /engineering-conversions/c": () => ({ ...next, version: 3 }),
    });
    const user = fakeClock();
    show();
    await user.click(await screen.findByRole("button", { name: "Add action" }));
    await poll();
    await user.click(
      await screen.findByRole("button", { name: "Keep my edits" }),
    );
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(calls("PATCH")).toHaveLength(1));
    expect(calls("PATCH")[0].body).toMatchObject({
      version: 2,
      drafted_from: 1,
    });
  },
);

test("keeping my edits twice still names the version they started from", async () => {
  const running = {
    ...conversion,
    generation: generation({ state: "submitted" }),
  };
  let server: Conversion = applied;
  let behind = true;
  serve({
    ...opening(running),
    "GET /engineering-conversions/c": () => server,
    "PATCH /engineering-conversions/c": () => {
      if (!behind) return { ...server, version: 4 };
      behind = false;
      server = { ...applied, version: 3 };
      return refuse(409, {
        code: "engineering_conversion_changed",
        message: "This draft changed elsewhere.",
        version: 3,
      });
    },
  });
  const user = fakeClock();
  show();
  await user.click(await screen.findByRole("button", { name: "Add action" }));
  await poll();
  await user.click(
    await screen.findByRole("button", { name: "Keep my edits" }),
  );
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await user.click(
    await screen.findByRole("button", { name: "Keep my edits" }),
  );
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(calls("PATCH")).toHaveLength(2));
  expect(calls("PATCH")[1].body).toMatchObject({ version: 3, drafted_from: 1 });
});

test("polling after a lost save reply does not offer the cook's own save", async () => {
  let server: Conversion = {
    ...conversion,
    generation: generation({ state: "submitted" }),
  };
  serve({
    ...opening(server),
    "GET /engineering-conversions/c": () => server,
    "PATCH /engineering-conversions/c": (body) => {
      const first = server.version === 1;
      if (first)
        server = {
          ...server,
          version: 2,
          document: (body as { document: Document }).document,
        };
      return first ? fake.lost() : server;
    },
  });
  const user = fakeClock();
  show();
  await user.click(await screen.findByRole("button", { name: "Add action" }));
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByRole("alert");
  await poll();
  expect(
    screen.queryByRole("group", { name: "Draft changed elsewhere" }),
  ).toBeNull();
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  expect(await screen.findByText("Draft saved.")).toBeVisible();
  expect(calls("PATCH")[1].body).toEqual(calls("PATCH")[0].body);
});

test("a reload after keeping my edits still names the version they started from", async () => {
  const running = {
    ...conversion,
    generation: generation({ state: "submitted" }),
  };
  let server: Conversion = running;
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [server],
    }),
    "GET /engineering-conversions/c": () => applied,
    "PATCH /engineering-conversions/c": () => ({ ...applied, version: 3 }),
  });
  const user = fakeClock();
  const first = show();
  await user.click(await screen.findByRole("button", { name: "Add action" }));
  await poll();
  await user.click(
    await screen.findByRole("button", { name: "Keep my edits" }),
  );
  server = applied;
  first.unmount();
  show();
  await user.click(await screen.findByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(calls("PATCH")).toHaveLength(1));
  expect(calls("PATCH")[0].body).toMatchObject({ version: 2, drafted_from: 1 });
});

test("unsaved edits stay when a save finds the review closed on another device", async () => {
  serve({
    ...opening(conversion),
    "GET /engineering-conversions/c": () => ({
      ...conversion,
      version: 2,
      state: "rejected",
    }),
    "PATCH /engineering-conversions/c": () => {
      return refuse(409, {
        code: "engineering_conversion_changed",
        message: "This draft changed elsewhere.",
        version: 2,
      });
    },
  });
  const user = userEvent.setup();
  show();
  await user.click(await screen.findByRole("button", { name: "Add action" }));
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This draft was rejected elsewhere.",
    ),
  );
  expect(
    screen.queryByRole("button", { name: "Keep my edits" }),
  ).not.toBeInTheDocument();
  expect(labelValues()).toHaveLength(1);
});

test("unsaved edits stay when the review is closed on another device", async () => {
  const running = {
    ...conversion,
    generation: generation({ state: "submitted" }),
  };
  serve({
    ...opening(running),
    "GET /engineering-conversions/c": () => ({
      ...conversion,
      state: "rejected",
      generation: generation({ state: "cancelled" }),
    }),
  });
  const user = fakeClock();
  show();
  await user.click(await screen.findByRole("button", { name: "Add action" }));
  await poll();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This draft was rejected elsewhere.",
  );
  expect(labelValues()).toHaveLength(1);
});

test("a choice does not carry to a newer disagreement", async () => {
  const newer: Conversion = {
    ...conflicted,
    version: 3,
    generation: generation({ state: "complete", outcome: "applied" }),
    conflicts: [
      {
        ...conflicted.conflicts![0],
        id: "generated:action:a#1111bbbb",
        previous: { ...melt, label: "Melt fast" },
      },
    ],
  };
  const open = {
    ...conflicted,
    generation: generation({ state: "submitted", input_version: 2 }),
  };
  serve({ ...opening(open), "GET /engineering-conversions/c": () => newer });
  const user = fakeClock();
  show();
  await user.click(
    await screen.findByRole("button", { name: "Keep mine for Melt slowly" }),
  );
  await poll();
  await user.click(
    await screen.findByRole("button", { name: "Keep my edits" }),
  );
  const conflicts = screen.getByRole("region", { name: "Conflicts" });
  expect(conflicts).toHaveTextContent("Generated version: Melt fast");
  expect(conflicts).not.toHaveTextContent("Marked discarded");
  // Nothing is left to save: the draft matches, and the old choice is gone.
  expect(screen.getByRole("button", { name: "Save draft" })).toBeDisabled();
});

test("a withheld action is added beside the cook's own only when asked by that name", async () => {
  serve(
    opening({
      ...conflicted,
      conflicts: [
        {
          id: "generated:action:n#2222cccc",
          kind: "action",
          label: "Melt",
          reason:
            "This step already has your own action or correction, so the new one was not added.",
          resolution: null,
          previous: { ...melt, id: "n" },
          current: "“Brown”",
          beside: true,
        },
      ],
    }),
  );
  const user = userEvent.setup();
  show();
  const conflicts = await screen.findByRole("region", { name: "Conflicts" });
  expect(conflicts).toHaveTextContent("Also generated: Melt");
  expect(
    within(conflicts).queryByRole("button", { name: /^Use generated/ }),
  ).not.toBeInTheDocument();
  await user.click(
    within(conflicts).getByRole("button", { name: "Add Melt as well" }),
  );
  expect(conflicts).toHaveTextContent("Marked repaired.");
  expect(
    screen
      .getAllByLabelText("label")
      .map((field) => (field as HTMLInputElement).value),
  ).toEqual(["Brown", "Melt"]);
});

test("a request another tab already sent is shown with its cancel button", async () => {
  const running = {
    ...conversion,
    generation: generation({ state: "submitted" }),
  };
  serve({
    ...opening(conversion),
    "GET /engineering-conversions/c": () => running,
    "POST /engineering-conversions/c/generate": () => {
      return refuse(409, {
        message: "A request is already running.",
      });
    },
  });
  const user = userEvent.setup();
  show();
  await panel();
  await user.click(ask());
  expect(
    await screen.findByRole("button", { name: "Cancel the local request" }),
  ).toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "A request is already running.",
  );
});

test("a recipe archived elsewhere stops further requests", async () => {
  const reason = "Unarchive the recipe before converting it.";
  serve({
    ...opening(conversion),
    "GET /engineering-conversions/c": () => ({
      ...conversion,
      local: { ...local, can_generate: false, reason },
    }),
    "POST /engineering-conversions/c/generate": () =>
      refuse(409, { code: "recipe_archived", message: reason }),
  });
  const user = userEvent.setup();
  show();
  await panel();
  await user.click(ask());
  await waitFor(() => expect(ask()).toBeDisabled());
  expect(screen.getByRole("alert")).toHaveTextContent(reason);
});

test("a generated amount disagreement shows the draft's own amounts", async () => {
  serve(
    opening({
      ...applied,
      conflicts: [
        {
          id: "generated:allocation:butter",
          kind: "allocation",
          label: "100 g butter",
          reason: "You changed this and the new answer differs.",
          resolution: null,
          previous: {
            total: { ingredient_id: "butter", quantity: "100", unit: "g" },
            shares: [{ action_id: "a", label: "Melt", quantity: "50" }],
          },
          current: "100 g butter",
        },
      ],
    }),
  );
  show();
  const conflicts = await screen.findByRole("region", { name: "Conflicts" });
  expect(conflicts).toHaveTextContent("Your version: Melt 60");
  expect(conflicts).toHaveTextContent(
    "Generated version: Total 100 g, Melt 50",
  );
});

test("a closed review keeps the request's outcome and offers no request", async () => {
  serve({
    "GET /recipes/r/engineering-conversions": () => ({
      engineering_conversions: [{ ...applied, state: "rejected" }],
    }),
    "GET /engineering-conversions/c": () => ({ ...applied, state: "rejected" }),
  });
  const user = userEvent.setup();
  show();
  await user.click(
    await screen.findByRole("button", { name: "Revision 3 · rejected" }),
  );
  const region = await panel();
  expect(region).toHaveTextContent(
    "The local answer was applied to the draft.",
  );
  expect(within(region).queryByRole("button")).not.toBeInTheDocument();
});

test("every control has a name", async () => {
  serve(
    opening({ ...conflicted, generation: generation({ state: "uncertain" }) }),
  );
  show();
  await panel();
  for (const control of screen.getAllByRole("button"))
    expect(control).toHaveAccessibleName();
  for (const name of [
    "Test connection to the local queue",
    "Request a local conversion",
    "Cancel the local request",
    "Keep mine for Melt slowly",
    "Use generated for Melt slowly",
  ])
    expect(screen.getByRole("button", { name })).toBeInTheDocument();
});
