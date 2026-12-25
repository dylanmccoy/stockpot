import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import { clearPrivateDrafts } from "./draftStorage";
import { held, inTurn, lost, refuse, sent } from "./fakeServer";
import {
  ACCEPTED,
  CURRY,
  DECISIONS,
  image,
  LOCAL,
  read,
  recognition,
  SPANS,
  words,
} from "./image.fixture";
import {
  ACCEPT,
  APPROVE,
  ASK,
  box,
  button,
  drawing,
  KEEP,
  move,
  ONE,
  press,
  TEXT,
  title,
  visit,
} from "./imagePage.fixture";
import type { ImageSource, Recognition } from "./images/image";
import { rowsAround } from "./images/PictureStrip";
import { assemble, type Span } from "./pageReading";

const STOP = "POST /image-sources/s/recognize/cancel";
/** An image in a household with a local AI. */
const ours = (changes: Partial<ImageSource> = {}) =>
  image({ local: LOCAL, ...changes });
const running = { ...LOCAL, can_recognize: false };
/** Ready to look at, with nothing typed yet. */
const finished = { [ONE]: ours({ recognition: read() }) };
/** The server before and after the reading was used. */
function used(before = "", after = ACCEPTED) {
  let done = false;
  return {
    routes: {
      [ONE]: () =>
        ours({
          version: done ? 3 : 2,
          recognition: read(
            done
              ? {
                  reading: { spans: SPANS, decisions: [], accepted_version: 3 },
                }
              : {},
          ),
        }),
      [TEXT]: () => (done ? words(after, 3) : words(before)),
      [ACCEPT]: () => {
        done = true;
        return { id: "s", version: 3, job_id: "j" };
      },
    },
    use: () => (done = true),
  };
}
const part = (n: number) =>
  screen.getByRole("group", { name: new RegExp(`^Part ${n} ·`) });
const choice = (name: string) => screen.getByRole("radio", { name });
const opened = () => screen.findByText("What the local AI read");
const use = () => button("Use this text");
const textOf = (name: string) =>
  screen.getByRole("region", { name }).querySelector("p")!.textContent;
const LOOK = "The local AI has read this image.";
async function decide() {
  await userEvent.click(choice("Correct it for part 3"));
  const type = (n: number, value: string) =>
    fireEvent.change(screen.getByLabelText(`Correct text for part ${n}`), {
      target: { value },
    });
  type(3, "½");
  await userEvent.click(choice("Mark as unreadable for part 5"));
  await userEvent.click(choice("Keep this reading for part 9"));
  await userEvent.click(choice("Correct it for part 12"));
  type(12, "35 minutes");
}
const spanOf = (
  id: string,
  line: number,
  reading: string,
  kind: Span["kind"] = "text",
): Span => ({
  id,
  line,
  region: { left: 0, top: 0, right: 1, bottom: 1 },
  kind,
  reading,
  uncertain: false,
  needs_decision: kind !== "text",
});
const later = (ms = 3100) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(drawing);
afterEach(() => vi.useRealTimers());

test("without a local AI nothing tells of it", async () => {
  for (const local of [
    { ...LOCAL, configured: false, can_recognize: false },
    { ...LOCAL, images: false, can_recognize: false },
  ]) {
    const { container, unmount } = visit({ [ONE]: ours({ local }) });
    await box();
    expect(container).not.toHaveTextContent(/local AI|read it/i);
    unmount();
  }
});

test("what is sent stands beside the button, and only the press asks", async () => {
  const { calls } = visit({
    [ONE]: inTurn(
      ours(),
      ours({ recognition: recognition("queued"), local: running }),
    ),
    [ASK]: { id: "s", version: 2, job_id: "j" },
  });
  await box();
  expect(button("Read it for me")).toHaveAccessibleDescription(
    "This sends the whole image to the local AI on the computer that runs Stockpot, which may keep a copy. Nothing you typed is sent.",
  );
  expect(calls.every(({ method }) => method === "GET")).toBe(true);
  await press("Read it for me");
  expect(
    await screen.findByText(/^Waiting to be sent to the local AI/),
  ).toBeVisible();
  expect(sent(calls, ASK).map(({ body }) => body)).toEqual([
    { operation_id: expect.any(String), version: 2 },
  ]);
});

