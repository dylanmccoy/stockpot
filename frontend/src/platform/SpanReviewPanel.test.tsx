import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { SpanReviewPanel, type SpanReview, type Term } from "./SpanReviewPanel";
import { type Line, type Recipe } from "./api";
import * as fake from "./fakeServer";
import { refuse, renderPanel, type Call } from "./fakeServer";

const LEMON = "🍋 2 cups flour, sifted twice";
const line: Line = { id: "flour", text: LEMON };
const recipe: Recipe = {
  id: "r",
  revision_id: "v",
  number: 1,
  document: { version: 1, title: "Cake", ingredients: [line], steps: [] },
};

function term(
  id: number,
  field: Term["field"],
  start: number,
  end: number,
  text: string | null,
  changes: Partial<Term> = {},
): Term {
  return {
    id,
    field,
    start,
    end,
    text,
    kind: "words",
    value: null,
    reason: null,
    state: "accepted",
    code: null,
    message: null,
    opaque: false,
    can_retry: false,
    ...changes,
  };
}
const unresolved = (reason: Term["reason"]): Partial<Term> => ({
  state: "unresolved",
  kind: "unknown",
  reason,
});

const lemonTerms = [
  term(0, "quantity", 2, 3, "2"),
  term(1, "unit", 4, 8, "cups"),
  term(2, "food", 9, 14, "flour"),
  term(3, "other", 0, 1, "🍋", unresolved("unfamiliar")),
  term(4, "other", 16, 28, "sifted twice", unresolved("unfamiliar")),
];

function review(
  terms: Term[] | null = lemonTerms,
  changes: Partial<SpanReview> = {},
  ranking: Partial<NonNullable<SpanReview["ranking"]>> = {},
): SpanReview {
  return {
    ...{ recipe_id: "r", task: "measurement-spans", choice: null },
    ...{ current_revision: "v", input_digest: "d", versions: {} },
    ...{ unavailable: {}, unread_amount: null, decision: null },
    ...{ applied_revision: null, configured: true, retries_left: 1 },
    id: "p",
    revision_id: "v",
    ingredient_id: "flour",
    state: "open",
    stale: false,
    worker: { alive: true },
    frozen: { text: LEMON, conflict: null },
    ranking: {
      ...fake.job(ranking.state ?? "complete"),
      ...{ attempt: 1, requested: null, result: null },
      ...ranking,
    },
    can_rank: false,
    ranking_blocked: null,
    review: terms && { terms },
    suggestions: { knowledge: null, tracking: null },
    challenge: null,
    ...changes,
  };
}

let served: Call[][] = [];
function serve(handlers: Record<string, (body?: unknown) => unknown>) {
  served.push(fake.serve(handlers));
}
const posted = () =>
  served
    .flat()
    .filter((call) => call.method === "POST")
    .map((call) => [call.path, call.body] as const);
const LIST =
  "GET /recipes/r/food-proposals?task=measurement-spans&ingredient_id=flour";
const APPROVE = "POST /food-proposals/p/approve-terms";
const listed =
  (proposals: SpanReview[] = [], blocked: string | null = null) =>
  () => ({ proposals, line: { blocked, problem: null } });

function show(props: Partial<Parameters<typeof SpanReviewPanel>[0]> = {}) {
  return renderPanel(
    <SpanReviewPanel
      recipe={recipe}
      line={line}
      onChange={vi.fn()}
      onSaved={vi.fn()}
      onRules={vi.fn()}
      {...props}
    />,
  );
}

async function open(
  value: SpanReview | null,
  extra: Record<string, (body?: unknown) => unknown> = {},
  props: Partial<Parameters<typeof SpanReviewPanel>[0]> = {},
) {
  serve({ [LIST]: listed(value ? [value] : []), ...extra });
  const user = userEvent.setup();
  const view = show(props);
  await screen.findByRole("button", {
    name: value
      ? "Keep unresolved measurement: " + LEMON
      : "Review with local AI: " + LEMON,
  });
  return { user, view };
}

const tick = async (
  user: ReturnType<typeof userEvent.setup>,
  ...names: string[]
) => {
  for (const name of names)
    await user.click(screen.getByRole("checkbox", { name }));
};
const APPROVE_BUTTON = "Approve selected parts of " + LEMON;

beforeEach(() => {
  served = [];
});

