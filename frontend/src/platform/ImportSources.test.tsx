import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { App } from "./App";
import { inTurn, refuse, sent, serve } from "./fakeServer";
import { imported } from "./review.fixture";

function visit(routes: Record<string, unknown> = {}) {
  window.history.replaceState(null, "", "/imports");
  const calls = serve(routes);
  return { calls, user: userEvent.setup(), ...render(<App />) };
}
const address = () => screen.findByLabelText("Public recipe URL");

test("a source imported before offers its earlier import", async () => {
  const item = imported();
  const { calls, user } = visit({
    "POST /imports/url": inTurn(
      refuse(409, {
        code: "imported_before",
        matches: [{ id: "early", title: "Soup", state: "approved" }],
        matches_truncated: true,
      }),
      refuse(422, {
        code: "invalid_request",
        message: "Part of this request is missing or not valid.",
        fields: [{ field: "url", message: "bad" }],
      }),
      item,
    ),
    "GET /imports/i": item,
    "GET /imports/i/check": { check: null, notes: null },
  });
  await user.type(await address(), "https://example.com/soup");
  const fetchUrl = screen.getByRole("button", { name: "Fetch URL for review" });
  await user.click(fetchUrl);
  expect(await screen.findByRole("link", { name: "Soup" })).toHaveAttribute(
    "href",
    "/imports/early",
  );
  expect(screen.getByText("Only the first 1 are shown.")).toBeVisible();
  await user.click(fetchUrl);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "URL import failed. Paste the page instead.",
  );
  await user.click(fetchUrl);
  await waitFor(() => expect(window.location.pathname).toBe("/imports/i"));
  // One key for one question, as nothing was made of it before.
  const keys = sent(calls, "POST /imports/url").map(
    ({ body }) => body.operation_id,
  );
  expect(new Set(keys).size).toBe(1);
});

test("a source still being read is never sent for the next person", async () => {
  const { calls, user } = visit();
  let finish: (bytes: ArrayBuffer) => void = () => {};
  // jsdom can neither read a blob nor hash one.
  const arrayBuffer = () => new Promise((resolve) => (finish = resolve));
  Object.assign(Blob.prototype, { arrayBuffer });
  await user.type(await screen.findByLabelText("Paste source"), "Alice’s soup");
  vi.stubGlobal("crypto", {
    subtle: { digest: async () => new ArrayBuffer(32) },
    randomUUID: () => "key",
  });
  await user.click(screen.getByRole("button", { name: "Capture for review" }));
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => finish(new ArrayBuffer(8)));
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(sent(calls, "POST /imports")).toEqual([]);
  delete (Blob.prototype as Partial<Blob>).arrayBuffer;
});

test("lists every import with its title and state, or says why not", async () => {
  const { user } = visit({
    "GET /imports": inTurn(refuse(503, "The database is busy."), {
      imports: [
        { id: "a", title: "Dal", state: "review" },
        { id: "b", title: "", state: "rejected" },
      ],
    }),
  });
  await user.click(await screen.findByRole("button", { name: "Try again" }));
  expect(
    (await screen.findByRole("link", { name: "Dal" })).closest("li"),
  ).toHaveTextContent("DalTo check");
  expect(
    screen.getByRole("link", { name: "Recipe without a name" }).closest("li"),
  ).toHaveTextContent("Rejected");
});
