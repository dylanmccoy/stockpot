import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "../App";
import {
  held,
  inTurn,
  lost,
  NOT_MANAGED,
  refuse,
  sent,
  serve,
} from "../fakeServer";
import type { Updates } from "./useUpdates";

const GET = "GET /updates";
const POST = "POST /updates";
const NOTHING: Updates = {
  ...NOT_MANAGED,
  managed: true,
  updated_at: "2026-12-27T09:12:00+00:00",
  looks: true,
  looked_at: "2027-01-03T09:00:00+00:00",
};
const WAITS: Updates = {
  ...NOTHING,
  update: { offer: "one", changes_database: true, can_install: true },
};
const CHECKED: Updates = {
  ...WAITS,
  running: {
    by: "request",
    state: "checking",
    started_at: "2027-01-03T10:00:00+00:00",
  },
};

function open(routes: Record<string, unknown>) {
  window.history.replaceState(null, "", "/settings");
  const calls = serve(routes);
  render(<App />);
  return calls;
}
const updates = () => screen.findByRole("region", { name: "Updates" });
const press = async (name: string) =>
  userEvent.click(await screen.findByRole("button", { name }));
const question = (name: string) => screen.findByRole("dialog", { name });
const says = async (words: string | RegExp) =>
  waitFor(async () => expect(await updates()).toHaveTextContent(words));

afterEach(() => vi.useRealTimers());

test("without an installation Settings shows no update", async () => {
  open({});
  await screen.findByText("Signed in as alice.");
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Updates" })).toBeNull(),
  );
  expect(screen.queryByText("What’s new")).toBeNull();
});

test("after a rollback to a release without the route it shows neither part and no error", async () => {
  open({ [GET]: refuse(404) });
  await screen.findByText("Signed in as alice.");
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Updates" })).toBeNull(),
  );
  expect(screen.queryByText(/could not load/)).toBeNull();
});

test("it says when the app was updated, when it looked and what is new", async () => {
  open({
    [GET]: {
      ...NOTHING,
      whats_new: { came_at: "2026-12-27T09:12:00+00:00", lines: ["B", "A"] },
    },
  });
  await says(/Last updated on .*27/);
  await says(/Looked for updates on (January 3|3 January)\./);
  expect(await updates()).not.toHaveTextContent(/up to date/);
  expect(
    screen.queryByRole("button", { name: "Install the update" }),
  ).toBeNull();
  const news = within(screen.getByRole("region", { name: "What’s new" }));
  expect(news.getAllByRole("listitem").map((e) => e.textContent)).toEqual([
    "B",
    "A",
  ]);
});

test("with nights off it says that nothing is looked for", async () => {
  open({ [GET]: { ...NOTHING, looks: false } });
  await says("The app does not look for updates by itself.");
  await says(/Last updated on/);
  expect(await updates()).not.toHaveTextContent(/Looked/);
});

test("a PC that is not set up has no button", async () => {
  open({
    [GET]: {
      ...WAITS,
      update: { offer: "one", changes_database: true, can_install: false },
    },
  });
  await says("Whoever looks after the PC has to set up the PC for it first.");
  expect(
    screen.queryByRole("button", { name: "Install the update" }),
  ).toBeNull();
});

test.each([
  ["did_not_work", "Everything you saved is still there."],
  ["cooking", "somebody began to cook"],
  ["cut_off", "It was cut off"],
  ["not_possible", "The PC could not install it."],
])("a request that ended with %s", async (code, words) => {
  open({
    [GET]: { ...NOTHING, problem: { code, at: "2027-01-03T10:12:00+00:00" } },
  });
  await says(words);
  await says(/The update on .*3/);
});

test("the state loads, fails and loads again", async () => {
  const slow = held();
  open({ [GET]: inTurn(slow.route, NOTHING) });
  expect(await screen.findByText("Loading the updates…")).toBeVisible();
  await slow.answer(refuse(503, "It cannot be read right now."));
  const box = within(await updates());
  expect(box.getByText("It cannot be read right now.")).toBeVisible();
  await userEvent.click(box.getByRole("button", { name: "Try again" }));
  await says(/Last updated on/);
});

test("nothing is sent until the yes, which says what comes and what a way back loses", async () => {
  const calls = open({
    [GET]: inTurn(WAITS, CHECKED),
    [POST]: { accepted_at: "2027-01-03T10:00:00+00:00" },
  });
  await says(
    "It needs your OK, because it changes how the app stores your data.",
  );
  await press("Install the update");
  const asked = await question("Install the update?");
  expect(asked).toHaveTextContent(/about 10 minutes.*as usual.*about a minute/);
  expect(asked).toHaveTextContent("lose everything saved after the update");
  await press("Not now");
  expect(sent(calls, POST)).toHaveLength(0);
  await press("Install the update");
  await press("Install");
  await says("The update is being checked…");
  expect(sent(calls, POST).map(({ body }) => body)).toEqual([
    { operation_id: expect.any(String), offer: "one", cooks_digest: null },
  ]);
  expect(
    screen.queryByRole("button", { name: "Install the update" }),
  ).toBeNull();
  // The button is gone, so the focus is on the heading.
  expect(screen.getByRole("heading", { name: "Updates" })).toHaveFocus();
});

