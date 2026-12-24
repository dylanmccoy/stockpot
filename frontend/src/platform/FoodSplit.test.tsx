import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { PastMerges } from "./FoodMergeUndo";
import type { SplitPreview, SplitQuestion } from "./FoodSplit";
import { inTurn, lost, refuse, renderPanel, sent, serve } from "./fakeServer";

const PREVIEW = "POST /foods/merges/m/split/preview";
const SPLIT = "POST /foods/merges/m/split";
const LIST = "GET /foods/merges?food_id=b";
const a = { id: "a", name: "Scallions" };
const b = { id: "b", name: "Green onions" };
const green = { ...b, form: "", state: "curated" as const, category_id: null };
const NAME = "Scallions into Green onions";
const merge = {
  id: "m",
  created_at: "2026-12-23T10:00:00Z",
  actor: "alice",
  undone_at: null as string | null,
  split: false,
  source: a,
  survivor: b,
};
const listed = (changes: Partial<typeof merge> = {}) => ({
  merges: [{ ...merge, ...changes }],
  merges_truncated: false,
});
const at = "2026-12-23T09:00:00Z";

const grams = {
  id: "grams",
  kind: "balance" as const,
  unit: "g",
  state: "",
  basis: "",
  now: "260",
  estimated: false,
  needs_count: false,
  had: { a: "100", b: "150" },
  later: [{ ref: "s", action: "add", amount: "50", unit: "g", at }],
  later_truncated: false,
  foods: ["a", "b"],
  required: true,
  shares: null,
  left: "260",
};
const plan = {
  id: "plan",
  kind: "cooking_plan",
  name: "Soup",
  line: "100 g scallions",
  foods: ["a"],
  proposed: "a",
  required: true,
  food_id: null,
};
const size = {
  id: "size",
  kind: "default",
  name: "Green onions · g",
  foods: ["a", "b"],
  proposed: "b",
  required: true,
  food_id: null,
  now: "60 g",
  had: { a: "50 g", b: null },
};
const cup = {
  id: "cup",
  kind: "evidence",
  name: "Green onions",
  line: "1 cup = 120 g",
  foods: ["a", "b"],
  proposed: null,
  required: false,
  food_id: null,
};

const taught = {
  ...cup,
  id: "taught",
  kind: "learned_preference",
  name: "Green onions · g · 75",
  line: undefined,
  capability: "purchase.size",
  count: 3,
};

type Given = {
  id: string;
  shares?: Record<string, string>;
  food_id?: string | null;
};
/** Answers like the server: it works out what is left and what is still open. */
const answering =
  (questions: SplitQuestion[], digest = "one", more: object = {}) =>
  (body: Record<string, unknown>): SplitPreview | Response => {
    const given = body.assignments as Given[];
    if (given.some(({ id }) => !questions.some((q) => q.id === id)))
      return refuse(422, "One of these answers is for no open question");
    const shown = questions.map((question) => {
      const answer = given.find(({ id }) => id === question.id);
      if (!("shares" in question))
        return { ...question, food_id: answer?.food_id ?? null };
      const shares = answer?.shares ?? {};
      const left =
        Number(question.now) -
        Object.values(shares).reduce((all, share) => all + Number(share), 0);
      return { ...question, shares, left: String(left) };
    });
    const missing = shown
      .filter((q) =>
        "shares" in q
          ? q.left !== "0" || Object.keys(q.shares).length < 2
          : q.required && !given.some(({ id }) => id === q.id),
      )
      .map(({ id }) => id);
    return {
      id: "m",
      source: a,
      survivor: b,
      separable: false,
      balances: [],
      bindings: [],
      blockers: [],
      blocker_count: 0,
      preview_digest: digest,
      confirmable: !missing.length,
      missing,
      questions: shown,
      ...more,
    };
  };

