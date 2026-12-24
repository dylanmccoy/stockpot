import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { App } from "./App";
import { FoodMerge, type MergePreview } from "./FoodMerge";
import {
  inTurn,
  lost,
  refuse,
  renderPanel,
  sent,
  serve,
  type Call,
} from "./fakeServer";

const PREVIEW = "POST /foods/merges/preview";
const MERGE = "POST /foods/merges";
type Category = MergePreview["categories"][number];
type Row = Category["rows"][number];

const food = (id: string, name: string) => ({
  id,
  name,
  form: "",
  state: "curated",
  category_id: null,
  household_id: null,
});
const a = food("a", "Scallions");
const b = food("b", "Green onions");

function row(kind: string, ref: string, changes: Partial<Row> = {}): Row {
  return {
    kind,
    ref,
    id: ref,
    mark: ref + " 1",
    group: "editable",
    treatment: "move",
    name: ref,
    version: 1,
    ...changes,
  };
}

/** A category as the server sends it, with rows that were cut after the shown ones. */
const category = (rows: Row[], cut: Row[] = []): Category => ({
  kind: rows[0].kind,
  rows,
  row_count: rows.length + cut.length,
  rows_truncated: !!cut.length,
  marks: [...rows, ...cut].map(({ ref, mark, name }) => ({
    ref,
    mark,
    name: name ?? null,
  })),
});

const foods = category([
  row("food", "a", { name: "Scallions", treatment: "retire" }),
  row("food", "b", { name: "Green onions", treatment: "keep" }),
]);
const size = (id: string, name: string, value: string, mark = "1") =>
  row("default", id + " g", {
    name: name + " · g",
    mark,
    binding: id,
    record: { food_id: id, unit: "g", size: value },
  });
const sizes = (mark = "1", value = "50") =>
  category([
    size("a", "Scallions", value, mark),
    size("b", "Green onions", "75"),
  ]);
const grams = {
  unit: "g",
  state: "",
  basis: "",
  form: "",
  active: "250",
  stale: null,
  total: "250",
  needs_count: false,
  in_use: true,
  amounts: [
    { food_id: "a", value: "100", estimated: false, stale: false },
    { food_id: "b", value: "150", estimated: false, stale: false },
  ],
};

/** The digest follows from what the reply says, like the server's. */
function reply(changes: Partial<MergePreview> = {}): MergePreview {
  const said = {
    source: { requested: a, ...a },
    survivor: { requested: b, ...b },
    categories: [foods],
    buckets: [grams],
    tracking: {
      source: "quantity",
      survivor: "quantity",
      proposed: "quantity",
      kept: "quantity",
      open: false,
    },
    conflicts: [],
    not_listed: [
      "saved_replies",
      "observations",
      "learning_runs",
      "background_jobs",
    ],
    confirmable: true,
    preview_digest: "",
    ...changes,
  };
  return {
    ...said,
    preview_digest: changes.preview_digest || JSON.stringify(said),
  };
}

/** A pack size conflict, answered as the request says. */
const packs =
  (categories: () => Category[] = () => [foods, sizes()]) =>
  (body: Record<string, unknown>) => {
    const { pack } = body.decisions as Record<string, "keep" | "redirect">;
    return reply({
      categories: categories(),
      confirmable: !!pack,
      conflicts: [
        {
          id: "pack",
          kind: "default",
          rows: [
            { kind: "default", ref: "a g" },
            { kind: "default", ref: "b g" },
          ],
          allowed: ["keep", "redirect"],
          decision: pack ?? null,
        },
      ],
    });
  };

const SEARCH = {
  "GET /catalog/search?q=onion": { foods: [b, food("c", "Chives")] },
};

async function choose(name = "Green onions") {
  fireEvent.click(
    await screen.findByRole("button", { name: "Select " + name }),
  );
}

