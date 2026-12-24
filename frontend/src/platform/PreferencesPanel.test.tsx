import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { RequestError } from "./api";
import { renderPanel, scripted } from "./fakeServer";
import { PreferencesPanel } from "./PreferencesPanel";

const request = scripted();
const LEARN = "Learn from what we do";
const onion = {
  id: "food:onion",
  name: "Onion",
  form: "fresh",
  relations: [
    ["satisfies", "food:yellow-onion", "food:onion", "Yellow onion"],
    ["satisfies", "food:red-onion", "food:onion", "Red onion"],
    ["satisfies", "food:onion", "food:allium", "Onion"],
    ["substitute", "food:leek", "food:onion", "Leek"],
  ].map(([kind, source_id, target_id, source_name]) => ({
    kind,
    source_id,
    target_id,
    source_name,
  })),
};

test("explains, resets and exports a preference with explicit confirmation", async () => {
  const user = userEvent.setup();
  const data = {
    capability: "food.choice",
    scope: "personal",
    enabled: true,
    active_version: 1,
    versions: [{ version: 1, rule: {} }],
    preferences: [
      {
        subject: "food:onion",
        subject_name: "Onion",
        value: "food:yellow-onion",
        value_name: "Yellow onion",
        origin: "learned",
        reason: "Previous comparable choices",
        confidence: 1,
        counts: { deliberate: 2, passive: 0 },
        candidate: "food:yellow-onion",
      },
    ],
  };
  request.mockImplementation(async (path, method) => {
    if (path.startsWith("/learning/preferences")) return data;
    if (path === "/learning/export?capability=food.choice")
      return { observations: [] };
    if (method === "POST") return {};
    throw new Error("Unexpected request");
  });
  renderPanel(<PreferencesPanel />);
  expect(await screen.findByText(/Previous comparable choices/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Reset Onion" }));
  expect(request).not.toHaveBeenCalledWith(
    "/learning/reset",
    "POST",
    expect.anything(),
  );
  await user.click(screen.getByRole("button", { name: "Reset" }));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      "/learning/reset",
      "POST",
      expect.objectContaining({
        capability: "food.choice",
        subject: "food:onion",
      }),
    ),
  );
  await user.click(screen.getByRole("button", { name: "Export learning" }));
  expect(
    await screen.findByRole("link", { name: "Download JSON" }),
  ).toHaveAttribute("download");
});
test("changes a manual preference and switches learning independently", async () => {
  const user = userEvent.setup();
  let enabled = true;
  let value = "food:yellow-onion";
  request.mockImplementation(async (path, method, body) => {
    if (path.startsWith("/learning/preferences"))
      return {
        capability: "food.choice",
        scope: "personal",
        enabled,
        active_version: 1,
        versions: [{ version: 1, rule: {} }],
        preferences: [
          {
            subject: "food:onion",
            subject_name: "Onion",
            value,
            value_name: "Yellow onion",
            origin: "manual",
            reason: "Saved personal preference",
            confidence: 0,
            counts: { deliberate: 0, passive: 0 },
            candidate: null,
          },
        ],
      };
    if (path === "/catalog/foods/food%3Aonion") return onion;
    if (method === "POST" && path === "/learning/override") {
      value = (body as { value: string }).value;
      return {};
    }
    if (method === "POST" && path === "/learning/control") {
      enabled = (body as { enabled: boolean }).enabled;
      return {};
    }
    throw new Error("Unexpected request");
  });
  renderPanel(<PreferencesPanel />);
  await user.click(await screen.findByRole("button", { name: "Change Onion" }));
  await user.selectOptions(
    await screen.findByLabelText("Use this"),
    "Red onion",
  );
  await user.click(screen.getByRole("button", { name: "Save choice" }));
  await screen.findByText(/food:onion = food:red-onion/);
  await user.click(screen.getByRole("checkbox", { name: LEARN }));
  await waitFor(() =>
    expect(screen.getByRole("checkbox", { name: LEARN })).not.toBeChecked(),
  );
});

const loadedPreferences = {
  capability: "food.choice",
  scope: "personal",
  enabled: true,
  active_version: 1,
  versions: [{ version: 1 }],
  preferences: [
    {
      subject: "food:onion",
      subject_name: "Onion",
      value: "food:yellow-onion",
      value_name: "Yellow onion",
      candidate: null,
      origin: "learned",
      reason: "Previous comparable choices",
      confidence: 1,
      counts: { deliberate: 2, passive: 0 },
    },
  ],
};

