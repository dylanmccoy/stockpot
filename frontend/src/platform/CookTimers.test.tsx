import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RequestError } from "./api";
import type { Part, Timer } from "./cookSessionApi";
import { clockTime, inWords } from "./cooking/time";
import { CookTimers } from "./CookTimers";
import type { Start } from "./cooking/StartTimer";
import { clearPrivateDrafts } from "./draftStorage";
import { NoAnswer, type Unanswered } from "./useCookSession";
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
  name: `Mash, ${i + 1} of 2`,
  plan: {
    document: {
      ingredients: [],
      steps: [],
      engineering: { actions: [{ id: "melt", label: "Melt" }] },
    },
  },
})) as unknown as Part[];

beforeEach(() => {
  found = [];
  sessionStorage.clear();
  sessionStorage.setItem("platform-token", "alice");
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(new Date(at("12:09:58")));
});
afterEach(() => void vi.useRealTimers());

function show(timers: Timer[], over: object = {}) {
  const change = vi.fn(async (_: Timer, _action: string) => {});
  const start = vi.fn<Start>(async (_, { settle }) => {
    settle(true);
    return true;
  });
  const panel = (now: Timer[]) => (
    <CookTimers
      timers={now}
      offset={0}
      parts={parts}
      change={change}
      start={start}
      cook="k"
      {...over}
    />
  );
  const view = renderPanel(panel(timers));
  return {
    change,
    start,
    user: userEvent.setup(),
    update: (now: Timer[]) => view.rerender(panel(now)),
    leave: view.unmount,
  };
}
const ATTEMPT = { operation_id: "op", version: 3, seen: null };
/** What was kept of each start as it was sent. */
let found: Array<Unanswered | undefined> = [];
const noAnswer: Start = async (_, { get, keep }) => {
  found.push(get());
  keep(ATTEMPT);
  throw new NoAnswer(new TypeError("Failed to fetch"));
};
const pass = (seconds: number) =>
  act(async () => void vi.advanceTimersByTime(seconds * 1000));
const button = (name: string) => screen.getByRole("button", { name });

test("an overdue timer says by how much until acknowledged", async () => {
  const { change, user, update } = show([timer()]);
  expect(screen.getByText("0:02")).toBeVisible();
  expect(button("Pause Boil")).toBeVisible();
  await pass(2);
  expect(screen.getByText("just now")).toBeVisible();
  await pass(120);
  expect(screen.getByText("2 min ago")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Pause|Cancel/ })).toBeNull();
  expect(change).not.toHaveBeenCalled();
  await user.click(button("Stop Boil"));
  expect(change).toHaveBeenCalledWith(timer(), "acknowledge");
  update([]);
  expect(screen.getByText("No timers.")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Timers" })).toHaveFocus();
});

test("timers read without color, and the bar alone announces the end", async () => {
  const linked = timer({
    id: "t2",
    label: "Melt",
    action: { action_id: "melt", scope_id: "two" },
    state: "paused",
    deadline_at: null,
    remaining_seconds: 4020,
  });
  show([timer(), linked]);
  expect(screen.getByText("1:07:00 · paused")).toBeVisible();
  expect(button("Resume Melt, Melt in Mash, 2 of 2")).toBeVisible();
  expect(button("Cancel this timer Melt, Melt in Mash, 2 of 2")).toBeVisible();
  const spoken = "[role=alert], [role=status], [aria-live]";
  await pass(2);
  expect(screen.getByText("Boil is done")).toBeVisible();
  expect(screen.getByText("just now")).toBeVisible();
  // The bar at the bottom of the screen says it aloud, and this must not say it again.
  expect(screen.queryByRole("alert")).toBeNull();
  await pass(65);
  expect(screen.getByText("1 min ago")).toBeVisible();
  for (const each of document.querySelectorAll(spoken))
    expect(each).toBeEmptyDOMElement();
});

