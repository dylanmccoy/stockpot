import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RequestError } from "./api";
import type { Part, Timer } from "./cookSessionApi";
import { clockTime, inWords } from "./cooking/time";
import { CookTimers } from "./CookTimers";
import { NoAnswer } from "./useCookSession";
import { renderPanel } from "./fakeServer";

const at = (time: string) => `2026-12-23T${time}+00:00`;
const timer = (over: Partial<Timer> = {}): Timer => ({
  id: "t1",
  label: "Boil",
  step: null,
  action: null,
  duration_seconds: 600,
  state: "running",
  deadline_at: at("12:10:00"),
  remaining_seconds: null,
  ...over,
});
const parts = ["one", "two"].map((scope_id, i) => ({
  scope: { scope_id, dish_id: scope_id, batch_id: null, title: "Mash" },
  name: `Dish ${i + 1}: Mash`,
  plan: {
    document: {
      ingredients: [],
      steps: [],
      engineering: { actions: [{ id: "melt", label: "Melt" }] },
    },
  },
})) as unknown as Part[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(new Date(at("12:09:58")));
});
afterEach(() => void vi.useRealTimers());

function show(timers: Timer[], over: object = {}) {
  const change = vi.fn(async (_: Timer, _action: string) => {});
  const start = vi.fn(async (_: object) => true);
  const forget = vi.fn();
  const panel = (now: Timer[]) => (
    <CookTimers
      timers={now}
      offset={0}
      parts={parts}
      change={change}
      start={start}
      forget={forget}
      {...over}
    />
  );
  const view = renderPanel(panel(timers));
  return {
    change,
    start,
    forget,
    user: userEvent.setup(),
    update: (now: Timer[]) => view.rerender(panel(now)),
  };
}
const pass = (seconds: number) =>
  act(async () => void vi.advanceTimersByTime(seconds * 1000));
const button = (name: string) => screen.getByRole("button", { name });

test("an overdue timer says by how much until acknowledged", async () => {
  const { change, user, update } = show([timer()]);
  expect(screen.getByText("0:02 left")).toBeVisible();
  expect(button("Pause Boil")).toBeVisible();
  await pass(2);
  expect(screen.getByText("Finished · 0 seconds overdue")).toBeVisible();
  await pass(120);
  expect(screen.getByText("Finished · 2 minutes overdue")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Pause|Cancel/ })).toBeNull();
  expect(change).not.toHaveBeenCalled();
  await user.click(button("Stop Boil"));
  expect(change).toHaveBeenCalledWith(timer(), "acknowledge");
  update([]);
  expect(screen.getByText("No timers.")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Timers" })).toHaveFocus();
});

test("timers read without color and are announced once", async () => {
  const linked = timer({
    id: "t2",
    label: "Melt",
    action: { action_id: "melt", scope_id: "two" },
    state: "paused",
    deadline_at: null,
    remaining_seconds: 4020,
  });
  show([timer(), linked]);
  expect(screen.getByText("Paused with 1:07:00 left")).toBeVisible();
  expect(button("Resume Melt, Melt in Dish 2: Mash")).toBeVisible();
  expect(button("Cancel Melt, Melt in Dish 2: Mash")).toBeVisible();
  const spoken = "[role=alert], [role=status], [aria-live]";
  expect(document.querySelectorAll(spoken)).toHaveLength(0);
  await pass(2);
  const alert = screen.getByRole("alert");
  expect(alert).toHaveTextContent("Timer finished: Boil");
  const changes = vi.fn();
  const watch = new MutationObserver(changes);
  watch.observe(alert, { childList: true, characterData: true, subtree: true });
  await pass(65);
  expect(
    screen.getByText("Finished · 1 minute 5 seconds overdue"),
  ).toBeVisible();
  // The words that count up are outside the announcement, which stays as it was.
  expect(document.querySelectorAll(spoken)).toHaveLength(1);
  expect(screen.getByRole("alert")).toBe(alert);
  watch.takeRecords().forEach(changes);
  expect(changes).not.toHaveBeenCalled();
});

test("a pause button keeps the focus while it changes, and is pressed once", async () => {
  let settle!: () => void;
  const change = vi.fn(
    () => new Promise<void>((resolve) => (settle = resolve)),
  );
  const { user, update } = show([timer()], { change });
  await user.dblClick(button("Pause Boil"));
  expect(change).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("status")).toHaveTextContent("Sending…");
  update([timer({ state: "paused", deadline_at: null, remaining_seconds: 2 })]);
  await act(async () => settle());
  expect(button("Resume Boil")).toHaveFocus();
});

