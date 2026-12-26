import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { type Recipe } from "./api";
import * as fake from "./fakeServer";
import { lost, refuse, renderPanel, type Call } from "./fakeServer";
import { PromptExchangePanel } from "./PromptExchangePanel";

const recipe: Recipe = {
  id: "r",
  revision_id: "v",
  number: 1,
  document: {
    version: 1,
    title: "Butter sauce",
    ingredients: [{ id: "butter", text: "100 g butter" }],
    steps: [],
  },
};
const prompt = "# Prompt\n100 g butter";
const preview = {
  base_revision: "v",
  redacted_prompt: prompt,
  preview_digest: "digest",
  prompt_version: "engineering-exchange/1",
  redactions: [
    { path: "steps[0].text", categories: ["email", "phone"], count: 2 },
  ],
};
const exported = {
  id: "e",
  purpose: "engineering" as const,
  base_revision: "v",
  stale: false,
  state: "exported",
  draft_response: null as string | null,
  draft_format: null as "yaml" | "json" | null,
  response_digest: null as string | null,
  engineering_conversion_id: null,
  prompt_sha256: "digest",
  created_at: "2026-12-22",
};
const validated = {
  ...exported,
  state: "validated",
  draft_response: "title: Butter sauce",
  draft_format: "yaml" as const,
  response_digest: "answer",
};

let served: Call[][] = [];
function serve(handlers: Record<string, (body?: unknown) => unknown>) {
  served.push(fake.serve(handlers));
}
const list = (items: unknown[] = []) => ({
  "GET /recipes/r/prompt-exchanges": () => ({ prompt_exchanges: items }),
});
const posts = () => served.flat().filter((call) => call.method === "POST");
const show = (props: Partial<Parameters<typeof PromptExchangePanel>[0]> = {}) =>
  renderPanel(
    <PromptExchangePanel recipe={recipe} onOpened={vi.fn()} {...props} />,
  );
const button = (name: string) => screen.getByRole("button", { name });

beforeEach(() => {
  served = [];
});

test("nothing can be copied until the cook confirms reading the prompt and exports it", async () => {
  serve({
    ...list(),
    "POST /recipes/r/prompt-exchanges/preview": () => preview,
    "POST /recipes/r/prompt-exchanges": () => ({
      ...exported,
      redacted_prompt: prompt,
    }),
  });
  const user = userEvent.setup();
  const write = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: write },
    configurable: true,
  });
  show();
  await user.click(button("Preview prompt"));
  const shown = await screen.findByRole("group", { name: "Prompt preview" });
  expect(shown).toHaveTextContent("Step 1: email address, phone number (2)");
  expect(
    screen.queryByRole("button", { name: "Copy prompt" }),
  ).not.toBeInTheDocument();
  expect(shown).toHaveTextContent(
    "Copy and download become available after you confirm and export.",
  );
  expect(button("Export prompt")).toBeDisabled();
  await user.click(screen.getByRole("checkbox"));
  await user.type(
    screen.getByLabelText("Instructions for the tool (optional)"),
    "x",
  );
  expect(
    screen.queryByRole("group", { name: "Prompt preview" }),
  ).not.toBeInTheDocument();
  expect(posts()).toHaveLength(1);

  await user.click(button("Preview prompt"));
  expect(await screen.findByRole("checkbox")).not.toBeChecked();
  await user.click(screen.getByRole("checkbox"));
  await user.click(button("Export prompt"));
  await user.click(await screen.findByRole("button", { name: "Copy prompt" }));
  expect(write).toHaveBeenCalledWith(prompt);
  expect(posts()[2].body).toMatchObject({
    purpose: "engineering",
    instructions: "x",
    base_revision: "v",
    preview_digest: "digest",
  });

  write.mockRejectedValueOnce(new Error("denied"));
  await user.click(button("Copy prompt"));
  expect(await screen.findByLabelText("Prompt to copy")).toHaveValue(prompt);
});

test("a refused answer shows every path and keeps the pasted text across a reload", async () => {
  serve({
    ...list([exported]),
    "POST /prompt-exchanges/e/validate": () => ({
      valid: false,
      errors: [
        { path: "$", message: "duplicate key title" },
        { path: "steps[0].text", message: "Keep the wording", hint: "Undo it" },
      ],
      exchange: {
        ...exported,
        draft_response: "title: a",
        draft_format: "yaml",
      },
    }),
  });
  const user = userEvent.setup();
  const view = show();
  await user.type(await screen.findByLabelText("Pasted response"), "title: a");
  await user.click(button("Check response"));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Error: the response was not accepted");
  expect(alert).toHaveTextContent("$: duplicate key title");
  expect(alert).toHaveTextContent("steps[0].text: Keep the wordingUndo it");
  expect(button("Open draft")).toBeDisabled();
  expect(
    screen.getByText("Check this response before opening a draft from it."),
  ).toBeInTheDocument();
  view.unmount();
  show();
  expect(await screen.findByLabelText("Pasted response")).toHaveValue(
    "title: a",
  );
});

