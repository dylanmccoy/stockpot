import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, vi } from "vitest";
import { App } from "../App";
import { serve } from "../fakeServer";
import type { Item } from "./lines";
import { item as shown } from "./shopping.fixture";

/** An item as the server sends it. */
export const item = (...from: Parameters<typeof shown>): Item => {
  const { ticked: _, ...sent } = shown(...from);
  return sent;
};
export const list = (
  items: Item[],
  bought_items: Item[] = [],
  bought_items_truncated = false,
) => ({ items, bought_items, bought_items_truncated });
export const ticked = (one: Item): Item => ({
  ...one,
  version: one.version + 1,
  ticked_by: "alice",
  ticked_at: "2026-12-25T10:00:00Z",
});
export const LIST = "GET /shopping-list";
export const NO_OFFERS = { week: [], buy_soon: [], usual: [], buy_too: [] };
/** What the offers answer. `beforeEach` puts back none. */
export const offers = { reply: (): unknown => NO_OFFERS };
/** Opens the page with these routes. The offers are answered whatever day it is. */
export async function open(routes: Record<string, unknown>) {
  window.history.replaceState(null, "", "/shopping");
  const calls = serve(routes);
  const answer = globalThis.fetch;
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (!url.startsWith("/api/shopping-offers")) return answer(url, init);
    const reply = offers.reply();
    return Promise.resolve(
      reply instanceof Response
        ? reply.clone()
        : new Response(JSON.stringify(reply)),
    );
  });
  const view = render(<App />);
  return { calls, user: userEvent.setup(), ...view };
}
export const box = (title: string) =>
  screen.findByRole("checkbox", { name: "Tick " + title });
export const button = (name: string | RegExp) =>
  screen.getByRole("button", { name });
export const says = (words: string | RegExp) =>
  waitFor(() =>
    expect(
      screen
        .getAllByRole("dialog")
        .some((message) =>
          typeof words === "string"
            ? message.textContent?.includes(words)
            : words.test(message.textContent ?? ""),
        ),
    ).toBe(true),
  );
export const connect = (on: boolean) =>
  act(async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(on);
    window.dispatchEvent(new Event(on ? "online" : "offline"));
  });
/** The connection goes and returns, and then the list is read again. */
export const comeBack = async () => {
  await connect(false);
  await connect(true);
};