test("a pause button keeps the focus while it changes, and is pressed once", async () => {
  let settle!: () => void;
  const change = vi.fn(
    () => new Promise<void>((resolve) => (settle = resolve)),
  );
  const { user, update } = show([timer()], { change });
  await user.dblClick(button("Pause Boil"));
  expect(change).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Sending…")).toBeVisible();
  update([timer({ state: "paused", deadline_at: null, remaining_seconds: 2 })]);
  await act(async () => settle());
  expect(button("Resume Boil")).toHaveFocus();
});

test("a timer that finishes keeps the focus of its cancel button in its row", async () => {
  const { user } = show([timer()]);
  act(() => button("Cancel this timer Boil").focus());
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
    "Melt (1 of 2) in Mash, 2 of 2",
    "Melt (2 of 2) in Mash, 2 of 2",
  ]);
});

test("a refused or unanswered start keeps the form and claims nothing", async () => {
  const start = vi
    .fn<Start>()
    .mockImplementationOnce(noAnswer)
    .mockImplementationOnce(async (_, { settle }) => {
      settle(false);
      throw new RequestError("Not of this cook", 422);
    })
    .mockImplementationOnce(async (_, { settle }) => {
      settle(true);
      return true;
    });
  const { user } = show([], { start });
  await user.click(screen.getByText("Start a timer"));
  const name = screen.getByLabelText("Timer name");
  await user.type(name, " Simmer ");
  await user.type(screen.getByLabelText("Minutes"), "1");
  await user.type(screen.getByLabelText("Seconds"), "30");
  await user.selectOptions(
    screen.getByLabelText("Step (optional)"),
    "Melt in Mash, 2 of 2",
  );
  const wanted = {
    label: "Simmer",
    duration_seconds: 90,
    action: { scope_id: "two", action_id: "melt" },
  };
  for (const text of ["The server gave no answer.", "Not of this cook"]) {
    await user.click(button("Start timer"));
    expect(await screen.findByRole("alert")).toHaveTextContent(text);
    expect(start).toHaveBeenLastCalledWith(wanted, expect.anything());
    expect(name).toHaveValue(" Simmer ");
    expect(screen.getByLabelText("Minutes")).toHaveValue("1");
    expect(screen.getByLabelText("Seconds")).toHaveValue("30");
    expect(screen.getByLabelText("Step (optional)")).toHaveDisplayValue(
      "Melt in Mash, 2 of 2",
    );
    expect(screen.getByText("No timers.")).toBeVisible();
  }
  await user.click(button("Start timer"));
  await waitFor(() => expect(name).toHaveValue(""));
  expect(name).toHaveFocus();
  expect(screen.queryByRole("alert")).toBeNull();
});

/** Types a timer of 90 seconds. */
async function type(user: ReturnType<typeof userEvent.setup>, step?: string) {
  await user.click(screen.getByText("Start a timer"));
  await user.type(screen.getByLabelText("Timer name"), "Simmer");
  await user.type(screen.getByLabelText("Seconds"), "90");
  if (step)
    await user.selectOptions(screen.getByLabelText("Step (optional)"), step);
}
const form = () =>
  ["Timer name", "Minutes", "Seconds", "Step (optional)"].map(
    (name) => screen.getByLabelText<HTMLInputElement>(name).value,
  );
const made = timer({ id: "t9", label: "Simmer", duration_seconds: 90 });

test("a kept step that is gone", async () => {
  const first = show([]);
  await type(first.user, "Melt in Mash, 2 of 2");
  first.leave();
  const back = show([]);
  expect(screen.getByLabelText("Timer name")).toBeVisible();
  expect(screen.getByLabelText("Step (optional)")).toHaveDisplayValue(
    "Melt in Mash, 2 of 2",
  );
  back.leave();
  // The cook follows a newer recipe by now, without that dish.
  const later = show([], { parts: parts.slice(0, 1) });
  expect(form()).toEqual(["Simmer", "", "90", ""]);
  expect(screen.getByLabelText("Step (optional)")).toHaveDisplayValue(
    "No step",
  );
  await later.user.click(button("Start timer"));
  expect(later.start.mock.calls[0][0]).toEqual({
    ...{ label: "Simmer", duration_seconds: 90, action: null },
  });
  await waitFor(() => expect(form()).toEqual(["", "", "", ""]));
});