test("an update that keeps the database loses nothing on the way back", async () => {
  open({
    [GET]: { ...WAITS, update: { ...WAITS.update, changes_database: false } },
  });
  await says("It needs your OK, because the app installs nothing by itself.");
  await press("Install the update");
  expect(await question("Install the update?")).toHaveTextContent(
    "would lose nothing",
  );
});

test("whoever cooks is named, and a cook who came later is asked about again", async () => {
  const soup = { started_by: "sam", dish_titles: ["Soup"] };
  const curry = { started_by: "jo", dish_titles: ["Curry", "Rice"] };
  const cooks = (digest: string, others: boolean, ...cooks: object[]) =>
    refuse(409, {
      code: "somebody_cooks",
      message: "Somebody is cooking.",
      cooks,
      others_cook: others,
      cooks_digest: digest,
    });
  const calls = open({
    [GET]: inTurn(WAITS, CHECKED),
    [POST]: inTurn(cooks("a", false, soup), cooks("b", true, soup, curry), {
      accepted_at: "2027-01-03T10:00:00+00:00",
    }),
  });
  await press("Install the update");
  await press("Install");
  let asked = await question("Somebody is cooking. Install anyway?");
  expect(asked).toHaveTextContent("sam is cooking Soup.");
  expect(asked).not.toHaveTextContent("Somebody else");
  await press("Install anyway");
  asked = await waitFor(async () => {
    const next = await question("Somebody is cooking. Install anyway?");
    expect(next).toHaveTextContent("jo is cooking Curry and Rice.");
    return next;
  });
  expect(asked).toHaveTextContent(
    "Somebody else who uses this app is cooking.",
  );
  await press("Install anyway");
  await says("The update is being checked…");
  expect(sent(calls, POST).map(({ body }) => body.cooks_digest)).toEqual([
    null,
    "a",
    "b",
  ]);
});

test("another update by then is asked about anew", async () => {
  const other = {
    ...WAITS,
    update: { offer: "two", changes_database: false, can_install: true },
  };
  const calls = open({
    [GET]: inTurn(WAITS, other),
    [POST]: refuse(409, { code: "update_changed", message: "Changed" }),
  });
  await press("Install the update");
  await press("Install");
  const asked = await waitFor(async () => {
    const next = await question("Install the update?");
    expect(next).toHaveTextContent("Another update is ready by now.");
    return next;
  });
  expect(asked).toHaveTextContent("would lose nothing");
  await press("Install");
  await waitFor(() =>
    expect(sent(calls, POST).map(({ body }) => body.offer)).toEqual([
      "one",
      "two",
    ]),
  );
});

test("one that runs already is shown", async () => {
  open({
    [GET]: inTurn(WAITS, {
      ...WAITS,
      running: { ...CHECKED.running, by: "night" },
    }),
    [POST]: refuse(409, { code: "update_running", message: "It runs" }),
  });
  await press("Install the update");
  await press("Install");
  await says("The app is looking for updates right now.");
});

test("a request without an answer is sent again with its key", async () => {
  const calls = open({
    [GET]: inTurn(WAITS, CHECKED),
    [POST]: inTurn(lost, { accepted_at: "2027-01-03T10:00:00+00:00" }),
  });
  await press("Install the update");
  await press("Install");
  await says("It is not known whether it starts.");
  await press("Install the update");
  await press("Install");
  await says("The update is being checked…");
  const [first, second] = sent(calls, POST);
  expect(second.body).toEqual(first.body);
});

test("offline it says why nothing can be installed", async () => {
  open({ [GET]: WAITS });
  await screen.findByRole("button", { name: "Install the update" });
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  act(() => void window.dispatchEvent(new Event("offline")));
  await says("There is no connection, so it cannot be installed right now.");
  expect(
    screen.queryByRole("button", { name: "Install the update" }),
  ).toBeNull();
  vi.restoreAllMocks();
});

test("while the app is away the page waits, and after 10 minutes it says who can help", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const installing = {
    ...WAITS,
    running: { ...CHECKED.running, state: "installing" },
  };
  let answer: unknown = installing;
  open({ [GET]: () => (typeof answer === "function" ? answer() : answer) });
  await says("The update is being installed…");
  answer = lost;
  await act(() => vi.advanceTimersByTimeAsync(5000));
  await says("The app is restarting…");
  await says("This page goes on by itself.");
  await act(() => vi.advanceTimersByTimeAsync(9 * 60_000));
  await says("The app is restarting…");
  await act(() => vi.advanceTimersByTimeAsync(2 * 60_000));
  await says("Somebody has to look at the PC.");
  answer = { ...NOTHING, updated_at: "2027-01-03T10:12:00+00:00" };
  await act(() => vi.advanceTimersByTimeAsync(5000));
  await says("The update is installed.");
});