test("an uploaded JSON file is checked as JSON and an oversize one is never sent", async () => {
  serve({
    ...list([exported]),
    "POST /prompt-exchanges/e/validate": (body) => ({
      valid: true,
      errors: [],
      restored: ["steps[0].text"],
      exchange: {
        ...exported,
        state: "validated",
        response_digest: "answer",
        draft_response: (body as { response: string }).response,
        draft_format: "json",
      },
    }),
  });
  const user = userEvent.setup();
  show();
  const file = await screen.findByLabelText("Or upload a response file");
  await user.upload(file, new File(["x".repeat(256_001)], "big.json"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "larger than 256,000 bytes",
  );
  expect(screen.getByLabelText("Pasted response")).toHaveValue("");
  // jsdom files cannot read themselves.
  await user.upload(
    file,
    Object.assign(new File(["{}"], "answer.json"), { text: async () => "{}" }),
  );
  await waitFor(() =>
    expect(screen.getByLabelText("Format")).toHaveValue("json"),
  );
  await user.click(button("Check response"));
  expect(
    await screen.findByText("Original wording put back in: Step 1."),
  ).toBeInTheDocument();
  expect(posts()[0].body).toMatchObject({
    format: "json",
    response: "{}",
    prompt_sha256: "digest",
  });
  expect(button("Open draft")).toBeEnabled();
});

test("a second device sees the saved answer and opens its review", async () => {
  const review = { id: "c" };
  serve({
    ...list([validated]),
    "POST /recipes/r/engineering-conversions": () => review,
  });
  const onOpened = vi.fn();
  const user = userEvent.setup();
  show({ onOpened });
  await waitFor(() =>
    expect(screen.getByLabelText("Pasted response")).toHaveValue(
      "title: Butter sauce",
    ),
  );
  await user.click(button("Open draft"));
  await waitFor(() => expect(onOpened).toHaveBeenCalledWith(review));
  expect(posts()[0].body).toMatchObject({
    base_revision: "v",
    exchange_id: "e",
    response_digest: "answer",
  });
});

test("an answer for an older revision keeps its text and says why it cannot open", async () => {
  let items = [validated];
  serve({
    "GET /recipes/r/prompt-exchanges": () => ({ prompt_exchanges: items }),
    "POST /recipes/r/engineering-conversions": () => {
      items = [{ ...validated, stale: true }];
      return refuse(409, {
        code: "recipe_changed",
        message: "This recipe changed.",
        current_revision: "w",
      });
    },
  });
  const user = userEvent.setup();
  show();
  await waitFor(() => expect(button("Open draft")).toBeEnabled());
  await user.click(button("Open draft"));
  expect(
    await screen.findByText(
      /The recipe changed after this prompt was exported/,
    ),
  ).toBeInTheDocument();
  expect(button("Open draft")).toBeDisabled();
  expect(button("Check response")).toBeDisabled();
  expect(screen.getByLabelText("Pasted response")).toHaveValue(
    "title: Butter sauce",
  );
});

const discard = "Discard this exported prompt";
const cancelled = { ...exported, state: "cancelled" };
/** Discards a prompt that has an answer, and says yes. */
async function discardAnswer(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: discard }));
  await user.click(
    within(await screen.findByRole("dialog")).getByRole("button", {
      name: "Discard",
    }),
  );
}

test.each([
  ["a fresh export", exported],
  ["a stale one", { ...exported, stale: true }],
])("discards %s with no answer, without asking", async (_, item) => {
  let items: unknown[] = [item];
  serve({
    "GET /recipes/r/prompt-exchanges": () => ({ prompt_exchanges: items }),
    "POST /prompt-exchanges/e/cancel": () => {
      items = [cancelled];
      return cancelled;
    },
  });
  const user = userEvent.setup();
  show();
  await user.click(await screen.findByRole("button", { name: discard }));
  expect(await screen.findByText("Exported prompt discarded.")).toHaveFocus();
  expect(
    screen.queryByRole("group", { name: "Response" }),
  ).not.toBeInTheDocument();
  expect(posts().map((call) => call.body)).toEqual([
    { operation_id: expect.any(String) },
  ]);
});

