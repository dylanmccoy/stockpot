import { createRef } from "react";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { RequestError, type Recipe } from "./api";
import { renderPanel, scripted } from "./fakeServer";
import { MeasurementPanel, type MeasurementHandle } from "./MeasurementPanel";

const request = scripted();
const recipe: Recipe = {
  id: "recipe",
  revision_id: "revision",
  number: 1,
  document: {
    version: 1,
    title: "Milk",
    steps: [],
    ingredients: [{ id: "line", text: "1 cup milk" }],
  },
};
const result = {
  version: "v1",
  convention: "metric",
  basis: "source",
  lines: {
    line: [
      {
        id: "choice",
        food: "Milk",
        requirement_id: "req",
        optional: false,
        text: "250 ml",
        units: ["ml", "cup"],
        estimated: false,
      },
    ],
  },
};
beforeEach(() => {
  request.mockResolvedValueOnce({ mode: "original" });
  sessionStorage.setItem("platform-token", "test");
});

test("inline conversion pins the displayed revision and focuses its result", async () => {
  request.mockResolvedValueOnce(result).mockResolvedValueOnce(result);
  const ref = createRef<MeasurementHandle>();
  renderPanel(
    <MeasurementPanel recipe={recipe} panelRef={ref} onRefresh={vi.fn()} />,
  );
  act(() => ref.current?.openLine("line"));
  await waitFor(() =>
    expect(
      screen.getByLabelText("Unit for Milk 250 ml (ingredient 1, choice 1)"),
    ).toHaveFocus(),
  );
  expect(request).toHaveBeenCalledWith(
    "/recipes/recipe/measurements",
    "POST",
    expect.objectContaining({ base_revision: "revision" }),
  );
  expect(
    screen.getByLabelText("Unit for Milk 250 ml (ingredient 1, choice 1)"),
  ).toBeInTheDocument();
  screen.getByRole("button", { name: "Update measurements" }).focus();
  act(() => ref.current?.openLine("line"));
  await waitFor(() =>
    expect(
      screen.getByLabelText("Unit for Milk 250 ml (ingredient 1, choice 1)"),
    ).toHaveFocus(),
  );
});

test("failed preference loads cannot overwrite a saved preference", async () => {
  const user = userEvent.setup();
  request
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce({ mode: "metric" })
    .mockResolvedValueOnce({ mode: "us" });
  renderPanel(<MeasurementPanel recipe={recipe} onRefresh={vi.fn()} />);
  await user.selectOptions(screen.getByLabelText("Display units"), "personal");
  expect(await screen.findByRole("alert")).toHaveTextContent("Offline");
  expect(
    screen.getByRole("button", { name: "Remember personal units" }),
  ).toBeDisabled();
  await user.click(
    screen.getByRole("button", { name: "Retry loading personal units" }),
  );
  await waitFor(() =>
    expect(screen.getByLabelText("Personal units for this view")).toHaveValue(
      "metric",
    ),
  );
  await user.selectOptions(
    screen.getByLabelText("Personal units for this view"),
    "us",
  );
  await user.click(
    screen.getByRole("button", { name: "Remember personal units" }),
  );
  expect(await screen.findByText("Personal units saved.")).toBeInTheDocument();
});

test("stale conversions clear results and offer a recipe refresh", async () => {
  const user = userEvent.setup(),
    refresh = vi.fn();
  request
    .mockResolvedValueOnce(result)
    .mockRejectedValueOnce(
      new RequestError("This recipe changed.", 409, { code: "recipe_changed" }),
    );
  renderPanel(<MeasurementPanel recipe={recipe} onRefresh={refresh} />);
  await user.click(screen.getByRole("button", { name: "Update measurements" }));
  expect(await screen.findByText("250 ml")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Update measurements" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This recipe changed.",
  );
  expect(screen.queryByText("250 ml")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Refresh recipe" }));
  expect(refresh).toHaveBeenCalledOnce();
});

test("saves weight-first as a personal display preference", async () => {
  const user = userEvent.setup();
  request
    .mockResolvedValueOnce({ mode: "original" })
    .mockResolvedValueOnce({ mode: "weight_first" });
  renderPanel(<MeasurementPanel recipe={recipe} onRefresh={vi.fn()} />);
  await user.selectOptions(screen.getByLabelText("Display units"), "personal");
  await user.selectOptions(
    await screen.findByLabelText("Personal units for this view"),
    "weight_first",
  );
  await user.click(
    screen.getByRole("button", { name: "Remember personal units" }),
  );
  expect(await screen.findByText("Personal units saved.")).toBeInTheDocument();
  expect(request).toHaveBeenLastCalledWith(
    "/preferences/display",
    "POST",
    expect.objectContaining({ mode: "weight_first" }),
  );
});

test("a late display 401 cannot sign out the replacement revision", async () => {
  const user = userEvent.setup();
  let reject!: (error: Error) => void;
  request
    .mockReturnValueOnce(
      new Promise((_, fail) => {
        reject = fail;
      }),
    )
    .mockResolvedValueOnce({ mode: "original" });
  const panel = (revision: string) => (
    <MeasurementPanel
      key={revision}
      recipe={{ ...recipe, revision_id: revision }}
      onRefresh={vi.fn()}
    />
  );
  const view = renderPanel(panel("first"));
  await user.click(screen.getByRole("button", { name: "Update measurements" }));
  view.rerender(panel("second"));
  await act(async () => reject(new RequestError("Sign in required", 401)));
  expect(view.signOut).not.toHaveBeenCalled();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
