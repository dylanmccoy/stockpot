import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { DinnerTime } from "./DinnerTime";
import { held, inTurn, lost, refuse, sent, serve } from "./fakeServer";
import { VisitProvider } from "./pages/visit";
import { startSignIn } from "./signIn";

const HOUSEHOLD = "/preferences/household";
const at = (version: number, dinner_at: string) => ({ version, dinner_at });
const taken = refuse(409, {
  code: "household_settings_changed",
  message: "The household settings changed",
});

function open(get: unknown, put: unknown) {
  const calls = serve({ ["GET " + HOUSEHOLD]: get, ["PUT " + HOUSEHOLD]: put });
  const { unmount } = render(
    <VisitProvider signOut={vi.fn()}>
      <DinnerTime />
    </VisitProvider>,
  );
  return { calls, unmount };
}
const field = () => screen.findByLabelText("We eat at");
const type = async (time: string) =>
  fireEvent.change(await field(), { target: { value: time } });
const save = () =>
  userEvent.click(screen.getByRole("button", { name: "Save dinner time" }));
const says = () =>
  [...document.querySelectorAll("[role=status], [role=alert]")]
    .map((node) => node.textContent)
    .filter(Boolean)
    .join(" | ");

const UNKNOWN = /^The app does not know whether this was saved/;
const CARD = (time: string) => new RegExp("^Someone changed it to " + time);
const NO_TIME =
  /^Someone changed the dinner time, so yours was not saved\. The new time could not load\./;

/** Every time that is typed is saved with a press. `reload` opens the page again after the first. */
type Path = {
  get: unknown[];
  put: unknown[];
  typed: Array<string | null>;
  reload?: boolean;
  sent: string[];
  says: RegExp;
  field: string;
};
const PATHS: Record<string, Path> = {
  "a refusal whose new time cannot load": {
    get: [at(3, "18:30"), lost],
    put: [taken],
    typed: ["18:00"],
    sent: ["3 18:00"],
    says: NO_TIME,
    field: "18:00",
  },
  "a refusal by someone who chose the same": {
    get: [at(3, "18:30"), at(4, "18:00")],
    put: [taken],
    typed: ["18:00"],
    sent: ["3 18:00"],
    says: /^Someone already changed it to 6:00 PM\.$/,
    field: "18:00",
  },
  "a lost reply, another time, and a refusal of that": {
    get: [at(3, "18:30"), lost],
    put: [lost, at(4, "19:15"), taken],
    typed: ["19:15", "20:00"],
    sent: ["3 19:15", "3 19:15", "4 20:00"],
    says: NO_TIME,
    field: "20:00",
  },
  "a lost reply, another time, and the first is refused": {
    get: [at(3, "18:30"), at(4, "21:00")],
    put: [lost, taken],
    typed: ["19:15", "20:00"],
    sent: ["3 19:15", "3 19:15", "3 20:00"],
    says: CARD("9:00 PM"),
    field: "20:00",
  },
  "a reload that saves it": {
    reload: true,
    get: [at(4, "19:15")],
    put: [lost, at(4, "19:15")],
    typed: ["19:15"],
    sent: ["3 19:15", "3 19:15"],
    says: /^Saved\.$/,
    field: "19:15",
  },
  "a reload after someone else saved too": {
    reload: true,
    get: [at(5, "20:00")],
    put: [lost, at(4, "19:15")],
    typed: ["19:15"],
    sent: ["3 19:15", "3 19:15"],
    says: CARD("8:00 PM"),
    field: "19:15",
  },
  "a reload and a second lost reply": {
    reload: true,
    get: [at(4, "19:15")],
    put: [lost, lost, lost],
    typed: ["19:15", "20:00"],
    sent: ["3 19:15", "3 19:15", "3 19:15"],
    says: UNKNOWN,
    field: "20:00",
  },
  "a reload, a second lost reply and another time": {
    reload: true,
    get: [at(4, "19:15"), at(5, "20:00")],
    put: [lost, lost, at(4, "19:15"), at(5, "20:00")],
    typed: ["19:15", "20:00"],
    sent: ["3 19:15", "3 19:15", "3 19:15", "4 20:00"],
    says: /^Saved\.$/,
    field: "20:00",
  },
  "a reload, a second lost reply and someone else since": {
    reload: true,
    get: [at(4, "19:15"), at(5, "20:00")],
    put: [lost, lost, at(4, "19:15")],
    typed: ["19:15", null],
    sent: ["3 19:15", "3 19:15", "3 19:15"],
    says: /^7:15 PM was saved\. Then someone changed it to 8:00 PM\.$/,
    field: "20:00",
  },
};