const ON = " If you use your text now, the reading will not be used.";
const asleep = { ...running, worker: { ...LOCAL.worker, alive: false } };
const again = "Read it again";
const stop = "Stop reading";
const STATES: Array<
  [Recognition | null, Partial<ImageSource>, string, string[]]
> = [
  [
    recognition("queued"),
    { local: running },
    "Waiting to be sent to the local AI." + ON,
    [stop],
  ],
  ...(["sending", "submitted"] as const).map(
    (state): (typeof STATES)[number] => [
      recognition(state),
      { local: running },
      "The local AI is reading the image." + ON,
      [stop],
    ],
  ),
  [
    recognition("queued", { problem: "queue_unreachable" }),
    { local: running },
    "The local AI cannot be reached. Stockpot keeps trying." + ON,
    [stop],
  ],
  [
    recognition("submitted", { problem: "poll_failed" }),
    { local: running },
    "The local AI cannot be reached. Stockpot keeps trying." + ON,
    [stop],
  ],
  [
    recognition("queued", { problem: "queue_unreachable" }),
    { local: asleep },
    "The part of Stockpot that asks the local AI is not running, so this waits." +
      ON,
    [stop],
  ],
  [
    recognition("submitted", { cancelling: true }),
    { local: running },
    "Stopping.",
    [],
  ],
  [
    recognition("uncertain", { done: false }),
    {},
    "It is not sure that the local AI got this. Asking again may run it twice.",
    [again, stop],
  ],
  [
    recognition("needs_attention", { done: false }),
    { local: running },
    "The local AI cannot go on with this image. Type its text.",
    [stop],
  ],
  [
    recognition("complete", { outcome: "abstained" }),
    {},
    "The local AI could not read this image. Type its text.",
    [again],
  ],
  [
    recognition("failed", { problem: "invalid_result", reason: "bad_json" }),
    {},
    "Reading the image failed. Type its text.",
    [again],
  ],
  [
    recognition("superseded"),
    {},
    "The text was changed meanwhile, so the reading was not used.",
    [again],
  ],
  [recognition("cancelled"), {}, "The reading was stopped.", [again]],
  [
    null,
    { byte_size: 10_485_761, local: running },
    "This image is too large for the local AI. Type its text.",
    [],
  ],
  [
    recognition("failed", { retries_left: 0 }),
    { local: running },
    "The local AI has tried this image as often as it may. Type its text.",
    [],
  ],
];
test.each(STATES)(
  "each state has its words and buttons · %#",
  async (job, changes, told, buttons) => {
    visit({ [ONE]: ours({ recognition: job, ...changes }) });
    const field = await box();
    expect(screen.getByText(told)).toBeVisible();
    // The words about the state are one message for screen readers.
    expect(screen.getByText(told).closest("[role=status]")).not.toBeNull();
    expect(
      screen
        .queryAllByRole("button", { name: /^(Read it|Stop)/ })
        .map((each) => each.textContent),
    ).toEqual(buttons);
    expect(field).toBeEnabled();
  },
);

test("an image of the largest size is not called too large", async () => {
  visit({ [ONE]: ours({ byte_size: 10_485_760 }) });
  await box();
  expect(screen.queryByText(/too large/)).toBeNull();
  expect(button("Read it for me")).toBeEnabled();
});

test("typing goes on after a reading that read nothing", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const typed = CURRY.slice(0, 20);
  const { calls } = visit({
    [ONE]: inTurn(
      ours({ recognition: recognition("submitted"), local: running }),
      ours({ recognition: recognition("complete", { outcome: "abstained" }) }),
      ours({ version: 3 }),
    ),
    [TEXT]: inTurn(words(""), words(CURRY, 3)),
    [KEEP]: { id: "s", version: 3 },
  });
  fireEvent.change(await box(), { target: { value: typed } });
  await later();
  expect(
    screen.getByText("The local AI could not read this image. Type its text."),
  ).toBeVisible();
  expect(await box()).toHaveValue(typed);
  fireEvent.change(await box(), { target: { value: CURRY } });
  await press("Use this text");
  expect(await title("Weeknight curry")).toBeVisible();
  expect(sent(calls, KEEP)[0].body).toMatchObject({ version: 2, text: CURRY });
});