test("asks before discarding an answer, then clears it and the exported prompt", async () => {
  let items: unknown[] = [];
  serve({
    "GET /recipes/r/prompt-exchanges": () => ({ prompt_exchanges: items }),
    "POST /recipes/r/prompt-exchanges/preview": () => preview,
    "POST /recipes/r/prompt-exchanges": () => ({
      ...exported,
      redacted_prompt: prompt,
    }),
    "POST /prompt-exchanges/e/cancel": () => {
      items = [cancelled];
      return cancelled;
    },
  });
  const user = userEvent.setup();
  const view = show();
  await user.click(button("Preview prompt"));
  await user.click(await screen.findByRole("checkbox"));
  await user.click(button("Export prompt"));
  await user.type(await screen.findByLabelText("Pasted response"), "title: a");

  for (const no of ["Keep it", "Close"]) {
    await user.click(button(discard));
    expect(
      screen.getByRole("dialog", { name: "Discard this exported prompt?" }),
    ).toHaveTextContent(
      "The response in the box goes with it. You cannot get it back here.",
    );
    await user.click(button(no));
    await waitFor(() => expect(button(discard)).toHaveFocus());
    expect(posts()).toHaveLength(2);
    expect(screen.getByLabelText("Pasted response")).toHaveValue("title: a");
    expect(button("Copy prompt")).toBeInTheDocument();
  }

  await discardAnswer(user);
  await screen.findByText("Exported prompt discarded.");
  expect(
    screen.queryByRole("group", { name: "Prompt preview" }),
  ).not.toBeInTheDocument();
  expect(Object.values({ ...sessionStorage }).join()).not.toContain("title: a");
  view.unmount();
  items = [exported];
  show();
  expect(await screen.findByLabelText("Pasted response")).toHaveValue("");
});

test("discarding the newest export shows the older unfinished one", async () => {
  const older = { ...validated, id: "old" };
  let items: unknown[] = [exported, older];
  serve({
    "GET /recipes/r/prompt-exchanges": () => ({ prompt_exchanges: items }),
    "POST /prompt-exchanges/e/cancel": () => {
      items = [cancelled, older];
      return cancelled;
    },
    "POST /prompt-exchanges/old/cancel": () => {
      items = [cancelled, { ...older, state: "cancelled" }];
      return { ...older, state: "cancelled" };
    },
  });
  const user = userEvent.setup();
  show();
  await user.click(await screen.findByRole("button", { name: discard }));
  expect(
    await screen.findByText(
      "Exported prompt discarded. An earlier unfinished one is shown below.",
    ),
  ).toHaveFocus();
  expect(screen.getByLabelText("Pasted response")).toHaveValue(
    older.draft_response,
  );
  await discardAnswer(user);
  expect(
    await screen.findByText("Exported prompt discarded."),
  ).toBeInTheDocument();
  expect(posts().map((call) => call.path)).toEqual([
    "/prompt-exchanges/e/cancel",
    "/prompt-exchanges/old/cancel",
  ]);
});

