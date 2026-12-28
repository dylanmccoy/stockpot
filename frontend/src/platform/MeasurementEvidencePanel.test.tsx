import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import { RequestError } from "./api";
import { renderPanel, scripted } from "./fakeServer";
import { MeasurementEvidencePanel } from "./MeasurementEvidencePanel";

const request = scripted();
beforeEach(() => {
  sessionStorage.setItem("platform-token", "test");
});

test("records an estimate with provenance and permits an explicit correction", async () => {
  const user = userEvent.setup();
  const row = {
    id: "e",
    food: "Flour",
    state: "sifted",
    convention: "metric",
    basis: "consumption",
    context: "level",
    source: "scale",
    from_amount: {
      kind: "measured",
      value: "1",
      unit: "cup",
      approximate: false,
    },
    to_amount: {
      kind: "measured",
      value: "120",
      unit: "g",
      approximate: false,
    },
    certainty: "estimated",
    provenance: "derived",
  };
  request
    .mockResolvedValueOnce({ evidence: [row] })
    .mockResolvedValueOnce({ candidates: [] })
    .mockResolvedValueOnce(row)
    .mockResolvedValueOnce({ evidence: [] })
    .mockResolvedValueOnce({ candidates: [] });
  renderPanel(<MeasurementEvidencePanel />);
  await user.click(screen.getByText("Food measurement evidence"));
  await user.click(
    await screen.findByRole("button", { name: /^Correct evidence/ }),
  );
  const form = screen.getByRole("group", { name: "Correct evidence" });
  expect(within(form).getByLabelText("Food")).toHaveValue("Flour");
  await user.click(within(form).getByRole("button", { name: "Save evidence" }));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      "/measurements/evidence",
      "POST",
      expect.objectContaining({
        supersedes: "e",
        provenance: "derived",
        certainty: "estimated",
      }),
    ),
  );
  expect(await screen.findByText("Evidence saved.")).toBeInTheDocument();
});

test("says when a split left a measurement with neither food", async () => {
  const amount = { kind: "measured", value: "1", unit: "cup" };
  const row = {
    id: "e",
    food: "Market scallions",
    state: "raw",
    context: "level",
    source: "scale",
    from_amount: amount,
    to_amount: amount,
    certainty: "exact",
  };
  request
    .mockResolvedValueOnce({
      evidence: [row, { ...row, id: "open", unassigned: true }],
    })
    .mockResolvedValueOnce({ candidates: [] });
  renderPanel(<MeasurementEvidencePanel />);
  await userEvent.click(screen.getByText("Food measurement evidence"));
  const [counts, open] = (await screen.findAllByText(/Market scallions/)).map(
    (each) => each.closest("li")!,
  );
  expect(counts).not.toHaveTextContent("Counts for no food");
  expect(open).toHaveTextContent(
    "Counts for no food since its foods were split. Correct it to use it again.",
  );
});

test("accounting preferences are saved only after an explicit action", async () => {
  const user = userEvent.setup();
  request
    .mockResolvedValueOnce({ evidence: [] })
    .mockResolvedValueOnce({ candidates: [] })
    .mockResolvedValueOnce({});
  renderPanel(<MeasurementEvidencePanel />);
  await user.click(screen.getByText("Food measurement evidence"));
  await user.type(screen.getByLabelText("Accounting food"), "Flour");
  await user.type(screen.getByLabelText("Accounting unit"), "g");
  await user.click(
    screen.getByRole("button", { name: "Save accounting unit" }),
  );
  expect(await screen.findByText("Accounting unit saved.")).toBeInTheDocument();
  expect(request).toHaveBeenLastCalledWith(
    "/measurements/accounting",
    "POST",
    expect.objectContaining({ food: "Flour", unit: "g", basis: "consumption" }),
  );
});

test("changes the household estimate policy only on explicit save", async () => {
  const user = userEvent.setup();
  request
    .mockResolvedValueOnce({ enabled: false })
    .mockResolvedValueOnce({ enabled: true });
  renderPanel(<MeasurementEvidencePanel />);
  await user.click(screen.getByText("Household estimate policy"));
  const checkbox = await screen.findByLabelText("Trust estimated deductions");
  await user.click(checkbox);
  expect(request).toHaveBeenCalledTimes(1);
  await user.click(
    screen.getByRole("button", { name: "Save estimate policy" }),
  );
  expect(await screen.findByText("Estimate policy saved.")).toBeInTheDocument();
  expect(request).toHaveBeenLastCalledWith(
    "/preferences/trusted-estimates",
    "POST",
    expect.objectContaining({ enabled: true }),
  );
});

