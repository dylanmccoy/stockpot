import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type * as api from "./api";
import { RequestError, request, type Recipe } from "./api";
import { PromptExchangePanel } from "./PromptExchangePanel";

vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof api>()),
  request: vi.fn(),
}));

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
  prompt_sha256: "digest",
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
  conversion_id: null,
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

function serve(handlers: Record<string, (body?: unknown) => unknown>) {
  vi.mocked(request).mockImplementation((async (
    path: string,
    method = "GET",
    body?: unknown,
  ) => {
    const handler = handlers[method + " " + path];
    if (!handler) throw new Error("Unexpected request " + method + " " + path);
    return handler(body);
  }) as typeof request);
}
const list = (items: unknown[] = []) => ({
  "GET /recipes/r/prompt-exchanges": () => items,
});
const posts = () =>
  vi.mocked(request).mock.calls.filter((call) => call[1] === "POST");
const show = (props: Partial<Parameters<typeof PromptExchangePanel>[0]> = {}) =>
  render(
    <PromptExchangePanel
      recipe={recipe}
      onOpened={vi.fn()}
      onUnauthorized={vi.fn()}
      {...props}
    />,
  );
const button = (name: string) => screen.getByRole("button", { name });

beforeEach(() => {
  vi.mocked(request).mockReset();
  sessionStorage.setItem("platform-token", "alice");
});
afterEach(() => sessionStorage.clear());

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
  expect(posts()[2][2]).toMatchObject({
    purpose: "engineering",
    instructions: "x",
    base_revision: "v",
    prompt_sha256: "digest",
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
  expect(button("Open review")).toBeDisabled();
  expect(
    screen.getByText("Check this response before opening its review."),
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
  expect(posts()[0][2]).toMatchObject({
    format: "json",
    response: "{}",
    prompt_sha256: "digest",
  });
  expect(button("Open review")).toBeEnabled();
});

test("a second device sees the saved answer and opens its review", async () => {
  const review = { id: "c" };
  serve({ ...list([validated]), "POST /recipes/r/conversions": () => review });
  const onOpened = vi.fn();
  const user = userEvent.setup();
  show({ onOpened });
  await waitFor(() =>
    expect(screen.getByLabelText("Pasted response")).toHaveValue(
      "title: Butter sauce",
    ),
  );
  await user.click(button("Open review"));
  await waitFor(() => expect(onOpened).toHaveBeenCalledWith(review));
  expect(posts()[0][2]).toMatchObject({
    base_revision: "v",
    exchange_id: "e",
    response_digest: "answer",
  });
});

test("an answer for an older revision keeps its text and says why it cannot open", async () => {
  let items = [validated];
  serve({
    "GET /recipes/r/prompt-exchanges": () => items,
    "POST /recipes/r/conversions": () => {
      items = [{ ...validated, stale: true }];
      throw new RequestError("Recipe changed", 409, {
        message: "Recipe changed",
        current_revision: "w",
      });
    },
  });
  const user = userEvent.setup();
  show();
  await waitFor(() => expect(button("Open review")).toBeEnabled());
  await user.click(button("Open review"));
  expect(
    await screen.findByText(
      /The recipe changed after this prompt was exported/,
    ),
  ).toBeInTheDocument();
  expect(button("Open review")).toBeDisabled();
  expect(button("Check response")).toBeDisabled();
  expect(screen.getByLabelText("Pasted response")).toHaveValue(
    "title: Butter sauce",
  );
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

  serve({ ...list([validated]), "POST /recipes/r/conversions": later });
  const onOpened = vi.fn();
  const second = show({ onOpened });
  await waitFor(() => expect(button("Open review")).toBeEnabled());
  await user.click(button("Open review"));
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
      throw new RequestError("Sign in required", 401);
    },
  });
  const onUnauthorized = vi.fn();
  show({ onUnauthorized });
  await waitFor(() => expect(onUnauthorized).toHaveBeenCalled());
});
