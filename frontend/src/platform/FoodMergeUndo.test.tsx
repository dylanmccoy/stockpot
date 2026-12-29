import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { App } from "./App";
import { PastMerges } from "./FoodMergeUndo";
import type { UndoPreview } from "./foodMergeEffects";
import { inTurn, lost, refuse, renderPanel, sent, serve } from "./fakeServer";

const LIST = "GET /foods/merges?food_id=b";
const PREVIEW = "POST /foods/merges/m/undo/preview";
const UNDO = "POST /foods/merges/m/undo";
const a = { id: "a", name: "Scallions" };
const b = { id: "b", name: "Green onions" };
const food = (side: { id: string; name: string }) => ({
  ...side,
  form: "",
  state: "curated",
  category_id: null,
  household_id: null,
});
const merge = {
  id: "m",
  created_at: "2026-12-23T10:00:00Z",
  actor: "alice",
  undone_at: null as string | null,
  split: false,
  source: a,
  survivor: b,
};
const older = {
  ...merge,
  id: "old",
  source: { id: "c", name: "Spring onions" },
  undone_at: "2026-12-22T10:00:00Z",
};
const at = "2026-12-23T09:00:00Z";
const time = new Date(at).toLocaleString();
const listed = (...merges: object[]) => ({ merges, merges_truncated: false });
const held = (value: string, needs_count = false) => ({
  value,
  estimated: false,
  needs_count,
});
const grams = {
  unit: "g",
  state: "",
  basis: "",
  label: "separable" as const,
  now: "250",
  source: held("100"),
  survivor: held("150", true),
};

function reply(changes: Partial<UndoPreview> = {}): UndoPreview {
  return {
    id: "m",
    source: a,
    survivor: b,
    separable: true,
    balances: [grams],
    bindings: [],
    blockers: [],
    blocker_count: 0,
    preview_digest: "one",
    ...changes,
  };
}
const bought = {
  kind: "stock_change",
  ref: "s",
  name: "add · 2026-12-23",
  action: "add",
  amount: "50",
  unit: "g",
  at,
  reason: "It changed the g that both foods had.",
};
const blocked = (
  blockers: UndoPreview["blockers"] = [bought],
  blocker_count = blockers.length,
) => reply({ separable: false, blockers, blocker_count });

const press = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }));
const confirm = () => screen.getByRole("button", { name: "Undo this merge" });
const region = (name: string) => screen.findByRole("region", { name });

function show(routes: Record<string, unknown>) {
  const calls = serve({ [LIST]: listed(merge, older), ...routes });
  const onUndone = vi.fn();
  const view = renderPanel(<PastMerges food={food(b)} onUndone={onUndone} />);
  return { calls, onUndone, ...view };
}

async function choose() {
  press("Past merges");
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Preview the undo of Scallions into Green onions",
    }),
  );
  return region("Undo Scallions into Green onions");
}

