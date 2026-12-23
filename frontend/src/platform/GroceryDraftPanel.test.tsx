import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RequestError } from "./api";
import { renderPanel, scripted } from "./fakeServer";
import {
  GroceryDraftPanel,
  type GroceryDraft,
  type GroceryLine,
} from "./GroceryDraftPanel";
import { clearPrivateDrafts } from "./draftStorage";

const request = scripted();
const draft: GroceryDraft = {
  id: "draft",
  recipe_id: "recipe",
  revision_id: "rev",
  plan_version: 7,
  meal: null,
  version: 1,
  lines: [
    {
      id: "line",
      food_id: "food:flour",
      food: "Wheat flour",
      original: "800 g flour",
      unit: "g",
      default_version: 3,
      remembered_size: "500",
      shortfall: "800",
      package_size: "500",
      packages: 2,
      purchase_amount: "1000",
      selected: false,
      optional: false,
      estimated: false,
      uncertain: false,
    },
  ],
};
beforeEach(() => {
  sessionStorage.setItem("platform-token", "test");
});
afterEach(() => {
  clearPrivateDrafts();
  sessionStorage.clear();
});

test("edits purchase packages separately from the checked shortfall", async () => {
  const user = userEvent.setup();
  request.mockResolvedValueOnce({
    ...draft,
    version: 2,
    lines: [
      { ...draft.lines[0], package_size: "1000", packages: 1, selected: true },
    ],
  });
  renderPanel(
    <GroceryDraftPanel initial={draft} onChange={vi.fn()} onClose={vi.fn()} />,
  );
  expect(screen.getByText(/Shortfall 800 g/)).toBeVisible();
  expect(screen.getByText(/Remembered package/)).toBeVisible();
  await user.click(screen.getByLabelText("Mark for purchase"));
  await user.clear(screen.getByLabelText("Package size (g)"));
  await user.type(screen.getByLabelText("Package size (g)"), "1000");
  await user.clear(screen.getByLabelText("Package count"));
  await user.type(screen.getByLabelText("Package count"), "1");
  await user.click(
    screen.getByLabelText("Remember package size for this food"),
  );
  await user.click(screen.getByRole("button", { name: "Save grocery list" }));
  await screen.findByText("Grocery list saved.");
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      "/groceries/draft",
      "PUT",
      expect.objectContaining({
        version: 1,
        lines: [
          expect.objectContaining({
            id: "line",
            selected: true,
            package_size: "1000",
            packages: 1,
            remember_size: true,
            default_version: 3,
          }),
        ],
      }),
    ),
  );
  expect(screen.getByText(/Shortfall 800 g/)).toBeVisible();
});
test("receives checked lines and reuses operation id", async () => {
  const user = userEvent.setup();
  const checked: GroceryDraft = {
    ...draft,
    lines: [
      {
        ...draft.lines[0],
        selected: true,
        outstanding_packages: 2,
        outstanding_amount: "1000",
        outstanding: true,
        received_packages: 0,
      },
    ],
  };
  const received: GroceryDraft = {
    ...checked,
    version: 2,
    lines: [
      {
        ...checked.lines[0],
        selected: false,
        outstanding_packages: 0,
        outstanding_amount: "0",
        outstanding: false,
        received_packages: 2,
        received_purchases: [
          { received_purchase_id: "r1", packages: 2, amount: "1000" },
        ],
      },
    ],
  };
  request
    .mockRejectedValueOnce(new Error("Network down"))
    .mockResolvedValueOnce({ ...received, receipt_id: "r1" });
  renderPanel(
    <GroceryDraftPanel
      initial={checked}
      onChange={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  await user.click(
    screen.getByRole("button", { name: "Receive checked purchases" }),
  );
  await screen.findByText("Network down");
  await user.click(
    screen.getByRole("button", { name: "Receive checked purchases" }),
  );
  await screen.findByText(
    "Purchases received. Outstanding items stay on the list.",
  );
  const calls = request.mock.calls.filter(
    ([path]) => path === "/groceries/draft/receive",
  );
  expect(calls).toHaveLength(2);
  expect(calls[0][2]).toEqual(
    expect.objectContaining({
      version: 1,
      lines: [{ id: "line", default_version: 3, packages: 2 }],
    }),
  );
  expect(calls[1][2]).toEqual(calls[0][2]);
  expect(screen.getByText("Received in full")).toBeVisible();
});

test("blocks receipt until an unsaved selection change is saved", async () => {
  const user = userEvent.setup();
  const checked: GroceryDraft = {
    ...draft,
    lines: [
      {
        ...draft.lines[0],
        selected: true,
        outstanding_packages: 2,
        outstanding: true,
      },
    ],
  };
  renderPanel(
    <GroceryDraftPanel
      initial={checked}
      onChange={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  await user.click(screen.getByLabelText("Mark for purchase"));
  expect(
    screen.getByText("Save the selection before receiving."),
  ).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Receive checked purchases" }),
  ).toBeDisabled();
  expect(request).not.toHaveBeenCalled();
});

test("receipt inputs survive remount and unsaved purchase edits block receiving", async () => {
  const user = userEvent.setup();
  const checked: GroceryDraft = {
    ...draft,
    lines: [{ ...draft.lines[0], selected: true, outstanding_packages: 2 }],
  };
  const view = renderPanel(
    <GroceryDraftPanel
      initial={checked}
      onChange={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  const received = screen.getByLabelText(/Packages received/);
  await user.clear(received);
  await user.type(received, "1");
  view.unmount();
  renderPanel(
    <GroceryDraftPanel
      initial={checked}
      onChange={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  expect(screen.getByLabelText(/Packages received/)).toHaveValue(1);
  await user.clear(screen.getByLabelText("Package size (g)"));
  await user.type(screen.getByLabelText("Package size (g)"), "1000");
  expect(
    screen.getByText("Save purchase edits before receiving."),
  ).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Receive checked purchases" }),
  ).toBeDisabled();
  expect(request).not.toHaveBeenCalled();
});

test("saving a different purchase size clears the previous receipt entry", async () => {
  const user = userEvent.setup();
  const checked: GroceryDraft = {
    ...draft,
    lines: [{ ...draft.lines[0], selected: true, outstanding_packages: 2 }],
  };
  const next: GroceryDraft = {
    ...checked,
    version: 2,
    lines: [
      {
        ...checked.lines[0],
        package_size: "1000",
        packages: 1,
        outstanding_packages: 1,
      },
    ],
  };
  request.mockResolvedValueOnce(next);
  renderPanel(
    <GroceryDraftPanel
      initial={checked}
      onChange={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  await user.clear(screen.getByLabelText(/Packages received/));
  await user.type(screen.getByLabelText(/Packages received/), "2");
  await user.clear(screen.getByLabelText("Package size (g)"));
  await user.type(screen.getByLabelText("Package size (g)"), "1000");
  await user.click(screen.getByRole("button", { name: "Save grocery list" }));
  await screen.findByText(/Grocery list saved/);
  expect(screen.getByLabelText(/Packages received/)).toHaveValue(1);
});

test.each(["Keep my edits against latest list", "Use latest list"])(
  "adopting a changed draft clears receipt quantities with %s",
  async (action) => {
    const user = userEvent.setup();
    const checked: GroceryDraft = {
      ...draft,
      lines: [{ ...draft.lines[0], selected: true, outstanding_packages: 2 }],
    };
    const next: GroceryDraft = {
      ...checked,
      version: 2,
      lines: [
        {
          ...checked.lines[0],
          package_size: null,
          packages: null,
          purchase_amount: "800",
          outstanding_amount: "800",
        },
      ],
    };
    request
      .mockRejectedValueOnce(
        new RequestError("Draft changed", 409, {
          code: "grocery_list_changed",
        }),
      )
      .mockResolvedValueOnce(next);
    renderPanel(
      <GroceryDraftPanel
        initial={checked}
        onChange={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    await user.clear(screen.getByLabelText(/Packages received/));
    await user.type(screen.getByLabelText(/Packages received/), "1");
    await user.click(screen.getByRole("button", { name: "Save grocery list" }));
    await screen.findByText("Draft changed");
    await user.click(
      screen.getByRole("button", { name: "Compare latest list" }),
    );
    await user.click(await screen.findByRole("button", { name: action }));
    expect(screen.getByLabelText(/Amount received g/)).toHaveValue("800");
  },
);

test("presence lines receive availability without quantities", async () => {
  const user = userEvent.setup();
  const salt: GroceryDraft = {
    ...draft,
    lines: [
      {
        ...draft.lines[0],
        id: "salt",
        food_id: "food:salt",
        food: "Salt",
        unit: null,
        package_size: null,
        packages: null,
        purchase_amount: null,
        shortfall: null,
        tracking: "presence",
        selected: true,
        optional: true,
      },
    ],
  };
  request.mockResolvedValueOnce({
    ...salt,
    version: 2,
    lines: [{ ...salt.lines[0], selected: false }],
  });
  renderPanel(
    <GroceryDraftPanel initial={salt} onChange={vi.fn()} onClose={vi.fn()} />,
  );
  expect(screen.getByText("Salt · marks available")).toBeVisible();
  await user.click(
    screen.getByRole("button", { name: "Receive checked purchases" }),
  );
  await screen.findByText(
    "Purchases received. Outstanding items stay on the list.",
  );
  expect(request).toHaveBeenCalledWith(
    "/groceries/draft/receive",
    "POST",
    expect.objectContaining({
      version: 1,
      lines: [{ id: "salt", default_version: 3, tracking: "presence" }],
    }),
  );
});

test("names lines the receipt left outstanding and why", async () => {
  const user = userEvent.setup();
  const checked: GroceryDraft = {
    ...draft,
    lines: [
      {
        ...draft.lines[0],
        selected: true,
        outstanding_packages: 2,
        outstanding_amount: "1000",
        outstanding: true,
      },
    ],
  };
  request.mockResolvedValueOnce({
    ...checked,
    version: 2,
    skipped: [
      {
        id: "line",
        food: "Wheat flour",
        reason: "Not stock-tracked; no balance changed",
      },
    ],
    lines: [{ ...checked.lines[0], selected: true }],
  });
  renderPanel(
    <GroceryDraftPanel
      initial={checked}
      onChange={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  await user.click(
    screen.getByRole("button", { name: "Receive checked purchases" }),
  );
  expect(
    await screen.findByText(
      "Purchases received. Left outstanding: Wheat flour (Not stock-tracked; no balance changed)",
    ),
  ).toBeVisible();
});

test("hides removal once receipts exist and flags a line whose tracking changed", async () => {
  const received: GroceryDraft = {
    ...draft,
    lines: [
      {
        ...draft.lines[0],
        selected: false,
        received_purchases: [
          { received_purchase_id: "r1", packages: 1, amount: "500" },
        ],
      },
    ],
  };
  const { unmount } = renderPanel(
    <GroceryDraftPanel
      initial={received}
      onChange={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  expect(
    screen.queryByRole("button", { name: "Remove grocery list" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByText("Received purchases keep this list as stock history."),
  ).toBeVisible();
  expect(screen.getByText("Received purchases so far · 1")).toBeVisible();
  unmount();
  const changed: GroceryDraft = {
    ...draft,
    lines: [{ ...draft.lines[0], tracking: "presence", selected: true }],
  };
  renderPanel(
    <GroceryDraftPanel
      initial={changed}
      onChange={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  expect(screen.getByText(/tracking changed; reload the list/)).toBeVisible();
  expect(screen.queryByText(/marks available/)).not.toBeInTheDocument();
});

const cups = "473176473/1000000";
const measured: GroceryDraft = {
  ...draft,
  lines: [
    {
      ...draft.lines[0],
      original: "2 cups flour",
      unit: "ml",
      remembered_size: null,
      shortfall: cups,
      package_size: null,
      packages: null,
      purchase_amount: cups,
      outstanding_amount: cups,
      outstanding: true,
      selected: true,
    },
  ],
};

test.each([
  ["left alone", undefined, cups],
  ["changed", "400", "400"],
])(
  "a rounded amount that is %s saves and receives the right value",
  async (_, typed, sent) => {
    const user = userEvent.setup();
    request.mockResolvedValue({ ...measured, version: 2 });
    const { container } = renderPanel(
      <GroceryDraftPanel
        initial={measured}
        onChange={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText("Shortfall 473 ml")).toBeVisible();
    expect(screen.getByText("Outstanding 473 ml")).toBeVisible();
    expect(container).not.toHaveTextContent("/1000000");

    for (const [label, button, path] of [
      [
        "Amount received ml · Wheat flour",
        "Receive checked purchases",
        "receive",
      ],
      ["Purchase amount (ml)", "Save grocery list", ""],
    ]) {
      const box = screen.getByLabelText(label);
      expect(box).toHaveValue("473");
      if (typed) {
        await user.clear(box);
        await user.type(box, typed);
      }
      await user.click(screen.getByRole("button", { name: button }));
      const [url, , body] = request.mock.lastCall!;
      expect(url).toBe("/groceries/draft" + (path && "/" + path));
      expect(body).toMatchObject({
        lines: [path ? { amount: sent } : { purchase_amount: sent }],
      });
      await screen.findByRole("status");
    }
  },
);

const kept = () =>
  Object.keys(sessionStorage).filter((key) => key.includes("private-draft"));

test("a save acknowledged after the panel closed is reported and is no change to review on return", async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  let reply!: (value: unknown) => void;
  request.mockReturnValueOnce(new Promise((resolve) => (reply = resolve)));
  const view = renderPanel(
    <GroceryDraftPanel initial={draft} onChange={onChange} onClose={vi.fn()} />,
  );
  await user.click(screen.getByLabelText("Mark for purchase"));
  expect(kept()).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "Save grocery list" }));
  view.unmount();
  await act(async () => reply({ ...draft, version: 2 }));
  const saved = { ...draft, version: 2 };
  expect(onChange).toHaveBeenCalledWith(saved);
  request.mockResolvedValueOnce(saved);
  renderPanel(
    <GroceryDraftPanel initial={saved} onChange={vi.fn()} onClose={vi.fn()} />,
  );
  await screen.findByLabelText("Mark for purchase");
  expect(
    screen.queryByRole("region", { name: "Latest grocery list" }),
  ).toBeNull();
  expect(kept()).toEqual([]);
});

const saves = () =>
  request.mock.calls.filter(([, method]) => method === "PUT").map((c) => c[2]);
const marked: GroceryDraft = {
  ...draft,
  version: 2,
  lines: [{ ...draft.lines[0], selected: true }],
};
/** Marks the line and loses the reply to its save. */
async function loseSave() {
  const user = userEvent.setup();
  const view = renderPanel(
    <GroceryDraftPanel initial={draft} onChange={vi.fn()} onClose={vi.fn()} />,
  );
  await user.click(screen.getByLabelText("Mark for purchase"));
  request.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await user.click(screen.getByRole("button", { name: "Save grocery list" }));
  await screen.findByText("Failed to fetch");
  return { user, view };
}

test("edits made after a lost reply wait until that save is confirmed", async () => {
  const { user } = await loseSave();
  await user.clear(screen.getByLabelText("Package count"));
  await user.type(screen.getByLabelText("Package count"), "3");
  request.mockResolvedValueOnce(marked);
  await user.click(screen.getByRole("button", { name: "Save grocery list" }));
  await user.click(
    await screen.findByRole("button", {
      name: "Keep my edits against latest list",
    }),
  );
  expect(saves()[1]).toEqual(saves()[0]);
  // The cook's own save is no conflict with the later edit.
  expect(
    screen.queryByRole("region", { name: "Merged grocery conflicts" }),
  ).toBeNull();
  request.mockResolvedValueOnce({ ...marked, version: 3 });
  await user.click(screen.getByRole("button", { name: "Save grocery list" }));
  await screen.findByText("Grocery list saved.");
  expect(saves()[2]).toMatchObject({
    version: 2,
    lines: [{ selected: true, packages: 3 }],
  });
});

test("a list saved by a request whose reply was lost is not offered as a change", async () => {
  const { view } = await loseSave();
  view.unmount();
  request.mockResolvedValueOnce(marked);
  renderPanel(
    <GroceryDraftPanel initial={marked} onChange={vi.fn()} onClose={vi.fn()} />,
  );
  expect(await screen.findByLabelText("Mark for purchase")).toBeChecked();
  expect(
    screen.queryByRole("region", { name: "Latest grocery list" }),
  ).toBeNull();
  expect(saves()[1]).toEqual(saves()[0]);
  expect(kept()).toEqual([]);
});

test("an ended session signs out", async () => {
  request.mockRejectedValueOnce(new RequestError("Sign in required", 401));
  const { signOut } = renderPanel(
    <GroceryDraftPanel initial={draft} onChange={vi.fn()} onClose={vi.fn()} />,
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Save grocery list" }),
  );
  await waitFor(() => expect(signOut).toHaveBeenCalledOnce());
});

test("a list kept for its received purchases is not shown as changed", async () => {
  const user = userEvent.setup();
  request.mockRejectedValueOnce(
    new RequestError("Keep this grocery list.", 409, { code: "blocked" }),
  );
  renderPanel(
    <GroceryDraftPanel initial={draft} onChange={vi.fn()} onClose={vi.fn()} />,
  );
  await user.click(screen.getByRole("button", { name: "Remove grocery list" }));
  await user.click(screen.getByRole("button", { name: "Confirm remove list" }));
  await screen.findByText("Keep this grocery list.");
  expect(screen.queryByText(/Your edits are unsynced/)).toBeNull();
});

test("a removed list is reported so it cannot be opened again", async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  renderPanel(
    <GroceryDraftPanel initial={draft} onChange={onChange} onClose={vi.fn()} />,
  );
  await user.click(screen.getByLabelText("Mark for purchase"));
  request.mockResolvedValueOnce({ id: "draft" });
  await user.click(screen.getByRole("button", { name: "Remove grocery list" }));
  await user.click(screen.getByRole("button", { name: "Confirm remove list" }));
  await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(null));
  expect(kept()).toEqual([]);
});

/** A checked line, opened and received. */
async function receiveChecked(over: Partial<GroceryLine> = {}) {
  const checked: GroceryDraft = {
    ...draft,
    lines: [
      {
        ...draft.lines[0],
        selected: true,
        tracking: "quantity",
        outstanding: true,
        outstanding_packages: 2,
        outstanding_amount: "1000",
        ...over,
      },
    ],
  };
  const user = userEvent.setup();
  const onChange = vi.fn();
  const panel = (initial: GroceryDraft) => (
    <GroceryDraftPanel
      initial={initial}
      onChange={onChange}
      onClose={vi.fn()}
    />
  );
  const view = renderPanel(panel(checked));
  await user.click(
    screen.getByRole("button", { name: "Receive checked purchases" }),
  );
  return {
    user,
    checked,
    onChange,
    show: (initial: GroceryDraft) => view.rerender(panel(initial)),
  };
}

test("a package that cannot be worked out shows a warning", () => {
  const cases = {
    ...draft,
    lines: [{ ...draft.lines[0], package_size: null, unread_package: true }],
  };
  const { unmount } = renderPanel(
    <GroceryDraftPanel initial={cases} onChange={vi.fn()} onClose={vi.fn()} />,
  );
  expect(screen.getByText(/^Check the package/)).toBeVisible();
  unmount();
  renderPanel(
    <GroceryDraftPanel initial={draft} onChange={vi.fn()} onClose={vi.fn()} />,
  );
  expect(screen.queryByText(/^Check the package/)).toBeNull();
});

test("a tracking change asks for a reload", async () => {
  const reason = "Tracking changed; reload the grocery list";
  request.mockRejectedValueOnce(new RequestError(reason, 422));
  const { user, checked } = await receiveChecked();
  expect(await screen.findByText(reason)).toBeVisible();
  expect(request.mock.calls[0][2]).toMatchObject({
    lines: [{ tracking: "quantity" }],
  });
  expect(screen.queryByText(/Purchases received/)).toBeNull();
  request.mockResolvedValueOnce({
    ...checked,
    lines: [{ ...checked.lines[0], tracking: "presence" }],
  });
  await user.click(screen.getByRole("button", { name: "Reload grocery list" }));
  expect(await screen.findByText(/tracking changed; reload the/)).toBeVisible();
});

const resized = () =>
  new RequestError("The usual package size of Wheat flour changed.", 409, {
    code: "package_size_changed",
    version: 4,
  });

test("a changed package size offers the latest list", async () => {
  request.mockRejectedValueOnce(resized());
  const { user, checked } = await receiveChecked();
  await screen.findByText(/The usual package size of Wheat flour changed/);
  expect(request.mock.calls[0][2]).toMatchObject({
    lines: [{ default_version: 3 }],
  });
  const receive = () =>
    screen.getByRole("button", { name: "Receive checked purchases" });
  expect(receive()).toBeDisabled();
  request.mockResolvedValueOnce({
    ...checked,
    lines: [
      { ...checked.lines[0], default_version: 4, remembered_size: "750" },
    ],
  });
  await user.click(screen.getByRole("button", { name: "Compare latest list" }));
  await user.click(
    await screen.findByRole("button", { name: "Use latest list" }),
  );
  expect(screen.getByText(/Remembered package · 750/)).toBeVisible();
  request.mockResolvedValueOnce({ ...checked, version: 2 });
  await user.click(receive());
  await screen.findByText(/^Purchases received/);
  expect(request).toHaveBeenLastCalledWith(
    "/groceries/draft/receive",
    "POST",
    expect.objectContaining({
      lines: [expect.objectContaining({ default_version: 4 })],
    }),
  );
});

test("an amount typed to receive survives a changed package size", async () => {
  request.mockRejectedValueOnce(resized());
  const { user, checked } = await receiveChecked();
  await screen.findByText(/The usual package size of Wheat flour changed/);
  const packages = () => screen.getByLabelText(/Packages received/);
  await user.clear(packages());
  await user.type(packages(), "1");
  request.mockResolvedValueOnce({
    ...checked,
    lines: [{ ...checked.lines[0], default_version: 4 }],
  });
  await user.click(screen.getByRole("button", { name: "Compare latest list" }));
  await user.click(
    await screen.findByRole("button", {
      name: "Keep my edits against latest list",
    }),
  );
  expect(packages()).toHaveValue(1);
});

test("opening the list again takes a copy the refused one was out of date with", async () => {
  request.mockRejectedValueOnce(resized());
  const { checked, show } = await receiveChecked();
  await screen.findByText(/The usual package size of Wheat flour changed/);
  // Its version is the same. Only the household's usual size moved.
  show({ ...checked, lines: [{ ...checked.lines[0], default_version: 4 }] });
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Receive checked purchases" }),
    ).toBeEnabled(),
  );
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a list received elsewhere offers the newer one", async () => {
  request.mockRejectedValueOnce(
    new RequestError("Grocery list changed.", 409, {
      code: "grocery_list_changed",
      version: 2,
    }),
  );
  const { user, checked } = await receiveChecked();
  await screen.findByText("Grocery list changed.");
  request.mockResolvedValueOnce({
    ...checked,
    version: 2,
    lines: [
      {
        ...checked.lines[0],
        selected: false,
        outstanding: false,
        received_purchases: [
          { received_purchase_id: "p", packages: 2, amount: "1000" },
        ],
      },
    ],
  });
  await user.click(screen.getByRole("button", { name: "Compare latest list" }));
  await user.click(
    await screen.findByRole("button", { name: "Use latest list" }),
  );
  expect(screen.getByText("Received in full")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Receive checked purchases" }),
  ).toBeNull();
});

test("a receipt without a reply is not shown as received", async () => {
  request.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  const { onChange } = await receiveChecked();
  expect(await screen.findByText("Failed to fetch")).toBeVisible();
  expect(screen.queryByText(/Received|Purchases received/)).toBeNull();
  expect(screen.getByText("Outstanding 2 packages · 1000 g")).toBeVisible();
  expect(onChange).not.toHaveBeenCalled();
});