test.each([
  [
    "a draft holds it",
    { engineering_conversion_id: "c", state: "validated" },
    { message: "A conversion draft holds this response. Finish it there." },
  ],
  [
    "it was approved elsewhere",
    { state: "approved" },
    {
      code: "already_closed",
      message: "Cannot cancel an already approved exchange.",
    },
  ],
])("a refusal because %s is shown and reloads", async (_, now, detail) => {
  let items: unknown[] = [exported];
  serve({
    "GET /recipes/r/prompt-exchanges": () => ({ prompt_exchanges: items }),
    "POST /prompt-exchanges/e/cancel": () => {
      items = [{ ...exported, ...now }];
      return refuse(409, detail);
    },
  });
  const user = userEvent.setup();
  show();
  await user.click(await screen.findByRole("button", { name: discard }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(detail.message);
  await waitFor(() => expect(alert).toHaveFocus());
  expect(
    screen.queryByRole("group", { name: "Response" }),
  ).not.toBeInTheDocument();
});

test("a discard that fails keeps everything, and the retry repeats its key", async () => {
  let items: unknown[] = [validated];
  const replies: Array<() => unknown> = [
    lost,
    () => refuse(503),
    () => {
      items = [cancelled];
      return cancelled;
    },
  ];
  serve({
    "GET /recipes/r/prompt-exchanges": () => ({ prompt_exchanges: items }),
    "POST /prompt-exchanges/e/cancel": () => replies.shift()!(),
  });
  const user = userEvent.setup();
  show();
  for (const message of ["The server gave no answer.", "Refused"]) {
    await discardAnswer(user);
    expect(await screen.findByText(message)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText(message)).toHaveFocus();
    expect(screen.getByLabelText("Pasted response")).toHaveValue(
      validated.draft_response,
    );
    expect(button("Open draft")).toBeEnabled();
  }
  await discardAnswer(user);
  await screen.findByText("Exported prompt discarded.");
  expect(new Set(posts().map((call) => call.body.operation_id)).size).toBe(1);
  expect(posts()).toHaveLength(3);
});

test("shows both unresolved component uses", async () => {
  serve({
    ...list([exported]),
    "POST /prompt-exchanges/e/validate": () => ({
      valid: true,
      errors: [],
      summary: {
        unlinked_components: [
          { id: "1", label: "Sauce" },
          { id: "2", label: "Dough" },
        ],
      },
      exchange: {
        ...exported,
        state: "validated",
        draft_response: "a",
        draft_format: "yaml",
      },
    }),
  });
  const user = userEvent.setup();
  show();
  await user.type(await screen.findByLabelText("Pasted response"), "a");
  await user.click(button("Check response"));
  const warnings = await screen.findByRole("region", {
    name: "Links to repair",
  });
  expect(
    within(warnings)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["Sauce needs relinking.", "Dough needs relinking."]);
});

test("a reply that arrives after an account switch or an expired session changes nothing", async () => {
  let finish: (value: unknown) => void = () => {};
  serve({
    ...list(),
    "POST /recipes/r/prompt-exchanges/preview": () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  const user = userEvent.setup();
  show();
  await user.click(button("Preview prompt"));
  sessionStorage.setItem("platform-token", "bob");
  finish(preview);
  await waitFor(() => expect(button("Preview prompt")).toBeEnabled());
  expect(
    screen.queryByRole("group", { name: "Prompt preview" }),
  ).not.toBeInTheDocument();
});

test("late validation and opening replies change nothing once the account or panel has gone", async () => {
  let finish: (value: unknown) => void = () => {};
  const later = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  serve({ ...list([exported]), "POST /prompt-exchanges/e/validate": later });
  const user = userEvent.setup();
  const view = show();
  await user.type(await screen.findByLabelText("Pasted response"), "a");
  await user.click(button("Check response"));
  sessionStorage.setItem("platform-token", "bob");
  finish({ valid: true, errors: [], exchange: validated });
  await waitFor(() => expect(button("Check response")).toBeEnabled());
  expect(screen.queryByText(/The response is valid/)).not.toBeInTheDocument();
  view.unmount();
  sessionStorage.clear();
  sessionStorage.setItem("platform-token", "alice");

  serve({
    ...list([validated]),
    "POST /recipes/r/engineering-conversions": later,
  });
  const onOpened = vi.fn();
  const second = show({ onOpened });
  await waitFor(() => expect(button("Open draft")).toBeEnabled());
  await user.click(button("Open draft"));
  second.unmount();
  finish({ id: "c" });
  await Promise.resolve();
  expect(onOpened).not.toHaveBeenCalled();
});

test("an expired session signs out, and every control is named", async () => {
  serve({
    ...list([exported]),
    "POST /recipes/r/prompt-exchanges/preview": () => preview,
  });
  const user = userEvent.setup();
  const view = show();
  await screen.findByLabelText("Pasted response");
  await user.click(button("Preview prompt"));
  await screen.findByRole("group", { name: "Prompt preview" });
  for (const role of ["button", "textbox", "combobox", "checkbox"]) {
    for (const control of screen.queryAllByRole(role))
      expect(control).toHaveAccessibleName();
  }
  view.unmount();
  serve({
    "GET /recipes/r/prompt-exchanges": () => {
      return refuse(401, "Sign in required");
    },
  });
  const { signOut } = show();
  await waitFor(() => expect(signOut).toHaveBeenCalled());
});

test("a question about one prompt does not count for the next one", async () => {
  serve({
    "GET /recipes/r/prompt-exchanges": () => ({
      prompt_exchanges: [validated],
    }),
    "GET /recipes/other/prompt-exchanges": () => ({
      prompt_exchanges: [{ ...validated, id: "next" }],
    }),
  });
  const user = userEvent.setup();
  const view = show();
  await user.click(await screen.findByRole("button", { name: discard }));
  expect(screen.getByRole("dialog")).toBeVisible();
  view.rerender(
    <PromptExchangePanel
      recipe={{ ...recipe, id: "other" }}
      onOpened={vi.fn()}
    />,
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(button(discard)).toBeEnabled();
  expect(posts()).toEqual([]);
});

test("exported prompts that could not be read are asked for again", async () => {
  const replies: Array<() => unknown> = [
    lost,
    () => ({ prompt_exchanges: [validated] }),
  ];
  serve({ "GET /recipes/r/prompt-exchanges": () => replies.shift()!() });
  const user = userEvent.setup();
  show();
  await user.click(
    await screen.findByRole("button", {
      name: "Look for an exported prompt again",
    }),
  );
  expect(await screen.findByLabelText("Pasted response")).toHaveValue(
    validated.draft_response,
  );
});