async function show(routes: Record<string, unknown>) {
  const user = userEvent.setup();
  const calls = serve({
    [LIST]: listed(),
    "POST /foods/merges/m/undo/preview": {
      ...(answering([])({ assignments: [] }) as SplitPreview),
      blockers: [
        {
          kind: "stock_change",
          ref: "s",
          name: "add",
          reason: "It changed the g that both foods had.",
        },
      ],
      blocker_count: 1,
    },
    ...routes,
  });
  const onUndone = vi.fn();
  const view = renderPanel(
    <PastMerges food={{ ...green, household_id: null }} onUndone={onUndone} />,
  );
  await user.click(screen.getByRole("button", { name: "Past merges" }));
  await user.click(
    await screen.findByRole("button", { name: "Preview the undo of " + NAME }),
  );
  await user.click(
    await screen.findByRole("button", { name: "Split " + NAME }),
  );
  const panel = await screen.findByRole("region", { name: "Split " + NAME });
  await within(panel).findByRole("button", { name: "Split into two foods" });
  return { user, calls, onUndone, panel, ...view };
}

const confirm = () =>
  screen.getByRole("button", { name: "Split into two foods" });
const box = (food: string) =>
  screen.getByRole("textbox", { name: food + ", share of stock in g" });
const question = (name: string | RegExp) => screen.getByRole("group", { name });
const enabled = () =>
  waitFor(() => expect(confirm()).toHaveAttribute("aria-disabled", "false"));

test("splits a merge with a share for each food", async () => {
  const { user, calls, onUndone } = await show({
    [PREVIEW]: answering([grams, plan]),
    [SPLIT]: { source_id: "a", survivor_id: "b" },
  });
  expect(
    screen.getByRole("heading", { name: "What belongs to which food?" }),
  ).toHaveFocus();
  const stock = question("Stock in g");
  expect(stock).toHaveTextContent(
    "260 g now. When they were merged, Scallions had 100 g and Green onions had 150 g.",
  );
  expect(stock).toHaveTextContent(
    "Changed since: added 50 g · " + new Date(at).toLocaleString(),
  );
  await user.type(box("Scallions"), "100{Enter}");
  await user.click(
    await screen.findByRole("button", {
      name: "Give Green onions the 160 g left",
    }),
  );
  expect(box("Green onions")).toHaveValue("160");
  expect(box("Green onions")).toHaveFocus();
  await screen.findByText("Nothing left to assign");
  expect(confirm()).toHaveAccessibleDescription(
    "One question still needs an answer.",
  );
  await user.click(
    screen.getByRole("radio", {
      name: "Scallions (proposed) for Cooking plan Soup · 100 g scallions",
    }),
  );
  await enabled();
  expect(confirm()).toHaveAccessibleDescription(
    "Scallions becomes a food of its own again, with what you gave it.",
  );
  await user.click(confirm());
  await waitFor(() => expect(onUndone).toHaveBeenCalledWith("a", "b", "split"));
  expect(sent(calls, SPLIT)[0].body).toMatchObject({
    preview_digest: "one",
    assignments: [
      { id: "grams", shares: { a: "100", b: "160" } },
      { id: "plan", food_id: "a" },
    ],
  });
  expect(
    screen.getByText(
      `The merge of ${NAME} was split. They are two foods again.`,
    ),
  ).toBeInTheDocument();
});

test("a share that is no amount or too much keeps the split closed", async () => {
  const { user, calls } = await show({ [PREVIEW]: answering([grams]) });
  await user.type(box("Scallions"), "-1{Tab}");
  expect(box("Scallions")).toBeInvalid();
  expect(question("Stock in g")).toHaveTextContent(
    "Give an amount from 0 up to a trillion, such as 12.5 or 1/3.",
  );
  // It is not sent, so the server still has nothing.
  expect(sent(calls, PREVIEW)).toHaveLength(1);
  await user.clear(box("Scallions"));
  await user.type(box("Scallions"), "101{Tab}");
  await user.type(box("Green onions"), "160{Tab}");
  await screen.findByText("1 g too much");
  await user.click(confirm());
  expect(sent(calls, SPLIT)).toHaveLength(0);
  expect(confirm()).toHaveAttribute("aria-disabled", "true");
});