afterEach(() => sessionStorage.removeItem("platform-token"));

test("retains loaded preferences when the parent rerenders during a connection interruption", async () => {
  request
    .mockResolvedValueOnce(loadedPreferences)
    .mockRejectedValueOnce(new TypeError("Offline"));
  const { rerender } = renderPanel(<PreferencesPanel />);
  await screen.findByText(/Previous comparable choices/);
  rerender(<PreferencesPanel />);
  expect(request).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/Previous comparable choices/)).toBeVisible();
});

test("ignores a delayed unauthorized response after the session changes", async () => {
  sessionStorage.setItem("platform-token", "alice");
  let reject!: (reason: Error) => void;
  const pending = new Promise<never>((_, rejectRequest) => {
    reject = rejectRequest;
  });
  request.mockImplementation(async (path) => {
    if (path.startsWith("/learning/preferences")) return loadedPreferences;
    if (path === "/learning/reset") return pending;
    throw new Error("Unexpected request");
  });
  const user = userEvent.setup();
  const { signOut } = renderPanel(<PreferencesPanel />);
  await screen.findByText(/Previous comparable choices/);
  await user.click(screen.getByRole("button", { name: "Reset Onion" }));
  await user.click(screen.getByRole("button", { name: "Reset" }));
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => {
    reject(new RequestError("Sign in required", 401));
  });
  expect(signOut).not.toHaveBeenCalled();
  expect(sessionStorage.getItem("platform-token")).toBe("bob");
});

test("does not expose a delayed export to a different session", async () => {
  sessionStorage.setItem("platform-token", "alice");
  let resolve!: (result: unknown) => void;
  const pending = new Promise<unknown>((resolveRequest) => {
    resolve = resolveRequest;
  });
  request.mockImplementation(async (path) => {
    if (path.startsWith("/learning/preferences")) return loadedPreferences;
    if (path.startsWith("/learning/export")) return pending;
    throw new Error("Unexpected request");
  });
  const user = userEvent.setup();
  const { signOut } = renderPanel(<PreferencesPanel />);
  await screen.findByText(/Previous comparable choices/);
  await user.click(screen.getByRole("button", { name: "Export learning" }));
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => {
    resolve({ observations: ["private"] });
  });
  expect(signOut).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("link", { name: "Download JSON" }),
  ).not.toBeInTheDocument();
});