async function openForms() {
  const user = userEvent.setup();
  request
    .mockResolvedValueOnce({ evidence: [] })
    .mockResolvedValueOnce({ candidates: [] });
  const view = renderPanel(<MeasurementEvidencePanel />);
  await user.click(screen.getByText("Food measurement evidence"));
  const form = within(screen.getByRole("group", { name: "New evidence" }));
  await user.type(form.getByLabelText("Food"), "Flour");
  await user.click(form.getByLabelText("Only in plans that name it"));
  await user.type(form.getByLabelText("Name in the plan"), "level");
  await user.type(form.getByLabelText("Source"), "scale");
  for (const [name, value, unit] of [
    ["From amount", "1", "cup"],
    ["To amount", "120", "g"],
  ]) {
    const group = within(form.getByRole("group", { name }));
    await user.type(group.getByLabelText("How much"), value);
    await user.type(group.getByLabelText("Unit"), unit);
  }
  await user.type(screen.getByLabelText("Accounting food"), "Flour");
  await user.type(screen.getByLabelText("Accounting unit"), "g");
  expect(request.mock.calls.filter(([, method]) => method === "POST")).toEqual(
    [],
  );
  return {
    user,
    view,
    signOut: view.signOut,
    evidence: form.getByRole("button", { name: "Save evidence" }),
    accounting: screen.getByRole("button", { name: "Save accounting unit" }),
  };
}

function submissions(action: string) {
  return request.mock.calls
    .filter(
      ([path, method]) =>
        path === "/measurements/" + action && method === "POST",
    )
    .map(([, , data]) => data as { operation_id: string });
}

test("measurement saves reuse their own operation ID after a lost response", async () => {
  const { user, evidence, accounting } = await openForms();
  request
    .mockRejectedValueOnce(new Error("Evidence reply lost"))
    .mockRejectedValueOnce(new Error("Accounting reply lost"))
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({ evidence: [] })
    .mockResolvedValueOnce({ candidates: [] })
    .mockResolvedValueOnce({});
  await user.click(evidence);
  expect(await screen.findByText("Evidence reply lost")).toBeVisible();
  await user.click(accounting);
  expect(await screen.findByText("Accounting reply lost")).toBeVisible();
  await user.click(evidence);
  expect(await screen.findByText("Evidence saved.")).toBeVisible();
  await user.click(accounting);
  expect(await screen.findByText("Accounting unit saved.")).toBeVisible();
  for (const action of ["evidence", "accounting"]) {
    const [original, retry] = submissions(action);
    expect(original.operation_id).toBeTruthy();
    expect(retry).toEqual(original);
  }
  expect(submissions("evidence")[0].operation_id).not.toBe(
    submissions("accounting")[0].operation_id,
  );
});

test("editing a failed submission uses a new operation ID and preserves fields on conflict", async () => {
  const { user, evidence, accounting } = await openForms();
  for (const [action, button, input, value] of [
    ["evidence", evidence, screen.getByLabelText("Source"), "new scale"],
    ["accounting", accounting, screen.getByLabelText("Accounting unit"), "oz"],
  ] as const) {
    request.mockRejectedValueOnce(new Error("Offline")).mockRejectedValueOnce(
      new RequestError("Idempotency key was used for different input", 409, {
        code: "key_reused",
      }),
    );
    await user.click(button);
    expect(await screen.findByText("Offline")).toBeVisible();
    await user.clear(input);
    await user.type(input, value);
    await user.click(button);
    await waitFor(() =>
      expect(screen.getAllByRole("alert").slice(-1)[0]).toHaveTextContent(
        "Idempotency key was used for different input",
      ),
    );
    expect(input).toHaveValue(value);
    expect(screen.getByLabelText("Food")).toHaveValue("Flour");
    expect(screen.getByLabelText("Accounting food")).toHaveValue("Flour");
    const [first, edited] = submissions(action);
    expect(edited.operation_id).not.toBe(first.operation_id);
  }
});

test("a successful evidence save survives failed refresh", async () => {
  const { user, evidence } = await openForms();
  request
    .mockResolvedValueOnce({})
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce({ candidates: [] })
    .mockResolvedValue({ evidence: [], candidates: [] });
  await user.click(evidence);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The list could not load.",
  );
  expect(screen.getByRole("status")).toHaveTextContent("Evidence saved.");
  // Closing the part keeps it, so the way to read the list again is here.
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(screen.getByLabelText("Food")).toHaveValue("");
  expect(submissions("evidence")).toHaveLength(1);
});