test("an unanswered start is repeated after the page was left", async () => {
  const start = vi.fn<Start>().mockImplementation(noAnswer);
  const first = show([], { start });
  await type(first.user);
  await first.user.click(button("Start timer"));
  await screen.findByRole("alert");
  first.leave();
  const { user } = show([], { start });
  // Another one in between does not make the first one forgotten.
  const name = screen.getByLabelText("Timer name");
  await user.type(name, "!");
  await user.click(button("Start timer"));
  await screen.findByRole("alert");
  await user.type(name, "{Backspace}");
  await user.click(button("Start timer"));
  await waitFor(() => expect(start).toHaveBeenCalledTimes(3));
  expect(found).toEqual([undefined, undefined, ATTEMPT]);
});

test("a timer that started while the page was away", async () => {
  const first = show([timer()], { start: vi.fn<Start>(noAnswer) });
  await type(first.user);
  await first.user.click(button("Start timer"));
  await screen.findByRole("alert");
  // It shows up here.
  first.update([timer(), made]);
  expect(form()).toEqual(["", "", "", ""]);
  expect(screen.queryByRole("alert")).toBeNull();
  await first.user.type(screen.getByLabelText("Timer name"), "Simmer");
  await first.user.type(screen.getByLabelText("Seconds"), "90");
  await first.user.click(button("Start timer"));
  await screen.findByRole("alert");
  first.leave();
  // One like it that was there before is another one.
  const back = show([timer(), made]);
  expect(form()).toEqual(["Simmer", "", "90", ""]);
  back.leave();
  show([timer(), made, { ...made, id: "t10" }]);
  expect(form()).toEqual(["", "", "", ""]);
});

test("an answer that comes after the page was left", async () => {
  let answer = () => {};
  const start: Start = (_, { keep, settle }) => {
    keep(ATTEMPT);
    return new Promise((resolve) => {
      answer = () => {
        settle(true);
        resolve(false);
      };
    });
  };
  const first = show([], { start });
  await type(first.user);
  await first.user.click(button("Start timer"));
  first.leave();
  const back = show([]);
  expect(form()).toEqual(["Simmer", "", "90", ""]);
  await act(async () => answer());
  // The page that is open now reads the cook again and has nothing to start.
  back.update([]);
  expect(form()).toEqual(["", "", "", ""]);
});

test("another cook, another tab and nothing sent", async () => {
  const start = vi.fn<Start>().mockRejectedValue(new Error("No connection."));
  const first = show([], { start });
  await type(first.user);
  await first.user.click(button("Start timer"));
  expect(await screen.findByRole("alert")).toHaveTextContent("No connection.");
  // Nothing went out, so a timer like it is of somebody else.
  first.update([made]);
  expect(form()).toEqual(["Simmer", "", "90", ""]);
  first.leave();
  const other = show([], { cook: "other" });
  expect(form()).toEqual(["", "", "", ""]);
  expect(screen.getByLabelText("Timer name")).not.toBeVisible();
  other.leave();
  clearPrivateDrafts();
  show([]);
  expect(form()).toEqual(["", "", "", ""]);
});

test("a timer that starts late leaves the focus where the cook is by then", async () => {
  let answer!: (made: boolean) => void;
  const start: Start = (_, { settle }) =>
    new Promise((resolve) => {
      answer = (made) => {
        settle(made);
        resolve(made);
      };
    });
  const { user } = show([timer()], { start });
  await user.click(screen.getByText("Start a timer"));
  await user.type(screen.getByLabelText("Timer name"), "Simmer");
  await user.type(screen.getByLabelText("Minutes"), "1");
  await user.click(button("Start timer"));
  const pause = screen.getByRole("button", { name: /^Pause/ });
  pause.focus();
  await act(async () => answer(true));
  expect(screen.getByLabelText("Timer name")).toHaveValue("");
  expect(pause).toHaveFocus();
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
  expect(start.mock.calls[0][0]).toEqual({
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
