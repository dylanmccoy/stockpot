import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test } from "vitest";
import { App } from "./App";
import { carbonara } from "./connections.fixture";
import { inTurn, lost, refuse, sent, serve } from "./fakeServer";

const PATH = "/recipes/soup";
const SAVE = "Save recipe";
const UNFINISHED = "Save with an unfinished diagram";
const unfit = refuse(422, {
  code: "diagram_does_not_fit",
  message: "The diagram does not fit",
});
const wrong = refuse(422, "Something else is wrong");
const stale = refuse(409, {
  code: "recipe_changed",
  message: "The recipe changed",
  current_revision: "soup2",
});
const soup = {
  id: "soup",
  revision_id: "soup1",
  number: 1,
  document: { ...carbonara(), title: "Soup" },
};
const saved = ({ document }: Record<string, unknown>) => ({
  ...soup,
  revision_id: "soup2",
  number: 2,
  document,
});

/** Lines that were pasted and not inserted yet. */
const pasted = document.createElement("div");
pasted.setAttribute("data-pasted-lines", "");
afterEach(() => pasted.remove());

type Path = {
  put: unknown[];
  reason?: string;
  get?: unknown;
  /** The buttons that are pressed. "open" and "close" are about pasted lines. */
  press: string[];
  /** Whether the diagram is finished, in each save that is sent. The last one closes the editor. */
  finished: boolean[];
};
const PATHS: Record<string, Path> = {
  "saved unfinished": {
    put: [unfit, saved],
    press: [SAVE, UNFINISHED],
    finished: [true, false],
  },
  "pasted lines are still open": {
    put: [unfit, saved],
    press: [SAVE, "open", UNFINISHED, "close", SAVE],
    finished: [true, true],
  },
  "a lost reply with a reason, then saved": {
    reason: "Less salt",
    put: [unfit, lost, saved],
    press: [SAVE, UNFINISHED, SAVE],
    finished: [true, false, false],
  },
  "a lost reply, then refused": {
    put: [unfit, lost, wrong, wrong, saved],
    press: [SAVE, UNFINISHED, SAVE, SAVE],
    finished: [true, false, false, true, true],
  },
  "refused for another reason": {
    put: [unfit, wrong, saved],
    press: [SAVE, UNFINISHED, SAVE],
    finished: [true, false, true],
  },
  "a lost reply, then saved": {
    put: [unfit, lost, saved],
    press: [SAVE, UNFINISHED, SAVE],
    finished: [true, false, false],
  },
  "someone else saved, and that cannot load": {
    put: [unfit, stale, saved],
    get: inTurn(soup, lost),
    press: [SAVE, UNFINISHED, SAVE],
    finished: [true, false, true],
  },
};

test.each(Object.keys(PATHS))("an unfinished diagram · %s", async (name) => {
  const { put, reason, get = soup, press, finished } = PATHS[name];
  window.history.replaceState(null, "", PATH + "/edit");
  const calls = serve({
    "GET /recipe-summaries": { recipes: [] },
    ["GET " + PATH]: get,
    ["PUT " + PATH]: inTurn(...put),
    "GET /preferences/interface": { version: 1, mode: "chef" },
    "GET /preferences/recipe-view": { version: 0, format: "traditional" },
  });
  render(<App />);
  fireEvent.change(await screen.findByLabelText("Title"), {
    target: { value: "Onion soup" },
  });
  if (reason)
    fireEvent.change(screen.getByLabelText(/^Revision reason/), {
      target: { value: reason },
    });
  for (const step of press) {
    if (step === "open") document.body.append(pasted);
    else if (step === "close") pasted.remove();
    else
      await userEvent.click(await screen.findByRole("button", { name: step }));
    await act(async () => {});
  }
  expect(
    sent(calls, "PUT " + PATH).map(
      ({ body }) =>
        (body.document as typeof soup.document).engineering!.complete,
    ),
  ).toEqual(finished);
  expect(window.location.pathname).toBe(PATH);
});

test("someone else saved, and that cannot load · it says that the recipe changed", async () => {
  window.history.replaceState(null, "", PATH + "/edit");
  serve({
    "GET /recipe-summaries": { recipes: [] },
    ["GET " + PATH]: inTurn(soup, lost),
    ["PUT " + PATH]: stale,
    "GET /preferences/recipe-view": { version: 0, format: "traditional" },
  });
  render(<App />);
  fireEvent.change(await screen.findByLabelText("Title"), {
    target: { value: "Onion soup" },
  });
  await userEvent.click(screen.getByRole("button", { name: SAVE }));
  expect(await screen.findByText("The recipe changed")).toBeVisible();
});