test("shows a share that is left as a decimal and sends it exactly", async () => {
  const { user, calls } = await show({
    [PREVIEW]: (body: Record<string, unknown>) => {
      const reply = answering([grams])(body) as SplitPreview;
      const [first] = reply.questions;
      if ("left" in first && first.left === "247.5") first.left = "495/2";
      return reply;
    },
  });
  await user.type(box("Scallions"), "12.5{Enter}");
  await user.click(
    await screen.findByRole("button", {
      name: "Give Green onions the 247.5 g left",
    }),
  );
  expect(box("Green onions")).toHaveValue("247.5");
  expect(box("Green onions")).toHaveFocus();
  await waitFor(() =>
    expect(sent(calls, PREVIEW).slice(-1)[0].body).toEqual({
      assignments: [{ id: "grams", shares: { a: "12.5", b: "495/2" } }],
    }),
  );
});

test("gives a food a rest that is too long to type", async () => {
  const [all, rest, beside50] = [
    "4754307927210367/15772549100000",
    "3177053017210367/15772549100000",
    "3965680472210367/15772549100000",
  ];
  const { user, calls, onUndone } = await show({
    [PREVIEW]: (body: Record<string, unknown>) => {
      const reply = answering([{ ...grams, now: all }])(body) as SplitPreview;
      const [first] = reply.questions;
      if (!("left" in first)) return reply;
      const { a, b } = first.shares ?? {};
      const left = b === "100" ? rest : b === "50" ? beside50 : all;
      const done = !!a && a === left;
      return {
        ...reply,
        confirmable: done,
        missing: done ? [] : ["grams"],
        questions: [{ ...first, left: done ? "0" : left }],
      };
    },
    [SPLIT]: { source_id: "a", survivor_id: "b" },
  });
  const offer = (amount: string) =>
    screen.findByRole("button", {
      name: `Give Scallions the ${amount} g left`,
    });
  await user.type(box("Green onions"), "100");
  // The whole balance is no rest beside a share that was not checked yet.
  expect(screen.queryByRole("button", { name: /^Give/ })).toBeNull();
  await user.click(
    screen.getByRole("button", { name: "Work out what is left" }),
  );
  await user.click(await offer("201"));
  expect(box("Scallions")).toHaveValue("201");
  expect(box("Scallions")).toBeValid();
  // Another share leaves another rest, so that one has to be offered again.
  await user.clear(box("Green onions"));
  await user.type(box("Green onions"), "50{Enter}");
  expect(box("Scallions")).toHaveValue("");
  await offer("251");
  await user.clear(box("Green onions"));
  await user.type(box("Green onions"), "100{Enter}");
  await user.click(await offer("201"));
  await enabled();
  await user.click(confirm());
  await waitFor(() => expect(onUndone).toHaveBeenCalled());
  expect(sent(calls, SPLIT)[0].body.assignments).toEqual([
    { id: "grams", shares: { a: rest, b: "100" } },
  ]);
});

test("says why an amount is refused, also one the server cannot keep", async () => {
  const { user } = await show({ [PREVIEW]: answering([grams]) });
  await user.type(box("Scallions"), "10000000000000{Enter}");
  expect(box("Scallions")).toBeInvalid();
  expect(box("Scallions")).toHaveAccessibleDescription(/up to a trillion/);
  expect(confirm()).toHaveAttribute("aria-disabled", "true");
});

