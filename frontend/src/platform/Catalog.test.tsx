import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FormEvent } from "react";
import { expect, test, vi } from "vitest";
import { CatalogPanel, FoodPicker } from "./Catalog";
import { inTurn, lost, refuse, renderPanel, sent, serve } from "./fakeServer";

test("shows satisfaction and substitution separately with distinguishable names", async () => {
  serve({
    "GET /catalog/search?q=onion": {
      foods: [
        {
          id: "yellow",
          name: "Onion",
          form: "yellow",
          state: "curated",
          relationships: [
            {
              id: "s",
              kind: "satisfies",
              target_name: "Onion",
              target_form: "fresh",
              note: "Specific",
            },
            {
              id: "t",
              kind: "substitute",
              target_name: "Onion",
              target_form: "fresh",
              quantity_factor: "1",
              requested_unit: "g",
              substitute_unit: "g",
              note: "Choice",
            },
          ],
        },
      ],
    },
  });
  const select = vi.fn();
  renderPanel(<FoodPicker initial="onion" onSelect={select} />);
  fireEvent.click(screen.getByRole("button", { name: "Find foods" }));
  const direct = await screen.findByRole("button", {
    name: "Select Onion yellow for Onion (fresh)",
  });
  expect(screen.getByText("Satisfies Onion (fresh). Specific")).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Details for Onion yellow" }),
  ).toBeTruthy();
  fireEvent.click(direct);
  expect(select.mock.calls[0][0].relationship.kind).toBe("satisfies");
  expect(select.mock.calls[0][0].selection_evidence).toEqual({
    suggestion: "yellow",
    alternatives: [],
  });
  fireEvent.click(
    screen.getByRole("button", {
      name: "Substitute Onion yellow for Onion (fresh)",
    }),
  );
  expect(select.mock.calls[1][0].relationship.kind).toBe("substitute");
});

test("retries a draft creation with the same idempotency key", async () => {
  const calls = serve({
    "POST /catalog/foods": inTurn(lost, {
      id: "draft",
      name: "Mint",
      form: "",
    }),
  });
  renderPanel(<FoodPicker initial="Mint" onSelect={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Create draft food" }));
  fireEvent.click(screen.getByRole("button", { name: "Save draft food" }));
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Save draft food" }));
  await waitFor(() => expect(calls).toHaveLength(2));
  expect(calls[0].body).toEqual(calls[1].body);
});

test("offers each relationship to a distinct target form", async () => {
  serve({
    "GET /catalog/search?q=mint": {
      foods: [
        {
          id: "blend",
          name: "Mint blend",
          form: "",
          state: "draft",
          relationships: [
            {
              id: "fresh-s",
              kind: "satisfies",
              target_name: "Mint",
              target_form: "fresh",
              note: "Fresh",
            },
            {
              id: "dried-s",
              kind: "satisfies",
              target_name: "Mint",
              target_form: "dried",
              note: "Dried",
            },
            {
              id: "fresh-t",
              kind: "substitute",
              target_name: "Mint",
              target_form: "fresh",
              note: "Fresh",
              quantity_factor: "1",
            },
            {
              id: "dried-t",
              kind: "substitute",
              target_name: "Mint",
              target_form: "dried",
              note: "Dried",
              quantity_factor: "2",
            },
          ],
        },
      ],
    },
  });
  const select = vi.fn();
  renderPanel(<FoodPicker initial="mint" onSelect={select} />);
  fireEvent.click(screen.getByRole("button", { name: "Find foods" }));
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Select Mint blend for Mint (dried)",
    }),
  );
  expect(select.mock.calls[0][0].relationship.id).toBe("dried-s");
  fireEvent.click(
    screen.getByRole("button", {
      name: "Substitute Mint blend for Mint (fresh)",
    }),
  );
  expect(select.mock.calls[1][0].relationship.id).toBe("fresh-t");
  expect(
    screen.getByRole("button", { name: "Select Mint blend for Mint (fresh)" }),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", {
      name: "Substitute Mint blend for Mint (dried)",
    }),
  ).toBeTruthy();
});

