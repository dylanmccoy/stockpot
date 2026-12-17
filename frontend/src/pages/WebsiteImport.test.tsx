import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "../test/server";
import { makeQueryClient } from "../test/helpers";
import { ConversionStart } from "./ConversionDrafts";

function renderStart() {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <MemoryRouter initialEntries={["/conversions/new"]}>
        <Routes>
          <Route path="/conversions/new" element={<ConversionStart />} />
          <Route
            path="/conversions/9"
            element={<p>Review imported recipe</p>}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("website recipe import", () => {
  it("opens the review only after an explicit preview request", async () => {
    const user = userEvent.setup();
    const requests: unknown[] = [];
    server.use(
      http.get("/api/conversion-drafts", () => HttpResponse.json([])),
      http.post("/api/website-import/preview", async ({ request }) => {
        requests.push(await request.json());
        return HttpResponse.json({ id: 9 });
      }),
    );
    renderStart();
    await user.type(
      screen.getByLabelText("Public recipe URL"),
      "https://example.org/soup",
    );
    expect(requests).toEqual([]);
    await user.click(
      screen.getByRole("button", { name: "Preview website recipe" }),
    );
    expect(
      await screen.findByText("Review imported recipe"),
    ).toBeInTheDocument();
    expect(requests).toEqual([{ url: "https://example.org/soup" }]);
  });

  it("offers manual paste and retains the URL when import fails", async () => {
    const user = userEvent.setup();
    server.use(
      http.get("/api/conversion-drafts", () => HttpResponse.json([])),
      http.post("/api/website-import/preview", () =>
        HttpResponse.json(
          { detail: "No structured recipe was found." },
          { status: 422 },
        ),
      ),
    );
    renderStart();
    await user.type(
      screen.getByLabelText("Public recipe URL"),
      "https://example.org/soup",
    );
    await user.click(
      screen.getByRole("button", { name: "Preview website recipe" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Paste the source",
    );
    expect(screen.getByLabelText("Source URL")).toHaveValue(
      "https://example.org/soup",
    );
    expect(screen.getByLabelText("Source text")).toBeInTheDocument();
  });
});