test("says that one list line covers both foods", async () => {
  await show({
    [PREVIEW]: answering([
      {
        ...plan,
        kind: "grocery_list",
        line: "100 g scallions + 50 g green onions",
        foods: ["a", "b"],
        proposed: null,
        covers_both: true,
      },
    ]),
  });
  expect(question(/100 g scallions \+ 50 g green onions/)).toHaveTextContent(
    "This line adds up what both foods are needed for, and can name only one. It keeps its whole amount.",
  );
});

test("says without color what is assigned, open and proposed", async () => {
  const { user, calls } = await show({
    [PREVIEW]: answering([grams, plan, size, cup, taught]),
  });
  const needed = screen.getByRole("region", { name: "Needs your answer" });
  const optional = screen.getByRole("region", {
    name: "Saved while they were one food",
  });
  expect(needed.querySelectorAll("fieldset")).toHaveLength(3);
  expect(optional).toHaveTextContent(
    "What you leave open counts for neither food.",
  );
  const [soup, sizes, evidence] = [
    question("Cooking plan Soup · 100 g scallions"),
    question("Package size Green onions · g"),
    question("Measurement Green onions · 1 cup = 120 g"),
  ];
  for (const each of [soup, sizes])
    expect(within(each).getByText("Open")).toBeVisible();
  expect(within(evidence).getByText("Open, can stay open")).toBeVisible();
  expect(
    question("Learned preference Green onions · g · 75 · Purchase sizes"),
  ).toHaveTextContent("Taught 3 times since.");
  // A proposal is marked, but nothing is chosen.
  expect(soup).toHaveTextContent("Scallions (proposed)");
  for (const radio of screen.getAllByRole("radio"))
    expect(radio).not.toBeChecked();
  expect(sizes).toHaveTextContent(
    "60 g now. When they were merged, Scallions had 50 g and Green onions had none.",
  );
  // Each control says its food and its record.
  expect(screen.getAllByRole("radio").map((radio) => radio.ariaLabel)).toEqual([
    "Scallions (proposed) for Cooking plan Soup · 100 g scallions",
    "Scallions for Package size Green onions · g",
    "Green onions (proposed) for Package size Green onions · g",
    "Scallions for Measurement Green onions · 1 cup = 120 g",
    "Green onions for Measurement Green onions · 1 cup = 120 g",
    "Neither food for Measurement Green onions · 1 cup = 120 g",
    ...["Scallions", "Green onions", "Neither food"].map(
      (food) =>
        food + " for Learned preference Green onions · g · 75 · Purchase sizes",
    ),
  ]);
  expect(
    screen.getByText(
      "What other members’ own choices taught since the merge counts for neither food.",
    ),
  ).toBeVisible();

  await user.click(
    screen.getByRole("button", { name: "Use all proposed foods (2)" }),
  );
  await within(soup).findByText("Assigned");
  expect(within(sizes).getByText("Assigned")).toBeVisible();
  expect(sent(calls, PREVIEW).slice(-1)[0].body.assignments).toEqual([
    { id: "plan", food_id: "a" },
    { id: "size", food_id: "b" },
  ]);
  expect(screen.queryByRole("button", { name: /Use all/ })).toBeNull();
});

test("shows what a split settles by itself", async () => {
  await show({
    [PREVIEW]: answering([grams], "one", {
      balances: [
        {
          unit: "g",
          state: "",
          basis: "",
          label: "shared",
          now: "260",
          source: null,
          survivor: null,
        },
        {
          unit: "bunch",
          state: "",
          basis: "",
          label: "separable",
          now: "1",
          source: { value: "1", estimated: false, needs_count: false },
          survivor: { value: "0", estimated: false, needs_count: false },
        },
      ],
      bindings: [
        {
          kind: "relationship",
          ref: "r",
          name: "Shallots → Scallions",
          label: "unused",
          source: null,
          survivor: null,
        },
        { kind: "cooking_plan", ref: "h", label: "follows", private: true },
      ],
    }),
  });
  const said = (name: string) =>
    within(screen.getByRole("region", { name }))
      .getAllByRole("listitem")
      .map((item) => item.textContent);
  expect(said("Returns to each food")).toEqual([
    "Stock in bunchReturnsScallions: 1 bunch. Green onions: 0 bunch",
  ]);
  expect(said("Stays as it is")).toEqual([
    "Relationship Shallots → ScallionsStaysStays unused. With a later relationship it would lead back to itselfYou can approve it again once it no longer does",
  ]);
  expect(said("Changes with the split")).toEqual([
    "Another member’s cooking planFollows its recipeUses the one of the two foods that still fits",
  ]);
});