test("stopping a reading that has just ended shows it", async () => {
  let done = false;
  const { calls } = visit({
    [ONE]: () =>
      done
        ? ours({ recognition: read() })
        : ours({ recognition: recognition("submitted"), local: running }),
    [STOP]: () => {
      done = true;
      return refuse(409, "There is no running request to cancel.");
    },
  });
  const field = await box();
  await userEvent.type(field, "Mine");
  await press("Stop reading");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "There is no running request to cancel.",
  );
  expect(screen.getByText(LOOK)).toBeVisible();
  expect(field).toHaveValue("Mine");
  expect(sent(calls, STOP)[0].body).toMatchObject({ job_id: "j" });
});

test("a request whose state cannot load is asked about again", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  visit({
    [ONE]: inTurn(
      ours(),
      lost,
      ours({ recognition: recognition("submitted"), local: running }),
    ),
    [ASK]: { id: "s", version: 2, job_id: "j" },
  });
  await box();
  await press("Read it for me");
  expect(
    await screen.findByText(
      "The local AI was asked. How it goes could not be loaded yet.",
    ),
  ).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
  await later();
  expect(screen.getByText(/^The local AI is reading the image/)).toBeVisible();
});

test("a reading that ends while someone types", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const waiting = ours({
    recognition: recognition("submitted"),
    local: running,
  });
  const ends = inTurn(waiting, ours({ recognition: read() }));
  const first = visit({ [ONE]: ends });
  const field = await box();
  await userEvent.type(field, "Mine");
  field.blur();
  await later();
  expect(screen.getByText(LOOK)).toBeVisible();
  expect(field).toHaveValue("Mine");
  // Only a typed text that is saved or gone makes way for the reading.
  await press("Look at it");
  expect(await opened()).toBeVisible();
  await decide();
  expect(use()).toHaveAttribute("aria-disabled", "true");
  expect(use()).toHaveAccessibleDescription(
    "Your own text is not saved yet. Use it or clear it first.",
  );
  await press("Back to your text");
  expect(await box()).toHaveValue("Mine");
  first.unmount();
  clearPrivateDrafts();

  // Nothing is typed, but the cook is in the box.
  const second = visit({
    [ONE]: inTurn(waiting, ours({ recognition: read() })),
  });
  const empty = await box();
  empty.focus();
  await later();
  expect(screen.getByText(LOOK)).toBeVisible();
  expect(empty).toHaveFocus();
  second.unmount();

  // Nor does it take away a question that is open.
  const third = visit({
    [ONE]: inTurn(waiting, ours({ recognition: read() })),
  });
  await box();
  await press("Reject");
  await later();
  expect(screen.getByRole("dialog")).toBeVisible();
  await press("Keep it");
  expect(await screen.findByText(LOOK)).toBeVisible();
  third.unmount();

  visit({ [ONE]: inTurn(waiting, ours({ recognition: read() })) });
  await box();
  await later();
  expect(await opened()).toBeVisible();
});

test("the parts stand in the order of the page beside their pictures", async () => {
  visit(finished);
  await opened();
  const list = screen.getByRole("list", { name: "" });
  expect(within(list).getAllByRole("listitem")).toHaveLength(12);
  for (const n of [3, 5, 9, 12])
    expect(
      await within(part(n)).findByRole("img", {
        name: `The page around part ${n}`,
      }),
    ).toBeVisible();
  expect(within(list).getAllByRole("group")).toHaveLength(4);
  expect(part(3)).toHaveTextContent("Part 3 · amount");
  expect(part(3)).toHaveTextContent("It reads 1½.");
  expect(part(5)).toHaveTextContent("The local AI could not read this part.");
  expect(within(part(5)).queryByLabelText(/^Keep/)).toBeNull();
  expect(part(9)).toHaveTextContent("Part 9 · share of an ingredient");
  expect(part(9)).toHaveTextContent(
    "It reads half of the, and the local AI is not sure.",
  );
  expect(
    screen.getByText(/^The local AI read this, and nobody has checked it/),
  ).toBeVisible();
});