test.each(["session", "revision"])(
  "ignores a late 401 after a %s change",
  async (change) => {
    const { user, view, accounting, signOut } = await openForms();
    let reject!: (error: Error) => void;
    request.mockReturnValueOnce(
      new Promise((_, fail) => {
        reject = fail;
      }),
    );
    await user.click(accounting);
    if (change === "session")
      sessionStorage.setItem("platform-token", "another user");
    else view.rerender(<MeasurementEvidencePanel key="new revision" />);
    await act(async () => reject(new RequestError("Sign in required", 401)));
    expect(signOut).not.toHaveBeenCalled();
    expect(screen.queryByText("Sign in required")).not.toBeInTheDocument();
  },
);

test("measurement forms clear drafts and pending keys on sign-out", async () => {
  const { user, view, accounting, signOut } = await openForms();
  request.mockRejectedValueOnce(new RequestError("Sign in required", 401));
  await user.click(accounting);
  expect(signOut).toHaveBeenCalledOnce();
  view.unmount();
  sessionStorage.setItem("platform-token", "new session");
  request
    .mockResolvedValueOnce({ evidence: [] })
    .mockResolvedValueOnce({ candidates: [] })
    .mockResolvedValue({});
  renderPanel(<MeasurementEvidencePanel />);
  await user.click(screen.getByText("Food measurement evidence"));
  expect(screen.getByLabelText("Food")).toHaveValue("");
  expect(screen.getByLabelText("Accounting food")).toHaveValue("");
  await user.type(screen.getByLabelText("Accounting food"), "Flour");
  await user.type(screen.getByLabelText("Accounting unit"), "g");
  const save = screen.getByRole("button", { name: "Save accounting unit" });
  await user.click(save);
  await user.click(save);
  const keys = submissions("accounting").map((body) => body.operation_id);
  expect(new Set(keys).size).toBe(3);
});

test("Enter in a food search finds the food and saves nothing until asked", async () => {
  const user = userEvent.setup();
  const amount = (value: string, unit: string) => ({
    kind: "measured",
    value,
    unit,
  });
  const row = {
    id: "e",
    food: "Flour",
    state: "",
    form: "",
    convention: "metric",
    basis: "consumption",
    context: "level",
    source: "scale",
    from_amount: amount("1", "cup"),
    to_amount: amount("120", "g"),
    certainty: "exact",
    provenance: "measured",
  };
  const bread = { id: "bread", name: "Bread flour", form: "", state: "draft" };
  request.mockImplementation((path) => {
    if (path === "/measurements/candidates") return { candidates: [] };
    if (path === "/catalog/search?q=bread%20flour") return { foods: [bread] };
    return { evidence: [row] };
  });
  renderPanel(<MeasurementEvidencePanel />);
  await user.click(screen.getByText("Food measurement evidence"));
  await user.click(
    await screen.findByRole("button", { name: "Correct evidence for Flour" }),
  );
  for (const [group, details] of [
    ["Correct evidence", "Choose catalog identity"],
    ["Food accounting preference", "Choose accounting food identity"],
  ]) {
    const form = within(screen.getByRole("group", { name: group }));
    await user.click(form.getByText(details));
    const search = form.getByLabelText("Search foods");
    await user.clear(search);
    await user.type(search, "bread flour{Enter}");
    expect(submissions("evidence")).toEqual([]);
    expect(submissions("accounting")).toEqual([]);
    await user.click(
      await form.findByRole("button", { name: "Select Bread flour" }),
    );
  }
  expect(screen.getByLabelText("Accounting food")).toHaveValue("Bread flour");

  // Enter in the form's own boxes still saves.
  await user.type(screen.getByLabelText("Source"), "{Enter}");
  expect(await screen.findByText("Evidence saved.")).toBeVisible();
  expect(submissions("evidence")).toEqual([
    expect.objectContaining({
      supersedes: "e",
      food: "Bread flour",
      food_id: "bread",
    }),
  ]);
});

const cup = {
  ...{ id: "e", food: "Flour", state: "", convention: "us_customary" },
  ...{ basis: "consumption", context: "level", source: "scale" },
  from_amount: { kind: "measured", value: "1", unit: "cup" },
  to_amount: { kind: "measured", value: "130", unit: "g" },
  ...{ certainty: "exact", provenance: "measured" },
};