test("keeps a confirmed learning change visible when its refresh fails", async () => {
  let loads = 0;
  request.mockImplementation(async (path) => {
    if (path.startsWith("/learning/preferences")) {
      if (++loads === 1) return loadedPreferences;
      throw new TypeError("Offline");
    }
    if (path === "/learning/control") return {};
    throw new Error("Unexpected request");
  });
  const user = userEvent.setup();
  renderPanel(<PreferencesPanel />);
  await screen.findByText(/Previous comparable choices/);
  await user.click(screen.getByRole("checkbox", { name: LEARN }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Offline");
  expect(screen.getByRole("checkbox", { name: LEARN })).not.toBeChecked();
  expect(screen.getByText(/Previous comparable choices/)).toBeVisible();
});

test("retries the initial preferences load after a connection failure", async () => {
  request
    .mockRejectedValueOnce(new TypeError("Offline"))
    .mockResolvedValueOnce(loadedPreferences);
  const user = userEvent.setup();
  renderPanel(<PreferencesPanel />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Offline");
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText(/Previous comparable choices/)).toBeVisible();
});

test("an ended session signs out", async () => {
  request.mockRejectedValueOnce(new RequestError("Sign in required", 401));
  const { signOut } = renderPanel(<PreferencesPanel />);
  await waitFor(() => expect(signOut).toHaveBeenCalledOnce());
});

/** One of each kind, as the server names it. */
const KINDS: Record<string, [string, object, string]> = {
  "food.choice": [
    "Which food you use",
    {
      subject: "food:onion",
      subject_name: "Onion",
      value: "food:onion",
      candidate: "food:yellow-onion",
      value_name: "Yellow onion",
      origin: "curated",
    },
    "OnionYellow onionLearned from what you did.",
  ],
  "food.identity": [
    "What a name means",
    {
      subject: 'identity:["brown onion","fresh"]',
      subject_name: "“brown onion”, fresh",
      value: "food:yellow-onion",
      value_name: "Yellow onion",
      origin: "suggested",
    },
    "“brown onion”, freshYellow onionA suggestion, not used until you confirm it.",
  ],
  "food.substitution": [
    "Substitutes",
    { subject: "food:butter", subject_name: "Butter", origin: "insufficient" },
    "ButterNothing yet",
  ],
  "cook.optional": [
    "Optional ingredients",
    {
      subject: 'optional:["r","i"]',
      subject_name: "Basil in Tomato soup",
      value: "omit",
      value_name: "leave out",
      origin: "manual",
    },
    "Basil in Tomato soupleave outYou chose this.",
  ],
  "display.personal_units": [
    "Units you read",
    {
      subject: "personal.units",
      subject_name: "All foods",
      value: "original",
      value_name: "as the recipe says",
      origin: "curated",
    },
    "All foodsas the recipe saysThe usual value.",
  ],
  "purchase.size": [
    "Pack sizes",
    {
      subject: 'purchase:["food:flour","kg","",""]',
      subject_name: "Wheat flour",
      value: "5",
      value_name: "5 kg",
      origin: "learned",
    },
    "Wheat flour5 kgLearned from what you did.",
  ],
  "stock.tracking": [
    "How stock is counted",
    {
      subject: "category:produce",
      subject_name: "Produce",
      value: "presence",
      value_name: "only whether there is some",
      origin: "explicit_category",
    },
    "Produceonly whether there is someYou chose this. It stays until you change it where you set it.",
  ],
  "measurement.accounting": [
    "Units in stock",
    {
      subject: 'accounting:["id:food:flour","","purchase"]',
      subject_name: "Wheat flour, as bought",
      value: "g",
      value_name: "g",
      origin: "learned",
    },
    "Wheat flour, as boughtgLearned from what you did.",
  ],
  "measurement.estimate": [
    "Weight and volume",
    {
      subject: "estimate:[…]",
      subject_name: null,
      value: "0.5",
      value_name: null,
      origin: "suggested",
    },
    "Something that is no longer thereSomething that is no longer thereA suggestion, not used until you confirm it.",
  ],
};
const learnedOf = (capability: string, preferences: object[]) => ({
  capability,
  scope: "personal",
  enabled: true,
  active_version: 1,
  versions: [{ version: 1 }],
  preferences: preferences.map((preference) => ({
    capability,
    value: null,
    value_name: null,
    candidate: null,
    reason: "Server words",
    confidence: 0.5,
    counts: { deliberate: 2, passive: 0 },
    ...preference,
  })),
});

test("each kind of choice in words", async () => {
  request.mockImplementation((path) => {
    const capability = path.split("=")[1];
    return learnedOf(capability, [KINDS[capability][1]]);
  });
  const user = userEvent.setup();
  const { container } = renderPanel(<PreferencesPanel />, vi.fn(), "chef");
  for (const [name, , words] of Object.values(KINDS)) {
    await user.selectOptions(screen.getByLabelText("Kind of choice"), name);
    const list = within(await screen.findByRole("region", { name }));
    const row = await list.findByRole("listitem");
    const text = Array.from(
      row.querySelectorAll("h3, p"),
      (e) => e.textContent,
    );
    expect(text.join("")).toBe(words);
    expect(container).not.toHaveTextContent(
      /food:|\["|personal\.units|category:|Server words|deliberate|confidence|version/i,
    );
    expect(screen.queryByRole("button", { name: /export|replay/i })).toBeNull();
  }
});

test.each([
  ["cook.optional", "Use this", "Use it", "include"],
  ["display.personal_units", "Use this", "By weight first", "weight_first"],
  ["purchase.size", "Pack size", "2.5", "2.5"],
  ["measurement.accounting", "Unit", "kg", "kg"],
])(
  "choices are changed by name · %s",
  async (capability, label, words, value) => {
    const [name, row] = KINDS[capability];
    request.mockImplementation((path, method) =>
      method ? {} : learnedOf(path.split("=")[1], [row]),
    );
    const user = userEvent.setup();
    renderPanel(<PreferencesPanel />, vi.fn(), "chef");
    await user.selectOptions(screen.getByLabelText("Kind of choice"), name);
    await user.click(await screen.findByRole("button", { name: /^Change/ }));
    const field = await screen.findByLabelText(label);
    if (field instanceof HTMLSelectElement)
      await user.selectOptions(field, words);
    else {
      await user.clear(field);
      await user.click(screen.getByRole("button", { name: "Save choice" }));
      expect(field).toHaveAccessibleDescription(/Enter a/);
      await user.type(field, words);
    }
    await user.click(screen.getByRole("button", { name: "Save choice" }));
    await screen.findByText("Saved.");
    expect(request).toHaveBeenCalledWith(
      "/learning/override",
      "POST",
      expect.objectContaining({ capability, value }),
    );
    expect(screen.getByRole("heading", { name })).toHaveFocus();
  },
);

test("changing a learned choice starts from what was learned", async () => {
  const [, row] = KINDS["food.choice"];
  const relation = { kind: "satisfies", target_id: "food:onion" };
  let fail = false;
  request.mockImplementation((path, method) => {
    if (method) fail = true;
    if (path.startsWith("/catalog/foods/"))
      return {
        id: "food:onion",
        name: "Onion",
        relations: [
          {
            ...relation,
            source_id: "food:yellow-onion",
            source_name: "Yellow onion",
          },
        ],
      };
    if (method) return {};
    if (fail) throw new Error("Not today");
    return learnedOf(path.split("=")[1], [row]);
  });
  const user = userEvent.setup();
  renderPanel(<PreferencesPanel />, vi.fn(), "chef");
  await user.click(await screen.findByRole("button", { name: "Change Onion" }));
  expect(await screen.findByLabelText("Use this")).toHaveDisplayValue(
    "Yellow onion",
  );
  await user.click(screen.getByRole("button", { name: "Save choice" }));
  // The list as it was would contradict what was saved.
  expect(await screen.findByText("Saved.")).toBeVisible();
  expect(screen.queryByRole("listitem")).toBeNull();
  fail = false;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("listitem")).toBeVisible();
});

test("a reset says that what was set elsewhere stays", async () => {
  request.mockImplementation((path, method) =>
    method ? {} : learnedOf(path.split("=")[1], [KINDS["stock.tracking"][1]]),
  );
  const user = userEvent.setup();
  renderPanel(<PreferencesPanel />, vi.fn(), "chef");
  for (const act of ["Reset", "Delete"]) {
    await user.click(
      await screen.findByRole("button", { name: act + " Produce" }),
    );
    expect(await screen.findByRole("dialog")).toHaveTextContent(
      /What is set elsewhere stays\./,
    );
    await user.click(screen.getByRole("button", { name: act }));
    expect(
      await screen.findByText(
        "What the app learned about Produce is forgotten. What is set elsewhere stays.",
      ),
    ).toBeVisible();
    expect(screen.queryByText(/was reset|was deleted/)).toBeNull();
  }
});

test("two choices of one name are told apart, and one from its category says so", async () => {
  const pack = { subject_name: "Onion", origin: "manual" };
  const units = [
    { ...pack, subject: "a", value: "5", value_name: "5 kg" },
    { ...pack, subject: "b", value: "250", value_name: "250 g" },
    {
      subject: "c",
      subject_name: "Leek",
      value: "1",
      value_name: "1 kg",
      origin: "manual_category",
    },
  ];
  request.mockImplementation((path) => learnedOf(path.split("=")[1], units));
  const user = userEvent.setup();
  renderPanel(<PreferencesPanel />, vi.fn(), "chef");
  await user.selectOptions(
    screen.getByLabelText("Kind of choice"),
    "Pack sizes",
  );
  expect(
    await screen.findByRole("button", { name: "Delete Onion, 5 kg" }),
  ).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Delete Onion, 250 g" }),
  ).toBeVisible();
  expect(screen.getByText("As for its category.")).toBeVisible();
  // Nothing of its own can be forgotten.
  await user.click(screen.getByRole("button", { name: "Change Leek" }));
  expect(screen.queryByRole("button", { name: "Forget my choice" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Reset Leek" }));
  expect(await screen.findByRole("dialog")).toHaveTextContent(
    /What is set elsewhere stays\./,
  );
});