test("told in words, once", async () => {
  visit(finished);
  await opened();
  const status = () =>
    screen
      .getAllByRole("status")
      .map((each) => each.textContent)
      .filter(Boolean);
  expect(status()).toEqual(["4 things to check"]);
  for (const n of [3, 5, 9, 12])
    expect(part(n)).toHaveTextContent("This part needs a decision.");
  await userEvent.click(choice("Keep this reading for part 3"));
  expect(status()).toEqual(["3 things to check"]);
  expect(part(3)).not.toHaveTextContent("This part needs a decision.");
  // A correction without words is no decision yet.
  await userEvent.click(choice("Correct it for part 5"));
  expect(status()).toEqual(["3 things to check"]);
  expect(
    screen.getByLabelText("Correct text for part 5"),
  ).toHaveAccessibleDescription("Type the correct text.");
});

test("the reading is used once every part is decided", async () => {
  const { calls } = visit(used("Typed text").routes);
  await title("Typed text");
  await press("Look at it");
  await opened();
  expect(use()).toHaveAccessibleDescription("Decide 4 more parts first.");
  await userEvent.click(choice("Keep this reading for part 3"));
  expect(use()).toHaveAccessibleDescription("Decide 3 more parts first.");
  await decide();
  expect(use()).toBeEnabled();
  expect(textOf("The saved text")).toBe("Typed text");
  expect(textOf("The text it makes")).toBe(ACCEPTED);
  expect(sent(calls, ACCEPT)).toEqual([]);
  await press("Use this text");
  expect(await title("Lemon cake")).toBeVisible();
  expect(sent(calls, ACCEPT).map(({ body }) => body)).toEqual([
    {
      operation_id: expect.any(String),
      version: 2,
      job_id: "j",
      decisions: [
        { span_id: "s3", action: "correct", text: "½" },
        { span_id: "s5", action: "unreadable" },
        { span_id: "s9", action: "keep" },
        { span_id: "s12", action: "correct", text: "35 minutes" },
      ],
    },
  ]);
  expect(sent(calls, APPROVE)).toEqual([]);
  expect(JSON.stringify(sessionStorage)).not.toContain("35 minutes");
});

test("a part that needs no decision can still be changed", async () => {
  const { user } = visit(finished);
  await opened();
  expect(textOf("The saved text")).toBe("No text is saved yet.");
  await press("Change part 1: Lemon cake");
  expect(choice("Keep this reading for part 1")).toBeChecked();
  await user.click(choice("Leave it out for part 1"));
  await press("Change part 4: cup sugar");
  await user.click(choice("Correct it for part 4"));
  // It starts from the reading, for a small fix.
  await user.type(screen.getByLabelText("Correct text for part 4"), ", packed");
  expect(textOf("The text it makes")).toBe(
    "Ingredients\n[part 3?] cup sugar, packed\n[part 5?] cup milk\nSteps\nAdd [part 9?] sugar\nBake [part 12?]",
  );
});

test("a text saved elsewhere meanwhile keeps the decisions", async () => {
  let moved = false;
  const { calls } = visit({
    [ONE]: () => ours({ version: moved ? 3 : 2, recognition: read() }),
    [TEXT]: () => (moved ? words("Theirs", 3) : words("")),
    [ACCEPT]: inTurn(
      () => {
        moved = true;
        return refuse(409, {
          code: "transcript_changed",
          message: "This transcript changed elsewhere.",
          version: 3,
        });
      },
      { id: "s", version: 4, job_id: "j" },
    ),
  });
  await opened();
  await decide();
  await press("Use this text");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The text of this image was changed somewhere else. Look at it, then try again.",
  );
  expect(textOf("The saved text")).toBe("Theirs");
  expect(screen.getByLabelText("Correct text for part 3")).toHaveValue("½");
  await press("Use this text");
  await waitFor(() => expect(sent(calls, ACCEPT)).toHaveLength(2));
  const [first, second] = sent(calls, ACCEPT).map(({ body }) => body);
  expect(second).toEqual({
    ...first,
    operation_id: expect.any(String),
    version: 3,
  });
  expect(second.operation_id).not.toBe(first.operation_id);
});

