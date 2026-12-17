import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { http, HttpResponse } from "msw";
import { server } from "../test/server";
import { makeQueryClient } from "../test/helpers";
import { ConversionReview } from "./ConversionDrafts";
import type { ConversionDraft } from "../types";

const draft: ConversionDraft = {
  id: 1,
  revision: 1,
  status: "review",
  source_recipe_id: null,
  source_updated_at: null,
  source_text: "Add remaining butter.",
  source_url: "https://example.org",
  attribution: "A cook",
  source_snapshot: null,
  conversion_metadata: { method: "manual", imports: 0 },
  proposal: { title: "Sauce", ingredients: ["butter"], steps: ["Add butter."] },
  flags: [
    {
      kind: "quantity",
      line: 1,
      text: "Add remaining butter.",
      question: "Confirm the quantity.",
    },
  ],
  reviewed_flags: [],
  recipe_id: null,
  validation_errors: [],
};

function renderReview() {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <MemoryRouter initialEntries={["/conversions/1"]}>
        <Routes>
          <Route path="/conversions/:id" element={<ConversionReview />} />
          <Route path="/recipes/:id" element={<p>Saved recipe</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("conversion review", () => {
  it("compares the source and saves corrections only after explicit approval", async () => {
    const user = userEvent.setup();
    const calls: string[] = [];
    let saved = draft;
    server.use(
      http.get("/api/conversion-drafts/1", () => HttpResponse.json(draft)),
      http.patch("/api/conversion-drafts/1", async ({ request }) => {
        const body = (await request.json()) as {
          proposal: Record<string, unknown>;
          reviewed_flags: number[];
        };
        calls.push("edit");
        saved = { ...draft, ...body, revision: 2 };
        return HttpResponse.json(saved);
      }),
      http.post("/api/conversion-drafts/1/approve", () => {
        calls.push("approve");
        return HttpResponse.json({
          ...saved,
          status: "approved",
          recipe_id: 7,
        });
      }),
    );
    renderReview();
    expect(
      await screen.findByText("A cook", { exact: false }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Approve recipe" }),
    ).toBeDisabled();
    await user.clear(screen.getByLabelText("Title"));
    await user.type(screen.getByLabelText("Title"), "Corrected sauce");
    await user.click(screen.getByRole("checkbox"));
    expect(calls).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Approve recipe" }));
    expect(await screen.findByText("Saved recipe")).toBeInTheDocument();
    expect(calls).toEqual(["edit", "approve"]);
    expect(saved.proposal.title).toBe("Corrected sauce");
  });

  it("keeps edits when an imported response fails", async () => {
    const user = userEvent.setup();
    server.use(
      http.get("/api/conversion-drafts/1", () => HttpResponse.json(draft)),
      http.patch("/api/conversion-drafts/1", async ({ request }) => {
        const body = (await request.json()) as {
          proposal: Record<string, unknown>;
        };
        return HttpResponse.json({ ...draft, ...body, revision: 2 });
      }),
      http.post("/api/conversion-drafts/1/import", () =>
        HttpResponse.json({ detail: "Import failed" }, { status: 422 }),
      ),
    );
    renderReview();
    await screen.findByLabelText("Title");
    await user.clear(screen.getByLabelText("Title"));
    await user.type(screen.getByLabelText("Title"), "My correction");
    await user.click(screen.getByLabelText("Import structured response JSON"));
    await user.paste('{"title":"Other"}');
    await user.click(screen.getByRole("button", { name: "Import or retry" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByLabelText("Title")).toHaveValue("My correction");
  });
});
