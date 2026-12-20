import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { request } from "./api";
import type * as Api from "./api";
import { MeasurementEvidencePanel } from "./MeasurementEvidencePanel";

vi.mock("./api", async importOriginal => ({ ...await importOriginal<typeof Api>(), request: vi.fn() }));
beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.setItem("platform-token", "test");
});

test("records an estimate with provenance and permits an explicit correction", async () => {
  const user = userEvent.setup();
  const row = { id: "e", food: "Flour", state: "sifted", convention: "metric", basis: "consumption",
    context: "level", source: "scale", from_amount: { kind: "measured", value: "1", unit: "cup", approximate: false },
    to_amount: { kind: "measured", value: "120", unit: "g", approximate: false }, certainty: "estimated", provenance: "derived" };
  vi.mocked(request).mockResolvedValueOnce([row]).mockResolvedValueOnce([]).mockResolvedValueOnce(row)
    .mockResolvedValueOnce([]).mockResolvedValueOnce([]);
  render(<MeasurementEvidencePanel onUnauthorized={vi.fn()} />);
  await user.click(screen.getByRole("button", { name: "Food measurement evidence" }));
  await user.click(await screen.findByRole("button", { name: "Correct evidence" }));
  const form = screen.getByRole("group", { name: "Correct evidence" });
  expect(within(form).getByLabelText("Food")).toHaveValue("Flour");
  await user.click(within(form).getByRole("button", { name: "Save evidence" }));
  await waitFor(() => expect(request).toHaveBeenCalledWith("/measurements/evidence", "POST",
    expect.objectContaining({ supersedes: "e", provenance: "derived", certainty: "estimated" })));
  expect(await screen.findByText("Evidence saved.")).toBeInTheDocument();
});

test("accounting preferences are saved only after an explicit action", async () => {
  const user = userEvent.setup();
  vi.mocked(request).mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce({});
  render(<MeasurementEvidencePanel onUnauthorized={vi.fn()} />);
  await user.click(screen.getByRole("button", { name: "Food measurement evidence" }));
  await user.type(screen.getByLabelText("Accounting food"), "Flour");
  await user.type(screen.getByLabelText("Accounting unit"), "g");
  await user.click(screen.getByRole("button", { name: "Save accounting unit" }));
  expect(await screen.findByText("Accounting unit saved.")).toBeInTheDocument();
  expect(request).toHaveBeenLastCalledWith("/measurements/accounting", "POST",
    expect.objectContaining({ food: "Flour", unit: "g", basis: "consumption" }));
});

test("changes the household estimate policy only on explicit save", async () => {
  const user = userEvent.setup();
  vi.mocked(request).mockResolvedValueOnce({ enabled: false }).mockResolvedValueOnce({ enabled: true });
  render(<MeasurementEvidencePanel onUnauthorized={vi.fn()} />);
  await user.click(screen.getByRole("button", { name: "Household estimate policy" }));
  const checkbox = await screen.findByLabelText("Trust estimated deductions");
  await user.click(checkbox);
  expect(request).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Save estimate policy" }));
  expect(await screen.findByText("Estimate policy saved.")).toBeInTheDocument();
  expect(request).toHaveBeenLastCalledWith("/preferences/trusted-estimates", "POST",
    expect.objectContaining({ enabled: true }));
});
