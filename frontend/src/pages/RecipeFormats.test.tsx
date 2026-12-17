import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { delay, http, HttpResponse } from "msw";
import { AuthContext } from "../auth/context";
import { ToastProvider } from "../components";
import { makeQueryClient } from "../test/helpers";
import { sampleRecipe } from "../test/handlers";
import { server } from "../test/server";
import RecipeDetail from "./RecipeDetail";
import type { FormatPreferences, RecipeActionRead } from "../types";

const action: RecipeActionRead = {
  batch_count: 1,
  mentions: [],
  label: "Mix flour",
  allocations: [],
  repair_needs: [],
  output_quantity: null,
  output_unit: null,
  output_name: null,
  input_step_ids: [],
  prerequisite_step_ids: [],
  ingredient_ids: [10],
  equipment: [],
  temperature: null,
  active_minutes: null,
  passive_minutes: null,
};
const structured = {
  ...sampleRecipe,
  step_actions: [action, null, null],
};

function Reader({ id = 1 }: { id?: number }) {
  const [client] = useState(makeQueryClient);
  return (
    <AuthContext.Provider
      value={{
        user: { id, username: "reader", created_at: "2026-01-01T00:00:00Z" },
        status: "authenticated",
        login: async () => {},
        register: async () => {},
        logout: async () => {},
      }}
    >
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/recipes/1"]}>
          <ToastProvider>
            <Routes>
              <Route path="/recipes/:id" element={<RecipeDetail />} />
            </Routes>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </AuthContext.Provider>
  );
}

describe("recipe presentation preferences", () => {
  it("remembers per-reader overrides and restores the default after reload", async () => {
    const prefs: Record<string, FormatPreferences> = {
      "1": { default_format: "engineering", recipe_overrides: {} },
      "2": { default_format: "traditional", recipe_overrides: {} },
    };
    let reader = "1";
    server.use(
      http.get("/api/recipes/:id", () => HttpResponse.json(structured)),
      http.get("/api/preferences/formats", () =>
        HttpResponse.json(prefs[reader]),
      ),
      http.put("/api/preferences/formats/recipes/:id", async ({ request }) => {
        const body = (await request.json()) as {
          format: "traditional" | "engineering";
        };
        prefs[reader].recipe_overrides[1] = body.format;
        return HttpResponse.json(prefs[reader]);
      }),
      http.delete("/api/preferences/formats/recipes/:id", () => {
        delete prefs[reader].recipe_overrides[1];
        return HttpResponse.json(prefs[reader]);
      }),
    );
    const user = userEvent.setup();
    const first = render(<Reader />);
    await screen.findByRole("table", { name: /engineering table/i });
    await user.click(screen.getByRole("button", { name: "Traditional" }));
    await waitFor(() =>
      expect(prefs["1"].recipe_overrides[1]).toBe("traditional"),
    );
    first.unmount();
    const reload = render(<Reader />);
    await screen.findByRole("heading", { name: "Ingredients" });
    await user.click(
      await screen.findByRole("button", {
        name: "Use default for this recipe",
      }),
    );
    await waitFor(() => expect(prefs["1"].recipe_overrides[1]).toBeUndefined());
    await screen.findByRole("table", { name: /engineering table/i });
    reload.unmount();
    reader = "2";
    render(<Reader id={2} />);
    await screen.findByRole("heading", { name: "Ingredients" });
    expect(prefs["2"].recipe_overrides[1]).toBeUndefined();
  });

  it("sets a personal default for other recipes", async () => {
    server.use(
      http.get("/api/recipes/:id", () => HttpResponse.json(structured)),
    );
    const user = userEvent.setup();
    const view = render(<Reader />);
    await screen.findByRole("button", { name: "Set as my default" });
    await user.click(screen.getByRole("button", { name: "Engineering" }));
    await screen.findByRole("button", { name: "Use default for this recipe" });
    await user.click(screen.getByRole("button", { name: "Set as my default" }));
    await waitFor(async () => {
      const response = await fetch("/api/preferences/formats");
      expect((await response.json()).default_format).toBe("engineering");
    });
    await user.click(
      screen.getByRole("button", { name: "Use default for this recipe" }),
    );
    await waitFor(async () => {
      const response = await fetch("/api/preferences/formats");
      expect((await response.json()).recipe_overrides[1]).toBeUndefined();
    });
    view.unmount();
    render(<Reader />);
    await screen.findByRole("table", { name: /engineering table/i });
  });

  it("keeps switching available when preferences cannot be loaded or saved", async () => {
    server.use(
      http.get("/api/recipes/:id", () => HttpResponse.json(structured)),
      http.get(
        "/api/preferences/formats",
        () => new HttpResponse(null, { status: 500 }),
      ),
    );
    const user = userEvent.setup();
    const view = render(<Reader />);
    await screen.findByText(/could not load format preferences/i);
    await user.click(screen.getByRole("button", { name: "Engineering" }));
    await screen.findByRole("table", { name: /engineering table/i });
    view.unmount();

    server.use(
      http.get("/api/preferences/formats", () =>
        HttpResponse.json({
          default_format: "traditional",
          recipe_overrides: {},
        }),
      ),
      http.put(
        "/api/preferences/formats/recipes/:id",
        () => new HttpResponse(null, { status: 500 }),
      ),
    );
    render(<Reader />);
    await screen.findByRole("button", { name: "Set as my default" });
    await user.click(screen.getByRole("button", { name: "Engineering" }));
    await screen.findByText(/could not save format preferences/i);
    expect(
      screen.getByRole("table", { name: /engineering table/i }),
    ).toBeVisible();
  });

  it("waits for the saved format before presenting a recipe", async () => {
    server.use(
      http.get("/api/recipes/:id", () => HttpResponse.json(structured)),
      http.get("/api/preferences/formats", async () => {
        await delay(150);
        return HttpResponse.json({
          default_format: "engineering",
          recipe_overrides: {},
        });
      }),
    );
    render(<Reader />);
    await screen.findByText(/loading format preferences/i);
    expect(screen.queryByRole("heading", { name: "Ingredients" })).toBeNull();
    await screen.findByRole("table", { name: /engineering table/i });
  });

  it("offers manual linking for a legacy recipe without rewriting it", async () => {
    server.use(
      http.get("/api/recipes/:id", () => HttpResponse.json(sampleRecipe)),
      http.get("/api/preferences/formats", () =>
        HttpResponse.json({
          default_format: "traditional",
          recipe_overrides: {},
        }),
      ),
      http.put("/api/preferences/formats/recipes/:id", () =>
        HttpResponse.json({
          default_format: "traditional",
          recipe_overrides: { 1: "engineering" },
        }),
      ),
    );
    render(<Reader />);
    await screen.findByRole("heading", { name: "Ingredients" });
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Engineering" }));
    expect(
      screen.getByRole("link", { name: /link steps manually/i }),
    ).toHaveAttribute("href", "/recipes/1/edit");
    expect(
      screen.getByRole("heading", { name: "Ingredients" }),
    ).toBeInTheDocument();
  });
});
