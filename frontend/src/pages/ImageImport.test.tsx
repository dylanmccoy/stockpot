import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "../test/server";
import { makeQueryClient } from "../test/helpers";
import { ImageImport } from "./ImageImport";

function renderImport() {
  const client = makeQueryClient();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Link to="/other">Other page</Link>
        <Routes>
          <Route path="/" element={<ImageImport />} />
          <Route path="/conversions/7" element={<p>Image review</p>} />
          <Route path="/other" element={<p>Other destination</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}

describe("image import", () => {
  it("rejects unsupported files before submission", async () => {
    const user = userEvent.setup({ applyAccept: false });
    renderImport();
    await user.upload(
      screen.getByLabelText("Recipe image"),
      new File(["pdf"], "book.pdf", { type: "application/pdf" }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("PNG, JPEG or WebP");
    expect(
      screen.getByRole("button", { name: "Preview image recipe" }),
    ).toBeDisabled();
  });

  it("does not navigate away after leaving a pending recognition request", async () => {
    const user = userEvent.setup();
    let release: () => void = () => {};
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    let responseReceived: () => void = () => {};
    const received = new Promise<void>((resolve) => {
      responseReceived = resolve;
    });
    const listener = () => responseReceived();
    server.events.on("response:mocked", listener);
    server.use(
      http.post("/api/image-import/preview", async () => {
        await pending;
        return HttpResponse.json({ id: 7 });
      }),
    );
    try {
      const client = renderImport();
      await user.upload(
        screen.getByLabelText("Recipe image"),
        new File(["image"], "soup.png", { type: "image/png" }),
      );
      await screen.findByAltText("Selected recipe source");
      await user.click(
        screen.getByRole("button", { name: "Preview image recipe" }),
      );
      await screen.findByRole("status");
      await user.click(screen.getByRole("link", { name: "Other page" }));
      expect(screen.getByText("Other destination")).toBeInTheDocument();
      await act(async () => {
        release();
        await received;
      });
      await waitFor(() => expect(client.isMutating()).toBe(0));
      expect(screen.getByText("Other destination")).toBeInTheDocument();
      expect(screen.queryByText("Image review")).not.toBeInTheDocument();
    } finally {
      server.events.removeListener("response:mocked", listener);
    }
  });

  it("keeps the image and transcription after recognition fails and retries explicitly", async () => {
    const user = userEvent.setup();
    const calls: unknown[] = [];
    server.use(
      http.post("/api/image-import/preview", async ({ request }) => {
        const body = (await request.json()) as { source_text?: string };
        calls.push(body);
        return body.source_text
          ? HttpResponse.json({ id: 7 })
          : HttpResponse.json(
              { detail: "Local recognition is unavailable." },
              { status: 422 },
            );
      }),
    );
    renderImport();
    await user.upload(
      screen.getByLabelText("Recipe image"),
      new File(["image"], "soup.png", { type: "image/png" }),
    );
    expect(
      await screen.findByAltText("Selected recipe source"),
    ).toBeInTheDocument();
    expect(calls).toHaveLength(0);
    await user.click(
      screen.getByRole("button", { name: "Preview image recipe" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("unavailable");
    await user.type(
      screen.getByLabelText("Manual transcription (optional)"),
      "Soup",
    );
    await user.click(
      screen.getByRole("button", { name: "Preview image recipe" }),
    );
    expect(await screen.findByText("Image review")).toBeInTheDocument();
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toMatchObject({
      filename: "soup.png",
      source_text: "Soup",
    });
  });
});