const mint = {
  id: "mint",
  name: "Mint",
  form: "",
  state: "draft",
  aliases: [],
  relations: [],
  recipes: [],
  knowledge: {
    evidence: [],
    accounting: [],
    purchase_defaults: [],
    stock: [],
    history: [],
  },
};

test("approving a food shows its new state, and a refusal gets a new key", async () => {
  const approve = "POST /catalog/foods/mint/approve";
  const calls = serve({
    "GET /catalog/search?q=mint": { foods: [mint] },
    "GET /catalog/foods/mint": inTurn(mint, { ...mint, state: "curated" }),
    [approve]: inTurn(refuse(409, "Food changed"), {}),
  });
  renderPanel(<CatalogPanel onClose={vi.fn()} onRecipe={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Food name"), {
    target: { value: "mint" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Search catalog" }));
  fireEvent.click(await screen.findByRole("button", { name: "Mint" }));
  const button = await screen.findByRole("button", { name: "Approve food" });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  expect(await screen.findByRole("alert")).toHaveTextContent(/^Food changed$/);
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  expect(await screen.findByText("Status · curated")).toBeVisible();
  const [first, second] = sent(calls, approve);
  expect(second.body.operation_id).not.toBe(first.body.operation_id);
});

test("a food names its accounting unit apart from its package default", async () => {
  serve({
    "GET /catalog/search?q=mint": { foods: [mint] },
    "GET /catalog/foods/mint": {
      ...mint,
      knowledge: {
        ...mint.knowledge,
        accounting: [{ state: "", basis: "consumption", unit: "g" }],
      },
    },
  });
  renderPanel(<CatalogPanel onClose={vi.fn()} onRecipe={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Food name"), {
    target: { value: "mint" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Search catalog" }));
  fireEvent.click(await screen.findByRole("button", { name: "Mint" }));
  expect(await screen.findByText(/^Accounting unit · g/)).toBeInTheDocument();
  expect(screen.queryByText(/^Display ·/)).not.toBeInTheDocument();
});

test("an ended session signs out from the catalog and from a food search", async () => {
  serve({
    "GET /catalog/categories": refuse(401, "Sign in again"),
    "GET /catalog/search?q=mint": refuse(401, "Sign in again"),
  });
  const panel = renderPanel(
    <CatalogPanel onClose={vi.fn()} onRecipe={vi.fn()} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Show categories" }));
  await waitFor(() => expect(panel.signOut).toHaveBeenCalledOnce());
  panel.unmount();
  const picker = renderPanel(<FoodPicker initial="mint" onSelect={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Find foods" }));
  await waitFor(() => expect(picker.signOut).toHaveBeenCalledOnce());
});

test("a search cut short says how many foods it shows", async () => {
  const onion = { id: "onion", name: "Onion", form: "", status: "curated" };
  serve({
    "GET /catalog/search?q=onion": inTurn(
      { foods: [onion], foods_truncated: true },
      { foods: [onion], foods_truncated: false },
    ),
  });
  renderPanel(<FoodPicker initial="onion" onSelect={vi.fn()} />);
  const cut = /Showing the closest 1 foods/;
  fireEvent.click(screen.getByRole("button", { name: "Find foods" }));
  expect(await screen.findByText(cut)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Find foods" }));
  await waitFor(() => expect(screen.queryByText(cut)).toBeNull());
});

test("Enter in the picker searches once and never submits the form around it", async () => {
  const user = userEvent.setup();
  let answer!: (found: object) => void;
  const calls = serve({
    "GET /catalog/search?q=bread%20flour": inTurn(
      () => new Promise((resolve) => (answer = resolve)),
      { foods: [] },
    ),
    "GET /catalog/categories": { categories: [{ id: "c", name: "Baking" }] },
  });
  const submit = vi.fn((e: FormEvent) => e.preventDefault());
  renderPanel(
    <form onSubmit={submit}>
      <FoodPicker initial="" onSelect={vi.fn()} />
      <button>Save</button>
    </form>,
  );
  const search = screen.getByLabelText("Search foods");
  await user.type(search, "{Enter}");
  await user.type(search, "  {Enter}");
  expect(submit).not.toHaveBeenCalled();
  expect(calls).toHaveLength(0);

  await user.clear(search);
  await user.type(search, "bread flour{Enter}");
  await user.type(search, "{Enter}");
  expect(calls).toHaveLength(1);
  answer({ foods: [mint] });
  expect(
    await screen.findByRole("button", { name: "Select Mint" }),
  ).toBeVisible();
  expect(calls).toHaveLength(1);

  // The buttons and the list keep their own keys.
  screen.getByRole("button", { name: "Find foods" }).focus();
  await user.keyboard("{Enter}");
  expect(await screen.findByText(/^No match/)).toBeVisible();
  expect(calls).toHaveLength(2);
  screen.getByRole("button", { name: "Create draft food" }).focus();
  await user.keyboard("{Enter}");
  await user.type(screen.getByLabelText("Name"), " mix{Enter}");
  await user.type(screen.getByLabelText("Form"), "sifted{Enter}");
  await user.click(screen.getByRole("button", { name: "Load categories" }));
  await user.selectOptions(await screen.findByLabelText("Category"), "Baking");
  await user.keyboard("{Enter}");
  expect(screen.getByLabelText("Name")).toHaveValue("bread flour mix");
  expect(screen.getByLabelText("Form")).toHaveValue("sifted");
  expect(calls.map((call) => call.method)).toEqual(["GET", "GET", "GET"]);
  expect(submit).not.toHaveBeenCalled();
});

const found = (name: string) => ({
  foods: [{ id: name, name, form: "", state: "curated" }],
  foods_truncated: true,
});
/** A picker whose replies wait. Each search is answered by its text, oldest first. */
function heldPicker(initial = "") {
  const waiting: Record<string, Array<(reply: unknown) => void>> = {};
  const hold = (text: string) => () =>
    new Promise((resolve) => (waiting[text] ??= []).push(resolve));
  const calls = serve({
    "GET /catalog/search?q=flo": hold("flo"),
    "GET /catalog/search?q=flour": hold("flour"),
    "POST /catalog/foods": hold("draft"),
  });
  renderPanel(<FoodPicker initial={initial} onSelect={vi.fn()} />);
  return {
    user: userEvent.setup(),
    box: screen.getByLabelText("Search foods"),
    asked: () => calls.map((call) => call.path.split("q=")[1] ?? call.path),
    answer: (text: string, reply: unknown) =>
      act(async () => {
        waiting[text].shift()!(reply);
        await new Promise((resolve) => setTimeout(resolve));
      }),
  };
}
const select = (name: string) =>
  screen.queryByRole("button", { name: "Select " + name });

test.each([
  ["its foods", found("Floss")],
  ["no foods", { foods: [] }],
  ["a failure", refuse(500, "Search broke")],
])(
  "a search answered late with %s gives way to the next one",
  async (_, old) => {
    const { user, box, asked, answer } = heldPicker();
    await user.type(box, "flo{Enter}");
    await user.type(box, "ur{Enter}{Enter}");
    await answer("flo", old);
    expect(select("Floss")).toBeNull();
    expect(screen.queryByText(/Showing the closest|No match/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(asked()).toEqual(["flo", "flour"]);
    await answer("flour", found("Flour"));
    expect(select("Flour")).toBeVisible();
    expect(screen.getByText(/Showing the closest 1 foods/)).toBeVisible();
    expect(asked()).toEqual(["flo", "flour"]);
  },
);

test.each([
  ["its foods", found("Floss")],
  ["no foods", { foods: [] }],
  ["a failure", refuse(500, "Search broke")],
])("%s found for text that was changed since is not shown", async (_, old) => {
  const { user, box, asked, answer } = heldPicker("flo");
  await user.click(screen.getByRole("button", { name: "Find foods" }));
  await user.type(box, "ur");
  await answer("flo", old);
  expect(select("Floss")).toBeNull();
  expect(screen.queryByText(/Showing the closest|No match/)).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(asked()).toEqual(["flo"]);
  await user.click(screen.getByRole("button", { name: "Find foods" }));
  await answer("flour", found("Flour"));
  expect(select("Flour")).toBeVisible();
});

test("a search shows for its own text, asked twice or typed back", async () => {
  const { user, box, asked, answer } = heldPicker();
  await user.type(box, "flo{Enter}{Enter}");
  await user.type(box, "ur{Backspace}{Backspace}");
  await answer("flo", found("Floss"));
  expect(select("Floss")).toBeVisible();
  expect(asked()).toEqual(["flo"]);
});

test("a failed search can be repeated, and its error leaves with its text", async () => {
  const { user, box, asked, answer } = heldPicker();
  await user.type(box, "flo{Enter}");
  await answer("flo", refuse(500, "Search broke"));
  expect(screen.getByRole("alert")).toHaveTextContent("Search broke");
  await user.type(box, "{Enter}");
  expect(screen.queryByRole("alert")).toBeNull();
  await answer("flo", refuse(500, "Search broke"));
  expect(screen.getByRole("alert")).toHaveTextContent("Search broke");
  await user.type(box, "ur");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(asked()).toEqual(["flo", "flo"]);
});

test("a new draft is offered even if the search text changed meanwhile", async () => {
  const { user, box, answer } = heldPicker("flo");
  const draft = { id: "d", name: "Rye", form: "", state: "draft" };
  const save = async () => {
    await user.click(screen.getByRole("button", { name: "Create draft food" }));
    await user.click(screen.getByRole("button", { name: "Save draft food" }));
  };
  await save();
  await answer("draft", refuse(500, "Draft not saved"));
  await user.type(box, "u");
  // The draft is still open, so what went wrong with it stays.
  expect(screen.getByRole("alert")).toHaveTextContent("Draft not saved");
  await user.click(screen.getByRole("button", { name: "Save draft food" }));
  await answer("draft", draft);
  expect(select("Rye")).toBeVisible();
  await save();
  await user.type(box, "r");
  expect(select("Rye")).toBeNull();
  await answer("draft", draft);
  expect(select("Rye")).toBeVisible();
});

test("Enter that ends a composed word neither searches nor submits", () => {
  const { box, asked } = heldPicker("flo");
  const enter = { key: "Enter", isComposing: true };
  expect(fireEvent.keyDown(box, enter)).toBe(false);
  expect(asked()).toEqual([]);
  fireEvent.keyDown(box, { key: "Enter" });
  expect(asked()).toEqual(["flo"]);
});

test("stock and history read as words", async () => {
  const place = { state: "", basis: "", estimated: 0, stale: 0 };
  serve({
    "GET /catalog/search?q=mint": { foods: [mint] },
    "GET /catalog/foods/mint": {
      ...mint,
      knowledge: {
        ...mint.knowledge,
        stock: [
          { ...place, unit: "presence", value: "available" },
          { ...place, unit: "g", value: "40" },
        ],
        history: [
          {
            id: "set",
            action: "recalibrate",
            unit: "presence",
            after_value: "low",
            created_at: "2026-12-23",
          },
        ],
      },
    },
  });
  renderPanel(<CatalogPanel onClose={vi.fn()} onRecipe={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Food name"), {
    target: { value: "mint" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Search catalog" }));
  fireEvent.click(await screen.findByRole("button", { name: "Mint" }));
  expect(await screen.findByText("Plenty")).toBeInTheDocument();
  expect(screen.getByText("40 g")).toBeInTheDocument();
  expect(
    screen.getByText("recalibrate · A little · 2026-12-23"),
  ).toBeInTheDocument();
});
