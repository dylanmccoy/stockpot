import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { makeQueryClient } from "../test/helpers";
import { server } from "../test/server";
import { MealCompletionDialog } from "./MealCompletion";

describe("MealCompletionDialog", () => {
  it("invalidates prepared-stock and completion-review caches after recording a meal", async () => {
    sessionStorage.clear();
    const user = userEvent.setup();
    const onRecorded = vi.fn();
    let reviewCalls = 0;

    server.use(
      http.get("/api/cooking-sessions/11/completion", () => {
        reviewCalls += 1;
        return HttpResponse.json({
          session_id: 11,
          revision: 2,
          title: "Pasta dinner",
          dishes: [],
          availability: [],
          prepared: [
            {
              dish_title: "Pasta",
              key: "0:Sauce",
              title: "Tomato sauce",
              unit: "g",
              requested: 100,
              need_base: 100,
              have_base: 200,
              compatible: true,
              base_unit: "g",
              stock_id: 1,
            },
          ],
        });
      }),
      http.post("/api/cooking-sessions/11/completion", () =>
        HttpResponse.json({
          id: 9,
          session_id: 11,
          meal_id: null,
          title: "Pasta dinner",
          deducted: true,
          created_at: "2026-12-18T12:00:00Z",
          dishes: [],
          deductions: [],
          prepared_used: ["0:Sauce"],
          prepared: [],
        }),
      ),
    );

    const client = makeQueryClient();
    client.setQueryData(
      ["prepared-stock"],
      [
        {
          id: 1,
          recipe_id: 2,
          recipe_created_at: "2026-12-18T10:00:00Z",
          title: "Tomato sauce",
          unit: "g",
          unit_bucket: "mass",
          quantity_base: 200,
          quantity: 200,
        },
      ],
    );
    client.setQueryData(["inventory"], []);
    client.setQueryData(["meal-history"], []);
    client.setQueryData(["cooking-sessions"], []);
    client.setQueryData(["cooking-session", 11], { id: 11 });

    render(
      <QueryClientProvider client={client}>
        <MealCompletionDialog
          id={11}
          onClose={() => {}}
          onRecorded={onRecorded}
          onConflict={() => {}}
        />
      </QueryClientProvider>,
    );

    const confirm = await screen.findByRole("button", {
      name: "Confirm recording",
    });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    await waitFor(() => expect(onRecorded).toHaveBeenCalledTimes(1));

    expect(client.getQueryState(["inventory"])?.isInvalidated).toBe(true);
    expect(client.getQueryState(["meal-history"])?.isInvalidated).toBe(true);
    expect(client.getQueryState(["cooking-sessions"])?.isInvalidated).toBe(
      true,
    );
    expect(client.getQueryState(["cooking-session", 11])?.isInvalidated).toBe(
      true,
    );
    expect(client.getQueryState(["prepared-stock"])?.isInvalidated).toBe(true);
    await waitFor(() => expect(reviewCalls).toBe(2));
  });
});