/** Opens the panel for Scallions and keeps Green onions. */
async function open(
  preview: unknown,
  wait = true,
  merge: unknown = undefined,
  dev = false,
) {
  const calls = serve({ ...SEARCH, [PREVIEW]: preview, [MERGE]: merge });
  const onMerged = vi.fn();
  const view = renderPanel(
    <FoodMerge food={a} dev={dev} onMerged={onMerged} />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Merge into another food" }),
  );
  fireEvent.change(screen.getByLabelText("Search foods for the food to keep"), {
    target: { value: "onion" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Find foods for the food to keep" }),
  );
  await choose();
  if (wait) await screen.findByText("Preview ready.");
  return { calls, onMerged, ...view };
}

const last = (calls: Call[]) => sent(calls, PREVIEW).slice(-1)[0].body;
const again = () =>
  fireEvent.click(screen.getByRole("button", { name: "Preview again" }));
const changed = () =>
  screen.findByRole("region", { name: "Changed since the last preview" });
const records = () =>
  screen.getByRole("region", { name: "Records this merge touches" });

test("opens from a food and retires it", async () => {
  const detail = { ...a, aliases: [], relations: [], recipes: [] };
  const calls = serve({
    ...SEARCH,
    "GET /catalog/foods/a": inTurn(detail, {
      ...detail,
      ...b,
      merged_from: { id: "a", name: "Scallions" },
      aliases: [],
      relations: [],
      recipes: [],
      knowledge: {
        evidence: [],
        calculations: [],
        calculations_truncated: false,
        accounting: [],
        purchase_defaults: [],
        stock: [{ ...grams, value: "250" }],
        history: [],
        history_truncated: false,
      },
    }),
    [PREVIEW]: reply(),
    [MERGE]: { id: "m", survivor_id: "b" },
  });
  window.history.replaceState(null, "", "/foods/a");
  render(<App />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Merge into another food" }),
  );
  const merge = screen.getByRole("region", { name: "Merge this food" });
  expect(merge).toHaveTextContent("Scallions would be retired.");
  fireEvent.change(screen.getByLabelText("Search foods for the food to keep"), {
    target: { value: "onion" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Find foods for the food to keep" }),
  );
  await choose();
  expect(await screen.findByText("Preview ready.")).toBeVisible();
  expect(merge).toHaveTextContent("Retire · Scallions");
  expect(merge).toHaveTextContent("Keep · Green onions");
  expect(sent(calls, PREVIEW)[0].body).toEqual({
    source_id: "a",
    survivor_id: "b",
    decisions: {},
  });
  // Merging opens the food that was kept and moves the focus there.
  fireEvent.click(screen.getByRole("button", { name: "Merge foods" }));
  const heading = await screen.findByRole("heading", { name: "Green onions" });
  await waitFor(() => expect(heading).toHaveFocus());
  expect(
    screen.getByText(/^Scallions was merged into this food\./),
  ).toBeVisible();
  expect(screen.getByText(/^250 g/)).toBeVisible();
});

test("names the food each side stands for", async () => {
  await open(
    reply({
      source: { requested: a, id: "c", name: "Spring onions", form: "sliced" },
    }),
  );
  expect(
    screen.getByText(/You chose Scallions, which was merged into it earlier/),
  ).toHaveTextContent("Retire · Spring onions (sliced)");
  expect(screen.queryByText(/You chose Green onions/)).toBeNull();
});

test("says in one sentence what will change", async () => {
  await open(
    inTurn(
      packs()({ decisions: {} }),
      reply({ buckets: [] }),
      reply({
        buckets: [{ ...grams, active: null, needs_count: true }],
        categories: [
          foods,
          category([row("setting", "s", { treatment: "retire" })]),
          // Every revision of a recipe stays as written.
          category(
            [row("recipe_revision", "1", { treatment: "resolve" })],
            [row("recipe_revision", "2", { treatment: "resolve" })],
          ),
        ],
      }),
      reply({
        categories: [
          foods,
          category(
            [row("cooking_plan", "1", { treatment: "move" })],
            [row("cooking_plan", "2", { treatment: "move" })],
          ),
        ],
      }),
      reply({
        buckets: [
          {
            ...grams,
            unit: "presence",
            active: "available",
            total: "available",
          },
        ],
      }),
    ),
  );
  const sentence = () => screen.getByText(/retires Scallions/);
  expect(sentence()).toHaveTextContent(
    /^With your decisions so far, merging retires Scallions and leaves Green onions with 250 g in stock, and 2 other records change with it\.$/,
  );
  again();
  await waitFor(() =>
    expect(sentence()).toHaveTextContent(
      /^Merging retires Scallions and leaves Green onions without tracked stock\.$/,
    ),
  );
  again();
  await waitFor(() =>
    expect(sentence()).toHaveTextContent(
      "with stock that needs a new count, and 1 other record changes with it.",
    ),
  );
  again();
  await waitFor(() =>
    expect(sentence()).toHaveTextContent(
      "and 1 or more other records change with it.",
    ),
  );
  again();
  await waitFor(() =>
    expect(sentence()).toHaveTextContent(
      "leaves Green onions marked “Plenty”.",
    ),
  );
});

test("shows the decisions, and the full list after one press", async () => {
  await open(packs());
  expect(
    screen.getByLabelText(/Keep the surviving food’s: 75 g/),
  ).toBeVisible();
  const records = screen.getByText("Records this merge touches");
  expect(records).not.toBeVisible();
  await userEvent.click(screen.getByText("Everything this merge changes"));
  expect(records).toBeVisible();
  expect(screen.getByText("Scallions · g · 50 g")).toBeVisible();
  // A cook reads no references or versions.
  expect(screen.queryByText(/Reference|version|content/)).toBeNull();
});

test("shows both amounts against the proposed total", async () => {
  await open(
    reply({
      buckets: [
        grams,
        {
          ...grams,
          unit: "bunch",
          active: "1",
          total: "1",
          amounts: [
            { food_id: "a", value: "1", estimated: false, stale: false },
          ],
        },
      ],
    }),
  );
  const inGrams = screen.getByRole("region", { name: "Counted in g" });
  expect(inGrams).toHaveTextContent("Scallions (retired) · 100 g now");
  expect(inGrams).toHaveTextContent("Green onions (kept) · 150 g now");
  expect(inGrams).toHaveTextContent(
    "Proposed total · 250 g. This is not stock on hand.",
  );
  expect(
    screen.getByRole("region", { name: "Counted in bunch" }),
  ).toHaveTextContent("Proposed total · 1 bunch");
});

test("asks for a count only where the unit is tracked", async () => {
  const stale = {
    active: null,
    stale: "150",
    total: "150",
    needs_count: true,
  };
  await open(
    reply({
      buckets: [
        {
          ...grams,
          ...stale,
          amounts: [
            { food_id: "b", value: "150", estimated: false, stale: true },
          ],
        },
        {
          ...grams,
          ...stale,
          unit: "presence",
          stale: "low",
          total: "low",
          in_use: false,
          amounts: [
            { food_id: "a", value: "low", estimated: false, stale: true },
          ],
        },
      ],
    }),
  );
  const tracked = screen.getByRole("region", { name: "Counted in g" });
  expect(tracked).toHaveTextContent("150 g now · needs a count");
  expect(tracked).toHaveTextContent(
    "Count needed: the merge leaves 150 g, and all of it waits for a count.",
  );
  expect(tracked).not.toHaveTextContent("Proposed total");
  const other = screen.getByRole("region", { name: "Without an amount" });
  expect(other).toHaveTextContent("Kept but not tracked");
  expect(other).not.toHaveTextContent("Count needed");
});

test("names what changed since the last preview", async () => {
  const at = (mark: string) =>
    reply({
      categories: [
        foods,
        category([row("balance", "a g", { name: "Scallions · g", mark })]),
        category([
          row("cooking_plan", "secret", {
            private: true,
            name: undefined,
            mark,
          }),
        ]),
        ...(mark === "2"
          ? [category([row("meal_cook_record", "r", { name: "Pasta" })])]
          : [category([row("alias", "Bulb")])]),
      ],
    });
  await open(
    inTurn(at("1"), at("2"), reply({ categories: at("2").categories })),
  );
  again();
  const list = await changed();
  expect(
    within(list)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual([
    "Stock amount Scallions · g changed.",
    "A cooking plan changed.",
    "Meal cook record Pasta is new.",
    "Alias Bulb is no longer listed.",
  ]);
  expect(list).not.toHaveTextContent("secret");
  expect(within(records()).getByText(/^Stock amounts · 1/)).toHaveTextContent(
    "Stock amounts · 1 · changed",
  );
});

test("says when nothing changed, and when only the result did", async () => {
  const same = reply();
  const { calls } = await open(
    inTurn(same, same, {
      ...same,
      preview_digest: "other",
      tracking: { ...same.tracking, proposed: "always" },
    }),
  );
  again();
  expect(
    await screen.findByText("Nothing changed since the last preview."),
  ).toBeVisible();
  again();
  expect(await changed()).toHaveTextContent("The proposed tracking changed.");
  expect(sent(calls, PREVIEW)).toHaveLength(3);
});

test("names a changed row that was cut", async () => {
  const at = (mark: string) =>
    reply({
      categories: [
        category(
          [row("stock_change", "first", { group: "immutable" })],
          [row("stock_change", "last", { name: "add · 2026-12-01", mark })],
        ),
      ],
    });
  await open(inTurn(at("1"), at("2")));
  expect(records()).toHaveTextContent(
    "Showing 1 of 2. The preview covers all of them.",
  );
  again();
  expect(await changed()).toHaveTextContent(
    "Stock change Added · 2026-12-01 changed.",
  );
});

test("says that the whole amount will need a count", async () => {
  const mixed = { active: "100", stale: "150", needs_count: true };
  await open(
    reply({
      buckets: [
        {
          ...grams,
          ...mixed,
          amounts: [
            { food_id: "a", value: "100", estimated: true, stale: false },
            { food_id: "b", value: "150", estimated: false, stale: true },
          ],
        },
        { ...grams, ...mixed, unit: "presence", total: null, active: "low" },
      ],
    }),
  );
  const inGrams = screen.getByRole("region", { name: "Counted in g" });
  expect(inGrams).toHaveTextContent(
    "Count needed: the merge leaves about 250 g, and all of it waits for a count.",
  );
  expect(inGrams).not.toHaveTextContent("Proposed total");
  expect(
    screen.getByRole("region", { name: "Without an amount" }),
  ).toHaveTextContent("Count needed: the foods disagree.");
});

const DONE = {
  id: "m",
  created_at: "2026-12-23T00:00:00Z",
  source_id: "a",
  survivor_id: "b",
  version: 1,
  transfer_count: 1,
};
const confirm = () =>
  screen.getByRole("button", { name: /^(Merge foods|Merging…)$/ });
const canConfirm = () =>
  waitFor(() => {
    expect(confirm()).toBeEnabled();
    expect(confirm()).toHaveAttribute("aria-disabled", "false");
  });

test("merging waits for every decision and says why", async () => {
  let fail = false;
  const answer = packs();
  const { calls, onMerged } = await open(
    (body: Record<string, unknown>) => (fail ? lost() : answer(body)),
    true,
    DONE,
  );
  expect(confirm()).toBeDisabled();
  expect(confirm()).toHaveAccessibleDescription("Decide 1 more first.");
  // A decision that the shown digest does not cover is not enough.
  fail = true;
  fireEvent.click(screen.getByLabelText(/Keep the surviving food’s: 75 g/));
  await screen.findByRole("alert");
  expect(confirm()).toBeDisabled();
  expect(confirm()).toHaveAccessibleDescription(/Preview again first/);
  fail = false;
  again();
  await canConfirm();
  expect(confirm()).toHaveAccessibleDescription(
    "Later changes can prevent an undo.",
  );
  fireEvent.click(confirm());
  fireEvent.click(confirm());
  await waitFor(() => expect(onMerged).toHaveBeenCalledWith("b"));
  const shown = packs()({ decisions: { pack: "keep" } });
  expect(sent(calls, MERGE).map(({ body }) => body)).toEqual([
    {
      operation_id: expect.any(String),
      source_id: "a",
      survivor_id: "b",
      decisions: { pack: "keep" },
      preview_digest: shown.preview_digest,
    },
  ]);
  // It stays said if the surviving food cannot be opened.
  expect(screen.getByRole("status")).toHaveTextContent(
    "Scallions was merged into Green onions.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Open Green onions" }));
  expect(onMerged).toHaveBeenCalledTimes(2);
});

test("asks again when keeping means another mode", async () => {
  let kept = "presence";
  const setting = row("setting", "s", {
    name: "Scallions",
    record: { scope: "food", mode: "quantity" },
  });
  const { calls } = await open((body: Record<string, unknown>) => {
    const { category: where, tracking } = body.decisions as Record<
      string,
      "keep" | "redirect"
    >;
    const mode = where === "redirect" ? "always" : kept;
    const conflict = {
      rows: [{ kind: "setting", ref: "s" }],
      allowed: ["keep" as const, "redirect" as const],
    };
    return reply({
      categories: [foods, category([setting])],
      tracking: {
        source: "quantity",
        survivor: kept,
        proposed: tracking === "redirect" ? "quantity" : mode,
        kept: mode,
        open: !where || !tracking,
      },
      confirmable: !!where && !!tracking,
      conflicts: [
        {
          ...conflict,
          id: "category",
          kind: "category",
          decision: where ?? null,
        },
        {
          ...conflict,
          id: "tracking",
          kind: "tracking",
          decision: tracking ?? null,
        },
      ],
    });
  });
  const group = (name: RegExp) => screen.getByRole("group", { name });
  const keepIn = (name: RegExp) =>
    within(group(name)).getByLabelText(/Keep the surviving food’s/);
  const TRACKING = /own tracking setting/;
  const CATEGORY = /different categories/;
  fireEvent.click(keepIn(CATEGORY));
  await screen.findByText("Preview updated.");
  fireEvent.click(keepIn(TRACKING));
  await canConfirm();
  // The mode of the category was set by hand meanwhile, which no row shows.
  kept = "untracked";
  again();
  await waitFor(() => expect(keepIn(TRACKING)).not.toBeChecked());
  expect(keepIn(CATEGORY)).toBeChecked();
  expect(confirm()).toBeDisabled();
  expect(group(TRACKING)).toHaveTextContent("which gives untracked");
  expect(last(calls).decisions).toEqual({ category: "keep" });
  // Another category changes the mode too, and an unrelated preview does not.
  fireEvent.click(keepIn(TRACKING));
  await canConfirm();
  again();
  await screen.findByText("Nothing changed since the last preview.");
  expect(keepIn(TRACKING)).toBeChecked();
  fireEvent.click(
    within(group(CATEGORY)).getByLabelText(/Use the retired food’s/),
  );
  await waitFor(() => expect(keepIn(TRACKING)).not.toBeChecked());
  expect(group(TRACKING)).toHaveTextContent("which gives always");
  expect(
    screen.getByText(
      "One decision was about a changed value. Decide it again.",
    ),
  ).toBeVisible();
});

test("previews again when the foods changed, and keeps the decisions", async () => {
  let categories = [foods, sizes()];
  const { calls, onMerged } = await open(
    packs(() => categories),
    true,
    inTurn(
      refuse(409, { code: "preview_changed", message: "These foods changed." }),
      DONE,
    ),
  );
  const use = () => screen.getByLabelText(/Use the retired food’s: 50 g/);
  fireEvent.click(use());
  await canConfirm();
  categories = [foods, sizes(), category([row("alias", "Bulb")])];
  fireEvent.click(confirm());
  expect(await changed()).toHaveTextContent("Alias Bulb is new.");
  expect(
    screen.getByText(/^Nothing was merged, because these foods changed/),
  ).toBeVisible();
  expect(use()).toBeChecked();
  expect(screen.queryByRole("alert")).toBeNull();
  // It waits for a new confirmation.
  expect(sent(calls, MERGE)).toHaveLength(1);
  expect(onMerged).not.toHaveBeenCalled();
  await canConfirm();
  fireEvent.click(confirm());
  await waitFor(() => expect(onMerged).toHaveBeenCalledOnce());
  const [first, second] = sent(calls, MERGE).map(({ body }) => body);
  expect(second.decisions).toEqual({ pack: "redirect" });
  expect(second.preview_digest).not.toBe(first.preview_digest);
  expect(second.operation_id).not.toBe(first.operation_id);
});

test("says that nothing was merged when the new preview fails", async () => {
  let fail = false;
  await open(
    () => (fail ? lost() : reply()),
    true,
    () => {
      fail = true;
      return refuse(409, { code: "preview_changed", message: "Changed." });
    },
  );
  await canConfirm();
  fireEvent.click(confirm());
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /^Nothing was merged, because these foods changed\. The new preview failed: Failed to fetch/,
  );
  expect(screen.getByRole("alert")).not.toHaveTextContent("not known");
});

test("a late or missing reply never says merged", async () => {
  let answer: (value: unknown) => void = () => undefined;
  const { calls, onMerged, rerender } = await open(
    packs(),
    true,
    inTurn(
      lost,
      refuse(422, "Food is already the same one"),
      () => new Promise((resolve) => (answer = resolve)),
    ),
  );
  const keep = () => screen.getByLabelText(/Keep the surviving food’s: 75 g/);
  const merge = () => screen.getByRole("region", { name: "Merge this food" });
  fireEvent.click(keep());
  await canConfirm();
  fireEvent.click(confirm());
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "It is not known whether the foods were merged. Merge again to find out.",
  );
  expect(merge()).not.toHaveTextContent("was merged into");
  expect(keep()).toBeChecked();
  fireEvent.click(confirm());
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent("already the same one"),
  );
  expect(screen.getByRole("alert")).not.toHaveTextContent("not known");
  expect(keep()).toBeChecked();
  fireEvent.click(confirm());
  await waitFor(() => expect(sent(calls, MERGE)).toHaveLength(3));
  expect(screen.getByText("Merging…")).toBeVisible();
  // Another food cannot be chosen before the answer about this one.
  expect(screen.getByRole("button", { name: "Select Chives" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Preview again" })).toBeDisabled();
  expect(confirm()).toHaveAttribute("aria-disabled", "true");
  const keys = sent(calls, MERGE).map(({ body }) => body.operation_id);
  // Only the request without an answer is repeated as the same one.
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).not.toBe(keys[1]);
  // The next account hears nothing of it.
  sessionStorage.setItem("platform-token", "bob");
  rerender(<FoodMerge key="bob" food={a} onMerged={onMerged} />);
  await act(async () => answer(DONE));
  expect(onMerged).not.toHaveBeenCalled();
  expect(merge()).not.toHaveTextContent("was merged into");
});

test("says which copies are not listed", async () => {
  await open(reply());
  expect(records()).toHaveTextContent(
    "Not listed, because they are kept copies: saved replies, recorded observations, learning runs, background jobs.",
  );
});

test("keeps a decision only while its values are the same", async () => {
  let categories = [foods, sizes()];
  const { calls } = await open(packs(() => categories));
  const use = () => screen.getByLabelText(/Use the retired food’s: /);
  fireEvent.click(use());
  await screen.findByText("Preview updated.");
  expect(use()).toBeChecked();
  // Another record changed, so the decision still applies.
  categories = [foods, sizes(), category([row("alias", "Bulb")])];
  again();
  expect(await changed()).toHaveTextContent("Alias Bulb is new.");
  expect(use()).toBeChecked();
  expect(last(calls).decisions).toEqual({
    pack: "redirect",
  });
  // Its own value changed, so it is asked again.
  categories = [foods, sizes("2", "60"), categories[2]];
  again();
  await waitFor(() => expect(use()).not.toBeChecked());
  expect(
    screen.getByText(
      "One decision was about a changed value. Decide it again.",
    ),
  ).toBeVisible();
  expect(screen.getByLabelText(/Use the retired food’s: 60 g/)).toBeVisible();
  expect(last(calls).decisions).toEqual({});
});

test("drops a decision whose conflict is gone without sending it", async () => {
  const { calls } = await open(
    inTurn(packs(), packs(), packs(), reply({ categories: [foods] })),
  );
  fireEvent.click(screen.getByLabelText(/Keep the surviving food’s/));
  await screen.findByText("Preview updated.");
  again();
  expect(await changed()).toHaveTextContent("is no longer listed.");
  expect(screen.queryByText(/Decide it again/)).toBeNull();
  expect(sent(calls, PREVIEW)).toHaveLength(4);
});

test("a refresh without an answer keeps the preview and decisions", async () => {
  let fail = false;
  const answer = packs();
  await open((body: Record<string, unknown>) => (fail ? lost() : answer(body)));
  fireEvent.click(screen.getByLabelText(/Use the retired food’s: 50 g/));
  await screen.findByText("Preview updated.");
  fail = true;
  again();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The last preview is still shown.",
  );
  expect(screen.getByLabelText(/Use the retired food’s: 50 g/)).toBeChecked();
  expect(
    screen.getByRole("region", { name: "Counted in g" }),
  ).toHaveTextContent("250 g");
  // A decision that could not be sent stays too, and the next preview sends it.
  fireEvent.click(screen.getByLabelText(/Keep the surviving food’s: 75 g/));
  await screen.findByRole("alert");
  fail = false;
  again();
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  await screen.findByText("Nothing changed since the last preview.");
  expect(
    screen.getByLabelText(/Keep the surviving food’s: 75 g/),
  ).toBeChecked();
});

test("a late preview reaches no other account or pair", async () => {
  const waiting: Array<(value: unknown) => void> = [];
  const held = () => new Promise((resolve) => waiting.push(resolve));
  const { rerender } = await open(held, false);
  await waitFor(() => expect(waiting).toHaveLength(1));
  await choose("Chives");
  await waitFor(() => expect(waiting).toHaveLength(2));
  const chives = food("c", "Chives");
  await act(async () =>
    waiting[1](reply({ survivor: { requested: chives, ...chives } })),
  );
  expect(await screen.findByText("Preview ready.")).toBeVisible();
  await act(async () => waiting[0](reply()));
  const merge = screen.getByRole("region", { name: "Merge this food" });
  expect(merge).toHaveTextContent("Keep · Chives");
  expect(merge).not.toHaveTextContent("Keep · Green onions");
  // The next account sees nothing that was asked for this one.
  again();
  await waitFor(() => expect(waiting).toHaveLength(3));
  sessionStorage.setItem("platform-token", "bob");
  rerender(<FoodMerge key="bob" food={a} onMerged={vi.fn()} />);
  await act(async () => waiting[2](reply()));
  expect(screen.queryByText("Keep", { exact: false })).toBeNull();
});

test("an ended session signs out", async () => {
  const { signOut } = await open(refuse(401, "Sign in again"), false);
  await waitFor(() => expect(signOut).toHaveBeenCalledOnce());
});

test("each row and decision reads without color", async () => {
  const labels = ["editable", "pinned", "immutable"] as const;
  await open(
    inTurn(
      ...["1", "2"].map((mark) =>
        packs(() => [
          foods,
          sizes(),
          category([
            row("balance", "a g", {
              name: "Scallions · g",
              record: { value: "100", unit: "g", stale: 1 },
              mark,
            }),
          ]),
          category(labels.map((group) => row("cook_review", group, { group }))),
          category([
            row("cooking_plan", "0123456789abcdef", {
              private: true,
              name: undefined,
              id: undefined,
              version: undefined,
              treatment: "resolve",
            }),
          ]),
          category([
            row("manual_preference", "m", {
              name: "Green onions · g",
              treatment: "outranked",
              record: { capability: "purchase.size", value: "75", unit: "g" },
            }),
            row("manual_preference", "n", {
              private: true,
              name: undefined,
              treatment: "retire",
            }),
          ]),
        ]),
      ),
    ),
  );
  again();
  await changed();
  const rowOf = (words: string | RegExp) =>
    within(records()).getByText(words).closest("li")!;
  expect(rowOf("editable")).toHaveTextContent("Editable");
  expect(rowOf("pinned")).toHaveTextContent("Pinned");
  expect(rowOf("immutable")).toHaveTextContent("Permanent");
  expect(rowOf("Scallions · g · 100 g")).toHaveTextContent(
    "Out of date" + "Changed since the last preview",
  );
  expect(rowOf("Another member’s cooking plan")).toHaveTextContent(
    "Stays as written, read as the surviving food",
  );
  expect(rowOf(/Purchase sizes · 75 g/)).toHaveTextContent(
    "The saved package size is used instead",
  );
  expect(rowOf("Another member’s manual preference")).toHaveTextContent(
    "Their choice for the surviving food stays",
  );
  const asked = screen.getByRole("group", {
    name: "Different saved package sizes: Scallions · g and Green onions · g · not decided",
  });
  expect(
    within(asked)
      .getAllByRole("radio")
      .map((radio) => (radio as HTMLInputElement).labels![0].textContent),
  ).toEqual([
    "Keep the surviving food’s: 75 g (Green onions · g)",
    "Use the retired food’s: 50 g (Scallions · g)",
  ]);
});

test("each kind of conflict says what its answers do", async () => {
  const setting = row("setting", "s", {
    name: "Scallions",
    record: { mode: "always" },
  });
  const relation = row("relationship", "r", {
    name: "Scallions satisfies Green onions",
  });
  const foodRows = [
    { kind: "food", ref: "a" },
    { kind: "food", ref: "b" },
  ];
  const conflict = (
    kind: string,
    rows: Array<{ kind: string; ref: string }>,
    allowed: Array<"keep" | "redirect" | "retire">,
  ) => ({ id: kind, kind, rows, allowed, decision: null });
  await open(
    reply({
      source: { requested: a, ...a, form: "sliced" },
      categories: [
        foods,
        category([setting]),
        category([relation]),
        category([row("category", "herbs", { name: "Herbs", binding: "b" })]),
      ],
      conflicts: [
        conflict("form", foodRows, []),
        conflict("category", foodRows, ["keep", "redirect"]),
        conflict("tracking", [setting], ["keep", "redirect"]),
        conflict("self_link", [relation], ["retire"]),
      ],
    }),
  );
  const decisions = screen.getByRole("region", { name: "Decisions" });
  expect(decisions).toHaveTextContent("so these foods cannot be merged");
  for (const label of [
    "Keep the surviving food’s: Herbs",
    "Use the retired food’s: no category",
    "Keep the surviving food’s: no setting of its own, which gives quantity",
    "Use the retired food’s: always",
    "Stop using it",
  ])
    expect(within(decisions).getByLabelText(label)).toBeVisible();
  expect(decisions).toHaveTextContent("it would link the food to itself");
});

test("foods that cannot be merged ask for no decision", async () => {
  await open(
    reply({
      confirmable: false,
      conflicts: [
        {
          id: "form",
          kind: "form",
          rows: [
            { kind: "food", ref: "a" },
            { kind: "food", ref: "b" },
          ],
          allowed: [],
          decision: null,
        },
      ],
    }),
  );
  expect(
    screen.getByRole("button", { name: "Merge foods" }),
  ).toHaveAccessibleDescription(
    "These foods cannot be merged, because their forms are different.",
  );
  expect(screen.queryByText(/not decided|Depends on a decision/)).toBeNull();
});

test("an unsent decision says so on its rows", async () => {
  let fail = false;
  const answer = packs();
  await open((body: Record<string, unknown>) => (fail ? lost() : answer(body)));
  fail = true;
  fireEvent.click(screen.getByLabelText(/Use the retired food’s: 50 g/));
  await screen.findByRole("alert");
  expect(
    within(records()).getAllByText("Depends on a decision above"),
  ).toHaveLength(2);
});

test("a category and its setting are never called unused", async () => {
  await open(
    reply({
      categories: [
        foods,
        category([row("category", "Herbs", { treatment: "retire" })]),
        category([
          row("setting", "s", {
            name: "Herbs",
            treatment: "retire",
            record: { scope: "category", mode: "presence" },
          }),
        ]),
      ],
    }),
  );
  expect(
    within(records()).getAllByText("Not used by Green onions"),
  ).toHaveLength(2);
  expect(within(records()).queryByText("No longer used")).toBeNull();
});

test("a surviving row that would change never reads as unchanged", async () => {
  await open(
    reply({
      categories: [
        category([
          row("food", "b", { name: "Green onions", treatment: "change" }),
        ]),
        category([row("manual_preference", "m", { treatment: "change" })]),
      ],
    }),
  );
  expect(records()).toHaveTextContent(
    "Stays, but takes the category of the retired food",
  );
  expect(records()).toHaveTextContent("Stays, but would pick Green onions");
  expect(records()).not.toHaveTextContent("Stays as it is");
});

test("categories wait for the category decision", async () => {
  await open(
    reply({
      categories: [
        foods,
        category([
          row("category", "Herbs", { treatment: "retire" }),
          row("category", "Produce", { treatment: "keep" }),
        ]),
      ],
      conflicts: [
        {
          id: "category",
          kind: "category",
          rows: [
            { kind: "food", ref: "a" },
            { kind: "food", ref: "b" },
          ],
          allowed: ["keep", "redirect"],
          decision: null,
        },
      ],
    }),
  );
  expect(
    within(records()).getAllByText("Depends on a decision above"),
  ).toHaveLength(3);
  // The source is retired under every answer.
  expect(records()).toHaveTextContent("Would be retired");
});

test("a row says where it goes, and only the stock section what stock is worth", async () => {
  const at = (bucket: object) =>
    reply({
      buckets: [{ ...grams, ...bucket }],
      categories: [
        foods,
        category([
          row("balance", "a g", { name: "A g", treatment: "move" }),
          row("balance", "b g", { name: "B g", treatment: "keep" }),
        ]),
        category([
          row("relationship", "r", { name: "Old link", treatment: "retire" }),
        ]),
        category([row("grocery_list", "l", { treatment: "resolve" })]),
        category([
          row("setting", "s", {
            treatment: "outranked",
            record: { scope: "category", mode: "presence" },
          }),
        ]),
        category([row("learned_preference", "p", { treatment: "recompute" })]),
        category([row("cook_record", "c", { treatment: "unchanged" })]),
      ],
    });
  await open(
    inTurn(
      at({}),
      at({ in_use: false }),
      at({ active: null, stale: "250", needs_count: true }),
    ),
    true,
    undefined,
    true,
  );
  for (let n = 0; n < 3; n++) {
    const said = (ref: string) =>
      within(records())
        .getByText(
          (_, node) =>
            node?.tagName === "SMALL" &&
            !!node.textContent?.startsWith(`Reference ${ref} ·`),
        )
        .closest("li")!;
    expect(said("a g")).toHaveTextContent(
      "Carries over to Green onions. See “Stock after the merge”",
    );
    expect(said("b g")).toHaveTextContent(
      "Stays with Green onions. See “Stock after the merge”",
    );
    expect(said("r")).toHaveTextContent("Not used after the merge");
    expect(said("l")).toHaveTextContent(
      "Stays as written. Where it names Scallions, it is read as Green onions",
    );
    expect(said("s")).toHaveTextContent(
      "Does not decide, because Green onions would have its own setting",
    );
    expect(said("p")).toHaveTextContent("Worked out again from past choices");
    expect(said("c")).toHaveTextContent("Never changes");
    if (n < 2) again();
    if (n < 2)
      await screen.findByText("Some records changed since the last preview.");
  }
});

test("says when another choice of theirs is used", async () => {
  const theirs = (ref: string, treatment: Row["treatment"]) =>
    row("manual_preference", ref, { private: true, name: null, treatment });
  await open(
    reply({
      categories: [
        foods,
        category([theirs("own", "retire"), theirs("older", "outranked")]),
      ],
    }),
    true,
    undefined,
    true,
  );
  const said = (ref: string) =>
    within(records())
      .getByText(
        (_, node) =>
          node?.tagName === "SMALL" &&
          !!node.textContent?.startsWith(`Reference ${ref} ·`),
      )
      .closest("li")!;
  expect(said("own")).toHaveTextContent(
    "Their choice for the surviving food stays",
  );
  expect(said("older")).toHaveTextContent(
    "Another choice of theirs is used instead",
  );
});

/** An open conflict over these rows. */
const asks = (
  kind: string,
  rows: Row[],
  allowed: Array<"keep" | "redirect" | "retire"> = ["keep", "redirect"],
) => ({
  id: kind,
  kind,
  rows: rows.map((each) => ({ kind: each.kind, ref: each.ref })),
  allowed,
  decision: null,
});

test("only a decision that can change the stock says so", async () => {
  const tracking = { ...reply().tracking, open: true };
  const form = [asks("form", foods.rows, ["keep"])];
  const amounts = "These amounts can change with the decisions above.";
  const mode = "unchanged. This can change with the decisions above";
  const cases: Array<[MergePreview, boolean, boolean]> = [
    [packs()({ decisions: {} }), false, false],
    [reply({ tracking }), true, true],
    [reply({ tracking, buckets: [] }), false, true],
    [reply({ conflicts: form }), false, false],
    [reply({ conflicts: form, buckets: [] }), false, false],
    [
      reply({
        conflicts: form,
        buckets: [grams, { ...grams, form: "sliced" }],
      }),
      true,
      false,
    ],
  ];
  await open(inTurn(...cases.map(([each]) => each)));
  for (const [n, [, changes, moves]] of cases.entries()) {
    if (n) {
      again();
      await waitFor(() =>
        expect(screen.queryByText("Working out the merge…")).toBeNull(),
      );
    }
    const said = screen.getByRole("region", {
      name: "Stock after the merge",
    }).textContent!;
    expect([n, said.includes(amounts), said.includes(mode)]).toEqual([
      n,
      changes,
      moves,
    ]);
  }
});

test("a row waits only for a decision that can change it", async () => {
  const setting = (ref: string, treatment: Row["treatment"], scope: string) =>
    row("setting", ref, { treatment, record: { scope, mode: "presence" } });
  const settings = [
    setting("own", "retire", "food"),
    setting("herbs", "retire", "category"),
    setting("produce", "keep", "category"),
  ];
  await open(
    reply({
      categories: [
        foods,
        category([
          row("category", "Herbs", { treatment: "retire" }),
          row("category", "Produce", { treatment: "keep" }),
        ]),
        category(settings),
      ],
      conflicts: [
        asks("form", foods.rows, ["keep"]),
        // A curated survivor keeps its category whatever the answer is.
        asks("category", foods.rows, ["keep"]),
        asks("tracking", settings),
      ],
    }),
  );
  const waits = within(records())
    .getAllByText("Depends on a decision above")
    .map((each) => each.closest("li")!.querySelector("span")!.textContent);
  expect(waits).toEqual(["own · presence", "produce · presence"]);
  expect(
    screen.getByRole("group", { name: /^own has its own tracking setting/ }),
  ).toBeInTheDocument();
});

test("one estimate makes the whole amount an estimate", async () => {
  await open(
    reply({
      buckets: [
        {
          ...grams,
          active: "100",
          stale: "50",
          total: "150",
          needs_count: true,
          amounts: [
            { food_id: "a", value: "100", estimated: false, stale: false },
            { food_id: "b", value: "50", estimated: true, stale: true },
          ],
        },
      ],
    }),
  );
  const stock = screen.getByRole("region", { name: "Counted in g" });
  expect(stock).toHaveTextContent("Scallions (retired) · 100 g now");
  expect(stock).toHaveTextContent("Green onions (kept) · about 50 g now");
  expect(stock).toHaveTextContent("the merge leaves about 150 g");
});

test("levels read as words", async () => {
  await open(
    reply({
      buckets: [
        {
          ...grams,
          unit: "presence",
          active: "full",
          total: "full",
          amounts: [
            { food_id: "a", value: "half", estimated: false, stale: false },
            { food_id: "b", value: "full", estimated: false, stale: false },
          ],
        },
      ],
    }),
  );
  const bucket = screen.getByRole("region", { name: "Without an amount" });
  expect(
    within(bucket)
      .getAllByRole("listitem")
      .map((item) => item.textContent?.split(" · ")[1]),
  ).toEqual(["Half now", "Full now"]);
  expect(bucket).not.toHaveTextContent(/half|full|presence/);
});
