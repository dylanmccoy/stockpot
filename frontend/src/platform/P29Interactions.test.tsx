import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { QuickQuantity } from "./QuickQuantity";
import {
  clearPrivateDrafts,
  readPrivateDraft,
  writePrivateDraft,
} from "./draftStorage";
import { type Recipe } from "./api";
import { renderPanel, scripted } from "./fakeServer";

const request = scripted();
afterEach(() => {
  clearPrivateDrafts();
  sessionStorage.clear();
});

const recipe: Recipe = {
  id: "r",
  revision_id: "v1",
  number: 1,
  document: {
    version: 1,
    title: "Soup",
    ingredients: [],
    steps: [],
  },
};

test("private drafts require the same session and revision and clear on sign-out", () => {
  sessionStorage.setItem("platform-token", "alice");
  writePrivateDraft("recipe:r", "v1", "alice", { title: "Private" });
  expect(readPrivateDraft("recipe:r", "v1", "alice")?.value).toEqual({
    title: "Private",
  });
  sessionStorage.setItem("platform-token", "bob");
  expect(readPrivateDraft("recipe:r", "v1", "bob")).toBeNull();
  writePrivateDraft("recipe:r", "v1", "alice", { title: "Late" });
  sessionStorage.setItem("platform-token", "alice");
  expect(readPrivateDraft("recipe:r", "v2", "alice")?.revision).toBe("v1");
  clearPrivateDrafts();
  expect(readPrivateDraft("recipe:r", "v1", "alice")).toBeNull();
});

test("quick conversion is a separate keyboard control and retains original evidence", async () => {
  sessionStorage.setItem("platform-token", "alice");
  request.mockResolvedValue({
    lines: {
      i: [
        {
          id: "c",
          food: "Milk",
          text: "250 ml",
          units: ["ml"],
          estimated: true,
          resolution: { status: "estimated", reason: "Regional cup" },
        },
      ],
    },
  });
  const line = {
    id: "i",
    text: "1 cup milk",
    interpretation: {
      requirements: [
        {
          optional: false,
          divided: false,
          choices: [
            {
              food: "Milk",
              amount: {
                kind: "measured" as const,
                value: "1",
                min: null,
                max: null,
                unit: "cup",
                approximate: false,
              },
              package: null,
              size: null,
              preparation: [],
              form_constraint: null,
              purpose: null,
              notes: null,
            },
          ],
        },
      ],
      unresolved: [],
    },
  };
  const user = userEvent.setup();
  renderPanel(
    <QuickQuantity line={line} index={0} recipe={recipe} onRefresh={vi.fn()} />,
  );
  await user.tab();
  await user.keyboard("{Enter}");
  expect(await screen.findByText("Milk · Approximately 250 ml")).toBeVisible();
  expect(screen.getByText("Original · 1 cup milk")).toBeVisible();
  expect(screen.getByLabelText("Quick display units")).toHaveFocus();
  await user.selectOptions(
    screen.getByLabelText("Quick display units"),
    "metric",
  );
  await waitFor(() =>
    expect(request).toHaveBeenLastCalledWith(
      "/recipes/r/measurements",
      "POST",
      expect.objectContaining({ mode: "metric", base_revision: "v1" }),
    ),
  );
  expect(screen.getByText(/Measurement evidence/)).toBeVisible();
});

test("closing quantity details with Escape returns focus to the quantity control", async () => {
  sessionStorage.setItem("platform-token", "alice");
  request.mockResolvedValue({
    lines: {
      i: [
        {
          id: "c",
          food: "Milk",
          text: "250 ml",
          units: ["ml"],
          estimated: false,
        },
      ],
    },
  });
  const line = {
    id: "i",
    text: "1 cup milk",
    interpretation: {
      requirements: [
        {
          optional: false,
          divided: false,
          choices: [
            {
              food: "Milk",
              amount: {
                kind: "measured" as const,
                value: "1",
                min: null,
                max: null,
                unit: "cup",
                approximate: false,
              },
              package: null,
              size: null,
              preparation: [],
              form_constraint: null,
              purpose: null,
              notes: null,
            },
          ],
        },
      ],
      unresolved: [],
    },
  };
  const user = userEvent.setup();
  renderPanel(
    <QuickQuantity line={line} index={0} recipe={recipe} onRefresh={vi.fn()} />,
  );
  const control = screen.getByRole("button", {
    name: /Convert quantity for 1 cup milk \(ingredient 1\)$/,
  });
  await user.click(control);
  expect(await screen.findByText("Milk · 250 ml")).toBeVisible();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(control).toHaveFocus());
  expect(screen.queryByText("Milk · 250 ml")).toBeNull();
});

test("a second Escape after closing quantity details leaves it closed", async () => {
  sessionStorage.setItem("platform-token", "alice");
  request.mockResolvedValue({
    lines: {
      i: [
        {
          id: "c",
          food: "Milk",
          text: "250 ml",
          units: ["ml"],
          estimated: false,
        },
      ],
    },
  });
  const line = {
    id: "i",
    text: "1 cup milk",
    interpretation: {
      requirements: [
        {
          optional: false,
          divided: false,
          choices: [
            {
              food: "Milk",
              amount: {
                kind: "measured" as const,
                value: "1",
                min: null,
                max: null,
                unit: "cup",
                approximate: false,
              },
              package: null,
              size: null,
              preparation: [],
              form_constraint: null,
              purpose: null,
              notes: null,
            },
          ],
        },
      ],
      unresolved: [],
    },
  };
  const user = userEvent.setup();
  renderPanel(
    <QuickQuantity line={line} index={0} recipe={recipe} onRefresh={vi.fn()} />,
  );
  const control = screen.getByRole("button", {
    name: /Convert quantity for 1 cup milk \(ingredient 1\)$/,
  });
  await user.click(control);
  expect(await screen.findByText("Milk · 250 ml")).toBeVisible();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(control).toHaveFocus());
  expect(screen.queryByText("Milk · 250 ml")).toBeNull();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(control).toHaveFocus());
  expect(screen.queryByText("Milk · 250 ml")).toBeNull();
});

test("a late conversion from a previous session does not update the current one", async () => {
  sessionStorage.setItem("platform-token", "alice");
  let resolveConversion!: (value: unknown) => void;
  request.mockImplementation(
    () =>
      new Promise((resolve) => {
        resolveConversion = resolve;
      }),
  );
  const line = {
    id: "i",
    text: "1 cup milk",
    interpretation: {
      requirements: [
        {
          optional: false,
          divided: false,
          choices: [
            {
              food: "Milk",
              amount: {
                kind: "measured" as const,
                value: "1",
                min: null,
                max: null,
                unit: "cup",
                approximate: false,
              },
              package: null,
              size: null,
              preparation: [],
              form_constraint: null,
              purpose: null,
              notes: null,
            },
          ],
        },
      ],
      unresolved: [],
    },
  };
  const user = userEvent.setup();
  renderPanel(
    <QuickQuantity line={line} index={0} recipe={recipe} onRefresh={vi.fn()} />,
  );
  await user.click(
    screen.getByRole("button", {
      name: /Convert quantity for 1 cup milk \(ingredient 1\)$/,
    }),
  );
  sessionStorage.setItem("platform-token", "bob");
  resolveConversion({
    lines: {
      i: [
        {
          id: "c",
          food: "Milk",
          text: "250 ml",
          units: ["ml"],
          estimated: false,
        },
      ],
    },
  });
  await new Promise((r) => setTimeout(r, 0));
  expect(screen.queryByText("Milk · 250 ml")).toBeNull();
});