test("a measurement counts in every recipe unless someone limits it", async () => {
  const user = userEvent.setup();
  request
    .mockResolvedValueOnce({ evidence: [cup] })
    .mockResolvedValueOnce({ candidates: [] });
  renderPanel(<MeasurementEvidencePanel />);
  await user.click(screen.getByText("Food measurement evidence"));
  expect(
    await screen.findByText(/Only in plans that name “level”/),
  ).toBeInTheDocument();
  expect(screen.queryByLabelText("Name in the plan")).not.toBeInTheDocument();
  await user.click(screen.getByLabelText("Only in plans that name it"));
  expect(screen.getByLabelText("Name in the plan")).toBeRequired();
});

test("one press makes a limited measurement count in every recipe", async () => {
  const user = userEvent.setup();
  request
    .mockResolvedValueOnce({ evidence: [cup] })
    .mockResolvedValueOnce({ candidates: [] })
    .mockResolvedValueOnce({ ...cup, id: "f", context: "" })
    .mockResolvedValueOnce({ evidence: [{ ...cup, id: "f", context: "" }] })
    .mockResolvedValueOnce({ candidates: [] });
  renderPanel(<MeasurementEvidencePanel />);
  await user.click(screen.getByText("Food measurement evidence"));
  await user.click(
    await screen.findByRole("button", { name: "Use in every recipe: Flour" }),
  );
  expect(request).toHaveBeenCalledWith(
    "/measurements/evidence",
    "POST",
    expect.objectContaining({ supersedes: "e", context: "" }),
  );
  await screen.findByText("Your weight of Flour counts in every recipe now.");
  await waitFor(() =>
    expect(
      screen.getByRole("list", { name: "Saved measurements" }),
    ).toHaveFocus(),
  );
  expect(
    screen.queryByRole("button", { name: /Use in every recipe/ }),
  ).not.toBeInTheDocument();
});

test.each([
  [
    "an accepted estimate counts in no recipe and says no more",
    [{ ...cup, provenance: "accepted_estimate", certainty: "estimated" }],
    "Flour · 1 cup = 130 g · estimated · scale · level",
  ],
  [
    "a second weight for every recipe would make each one unsure",
    [cup, { ...cup, id: "all", context: "", source: "Nan" }],
    /“level” · Another weight of this food counts in every recipe$/,
  ],
  [
    "a typed name is of the known food, which has a form",
    [
      { ...cup, food_id: "flour", form: "fresh" },
      { ...cup, id: "all", context: "", source: "Nan" },
    ],
    /“level” · Another weight of this food counts in every recipe$/,
  ],
])("%s", async (_, evidence, words) => {
  const user = userEvent.setup();
  request
    .mockResolvedValueOnce({ evidence })
    .mockResolvedValueOnce({ candidates: [] });
  renderPanel(<MeasurementEvidencePanel />);
  await user.click(screen.getByText("Food measurement evidence"));
  expect(await screen.findByText(words)).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /Use in every recipe/ }),
  ).not.toBeInTheDocument();
});

test("what one piece weighs does not stop a weight per cup", async () => {
  const user = userEvent.setup();
  const piece = {
    ...{ ...cup, id: "piece", context: "", unit_kind: "item" },
    from_amount: { kind: "measured", value: "1", unit: "each" },
  };
  request
    .mockResolvedValueOnce({ evidence: [cup, piece] })
    .mockResolvedValueOnce({ candidates: [] });
  renderPanel(<MeasurementEvidencePanel />);
  await user.click(screen.getByText("Food measurement evidence"));
  expect(
    await screen.findByRole("button", { name: /Use in every recipe/ }),
  ).toBeInTheDocument();
});

test("a measurement that someone else corrected is read again", async () => {
  const user = userEvent.setup();
  request
    .mockResolvedValueOnce({ evidence: [cup] })
    .mockResolvedValueOnce({ candidates: [] })
    .mockRejectedValueOnce(
      new RequestError("This measurement was corrected", 409, {
        code: "evidence_changed",
        message: "This measurement was corrected",
        stale: true,
      }),
    )
    .mockResolvedValueOnce({ evidence: [{ ...cup, id: "g", source: "Nan" }] })
    .mockResolvedValueOnce({ candidates: [] });
  renderPanel(<MeasurementEvidencePanel />);
  await user.click(screen.getByText("Food measurement evidence"));
  await user.click(
    await screen.findByRole("button", { name: "Use in every recipe: Flour" }),
  );
  expect(await screen.findByText(/Nan/)).toBeInTheDocument();
  expect(
    screen.getByText("This measurement was corrected"),
  ).toBeInTheDocument();
});