test("a lost use of a reading is repeated unchanged", async () => {
  const server = used();
  const { calls } = visit({
    ...server.routes,
    [ACCEPT]: inTurn(lost, server.routes[ACCEPT]),
  });
  await opened();
  await decide();
  await press("Use this text");
  expect(
    await screen.findByText(/^It is not known whether your decisions arrived/),
  ).toBeVisible();
  // What was sent may already be saved, so it cannot change until that is known.
  expect(choice("Keep this reading for part 3")).toBeDisabled();
  await press("Use this text");
  expect(await title("Lemon cake")).toBeVisible();
  const [first, second] = sent(calls, ACCEPT);
  expect(second).toEqual(first);
});

test("a used reading whose text cannot load is finished by the next press", async () => {
  const server = used();
  let online = true;
  const { calls } = visit({
    ...server.routes,
    [TEXT]: () => (online ? server.routes[TEXT]() : lost()),
    [ACCEPT]: inTurn(() => {
      online = false;
      return server.routes[ACCEPT]();
    }, server.routes[ACCEPT]),
  });
  await opened();
  await decide();
  await press("Use this text");
  await screen.findByRole("alert");
  await screen.findByText(/^It is not known whether your decisions arrived/);
  online = true;
  await press("Use this text");
  expect(await title("Lemon cake")).toBeVisible();
  const [first, second] = sent(calls, ACCEPT);
  expect(second).toEqual(first);
});

test("a reload keeps the decisions, and signing out clears them", async () => {
  const first = visit(finished);
  await opened();
  await decide();
  first.unmount();
  const second = visit({
    ...finished,
    [TEXT]: words("Saved on the phone"),
  });
  // Decisions open the reading again, although a text is saved now.
  await opened();
  expect(screen.getByLabelText("Correct text for part 3")).toHaveValue("½");
  expect(use()).toBeEnabled();
  second.unmount();
  clearPrivateDrafts();
  visit(finished);
  await opened();
  expect(screen.queryByLabelText("Correct text for part 3")).toBeNull();
});

test("a lost use never blocks one for newer text", async () => {
  const first = visit({ ...finished, [ACCEPT]: lost });
  await opened();
  await decide();
  await press("Use this text");
  await screen.findByRole("alert");
  const before = sent(first.calls, ACCEPT);
  first.unmount();
  const { calls } = visit({
    [ONE]: ours({ version: 3, recognition: read() }),
    [TEXT]: words("Saved on the phone", 3),
    [ACCEPT]: inTurn(lost, { id: "s", version: 4, job_id: "j" }),
  });
  await opened();
  await waitFor(() => expect(sent(calls, ACCEPT)).toHaveLength(1));
  await waitFor(() =>
    expect(screen.getByLabelText("Correct text for part 3")).toBeEnabled(),
  );
  await press("Use this text");
  await waitFor(() => expect(sent(calls, ACCEPT)).toHaveLength(2));
  expect(
    [...before, ...sent(calls, ACCEPT)].map(({ body }) => body.version),
  ).toEqual([2, 2, 3]);
});

const SECOND = [spanOf("s1", 1, "Second reading", "amount")];
test("a second reading", async () => {
  let newer = false;
  const { calls } = visit({
    [ONE]: () =>
      ours({
        recognition: newer ? read({ job_id: "k", attempt: 2 }, SECOND) : read(),
      }),
    [TEXT]: words("Typed text"),
    [ACCEPT]: () => {
      newer = true;
      return refuse(409, {
        code: "recognition_changed",
        message: "This page was read again. Check the newer reading.",
        current_job_id: "k",
      });
    },
  });
  await title("Typed text");
  await press("Look at it");
  await opened();
  await decide();
  // Used on another device after a new reading there.
  await press("Use this text");
  expect(await screen.findByText("Second reading")).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "This image was read again on another device. This is the newer reading.",
  );
  expect(use()).toHaveAccessibleDescription("Decide 1 more part first.");
  expect(textOf("The saved text")).toBe("Typed text");
  expect(sent(calls, ASK)).toEqual([]);
});