test("a timer that finishes keeps the focus of its cancel button in its row", async () => {
  const { user } = show([timer()]);
  act(() => button("Cancel Boil").focus());
  await pass(2);
  expect(screen.getByRole("listitem")).toHaveFocus();
  // A press meant for Cancel must not acknowledge it unseen.
  await user.tab();
  expect(button("Stop Boil")).toHaveFocus();
});

test("actions with one label are told apart", async () => {
  const melt = parts[1].plan.document.engineering!.actions[0];
  const plan = structuredClone(parts[1].plan);
  plan.document.engineering!.actions = [melt, { ...melt, id: "again" }];
  show([], { parts: [{ ...parts[1], plan }] });
  const names = within(screen.getByLabelText("Step (optional)"))
    .getAllByRole("option", { hidden: true })
    .map((option) => option.textContent);
  expect(names).toEqual([
    "No step",
    "Melt (1 of 2) in Dish 2: Mash",
    "Melt (2 of 2) in Dish 2: Mash",
  ]);
});

test("a refused or unanswered start keeps the form and claims nothing", async () => {
  const start = vi
    .fn<(timer: object) => Promise<boolean>>()
    .mockRejectedValueOnce(new NoAnswer(new TypeError("Failed to fetch")))
    .mockRejectedValueOnce(new RequestError("Not of this cook session", 422))
    .mockResolvedValueOnce(true);
  const { user } = show([], { start });
  await user.click(screen.getByText("Start a timer"));
  const name = screen.getByLabelText("Timer name");
  await user.type(name, " Simmer ");
  await user.type(screen.getByLabelText("Minutes"), "1");
  await user.type(screen.getByLabelText("Seconds"), "30");
  await user.selectOptions(
    screen.getByLabelText("Step (optional)"),
    "Melt in Dish 2: Mash",
  );
  const wanted = {
    label: "Simmer",
    duration_seconds: 90,
    action: { scope_id: "two", action_id: "melt" },
  };
  for (const text of [
    "The server gave no answer.",
    "Not of this cook session",
  ]) {
    await user.click(button("Start timer"));
    expect(await screen.findByRole("alert")).toHaveTextContent(text);
    expect(start).toHaveBeenLastCalledWith(wanted);
    expect(name).toHaveValue(" Simmer ");
    expect(screen.getByLabelText("Minutes")).toHaveValue("1");
    expect(screen.getByLabelText("Seconds")).toHaveValue("30");
    expect(screen.getByLabelText("Step (optional)")).toHaveDisplayValue(
      "Melt in Dish 2: Mash",
    );
    expect(screen.getByText("No timers.")).toBeVisible();
  }
  await user.click(button("Start timer"));
  await waitFor(() => expect(name).toHaveValue(""));
  expect(name).toHaveFocus();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a timer without a name or a length is not sent", async () => {
  const { start, user } = show([]);
  await user.click(screen.getByText("Start a timer"));
  const minutes = screen.getByLabelText("Minutes");
  for (const [label, length] of [
    ["", "5"],
    ["Boil", "{Backspace}"],
    ["", "1.5"],
    ["", "10081"],
  ]) {
    if (label) await user.type(screen.getByLabelText("Timer name"), label);
    await user.clear(minutes);
    await user.type(minutes, length);
    await user.click(button("Start timer"));
    expect(screen.getByRole("alert")).toHaveTextContent(/Name the timer/);
  }
  expect(start).not.toHaveBeenCalled();
  await user.clear(minutes);
  await user.type(minutes, "10080");
  await user.click(button("Start timer"));
  expect(start).toHaveBeenCalledWith({
    label: "Boil",
    duration_seconds: 604800,
    action: null,
  });
});

test("times read as a clock and in words", () => {
  expect([0, 59, 420, 3600, 604800].map(clockTime)).toEqual([
    "0:00",
    "0:59",
    "7:00",
    "1:00:00",
    "168:00:00",
  ]);
  expect([0, 1, 120, 3661].map(inWords)).toEqual([
    "0 seconds",
    "1 second",
    "2 minutes",
    "1 hour 1 minute 1 second",
  ]);
});