test("says what is sent first", async () => {
  await open(null);
  const disclosure = screen.getByText(
    "Sends this line to the local AI queue on this computer, which may keep it.",
  );
  const ask = screen.getByRole("button", {
    name: "Review with local AI: " + LEMON,
  });
  expect(
    disclosure.compareDocumentPosition(ask) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(posted()).toEqual([]);
});

test("marks code points", async () => {
  // In UTF-16 the "2" sits at index 3, after the two units of the lemon.
  expect(LEMON.slice(2, 3)).toBe(" ");
  await open(review());
  const marks = [...document.querySelectorAll("mark")].map(
    (mark) => mark.textContent,
  );
  expect(marks).toEqual(["🍋", "2", "cups", "flour", "sifted twice"]);
});

test("each unresolved part shows its reason", async () => {
  await open(
    review([
      term(0, "other", 0, 1, "🍋", unresolved("unfamiliar")),
      term(1, "quantity", 2, 3, "2", unresolved("ambiguous")),
      term(2, "unit", 4, 8, "cups", unresolved("conflicting")),
      term(3, "equivalent", 9, 14, "flour", unresolved("unsupported")),
    ]),
  );
  expect(
    screen.getAllByRole("listitem").map((item) => item.textContent),
  ).toEqual([
    "Other “🍋” · This wording is not known.",
    "Amount “2” · This could mean more than one thing.",
    "Unit “cups” · The line gives more than one amount or unit.",
    "Equivalent “flour” · This needs evidence before it can be used.",
  ]);
});

test("confirms the exact parts", async () => {
  const onChange = vi.fn();
  const onSaved = vi.fn();
  const latest = { ...recipe, revision_id: "w", number: 2 };
  const { user } = await open(
    review(),
    {
      [APPROVE]: () => review(lemonTerms, { state: "approved" }),
      "GET /recipes/r": () => latest,
    },
    { onChange, onSaved },
  );
  expect(screen.queryByRole("button", { name: APPROVE_BUTTON })).toBeNull();
  await tick(user, "Food “flour”", "Amount “2”", "Unit “cups”");
  const confirm = screen.getByRole("group", {
    name: "Confirm the measurement for " + LEMON,
  });
  expect(confirm.textContent).toContain("Line: “" + LEMON + "”");
  expect(confirm.textContent).toContain("Parts: “2”, “cups”, “flour”");
  await user.click(
    within(confirm).getByRole("button", { name: APPROVE_BUTTON }),
  );
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(latest));
  expect(posted()).toEqual([
    [
      "/food-proposals/p/approve-terms",
      expect.objectContaining({
        base_revision: "v",
        terms: [0, 1, 2],
        reviewed_conflict: false,
      }),
    ],
  ]);
  expect(onSaved).toHaveBeenCalled();
});

test("a failed reload is reported apart from the save", async () => {
  const { user } = await open(review(), {
    [APPROVE]: () => review(lemonTerms, { state: "approved" }),
    "GET /recipes/r": () => {
      throw new Error("offline");
    },
  });
  await tick(user, "Food “flour”");
  await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "The measurement was saved, but this page could not reload the recipe.",
  );
  expect(
    screen.getByRole("button", { name: "Load the latest recipe for " + LEMON }),
  ).toBeTruthy();
});