test.each([
  ["", "The text of the image", "Mine"],
  [CURRY, "Step", "Brown it."],
])(
  "a second reading that ends later opens over nothing · %#",
  async (text, label, typed) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let now = read();
    visit({
      [ONE]: () => ours({ recognition: now, local: running }),
      [TEXT]: words(text),
      [ACCEPT]: () => {
        now = recognition("queued", { job_id: "k" });
        return refuse(409, {
          code: "recognition_changed",
          message: "Changed.",
        });
      },
    });
    if (text) {
      await title("Weeknight curry");
      await press("Look at it");
    }
    await opened();
    await decide();
    await press("Use this text");
    const told =
      "Another device asked for a new reading of this image, so the one you looked at was not used.";
    expect(await screen.findByRole("alert")).toHaveTextContent(told);
    if (text) await press(/^Edit step 1/);
    const field = await screen.findByLabelText(label);
    fireEvent.change(field, { target: { value: typed } });
    now = read({ job_id: "k", attempt: 2 }, SECOND);
    await later();
    expect(screen.getByText(LOOK)).toBeVisible();
    expect(screen.getByLabelText(label)).toBe(field);
    expect(field).toHaveValue(typed);
    // It is still true.
    expect(screen.getByRole("alert")).toHaveTextContent(told);
    await press("Look at it");
    expect(await screen.findByText("Second reading")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  },
);

test.each(["", "Typed text", CURRY])(
  "a reading that goes away because of another device leaves the focus on the title · %#",
  async (text) => {
    let now = read();
    visit({
      [ONE]: () => ours({ recognition: now, local: running }),
      [TEXT]: words(text),
      [ACCEPT]: () => {
        now = recognition("queued", { job_id: "k" });
        return refuse(409, {
          code: "recognition_changed",
          message: "Changed.",
        });
      },
    });
    if (text) {
      await title(text.split("\n")[0]);
      await press("Look at it");
    }
    await opened();
    await decide();
    await press("Use this text");
    await screen.findByRole("alert");
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 1 })).toHaveFocus(),
    );
  },
);

test("a reading that goes away takes no focus from what stays", async () => {
  let now = read();
  let answer!: () => void;
  visit({
    [ONE]: () => ours({ recognition: now, local: running }),
    [TEXT]: words(""),
    [ACCEPT]: () =>
      new Promise((resolve) => {
        answer = () => {
          now = recognition("queued", { job_id: "k" });
          const why = { code: "recognition_changed", message: "Changed." };
          resolve(refuse(409, why));
        };
      }),
  });
  await opened();
  await decide();
  await press("Use this text");
  const place = screen.getByRole("link", { name: "Stock" });
  place.focus();
  await act(async () => answer());
  await box();
  // Past the moment in which the title would get it.
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(place).toHaveFocus();
});

test("a second reading that came to nothing", async () => {
  let now = read();
  visit({
    [ONE]: () => ours({ recognition: now }),
    [TEXT]: words("Typed text"),
    [ACCEPT]: () => {
      now = recognition("failed", { job_id: "k" });
      return refuse(409, { code: "recognition_changed", message: "Changed." });
    },
  });
  await title("Typed text");
  await press("Look at it");
  await opened();
  await decide();
  await press("Use this text");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /^Another device asked for a new reading/,
  );
  expect(await title("Typed text")).toBeVisible();
});

test("a reading used beside edits of the recipe", async () => {
  visit(used(CURRY).routes);
  await title("Weeknight curry");
  await press(/^Edit step 1/);
  fireEvent.change(screen.getByLabelText("Step"), {
    target: { value: "Brown it." },
  });
  await press("Done");
  await press("Look at it");
  await opened();
  await decide();
  await press("Use this text");
  expect(
    await screen.findByRole("region", { name: "Your edits" }),
  ).toHaveTextContent("Brown it.");
  expect(
    screen.getByRole("region", { name: "The newer version" }),
  ).toHaveTextContent(ACCEPTED.split("\n")[0]);
});

test("reading it again says what goes and what stays", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { calls } = visit({
    [ONE]: inTurn(
      ours({ recognition: read() }),
      // “Look at it” asks what is there now.
      ours({ recognition: read() }),
      ours({
        recognition: recognition("queued", { job_id: "k" }),
        local: running,
      }),
      ours({ recognition: read({ job_id: "k", attempt: 2 }, SECOND) }),
    ),
    [TEXT]: words("Typed text"),
    [ASK]: { id: "s", version: 2, job_id: "k" },
  });
  await title("Typed text");
  await press("Look at it");
  await opened();
  await decide();
  expect(button("Read it again")).toHaveAccessibleDescription(
    /^A new reading takes the place of this one and your decisions\. Your texts and the recipe stay\. This sends the whole image/,
  );
  expect(sent(calls, ASK)).toEqual([]);
  await press("Read it again");
  expect(await screen.findByText(/^Waiting to be sent/)).toBeVisible();
  expect(await box()).toHaveValue("Typed text");
  await later();
  expect(await screen.findByText("Second reading")).toBeVisible();
  expect(screen.queryByRole("group", { name: /^Part 3/ })).toBeNull();
});

