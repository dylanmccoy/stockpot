import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { mealCompletionApi } from "../api/mealCompletion";
import { sendRecording } from "../api/recordingRetry";
import { ApiError } from "../lib/apiError";
import { RecordingRecovery } from "./RecordingRecovery";

vi.mock("../api/mealCompletion", () => ({
  mealCompletionApi: { record: vi.fn(), partial: vi.fn() },
}));

it("moves focus to the conflict alert when recovery is rejected", async () => {
  sessionStorage.clear();
  vi.mocked(mealCompletionApi.record)
    .mockRejectedValueOnce(new ApiError(0, "Network interrupted"))
    .mockRejectedValueOnce(new ApiError(409, "Session changed"));
  await expect(
    sendRecording(37, {
      kind: "full",
      body: { request_key: "test", revision: 1, deduct: true },
    }),
  ).rejects.toThrow("Network interrupted");
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <RecordingRecovery id={37} onRecovered={() => {}} />
    </QueryClientProvider>,
  );
  const button = screen.getByRole("button", { name: "Recover recording" });
  button.focus();
  fireEvent.click(button);
  await waitFor(() => expect(screen.getByRole("alert")).toHaveFocus());
  expect(screen.getByRole("alert")).toHaveTextContent("Session changed");
  client.clear();
});
