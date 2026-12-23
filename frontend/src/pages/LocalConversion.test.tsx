import { describe, expect, it } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { server } from "../test/server";
import { makeQueryClient } from "../test/helpers";
import { LocalConversion } from "./LocalConversion";

describe("local conversion", () => {
  // The draft may have a pending queue request even if its provider was removed.

  it("shows the destination and material before testing and requesting a draft", async () => {
    const user = userEvent.setup();
    const calls: string[] = [];
    server.use(
      http.get("/api/conversion-drafts/1/local-ai/queue", () =>
        HttpResponse.json(null),
      ),
      http.get("/api/conversion-drafts/local-ai/providers", () => {
        calls.push("list");
        return HttpResponse.json([
          {
            name: "kitchen",
            endpoint: "http://127.0.0.1:11434",
            model: "cook",
          },
        ]);
      }),
      http.get("/api/conversion-drafts/1/local-ai/preview", () =>
        HttpResponse.json({
          endpoint: "http://127.0.0.1:11434",
          model: "cook",
          prompt: "Source: soup",
          token: "token",
        }),
      ),
      http.post(
        "/api/conversion-drafts/local-ai/providers/kitchen/test",
        () => {
          calls.push("test");
          return HttpResponse.json({ available: true });
        },
      ),
    );
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <LocalConversion
          draftId={1}
          draftRevision={1}
          onGenerate={async (provider) => {
            calls.push(provider);
          }}
        />
      </QueryClientProvider>,
    );
    expect(calls).toEqual([]);
    await user.click(
      screen.getByRole("button", { name: "Use a local provider" }),
    );
    await user.selectOptions(
      await screen.findByLabelText("Local provider"),
      "kitchen",
    );
    expect(await screen.findByLabelText("Material to send")).toHaveValue(
      "Source: soup",
    );
    expect(screen.getByText(/Destination.*127.0.0.1/)).toBeInTheDocument();
    const request = screen.getByRole("button", { name: "Request local draft" });
    expect(request).toBeDisabled();
    await user.click(
      screen.getByRole("button", { name: "Test local provider" }),
    );
    await screen.findByText("Local provider is available.");
    await user.click(request);
    expect(calls).toEqual(["list", "test", "kitchen"]);
  });

  it("keeps manual editing available when the provider fails", async () => {
    const user = userEvent.setup();
    server.use(
      http.get("/api/conversion-drafts/1/local-ai/queue", () =>
        HttpResponse.json(null),
      ),
      http.get("/api/conversion-drafts/local-ai/providers", () =>
        HttpResponse.json([
          {
            name: "kitchen",
            endpoint: "http://127.0.0.1:11434",
            model: "cook",
          },
        ]),
      ),
      http.get("/api/conversion-drafts/1/local-ai/preview", () =>
        HttpResponse.json({
          endpoint: "http://127.0.0.1:11434",
          model: "cook",
          prompt: "Soup",
          token: "token",
        }),
      ),
      http.post("/api/conversion-drafts/local-ai/providers/kitchen/test", () =>
        HttpResponse.json(
          { detail: "Local provider is unavailable. Continue manually." },
          { status: 503 },
        ),
      ),
    );
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <LocalConversion
          draftId={1}
          draftRevision={1}
          onGenerate={async () => {
            throw new Error("Unexpected request");
          }}
        />
      </QueryClientProvider>,
    );
    await user.click(
      screen.getByRole("button", { name: "Use a local provider" }),
    );
    await user.selectOptions(
      await screen.findByLabelText("Local provider"),
      "kitchen",
    );
    await user.click(
      screen.getByRole("button", { name: "Test local provider" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Continue manually",
    );
    expect(
      screen.getByRole("button", { name: "Request local draft" }),
    ).toBeDisabled();
  });

  it("keeps an unavailable request discardable after reopening", async () => {
    const user = userEvent.setup();
    let discarded = false;
    server.use(
      http.get("/api/conversion-drafts/local-ai/providers", () =>
        HttpResponse.json([]),
      ),
      http.get("/api/conversion-drafts/1/local-ai/queue", () =>
        HttpResponse.json(
          discarded ? null : { provider: "kitchen", status: "unavailable" },
        ),
      ),
      http.post("/api/conversion-drafts/1/local-ai/queue/discard", () => {
        discarded = true;
        return HttpResponse.json({ cancelled: false });
      }),
    );
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <LocalConversion
          draftId={1}
          draftRevision={1}
          onGenerate={async () => {}}
        />
      </QueryClientProvider>,
    );
    await user.click(
      screen.getByRole("button", { name: "Use a local provider" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("unavailable");
    await user.click(
      screen.getByRole("button", { name: "Discard local request" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByText(/Local request · kitchen/),
      ).not.toBeInTheDocument(),
    );
  });

  it("refreshes a completed request when the saved revision changes", async () => {
    const user = userEvent.setup();
    let status = "completed";
    server.use(
      http.get("/api/conversion-drafts/local-ai/providers", () =>
        HttpResponse.json([]),
      ),
      http.get("/api/conversion-drafts/1/local-ai/queue", () =>
        HttpResponse.json({ provider: "kitchen", status }),
      ),
    );
    const client = makeQueryClient();
    const component = (revision: number) => (
      <QueryClientProvider client={client}>
        <LocalConversion
          draftId={1}
          draftRevision={revision}
          onGenerate={async () => {}}
          onApply={async () => {}}
        />
      </QueryClientProvider>
    );
    const view = render(component(1));
    await user.click(
      screen.getByRole("button", { name: "Use a local provider" }),
    );
    expect(
      await screen.findByRole("button", { name: "Retrieve draft for review" }),
    ).toBeInTheDocument();
    status = "stale";
    view.rerender(component(2));
    expect(
      await screen.findByText(/The draft or provider changed/),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Retrieve draft for review" }),
    ).not.toBeInTheDocument();
  });
});