test("a reading that nobody used", async () => {
  const { calls } = visit({
    ...used("Typed text").routes,
    [TEXT]: words("Typed text"),
  });
  await title("Typed text");
  expect(screen.getByText(LOOK)).toBeVisible();
  await press("Look at it");
  await opened();
  await press("Back to the recipe");
  expect(await screen.findByText(LOOK)).toBeVisible();
  expect(button("Save recipe")).toBeVisible();
  expect(sent(calls, ACCEPT)).toEqual([]);
});

test("coming back from the reading shows the newest text", async () => {
  let text = words("Typed text");
  visit({
    [ONE]: () => ours({ recognition: read(), version: text.version }),
    [TEXT]: () => text,
    [APPROVE]: refuse(409, { code: "transcript_changed", message: "Changed." }),
  });
  await title("Typed text");
  text = words("Their text", 3);
  await press("Save recipe");
  await title("Their text");
  await press("Look at it");
  await opened();
  expect(
    screen.getByRole("region", { name: "The saved text" }),
  ).toHaveTextContent("Their text");
  await press("Back to the recipe");
  await title("Their text");
});

test("a saved image tells of its reading only in dev mode", async () => {
  const saved = {
    [ONE]: ours({
      state: "approved",
      recipe_id: "r",
      approved_version: 2,
      recognition: read(),
    }),
    [TEXT]: words("Typed text"),
  };
  const first = visit(saved);
  await screen.findByRole("link", { name: "Open the recipe" });
  expect(screen.queryByText(LOOK)).toBeNull();
  expect(screen.queryByText("Tools")).toBeNull();
  first.unmount();
  visit(saved, { mode: "dev" });
  await screen.findByRole("link", { name: "Open the recipe" });
  expect(screen.queryByText(LOOK)).toBeNull();
  await userEvent.click(screen.getByText("Tools"));
  await userEvent.click(screen.getByText("Where each part stands"));
  expect(screen.getByText(/^This reading was not used\./)).toBeVisible();
  expect(screen.queryByRole("radio")).toBeNull();
});

test("the tools name what is sent, and where each part stands", async () => {
  const decisions = Object.entries(DECISIONS).map(([span_id, each]) => ({
    span_id,
    action: each.action,
    text: each.text ?? null,
  }));
  visit(
    {
      [ONE]: ours({
        version: 3,
        recognition: read({
          reading: { spans: SPANS, decisions, accepted_version: 3 },
        }),
      }),
      [TEXT]: words(ACCEPTED, 3),
      "POST /image-sources/s/availability": {
        destination: LOCAL.destination,
        available: true,
        message: "The queue answered.",
      },
    },
    { mode: "dev" },
  );
  await title("Lemon cake");
  await userEvent.click(screen.getByText("Tools"));
  const tools = screen.getByRole("region", { name: "Local reading" });
  for (const words of [
    LOCAL.destination!,
    /^Sent: the stored picture/,
    /^Not sent: your text, the attribution/,
    /may keep its own copy/,
    /cannot check that the model reads pictures/,
    "digest-of-the-page",
  ])
    expect(within(tools).getByText(words)).toBeInTheDocument();
  await press("Test connection to the local queue");
  expect(await screen.findByText("The queue answered.")).toBeVisible();
  await userEvent.click(screen.getByText("Where each part stands"));
  expect(screen.getByText(/^Used as text version 3\./)).toBeVisible();
  expect(
    screen.getByText(
      "Part 3 · amount · line 3 · about 10–15% across, 20–23% down · 1½ · Decision: Correct it, ½",
    ),
  ).toBeVisible();
  expect(
    [...document.querySelectorAll("[data-mark]")].map(
      (mark) => mark.textContent,
    ),
  ).toEqual(SPANS.map((_, i) => String(i + 1)));
});