test("an answer that could not be checked can be sent again", async () => {
  const ask = answering([plan]);
  const { user } = await show({ [PREVIEW]: inTurn(ask, lost, ask) });
  await user.click(screen.getByRole("radio"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Your answers are still here.",
  );
  expect(confirm()).toHaveAttribute("aria-disabled", "true");
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await enabled();
  expect(screen.getByRole("radio")).toBeChecked();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("lists every open question, also beyond 50", async () => {
  const many = Array.from({ length: 60 }, (_, n) => ({
    ...plan,
    id: "plan" + n,
    name: "Soup " + n,
  }));
  await show({ [PREVIEW]: answering(many) });
  expect(
    screen.getAllByRole("group", { name: /^Cooking plan Soup \d+/ }),
  ).toHaveLength(60);
  expect(confirm()).toHaveAccessibleDescription(
    "60 questions still need an answer.",
  );
  expect(confirm()).toHaveAttribute("aria-disabled", "true");
});

test("keeps the answers that still apply when the foods changed", async () => {
  const more = { ...grams, now: "270", left: "270" };
  let now = answering([grams, plan, size]);
  const { user, calls, onUndone } = await show({
    [PREVIEW]: (body: Record<string, unknown>) => now(body),
    [SPLIT]: inTurn(
      () => {
        now = answering([more, plan], "two");
        return refuse(409, { code: "preview_changed", message: "Old" });
      },
      { source_id: "a", survivor_id: "b" },
    ),
  });
  await user.type(box("Scallions"), "100{Tab}");
  await user.type(box("Green onions"), "160{Tab}");
  await user.click(
    screen.getByRole("button", { name: "Use all proposed foods (2)" }),
  );
  await enabled();
  await user.click(confirm());
  await screen.findByText(
    "Nothing was split, because these foods changed. Check your answers and split again. 1 of your answers no longer applies.",
  );
  expect(box("Scallions")).toHaveValue("100");
  expect(box("Green onions")).toHaveValue("160");
  expect(question("Stock in g")).toHaveTextContent("10 g left to assign");
  expect(question("Stock in g")).toHaveTextContent(
    "Changed since you opened it",
  );
  const soup = question("Cooking plan Soup · 100 g scallions");
  expect(within(soup).getByRole("radio")).toBeChecked();
  expect(soup).not.toHaveTextContent("Changed since you opened it");
  expect(screen.queryByRole("group", { name: /Package size/ })).toBeNull();
  // It waits for a new confirmation.
  expect(sent(calls, SPLIT)).toHaveLength(1);
  expect(onUndone).not.toHaveBeenCalled();

  await user.clear(box("Green onions"));
  await user.type(box("Green onions"), "170{Tab}");
  await enabled();
  await user.click(confirm());
  await waitFor(() => expect(onUndone).toHaveBeenCalled());
  expect(sent(calls, SPLIT)[1].body.preview_digest).toBe("two");
});

test("does not say it is splitting once the server refused", async () => {
  let answer: () => void = () => undefined;
  const ask = answering([plan], "two");
  const { user } = await show({
    [PREVIEW]: inTurn(
      answering([plan]),
      answering([plan]),
      (body: Record<string, unknown>) =>
        new Promise((resolve) => (answer = () => resolve(ask(body)))),
      ask,
    ),
    [SPLIT]: refuse(409, { code: "preview_changed", message: "Old" }),
  });
  await user.click(screen.getByRole("radio"));
  await enabled();
  await user.click(confirm());
  await screen.findByText("Checking your answers…");
  answer();
  await screen.findByText(/Nothing was split, because these foods changed/);
});

test("asks again when a question is gone before its answer arrives", async () => {
  let now = answering([plan, size]);
  const { user } = await show({
    [PREVIEW]: (body: Record<string, unknown>) => now(body),
  });
  now = answering([plan], "two");
  await user.click(
    screen.getByRole("button", { name: "Use all proposed foods (2)" }),
  );
  await screen.findByText(
    "These foods changed. Check the questions. 1 of your answers no longer applies.",
  );
  expect(within(question(/Cooking plan/)).getByText("Assigned")).toBeVisible();
});

test("a late or missing reply never says split", async () => {
  let answer: (reply: unknown) => void = () => undefined;
  const { user, calls, onUndone, unmount } = await show({
    [PREVIEW]: answering([plan]),
    [SPLIT]: inTurn(lost, () => new Promise((resolve) => (answer = resolve))),
  });
  await user.click(screen.getByRole("radio"));
  await enabled();
  await user.click(confirm());
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "It is not known whether the foods were split. Split them again to find out. It cannot happen twice.",
  );
  expect(screen.queryByText(/was split/)).toBeNull();

  // The same request again, so the server can answer with the first split.
  await user.click(confirm());
  await screen.findByText("Splitting the foods…");
  const [first, second] = sent(calls, SPLIT);
  expect(second.body).toEqual(first.body);
  expect(screen.queryByText(/was split/)).toBeNull();

  // It reaches no other food or account.
  unmount();
  answer({ source_id: "a", survivor_id: "b" });
  await Promise.resolve();
  expect(onUndone).not.toHaveBeenCalled();
});

test("reads the list again when someone else ended the merge", async () => {
  const { user } = await show({
    [LIST]: inTurn(
      listed(),
      listed({ undone_at: "2026-12-23T11:00:00Z", split: true }),
    ),
    [PREVIEW]: answering([plan]),
    [SPLIT]: refuse(409, {
      code: "already_closed",
      message: "This merge was already undone or split.",
    }),
  });
  await user.click(screen.getByRole("radio"));
  await enabled();
  await user.click(confirm());
  await waitFor(() =>
    expect(screen.getByRole("listitem")).toHaveTextContent("· split on"),
  );
  expect(screen.getByRole("alert")).toHaveTextContent(
    "This merge was already undone or split.",
  );
  expect(screen.queryByRole("button", { name: /split/i })).toBeNull();
});

test("levels read as words", async () => {
  const { user, calls } = await show({
    [PREVIEW]: (body: Record<string, unknown>) => {
      const shown = answering([
        {
          ...grams,
          unit: "presence",
          now: "low",
          had: { a: "half", b: "available" },
          later: [
            {
              ref: "s",
              action: "recalibrate",
              amount: "low",
              unit: "presence",
              at,
            },
          ],
        },
      ])(body) as SplitPreview;
      return {
        ...shown,
        questions: shown.questions.map((each) => ({ ...each, left: null })),
      };
    },
  });
  const stock = question("Stock without an amount");
  expect(stock).toHaveTextContent(
    "A little now. When they were merged, Scallions had Half and Green onions had Plenty.",
  );
  expect(stock).toHaveTextContent("Changed since: counted as A little");
  const share = screen.getByRole("combobox", {
    name: "Scallions, share of stock without an amount",
  });
  expect(
    within(share)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["Choose", "Out", "A little", "Half", "Plenty", "Full", "Unknown"]);
  await user.selectOptions(share, "Half");
  await waitFor(() =>
    expect(sent(calls, PREVIEW).pop()!.body.assignments).toEqual([
      { id: "grams", shares: { a: "half" } },
    ]),
  );
});