test("lists the merges of a food", async () => {
  show({ [LIST]: { ...listed(merge, older), merges_truncated: true } });
  expect(screen.getByRole("button", { name: "Past merges" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  press("Past merges");
  const [first, second] = await screen.findAllByRole("listitem");
  expect(first).toHaveAccessibleName("Scallions into Green onions");
  expect(first).toHaveTextContent(
    "merged by alice on " + new Date(merge.created_at).toLocaleString(),
  );
  expect(first).not.toHaveTextContent("undone on");
  // One that was undone has nothing to press.
  expect(second).toHaveTextContent(
    "undone on " + new Date(older.undone_at!).toLocaleString(),
  );
  expect(within(second).queryByRole("button")).toBeNull();
  expect(
    screen.getByText("Showing the newest 2 merges. There are more."),
  ).toBeInTheDocument();
});

test("says when a food has no merges", async () => {
  show({ [LIST]: listed() });
  press("Past merges");
  expect(await screen.findByText("No food was merged here.")).toBeVisible();
});

test("says what returns and what stays without color", async () => {
  show({
    [PREVIEW]: reply({
      balances: [
        grams,
        {
          ...grams,
          unit: "can",
          label: "independent",
          now: "2",
          source: null,
          survivor: held("2"),
          later: [{ ref: "x", action: "add", amount: "2", unit: "can", at }],
          later_truncated: true,
        },
        { ...grams, unit: "ml", now: "20", source: null, survivor: held("20") },
      ],
      bindings: [
        {
          kind: "default",
          ref: "1",
          name: "Green onions · g",
          label: "separable",
          source: "50 g",
          survivor: "75 g",
        },
        {
          kind: "category",
          ref: "b",
          name: "Green onions",
          label: "separable",
          source: null,
          survivor: null,
        },
        {
          kind: "manual_preference",
          ref: "2",
          label: "separable",
          private: true,
        },
        {
          kind: "alias",
          ref: "3",
          name: "Negi",
          label: "independent",
          source: null,
          survivor: "Green onions",
        },
        {
          kind: "manual_preference",
          ref: "4",
          name: "Package size",
          label: "independent",
          source: null,
          survivor: null,
          lost: "50 g",
        },
      ],
    }),
  });
  await choose();
  const said = async (name: string) =>
    within(await region(name))
      .getAllByRole("listitem")
      .map((item) => item.textContent);
  expect(await said("Returns to each food")).toEqual([
    "Stock in gReturnsScallions: 100 g. Green onions: 150 g (needs a count)",
    "Package size Green onions · gReturnsScallions: 50 g. Green onions: 75 g",
    "CategoryReturnsGreen onions: no category",
    "Another member’s manual preferenceReturnsAs before the merge, unless they changed it since",
  ]);
  expect(await said("Stays as it is")).toEqual([
    `Stock in canStaysGreen onions: 2 canChanged since, only the newest 1 shown: added 2 can · ${time}`,
    "Stock in mlStaysGreen onions: 20 ml",
    "Alias NegiStaysSaved after the merge. Stays with Green onions",
    "Manual preference Package sizeStaysCleared after the mergeScallions had 50 g before the merge and does not get it back",
  ]);
  expect(screen.queryByRole("region", { name: "Blocks the undo" })).toBeNull();
  expect(confirm()).toHaveAccessibleDescription(
    "Scallions becomes a food of its own again, with what is listed above.",
  );
});

test("says why it refuses an undo", async () => {
  const { calls } = show({
    [PREVIEW]: inTurn(
      {
        ...blocked(
          [
            bought,
            {
              kind: "cooking_plan",
              ref: "p",
              private: true,
              reason: "It uses a food for an ingredient.",
            },
          ],
          60,
        ),
        balances: [{ ...grams, label: "shared", source: null, survivor: null }],
      },
      blocked([
        {
          kind: "food_merge",
          ref: "z",
          name: "Green onions → Leeks · 2026-12-23",
          reason: "This later merge has to be undone or split first.",
        },
      ]),
    ),
  });
  const undo = await choose();
  const reasons = await region("Blocks the undo");
  expect(
    within(reasons)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual([
    "Stock in gBlocks250 g now, for both foods",
    `Stock change added 50 g · ${time}BlocksIt changed the g that both foods had.`,
    "Another member’s cooking planBlocksIt uses a food for an ingredient.",
  ]);
  expect(reasons).toHaveTextContent("Showing 2 of 60 records.");
  expect(confirm()).toBeDisabled();
  expect(confirm()).toHaveAccessibleDescription(
    "This merge cannot be undone, because of the later changes listed above. Split it to say what belongs to which food.",
  );
  expect(
    within(undo).getByRole("button", {
      name: "Split Scallions into Green onions",
    }),
  ).toBeEnabled();
  fireEvent.click(confirm());
  expect(sent(calls, UNDO)).toHaveLength(0);

  press("Preview the undo of Scallions into Green onions");
  await screen.findByText("This later merge has to be undone or split first.");
  expect(confirm()).toHaveAccessibleDescription(
    "A later merge has to be undone or split first.",
  );
  // Only the later merge can be split now.
  expect(screen.queryByRole("button", { name: /^Split/ })).toBeNull();
  // The rest is no promise.
  expect(
    screen.getByRole("region", {
      name: "Would return if nothing blocked the undo",
    }),
  ).toBeInTheDocument();
});

test("tells two purchases on one day apart", async () => {
  const second = {
    ...bought,
    ref: "t",
    amount: "20",
    at: "2026-12-23T17:30:00Z",
  };
  const undone = { ...bought, ref: "u", action: "reverse", amount: "-20" };
  show({ [PREVIEW]: blocked([bought, second, undone]) });
  await choose();
  const items = within(await region("Blocks the undo")).getAllByRole(
    "listitem",
  );
  expect(items.map((item) => item.querySelector("span")!.textContent)).toEqual([
    `Stock change added 50 g · ${time}`,
    `Stock change added 20 g · ${new Date(second.at).toLocaleString()}`,
    `Stock change undid a change, −20 g · ${time}`,
  ]);
});

test("previews an undo again when the foods changed", async () => {
  const { calls, onUndone } = show({
    [PREVIEW]: inTurn(reply(), reply({ preview_digest: "two" })),
    [UNDO]: inTurn(refuse(409, { code: "preview_changed", message: "Old" }), {
      source_id: "a",
      survivor_id: "b",
    }),
  });
  await choose();
  fireEvent.click(confirm());
  await screen.findByText(
    "Nothing was undone, because these foods changed. Check the new preview.",
  );
  expect(sent(calls, UNDO)).toHaveLength(1);
  expect(onUndone).not.toHaveBeenCalled();

  fireEvent.click(confirm());
  await waitFor(() => expect(onUndone).toHaveBeenCalledWith("a", "b", "undo"));
  expect(sent(calls, UNDO).map(({ body }) => body.preview_digest)).toEqual([
    "one",
    "two",
  ]);
});

test("says that nothing was undone when the new preview fails", async () => {
  show({
    [PREVIEW]: inTurn(reply(), lost),
    [UNDO]: refuse(409, { code: "preview_changed", message: "Old" }),
  });
  await choose();
  fireEvent.click(confirm());
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Nothing was undone, because these foods changed. The new preview failed:",
  );
});

test("a late or missing reply never says undone", async () => {
  let answer: (reply: unknown) => void = () => undefined;
  const waiting = () => new Promise((resolve) => (answer = resolve));
  const { calls, onUndone, unmount } = show({
    [PREVIEW]: reply(),
    [UNDO]: inTurn(lost, waiting),
  });
  await choose();
  fireEvent.click(confirm());
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "It is not known whether the merge was undone. Undo it again to find out. It cannot be undone twice.",
  );
  expect(screen.queryByText(/was undone\. They/)).toBeNull();

  // The same request again, so the server can answer with the first undo.
  fireEvent.click(confirm());
  await screen.findByText("Undoing the merge…");
  const [first, second] = sent(calls, UNDO);
  expect(second.body).toEqual(first.body);
  expect(screen.queryByText(/was undone/)).toBeNull();

  // It reaches no other food or account.
  unmount();
  answer({ source_id: "a", survivor_id: "b" });
  await Promise.resolve();
  expect(onUndone).not.toHaveBeenCalled();
});

test("reads the list again when someone else undid the merge", async () => {
  show({
    [LIST]: inTurn(
      listed(merge),
      listed({ ...merge, undone_at: "2026-12-23T11:00:00Z" }),
    ),
    [PREVIEW]: reply(),
    [UNDO]: refuse(409, {
      code: "already_closed",
      message: "This merge was already undone.",
    }),
  });
  await choose();
  fireEvent.click(confirm());
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This merge was already undone.",
  );
  expect(screen.getByRole("listitem")).toHaveTextContent("undone on");
  expect(screen.queryByRole("button", { name: /undo/i })).toBeNull();
});

test("shows both foods after an undo, also when reading them fails first", async () => {
  const detail = (side: typeof a, ...stock: string[]) => ({
    ...food(side),
    aliases: [],
    relations: [],
    recipes: [],
    knowledge: {
      evidence: [],
      accounting: [],
      purchase_defaults: [],
      stock: stock.map((value) => ({
        value,
        unit: "g",
        state: "",
        basis: "",
        estimated: 0,
        stale: 0,
      })),
      history: [],
      history_truncated: false,
    },
  });
  serve({
    "GET /catalog/foods/b": inTurn(detail(b, "250"), detail(b, "150")),
    "GET /catalog/foods/a": inTurn(refuse(500), detail(a, "100")),
    [LIST]: listed(merge),
    [PREVIEW]: reply(),
    [UNDO]: { source_id: "a", survivor_id: "b" },
  });
  window.history.replaceState(null, "", "/foods/b");
  render(<App />);
  await screen.findByRole("heading", { name: "Green onions", level: 1 });
  await choose();
  fireEvent.click(confirm());
  await screen.findByText(
    "The merge of Scallions into Green onions was undone. They are two foods again.",
  );
  await screen.findByRole("alert");

  // Safari loses the scroll to the heading when what leaves the page is still drawn.
  let parted: Element | null = null;
  screen
    .getByRole("heading", { name: "Green onions", level: 1 })
    .addEventListener(
      "focus",
      () =>
        (parted = screen.queryByRole("region", {
          name: "Foods after the undo",
        })),
    );
  press("Show both foods");
  const after = await region("Foods after the undo");
  await waitFor(() => expect(parted).toBe(after));
  expect(
    within(after).getByRole("region", { name: "Scallions" }),
  ).toHaveTextContent("100 g");
  expect(
    within(after).getByRole("region", { name: "Green onions" }),
  ).toHaveTextContent("150 g");
  expect(
    screen.getByRole("heading", { name: "Green onions", level: 1 }),
  ).toHaveFocus();
  fireEvent.click(screen.getByRole("link", { name: "Open Scallions" }));
  await waitFor(() =>
    expect(
      screen.getByRole("heading", { name: "Scallions", level: 1 }),
    ).toBeVisible(),
  );
});

test("levels read as words", async () => {
  show({
    [PREVIEW]: reply({
      balances: [
        {
          ...grams,
          unit: "presence",
          now: "full",
          source: held("half"),
          survivor: held("full"),
        },
        {
          ...grams,
          unit: "presence",
          label: "independent",
          now: "available",
          source: null,
          survivor: held("available"),
          later: [
            {
              ref: "s",
              action: "recalibrate",
              amount: "available",
              unit: "presence",
              at,
            },
          ],
          later_truncated: false,
        },
      ],
    }),
  });
  const panel = await choose();
  expect(panel).toHaveTextContent("Scallions: Half");
  expect(panel).toHaveTextContent("Green onions: Full");
  expect(panel).toHaveTextContent("Green onions: Plenty");
  expect(panel).toHaveTextContent("counted as Plenty · " + time);
  expect(panel).not.toHaveTextContent(/available|half/);
});