test("late replies are dropped", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const poll = held();
  const acceptance = held();
  visit({
    [ONE]: inTurn(
      ours({ recognition: recognition("submitted"), local: running }),
      poll.route,
      ours({ recognition: read() }),
    ),
    [ACCEPT]: acceptance.route,
    "GET /image-sources/z": ours({ id: "z" }),
    "GET /image-sources/z/transcript": words("Other page"),
    "GET /image-sources/z/image": () => new Response("z"),
  });
  await screen.findByText(/^The local AI is reading/);
  await later();
  // Another image is open when the answer comes.
  await move("/images/z");
  await title("Other page");
  await poll.answer(ours({ recognition: read() }));
  expect(screen.queryByText(LOOK)).toBeNull();
  await move("/images/s");
  await opened();
  await decide();
  await press("Use this text");
  await move("/images/z");
  await title("Other page");
  await acceptance.answer({ id: "s", version: 3, job_id: "j" });
  expect(await title("Other page")).toBeVisible();
  // Someone else signs in before the answer.
  await move("/images/s");
  await opened();
  await press("Use this text");
  sessionStorage.setItem("platform-token", "bob");
  await acceptance.answer(refuse(401, "Sign in required"));
  expect(sessionStorage.getItem("platform-token")).toBe("bob");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a poll that finds the image removed says so", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  visit({
    [ONE]: inTurn(
      ours({ recognition: recognition("submitted"), local: running }),
      refuse(404, "Image not found"),
    ),
  });
  fireEvent.change(await box(), { target: { value: "Mine" } });
  await later();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This image was removed on another device. Your text is still here, so copy what you need.",
  );
  expect(await box()).toHaveValue("Mine");
});

// Where the real model placed its boxes on two test pages, and where the words are printed.
test.each([
  ["75 g", 0.195, 0.22, 0.179],
  ["35 minutes", 0.585, 0.61, 0.533],
  ["two thirds of the", 0.615, 0.66, 0.56],
  ["half of the", 0.74, 0.76, 0.677],
  ["3 days", 0.885, 0.91, 0.821],
  ["170°C.", 0.52, 0.545, 0.551],
  ["the remaining", 0.71, 0.735, 0.738],
])(
  "the picture shows “%s”, which the model misplaced",
  (_, top, bottom, printed) => {
    const rows = rowsAround({ left: 0.1, top, right: 0.2, bottom });
    const line = 0.015; // Half a printed line, and some room.
    expect(rows.top).toBeLessThan(printed - line);
    expect(rows.bottom).toBeGreaterThan(printed + line);
  },
);

test("the picture stays inside the page", () => {
  const rows = rowsAround({ left: 0, top: 0.02, right: 1, bottom: 0.97 });
  expect(rows).toEqual({ top: 0, bottom: 1 });
});

// The same cases as `test_punctuation_joins_the_word_before_it`.
test.each([
  [
    ["Simmer for", "35 minutes", ", then drain."],
    "Simmer for 35 minutes, then drain.",
  ],
  [
    ["soften the leeks for", "12 minutes", "."],
    "soften the leeks for 12 minutes.",
  ],
  [
    ["cook for", "90 seconds", ". Whisk in the milk."],
    "cook for 90 seconds. Whisk in the milk.",
  ],
  [
    ["Bake at 190°C (", "375°F", ") for", "25 minutes"],
    "Bake at 190°C (375°F) for 25 minutes",
  ],
  [["Add", ".5 cup", "milk"], "Add .5 cup milk"],
  [["1", ",5 dl", "milk"], "1 ,5 dl milk"],
  [["Add", "(optional)", "salt"], "Add (optional) salt"],
  [["Rest", "[unreadable]", ", then serve"], "Rest [unreadable], then serve"],
])("the parts %j read as one line", (words, line) => {
  const parts = words.map((word, i) => spanOf(`s${i}`, 1, word));
  expect(assemble(parts, {})).toBe(line);
});

test("the replacement text matches the server’s worked page", () => {
  expect(assemble(SPANS, DECISIONS)).toBe(ACCEPTED);
  expect(assemble(SPANS.slice(2, 5), { s3: { action: "leave_out" } })).toBe(
    "cup sugar\n[part 3?]",
  );
});
