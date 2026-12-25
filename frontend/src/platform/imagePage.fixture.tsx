import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import { App } from "./App";
import { serve } from "./fakeServer";
import { image, words } from "./image.fixture";

export const ONE = "GET /image-sources/s";
export const TEXT = "GET /image-sources/s/transcript";
export const PICTURE = "GET /image-sources/s/image";
export const KEEP = "PATCH /image-sources/s/transcript";
export const APPROVE = "POST /image-sources/s/approve";
export const REASONS = "POST /image-sources/s/reasons";
export const REMOVE = "DELETE /image-sources/s";
export const ASK = "POST /image-sources/s/recognize";
export const ACCEPT = "POST /image-sources/s/recognize/accept";
const STILL = {
  review_reasons: [],
  reason_lines: {},
  doubt_ids: [],
  doubt_lines: {},
};

/** What jsdom lacks and these pages use. Call it before each test. */
export function drawing() {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width"),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  Object.assign(URL, {
    createObjectURL: vi.fn(() => "blob:page"),
    revokeObjectURL: vi.fn(),
  });
}

/** Opens the app on the image `s`, or at `at`, in chef mode unless told otherwise. */
export function visit(
  routes: Record<string, unknown> = {},
  { at = "/images/s", mode = "chef" } = {},
) {
  window.history.replaceState(null, "", at);
  const calls = serve({
    [ONE]: image(),
    [TEXT]: words(""),
    [PICTURE]: () => new Response("picture"),
    [REASONS]: STILL,
    "GET /image-sources": { image_sources: [] },
    "GET /preferences/interface": { version: 1, mode },
    "GET /preferences/recipe-view": { version: 0, format: "traditional" },
    "GET /recipe-summaries": { recipes: [] },
    ...routes,
  });
  return { calls, user: userEvent.setup(), ...render(<App />) };
}
export const button = (name: string | RegExp) =>
  screen.getByRole("button", { name });
export const press = (name: string | RegExp) => userEvent.click(button(name));
/** The box for the text, once the page is there. */
export const box = () => screen.findByLabelText("The text of the image");
export const title = (name: string) =>
  screen.findByRole("heading", { name, level: 1 });
/** Goes to another address inside the app. */
export const move = (path: string) =>
  act(async () => {
    window.history.pushState(null, "", path);
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