test("a refusal keeps the selection", async () => {
  for (const [status, detail] of [
    [422, "Resolve “cups” before saving the amount."],
    [
      409,
      {
        code: "recipe_archived",
        message: "Unarchive the recipe before choosing a food",
      },
    ],
  ] as const) {
    const { user, view } = await open(review(), {
      [APPROVE]: () => {
        return refuse(status, detail);
      },
    });
    await tick(user, "Amount “2”", "Food “flour”");
    await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      typeof detail === "string" ? detail : detail.message,
    );
    expect(
      (screen.getByRole("checkbox", { name: "Amount “2”" }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    expect(
      (
        screen.getByRole("checkbox", {
          name: "Food “flour”",
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);
    view.unmount();
  }
});

test("late responses are dropped", async () => {
  for (const leave of ["account", "panel"]) {
    let answer: (value: unknown) => void = () => {};
    const onChange = vi.fn();
    const onSaved = vi.fn();
    const { user, view } = await open(
      review(),
      {
        [APPROVE]: () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      },
      { onChange, onSaved },
    );
    await tick(user, "Food “flour”");
    await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
    if (leave === "account") sessionStorage.setItem("platform-token", "bob");
    else view.unmount();
    await act(async () => answer(review(lemonTerms, { state: "approved" })));
    expect(onSaved).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    view.unmount();
    sessionStorage.setItem("platform-token", "alice");
  }
});

test("conflicting units", async () => {
  const conflict = {
    state: "rejected",
    code: "conflict",
    message: "Two parts of the answer disagree about this.",
  } as const;
  const { user } = await open(
    review([
      term(0, "quantity", 2, 3, "2"),
      term(1, "unit", 4, 8, "cups", conflict),
      term(2, "unit", 9, 14, "flour", conflict),
    ]),
  );
  expect(screen.getByRole("heading", { name: "Rejected" })).toBeTruthy();
  expect(screen.queryByRole("checkbox", { name: /Unit/ })).toBeNull();
  expect(screen.getAllByText(/disagree about this/)).toHaveLength(2);
  await tick(user, "Amount “2”");
  expect(
    screen.getByRole("group", { name: "Confirm the measurement for " + LEMON }),
  ).toBeTruthy();
});

test("retries one part", async () => {
  const wrong = term(0, "quantity", 2, 3, "2", {
    state: "rejected",
    code: "number",
    message: "The line says 2, not 3.",
    can_retry: true,
  });
  const { user } = await open(review([wrong]), {
    "POST /food-proposals/p/retry-term": () =>
      review([wrong], {}, { state: "queued", attempt: 2 }),
  });
  await user.click(
    screen.getByRole("button", { name: "Retry this part: Amount “2”" }),
  );
  await screen.findByText("Queued to send.");
  expect(posted()[0][1]).toEqual(
    expect.objectContaining({ job_id: "j", term: 0 }),
  );
});

test("knowledge needs its own confirmation", async () => {
  const amount = (value: string, unit: string) => ({
    kind: "measured" as const,
    value,
    unit,
    min: null,
    max: null,
    approximate: false,
  });
  const knowledge = {
    food: "stock",
    food_id: null,
    form: "",
    state: "",
    basis: "consumption" as const,
    convention: null,
    context: LEMON,
    source: "Recipe: Cake",
    from_amount: amount("1", "wineglass"),
    to_amount: amount("150", "ml"),
  };
  const { user } = await open(
    review(lemonTerms, { suggestions: { knowledge, tracking: null } }),
    {
      "POST /measurements/evidence": () => ({ id: "e" }),
    },
  );
  expect(screen.getByText("1 wineglass = 150 ml of stock")).toBeTruthy();
  expect(posted()).toEqual([]);
  await user.selectOptions(
    screen.getByRole("combobox", {
      name: "Convention for this estimate: " + LEMON,
    }),
    "metric",
  );
  await user.click(
    screen.getByRole("button", { name: "Save as an estimate: " + LEMON }),
  );
  await screen.findByText("Estimate saved.");
  expect(posted()).toEqual([
    [
      "/measurements/evidence",
      expect.objectContaining({
        convention: "metric",
        certainty: "estimated",
        provenance: "accepted_estimate",
        food: "stock",
      }),
    ],
  ]);
});

test("tracking needs its own confirmation", async () => {
  const tracking = {
    food_id: "food:milk",
    name: "Milk",
    mode: "presence" as const,
  };
  const { user } = await open(
    review(lemonTerms, { suggestions: { knowledge: null, tracking } }),
    {
      "POST /stock/settings/preview": () => ({
        preview_digest: "t",
        affected: [{ mode: "quantity", next_mode: "presence" }],
      }),
      "POST /stock/settings": () => ({}),
      "GET /food-proposals/p": () => review(),
    },
  );
  expect(posted()).toEqual([]);
  await user.click(
    screen.getByRole("button", { name: "Preview tracking change for Milk" }),
  );
  await screen.findByText("Now by amount, then only whether you have it.");
  expect(posted().map((call) => call[0])).toEqual(["/stock/settings/preview"]);
  await user.click(
    screen.getByRole("button", { name: "Confirm tracking change for Milk" }),
  );
  await screen.findByText("Tracking changed.");
  expect(posted()[1]).toEqual([
    "/stock/settings",
    expect.objectContaining({
      scope: "food",
      target: "food:milk",
      mode: "presence",
      preview_digest: "t",
    }),
  ]);
});

test("explains why it cannot run", async () => {
  serve({ [LIST]: listed([], "Local AI is not configured") });
  show();
  await screen.findByText("Local AI is not configured");
  expect(
    (
      screen.getByRole("button", {
        name: "Review with local AI: " + LEMON,
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
});

test("states and controls are named", async () => {
  await open(
    review(
      [
        term(0, "quantity", 2, 3, "2"),
        term(1, "unit", 4, 8, "cups", { opaque: true }),
        term(2, "food", 9, 14, "flour", unresolved("unfamiliar")),
        term(3, "other", 0, 40, null, {
          state: "rejected",
          code: "outside",
          message: "This part lies outside the line.",
          can_retry: true,
        }),
      ],
      {
        challenge: {
          ...{ id: "c", version: 1, proposal_id: "p", ingredient_id: "flour" },
          ...{ job_id: "j", input_digest: "d", source_family: "f" },
          ...{ reason: "outside", parser_version: "1", state: "open" },
        },
      },
    ),
  );
  for (const name of ["Accepted", "Not resolved", "Rejected"])
    expect(screen.getByRole("heading", { name })).toBeTruthy();
  expect(
    screen.getByText("Kept as written. Nothing converts it."),
  ).toBeTruthy();
  expect(
    screen.getByText("Kept on this computer as an unverified example."),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", {
      name: "Retry this part: Other outside the line",
    }),
  ).toBeTruthy();
  for (const control of [
    ...screen.getAllByRole("button"),
    ...screen.getAllByRole("checkbox"),
  ]) {
    const name =
      control.getAttribute("aria-label") ??
      control.closest("label")?.textContent;
    expect(name).toMatch(/“|🍋|outside the line/);
  }
});

test("a line with a complete reading asks for nothing", () => {
  const read: Line = {
    ...line,
    interpretation: {
      needs_review: false,
      unresolved: [],
      requirements: [{ optional: false, divided: false, choices: [] }],
    },
  };
  serve({});
  show({ line: read });
  expect(
    screen.getByText(/^This check is only for words that were left out/),
  ).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  expect(served.flat()).toEqual([]);
});

test("someone else saved the recipe first", async () => {
  const onChange = vi.fn();
  const latest = { ...recipe, revision_id: "w", number: 2 };
  const { user } = await open(
    review(),
    {
      [APPROVE]: () =>
        refuse(409, { code: "recipe_changed", message: "It changed." }),
      "GET /recipes/r": () => latest,
    },
    { onChange },
  );
  await tick(user, "Food “flour”");
  await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
  await screen.findByText(/^Someone else changed this recipe/);
  expect(onChange).toHaveBeenCalledWith(latest);
});

test("someone else saved first, and their recipe does not load", async () => {
  const { user } = await open(review(), {
    [APPROVE]: () =>
      refuse(409, { code: "recipe_changed", message: "It changed." }),
    "GET /recipes/r": fake.lost,
  });
  await tick(user, "Food “flour”");
  await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
  await screen.findByText(/Their version could not be loaded/);
  expect(screen.queryByText(/The page shows their version now/)).toBeNull();
});

test("a review closed somewhere else keeps the ticked parts", async () => {
  const { user } = await open(review(), {
    [APPROVE]: () => {
      const detail = {
        code: "already_closed",
        message: "This comparison is already approved.",
        state: "approved",
        applied_revision: "w",
      };
      return refuse(409, detail);
    },
  });
  await tick(user, "Amount “2”", "Food “flour”");
  await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
  await screen.findByText("This review was closed somewhere else.");
  for (const name of ["Amount “2”", "Food “flour”"]) {
    const box = screen.getByRole("checkbox", { name }) as HTMLInputElement;
    expect([box.checked, box.disabled]).toEqual([true, true]);
  }
  expect(screen.queryByRole("button", { name: APPROVE_BUTTON })).toBeNull();
  expect(
    screen.getByRole("button", { name: "Review with local AI: " + LEMON }),
  ).toBeTruthy();
});

test("a lost tracking confirmation is sent again with the same key", async () => {
  const tracking = {
    food_id: "food:milk",
    name: "Milk",
    mode: "presence" as const,
  };
  let attempts = 0;
  const { user } = await open(
    review(lemonTerms, { suggestions: { knowledge: null, tracking } }),
    {
      "POST /stock/settings/preview": () => ({
        preview_digest: "t",
        affected: [{ mode: "quantity", next_mode: "presence" }],
      }),
      "POST /stock/settings": () => {
        if (++attempts === 1) throw new TypeError("Failed to fetch");
        return {};
      },
      "GET /food-proposals/p": () => review(),
    },
  );
  await user.click(
    screen.getByRole("button", { name: "Preview tracking change for Milk" }),
  );
  const confirm = await screen.findByRole("button", {
    name: "Confirm tracking change for Milk",
  });
  await user.click(confirm);
  await screen.findByRole("alert");
  await user.click(
    screen.getByRole("button", { name: "Confirm tracking change for Milk" }),
  );
  await screen.findByText("Tracking changed.");
  const sent = posted()
    .filter((call) => call[0] === "/stock/settings")
    .map((call) => call[1]);
  expect(sent).toEqual([sent[0], sent[0]]);
});