test.each(Object.keys(PATHS))("the dinner time after %s", async (name) => {
  const path = PATHS[name];
  startSignIn("alice");
  const put = inTurn(...path.put);
  const get = inTurn(...path.get);
  let { calls, unmount } = open(path.reload ? at(3, "18:30") : get, put);
  const puts = () =>
    sent(calls, "PUT " + HOUSEHOLD).map(({ body }) => {
      const { version, dinner_at } = body as ReturnType<typeof at>;
      return version + " " + dinner_at;
    });
  let before: string[] = [];
  for (const [n, time] of path.typed.entries()) {
    if (time) await type(time);
    await save();
    const more = n + 1 < path.typed.length;
    if (more || (!n && path.reload))
      await waitFor(() => expect(says()).toMatch(UNKNOWN));
    if (!n && path.reload) {
      before = puts();
      unmount();
      ({ calls, unmount } = open(get, put));
      await field();
      if (more) await waitFor(() => expect(says()).toMatch(UNKNOWN));
    }
  }
  await waitFor(() => expect(says()).toMatch(path.says));
  expect([...before, ...puts()]).toEqual(path.sent);
  expect(await field()).toHaveValue(path.field);
});

test("a refusal whose new time cannot load can be tried again", async () => {
  startSignIn("alice");
  open(inTurn(at(3, "18:30"), lost, at(4, "19:15")), taken);
  await type("18:00");
  await save();
  await waitFor(() => expect(says()).toMatch(NO_TIME));
  await type("18:30");
  expect(says()).toMatch(NO_TIME);
  await save();
  // Nothing typed is left to choose from.
  await waitFor(() =>
    expect(says()).toBe("Someone already changed it to 7:15 PM."),
  );
  expect(await field()).toHaveValue("19:15");
});

test.each([false, true])(
  "the focus after a repeated save on a reloaded page, busy elsewhere: %s",
  async (elsewhere) => {
    startSignIn("alice");
    const slow = held();
    const put = inTurn(lost, lost, slow.route);
    const { unmount } = open(at(3, "18:30"), put);
    await type("19:15");
    await save();
    await waitFor(() => expect(says()).toMatch(UNKNOWN));
    unmount();
    open(at(4, "19:15"), put);
    await field();
    await waitFor(() => expect(says()).toMatch(UNKNOWN));
    await save();
    // What was typed stays on screen while the last change is checked.
    expect(await field()).toHaveValue("19:15");
    const other = document.body.appendChild(document.createElement("input"));
    if (elsewhere) other.focus();
    await slow.answer(at(4, "19:15"));
    await waitFor(() => expect(says()).toBe("Saved."));
    expect(
      elsewhere
        ? other
        : screen.getByRole("button", { name: "Save dinner time" }),
    ).toHaveFocus();
    other.remove();
  },
);

test("a time typed before a reload stays when the earlier one is saved", async () => {
  startSignIn("alice");
  const put = inTurn(lost, at(4, "19:15"));
  const { unmount } = open(at(3, "18:30"), put);
  await type("19:15");
  await save();
  await waitFor(() => expect(says()).toMatch(UNKNOWN));
  await type("20:00");
  unmount();
  open(at(4, "19:15"), put);
  expect(await field()).toHaveValue("20:00");
  expect(says()).toBe("7:15 PM was saved, but not what you typed since.");
});

test("a time typed during a repeated save is not sent before Save is pressed", async () => {
  startSignIn("alice");
  const slow = held();
  const { calls } = open(
    inTurn(at(3, "18:30"), at(4, "19:15")),
    inTurn(lost, slow.route),
  );
  await type("19:15");
  await save();
  await waitFor(() => expect(says()).toMatch(UNKNOWN));
  await save();
  await type("21:00");
  await slow.answer(at(4, "19:15"));
  await waitFor(() =>
    expect(says()).toBe("7:15 PM was saved, but not what you typed since."),
  );
  expect(await field()).toHaveValue("21:00");
  expect(sent(calls, "PUT " + HOUSEHOLD)).toHaveLength(2);
});

test("a refusal says nothing false on the way, also without room to store", async () => {
  startSignIn("alice");
  open(inTurn(at(3, "18:30"), at(4, "19:15")), taken);
  await field();
  const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Full");
  });
  try {
    await type("18:00");
    const seen = new Set<string>();
    const watch = new MutationObserver(() => seen.add(says()));
    watch.observe(document.body, { childList: true, subtree: true });
    await save();
    await waitFor(() => expect(says()).toMatch(CARD("7:15 PM")));
    await act(async () => {});
    watch.disconnect();
    expect([...seen].filter((words) => /saved/i.test(words))).toEqual([]);
    expect(await field()).toHaveValue("18:00");
  } finally {
    full.mockRestore();
  }
});
