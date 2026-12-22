import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { CookReviewPanel } from "./CookReviewPanel";
import { request } from "./api";
import type * as Api from "./api";

vi.mock("./api", async (original) => ({
  ...(await original<typeof Api>()),
  request: vi.fn(),
}));
const review = {
  id: "review",
  revision_id: "revision",
  unresolved: [],
  rows: [
    {
      requirement_id: "flour",
      food: "Wheat flour",
      unit: "g",
      requested: "800",
      estimated: false,
      default_skip: false,
      included: true,
      status: "sufficient",
    },
  ],
};
const result = {
  id: "cook",
  revision_id: "revision",
  effects: [
    {
      requirement_id: "flour",
      food: "Wheat flour",
      unit: "g",
      requested: "800",
      actual: "800",
      reason: "Deducted",
      note: "",
    },
  ],
  rating: 4,
  feedback: "Good",
  discrepancies: "",
  retained: "",
};
beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.setItem("platform-token", "token");
});
test("review records feedback and resets fields for the next cook", async () => {
  vi.mocked(request)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce(review)
    .mockResolvedValueOnce(result)
    .mockResolvedValueOnce(review);
  const user = userEvent.setup();
  render(
    <CookReviewPanel
      recipeId="recipe"
      revision="revision"
      currentRevision="revision"
      version={0}
      choices={{ flour: ["choice", "food:flour"] }}
      disabled={false}
      onPropose={vi.fn()}
      onUnauthorized={vi.fn()}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Mark as cooked" }));
  await screen.findByLabelText("Feedback");
  await user.type(screen.getByLabelText("Feedback"), "Good");
  await user.selectOptions(screen.getByLabelText("Rating"), "4");
  await user.click(screen.getByLabelText("Deduct stock"));
  await user.click(screen.getByRole("button", { name: "Confirm cook" }));
  await screen.findByText("Cook recorded");
  await user.click(screen.getByRole("button", { name: "Close result" }));
  await user.click(screen.getByRole("button", { name: "Mark as cooked" }));
  await screen.findByLabelText("Feedback");
  expect(screen.getByLabelText("Feedback")).toHaveValue("");
  expect(screen.getByLabelText("Rating")).toHaveValue("");
  expect(screen.getByLabelText("Deduct stock")).toBeChecked();
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      "/recipes/recipe/cook-reviews",
      "POST",
      expect.objectContaining({ choices: { flour: ["choice", "food:flour"] } }),
    ),
  );
});

test("an archived recipe can resume its pinned review without starting a new cook", async () => {
  vi.mocked(request).mockResolvedValueOnce([]).mockResolvedValueOnce([review]);
  const user = userEvent.setup();
  render(
    <CookReviewPanel
      recipeId="recipe"
      revision="revision"
      currentRevision="revision"
      version={0}
      choices={{ flour: ["choice", "food:flour"] }}
      disabled
      onPropose={vi.fn()}
      onUnauthorized={vi.fn()}
    />,
  );
  const resume = await screen.findByRole("button", {
    name: "Resume cook review 1",
  });
  expect(screen.getByRole("button", { name: "Mark as cooked" })).toBeDisabled();
  await user.click(resume);
  expect(screen.getByLabelText("Actual requested amount (g)")).toHaveValue(
    "800",
  );
});

test("clears send empty string, results show before/after balances, and archived disables propose", async () => {
  const resultWithChanges = {
    ...result,
    revision_id: "revision",
    effects: [
      {
        ...result.effects[0],
        changes: [
          {
            id: "c1",
            unit: "g",
            before: "1000",
            after: "200",
            amount: "800",
            estimated: false,
          },
        ],
      },
    ],
  };
  const skippedReview = {
    id: "review-skip",
    revision_id: "revision",
    unresolved: [],
    rows: [{ ...review.rows[0], default_skip: true }],
  };
  vi.mocked(request)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([skippedReview])
    .mockResolvedValueOnce(resultWithChanges);
  const user = userEvent.setup();
  render(
    <CookReviewPanel
      recipeId="recipe"
      revision="revision"
      currentRevision="revision"
      version={0}
      choices={{ flour: ["choice", "food:flour"] }}
      disabled
      onPropose={vi.fn()}
      onUnauthorized={vi.fn()}
    />,
  );
  await user.click(
    await screen.findByRole("button", { name: "Resume cook review 1" }),
  );
  expect(screen.getByText(/Skipped by default/)).toBeInTheDocument();
  const amount = screen.getByLabelText("Actual requested amount (g)");
  await user.clear(amount);
  await user.click(screen.getByRole("button", { name: "Confirm cook" }));
  await screen.findByText(/1000 → 200 g/);
  expect(
    screen.getByRole("button", { name: "Propose a recipe revision" }),
  ).toBeDisabled();
  expect(request).toHaveBeenCalledWith(
    "/cooks",
    "POST",
    expect.objectContaining({
      edits: [expect.objectContaining({ requirement_id: "flour", amount: "" })],
    }),
  );
});

test("surfaces load error and 401 unauthorized", async () => {
  const onUnauthorized = vi.fn();
  vi.mocked(request)
    .mockRejectedValueOnce(
      Object.assign(new Error("Unauthorized"), { status: 401 }),
    )
    .mockResolvedValueOnce([]);
  render(
    <CookReviewPanel
      recipeId="recipe"
      revision="revision"
      currentRevision="revision"
      version={0}
      choices={{ flour: ["choice", "food:flour"] }}
      disabled={false}
      onPropose={vi.fn()}
      onUnauthorized={onUnauthorized}
    />,
  );
  await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1));
});

test("surfaces non-401 history load error", async () => {
  vi.mocked(request)
    .mockRejectedValueOnce(new Error("Network down"))
    .mockResolvedValueOnce([]);
  render(
    <CookReviewPanel
      recipeId="recipe"
      revision="revision"
      currentRevision="revision"
      version={0}
      choices={{ flour: ["choice", "food:flour"] }}
      disabled={false}
      onPropose={vi.fn()}
      onUnauthorized={vi.fn()}
    />,
  );
  expect(await screen.findByRole("alert")).toHaveTextContent("Network down");
});

test("a rounded amount left alone records the exact one", async () => {
  const cups = "473176473/1000000";
  const row = { ...review.rows[0], unit: "ml", requested: cups };
  vi.mocked(request)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce({ ...review, rows: [row] })
    .mockResolvedValueOnce({
      ...result,
      effects: [
        { ...result.effects[0], unit: "ml", requested: cups, actual: cups },
      ],
    });
  const user = userEvent.setup();
  render(
    <CookReviewPanel
      recipeId="recipe"
      revision="revision"
      currentRevision="revision"
      version={0}
      choices={{}}
      disabled={false}
      onUnauthorized={vi.fn()}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Mark as cooked" }));
  expect(
    await screen.findByLabelText("Actual requested amount (ml)"),
  ).toHaveValue("473");
  await user.click(screen.getByRole("button", { name: "Confirm cook" }));
  expect(
    await screen.findByText(/Requested 473 · Actual 473 ml/),
  ).toBeVisible();
  expect(request).toHaveBeenLastCalledWith(
    "/cooks",
    "POST",
    expect.objectContaining({
      edits: [expect.objectContaining({ amount: cups })],
    }),
  );
});
