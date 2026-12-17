import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { server } from "../test/server";
import { makeQueryClient } from "../test/helpers";
import { HostedConversion } from "./HostedConversion";

describe("hosted conversion", () => {
  it("previews the destination and payload, and sends only after consent", async () => {
    const user = userEvent.setup();
    const requests: string[] = [];
    server.use(
      http.get("/api/conversion-drafts/hosted-ai/providers", () =>
        HttpResponse.json([
          {
            name: "cloud",
            endpoint: "https://example.org/v1/chat/completions",
            model: "cook",
          },
        ]),
      ),
      http.get("/api/conversion-drafts/1/hosted-ai/preview", () =>
        HttpResponse.json({
          endpoint: "https://example.org/v1/chat/completions",
          payload: {
            model: "cook",
            messages: [{ role: "user", content: "Soup" }],
          },
          token: "preview-token",
        }),
      ),
    );
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <HostedConversion
          draftId={1}
          onGenerate={async (provider, token) => {
            requests.push(provider, token);
          }}
        />
      </QueryClientProvider>,
    );
    expect(requests).toEqual([]);
    await user.click(
      screen.getByRole("button", { name: "Use a hosted provider" }),
    );
    await user.selectOptions(
      await screen.findByLabelText("Hosted provider"),
      "cloud",
    );
    expect(
      ((await screen.findByLabelText("Payload to send")) as HTMLTextAreaElement)
        .value,
    ).toContain("Soup");
    expect(screen.getByText(/Destination.*example.org/)).toBeInTheDocument();
    const submit = screen.getByRole("button", { name: "Request hosted draft" });
    expect(submit).toBeDisabled();
    await user.click(
      screen.getByLabelText(
        "I consent to send this payload to this destination",
      ),
    );
    await user.click(
      screen.getByRole("button", { name: "Cancel hosted request" }),
    );
    expect(requests).toEqual([]);
    await user.click(
      screen.getByRole("button", { name: "Use a hosted provider" }),
    );
    await user.selectOptions(
      await screen.findByLabelText("Hosted provider"),
      "cloud",
    );
    expect(
      screen.getByRole("button", { name: "Request hosted draft" }),
    ).toBeDisabled();
    await user.click(
      await screen.findByLabelText(
        "I consent to send this payload to this destination",
      ),
    );
    await user.click(
      screen.getByRole("button", { name: "Request hosted draft" }),
    );
    expect(requests).toEqual(["cloud", "preview-token"]);
  });
});
