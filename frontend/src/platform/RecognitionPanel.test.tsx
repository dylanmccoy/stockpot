import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ImageReview, type ImageSource } from "./ImageReview";
import type { Recognition } from "./RecognitionPanel";
import { clearPrivateDrafts } from "./draftStorage";
import {
  Addressed,
  inTurn,
  job,
  lost,
  refuse,
  renderPanel,
  sent,
  serve,
  type Call,
} from "./fakeServer";
import { assemble, type Decisions, type Span } from "./pageReading";
import { rowsAround } from "./StoredPicture";

const span = (
  id: string,
  line: number,
  [left, top, right, bottom]: number[],
  kind: Span["kind"],
  reading: string | null,
  uncertain = false,
): Span => ({
  id,
  line,
  region: { left, top, right, bottom },
  kind,
  reading,
  uncertain,
  needs_decision: kind !== "text" || uncertain || reading === null,
});
/** The worked page of the ticket. */
const SPANS = [
  span("s1", 1, [0.1, 0.05, 0.6, 0.1], "text", "Lemon cake"),
  span("s2", 2, [0.1, 0.14, 0.4, 0.17], "text", "Ingredients"),
  span("s3", 3, [0.1, 0.2, 0.15, 0.23], "amount", "1½"),
  span("s4", 3, [0.16, 0.2, 0.4, 0.23], "text", "cup sugar"),
  span("s5", 4, [0.1, 0.25, 0.15, 0.28], "amount", null, true),
  span("s6", 4, [0.16, 0.25, 0.4, 0.28], "text", "cup milk"),
  span("s7", 5, [0.1, 0.33, 0.25, 0.36], "text", "Steps"),
  span("s8", 6, [0.1, 0.39, 0.16, 0.42], "text", "Add"),
  span("s9", 6, [0.17, 0.39, 0.36, 0.42], "allocation", "half of the", true),
  span("s10", 6, [0.37, 0.39, 0.5, 0.42], "text", "sugar"),
  span("s11", 7, [0.1, 0.45, 0.17, 0.48], "text", "Bake"),
  span("s12", 7, [0.18, 0.45, 0.34, 0.48], "time", "25 minutes", true),
];
const DECISIONS: Decisions = {
  s3: { action: "correct", text: "½" },
  s5: { action: "unreadable" },
  s9: { action: "keep" },
  s12: { action: "correct", text: "35 minutes" },
};
const ACCEPTED =
  "Lemon cake\nIngredients\n½ cup sugar\n[unreadable] cup milk\nSteps\nAdd half of the sugar\nBake 35 minutes";

const recognition = (
  state: Recognition["state"],
  changes: Partial<Recognition> = {},
): Recognition => ({
  ...job(state),
  attempt: 1,
  input_version: 2,
  image_digest: "digest-of-the-page",
  versions: { workflow: "w", prompt: "p1", schema: "s1", validator: "v1" },
  outcome: null,
  provider_status: null,
  requested: { model_policy: "default", priority: 0 },
  execution: null,
  retries_left: 3,
  reading: null,
  ...changes,
});
const read = (changes: Partial<Recognition> = {}, spans = SPANS) =>
  recognition("complete", {
    outcome: "read",
    execution: {
      reported_model: null,
      queue_seconds: 2,
      compute_seconds: null,
    },
    reading: { spans, decisions: null, accepted_version: null },
    ...changes,
  });
const local = {
  configured: true,
  images: true,
  destination: "http://127.0.0.1:8080",
  reason: null,
  can_recognize: true,
  worker: { alive: true },
};
const image = (changes: Partial<ImageSource> = {}): ImageSource => ({
  id: "s",
  state: "review",
  version: 2,
  attribution: "Nan’s card",
  captured_at: "2026-12-21T10:00:00Z",
  recipe_id: null,
  recipe_removed: false,
  transcript_id: "t",
  origin: null,
  approved_version: null,
  width: 1200,
  height: 1600,
  recognition: null,
  local,
  ...changes,
});
const words = (version: number, text = "Typed text") => ({
  version,
  text,
  reading: {
    document: { title: text, ingredients: [], steps: [] },
    unassigned: [],
    warnings: [],
  },
});

let calls: Call[];
function show(routes: Record<string, unknown> = {}, id: string | null = "s") {
  calls = serve({
    "GET /image-sources": { image_sources: [image(), image({ id: "z" })] },
    "GET /image-sources/s": image(),
    "GET /image-sources/s/transcript": words(2),
    "GET /image-sources/s/image": () => new Response("picture"),
    "GET /image-sources/z": image({ id: "z" }),
    "GET /image-sources/z/transcript": words(1, "Other page"),
    "GET /image-sources/z/image": () => new Response("picture"),
    ...routes,
  });
  return renderPanel(
    <Addressed start={id}>
      {(open, onOpen) => (
        <ImageReview
          id={open}
          onOpen={onOpen}
          onMissing={vi.fn()}
          onClose={vi.fn()}
          onManual={vi.fn()}
          onRecipe={vi.fn()}
        />
      )}
    </Addressed>,
  );
}
const button = (name: string) => screen.getByRole("button", { name });
const typed = () => screen.getByLabelText("Transcription");
const part = (n: number) =>
  screen.getByRole("group", { name: new RegExp(`^Part ${n} ·`) });
const choice = (name: string) => screen.getByRole("radio", { name });
const accept = () => button("Accept this reading");
const ACCEPT = "POST /image-sources/s/recognize/accept";
const ASK = "POST /image-sources/s/recognize";

async function decide(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    await screen.findByRole("radio", { name: "Correct it for part 3" }),
  );
  const amount = screen.getByLabelText("Correct text for part 3");
  await user.clear(amount);
  await user.type(amount, "½");
  await user.click(choice("Mark as unreadable for part 5"));
  await user.click(choice("Keep this reading for part 9"));
  await user.click(choice("Correct it for part 12"));
  const time = screen.getByLabelText("Correct text for part 12");
  await user.clear(time);
  await user.type(time, "35 minutes");
}
const held = () => {
  let release = (_: unknown) => {};
  const reply = new Promise((resolve) => (release = resolve));
  return { reply, release };
};

beforeEach(() => {
  Object.assign(URL, {
    createObjectURL: vi.fn(() => "blob:page"),
    revokeObjectURL: vi.fn(),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("shows the page, destination and what is sent before the button", async () => {
  const user = userEvent.setup();
  show({
    "POST /image-sources/s/availability": {
      destination: local.destination,
      available: true,
      message: "The queue answered.",
    },
  });
  const panel = await screen.findByRole("region", { name: "Local reading" });
  const page = await screen.findByRole("img", { name: "Stored source image" });
  const order = [
    page,
    within(panel).getByText(local.destination),
    within(panel).getByText(/^Sent: the stored picture/),
    within(panel).getByText(/^Not sent: your text, the attribution/),
    within(panel).getByText(/may keep its own copy/),
    within(panel).getByText(/cannot check that the model reads pictures/),
    button("Read this page"),
  ];
  for (const [i, element] of order.slice(1).entries())
    expect(
      order[i].compareDocumentPosition(element) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  expect(calls.every((call) => call.method === "GET")).toBe(true);
  await user.click(button("Test connection to the local queue"));
  expect(await screen.findByText("The queue answered.")).toBeVisible();
  expect(sent(calls, ASK)).toEqual([]);
});

test("asking sends the saved version, and polling shows the reading", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  show({
    [ASK]: { id: "s", version: 2, job_id: "j" },
    "GET /image-sources/s": inTurn(
      image(),
      image({ recognition: recognition("queued") }),
      image({ recognition: read() }),
    ),
  });
  await user.click(
    await screen.findByRole("button", { name: "Read this page" }),
  );
  expect(await screen.findByText("Queued to send.")).toBeVisible();
  expect(sent(calls, ASK)[0].body).toEqual({
    operation_id: expect.any(String),
    version: 2,
  });
  expect(screen.getByText(/Saving text now means this answer/)).toBeVisible();
  // Typing goes on during the wait, and the answer never touches it.
  await user.type(typed(), " and more");
  await act(() => vi.advanceTimersByTimeAsync(3100));
  expect(await screen.findByText(/^The page was read/)).toBeVisible();
  expect(typed()).toHaveValue("Typed text and more");
  expect(screen.getByText("Executed model: unknown")).toBeVisible();
  expect(screen.getByText("digest-of-the-page")).toBeInTheDocument();
});

test.each([
  [
    { local: { ...local, reason: "The local queue is set up for text only" } },
    "The local queue is set up for text only",
  ],
  [
    { local: { ...local, reason: "This page is larger than 10 MiB" } },
    "This page is larger than 10 MiB",
  ],
  [
    {
      local: { ...local, reason: "A request is already running." },
      recognition: recognition("submitted"),
    },
    "A request is already running.",
  ],
])("a disabled request sits beside its reason %#", async (changes, reason) => {
  show({ "GET /image-sources/s": image(changes) });
  const ask = await screen.findByRole("button", { name: "Read this page" });
  expect(ask).toBeDisabled();
  expect(ask).toHaveAccessibleDescription("Request unavailable: " + reason);
});

test("unsaved text comes before a request or acceptance", async () => {
  const user = userEvent.setup();
  show({ "GET /image-sources/s": image({ recognition: read() }) });
  await screen.findByRole("region", { name: "Reading of this page" });
  await decide(user);
  expect(accept()).toBeEnabled();
  await user.type(typed(), "!");
  expect(button("Read this page")).toHaveAccessibleDescription(
    "Request unavailable: Save your text first.",
  );
  expect(accept()).toHaveAccessibleDescription(
    "Accept unavailable: Save your text first.",
  );
});

test("spans follow page order beside their regions", async () => {
  show({ "GET /image-sources/s": image({ recognition: read() }) });
  const reading = await screen.findByRole("region", {
    name: "Reading of this page",
  });
  const parts = within(reading).getAllByRole("group", { name: /^Part/ });
  expect(parts).toHaveLength(12);
  await screen.findByRole("img", { name: "The page around part 1" }); // The picture arrives after the reading.
  parts.forEach((element, i) => {
    expect(element).toHaveAccessibleName(new RegExp(`^Part ${i + 1} ·`));
    // One picture for each line, and one for every part that needs a decision.
    const pictured = SPANS[i].needs_decision || ![4, 6, 10].includes(i + 1);
    expect(
      within(element).queryAllByRole("img", {
        name: `The page around part ${i + 1}`,
      }),
    ).toHaveLength(pictured ? 1 : 0);
  });
  expect(reading).toHaveTextContent("Find the words in it before you decide.");
  expect(part(3)).toHaveTextContent("Part 3 · amount");
  expect(part(3)).toHaveTextContent(
    "Line 3 · about 10–15% across, 20–23% down",
  );
  expect(part(3)).toHaveTextContent("Reading: 1½");
  expect(part(5)).toHaveTextContent("No reading. The model could not read");
  expect(within(part(5)).queryByLabelText(/^Keep/)).toBeNull();
  expect(part(9)).toHaveTextContent("Part 9 · share of an ingredient");
  expect(part(9)).toHaveTextContent("The model is not sure.");
  expect(reading).toHaveTextContent("Read by the local model, not checked.");
  expect(reading).toHaveTextContent("Nothing is saved until you accept it.");
  // The boxes on the page carry the same numbers.
  const marks = document.querySelectorAll<HTMLElement>(".picture-mark");
  expect([...marks].map((mark) => mark.textContent)).toEqual(
    SPANS.map((_, i) => String(i + 1)),
  );
  expect(parseFloat(marks[2].style.left)).toBeCloseTo(10);
  expect(parseFloat(marks[2].style.height)).toBeCloseTo(3);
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

test("accept waits for every decision and shows both texts", async () => {
  const user = userEvent.setup();
  let accepted = false;
  show({
    "GET /image-sources/s": () =>
      accepted
        ? image({
            version: 3,
            recognition: read({
              reading: {
                spans: SPANS,
                accepted_version: 3,
                decisions: Object.entries(DECISIONS).map(([span_id, d]) => ({
                  span_id,
                  ...d,
                })),
              },
            }),
          })
        : image({ recognition: read() }),
    "GET /image-sources/s/transcript": () =>
      accepted ? words(3, ACCEPTED) : words(2),
    [ACCEPT]: () => {
      accepted = true;
      return { id: "s", version: 3, job_id: "j" };
    },
  });
  await screen.findByRole("region", { name: "Reading of this page" });
  await screen.findByRole("radio", { name: "Keep this reading for part 3" });
  expect(accept()).toHaveAccessibleDescription(
    "Accept unavailable: Decide parts 3, 5, 9, 12 first.",
  );
  // One click settles one part.
  await user.click(choice("Keep this reading for part 3"));
  expect(accept()).toHaveAccessibleDescription(
    "Accept unavailable: Decide parts 5, 9, 12 first.",
  );
  await decide(user);
  const amount = screen.getByLabelText("Correct text for part 3");
  await user.clear(amount);
  expect(accept()).toHaveAccessibleDescription(
    "Accept unavailable: Decide part 3 first.",
  );
  await user.type(amount, "½");
  expect(screen.getByLabelText("Saved text").textContent).toBe("Typed text");
  expect(screen.getByLabelText("Text that would replace it").textContent).toBe(
    ACCEPTED,
  );
  expect(sent(calls, ACCEPT)).toEqual([]);
  await user.click(accept());
  expect(await screen.findByText("Accepted as text version 3.")).toBeVisible();
  expect(screen.queryByText(/Nothing is saved/)).toBeNull();
  expect(typed()).toHaveValue(ACCEPTED);
  expect(sent(calls, ACCEPT)).toHaveLength(1);
  expect(sent(calls, ACCEPT)[0].body).toEqual({
    operation_id: expect.any(String),
    version: 2,
    job_id: "j",
    decisions: [
      { span_id: "s3", action: "correct", text: "½" },
      { span_id: "s5", action: "unreadable" },
      { span_id: "s9", action: "keep" },
      { span_id: "s12", action: "correct", text: "35 minutes" },
    ],
  });
  expect(part(12)).toHaveTextContent("Decision: Correct it · 35 minutes");
  expect(screen.queryByRole("radio")).toBeNull();
  expect(JSON.stringify(sessionStorage)).not.toContain("35 minutes");
});

test("a part that needs no decision can still be changed", async () => {
  const user = userEvent.setup();
  show({ "GET /image-sources/s": image({ recognition: read() }) });
  await screen.findByRole("radio", { name: "Keep this reading for part 3" });
  await user.click(within(part(1)).getByText("Change part 1"));
  expect(choice("Keep this reading for part 1")).toBeChecked();
  await user.click(choice("Leave it out for part 1"));
  await user.click(within(part(4)).getByText("Change part 4"));
  await user.click(choice("Correct it for part 4"));
  // It starts from the reading, for a small fix.
  await user.type(screen.getByLabelText("Correct text for part 4"), ", packed");
  expect(screen.getByLabelText("Text that would replace it").textContent).toBe(
    "Ingredients\n[part 3?] cup sugar, packed\n[part 5?] cup milk\nSteps\nAdd [part 9?] sugar\nBake [part 12?]",
  );
});

test("typing and saving go on while the queue is unreachable", async () => {
  const user = userEvent.setup();
  const waiting = recognition("queued", { problem: "queue_unreachable" });
  show({
    "GET /image-sources/s": image({ recognition: waiting }),
    "PATCH /image-sources/s/transcript": { id: "s", version: 3 },
    "GET /image-sources/s/transcript": inTurn(
      words(2),
      words(3, "Typed text!"),
    ),
  });
  await screen.findByText("Waiting for the local queue to be reachable.");
  await user.type(typed(), "!");
  await user.click(button("Save text"));
  expect(await screen.findByText("Text saved.")).toBeVisible();
  expect(button("Approve and save recipe")).toBeEnabled();
});

test("a conflict keeps typed corrections", async () => {
  const user = userEvent.setup();
  let moved = false;
  show({
    "GET /image-sources/s": () =>
      image({ version: moved ? 3 : 2, recognition: read() }),
    "GET /image-sources/s/transcript": () =>
      moved ? words(3, "Theirs") : words(2),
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
  await screen.findByRole("region", { name: "Reading of this page" });
  await decide(user);
  await user.click(accept());
  expect(
    await screen.findByText("This transcript changed elsewhere."),
  ).toBeVisible();
  // Nothing was typed in the box, so the newer text is simply the saved one.
  expect(typed()).toHaveValue("Theirs");
  expect(
    screen.queryByRole("group", { name: "Text changed elsewhere" }),
  ).toBeNull();
  expect(screen.getByLabelText("Correct text for part 3")).toHaveValue("½");
  expect(screen.getByLabelText("Saved text")).toHaveTextContent("Theirs");
  expect(screen.getByLabelText("Correct text for part 12")).toHaveValue(
    "35 minutes",
  );
  await user.click(accept());
  await waitFor(() => expect(sent(calls, ACCEPT)).toHaveLength(2));
  const [first, second] = sent(calls, ACCEPT).map((call) => call.body);
  expect(second).toEqual({
    ...first,
    operation_id: expect.any(String),
    version: 3,
  });
  expect(second.operation_id).not.toBe(first.operation_id);
});

test("a lost acceptance is repeated unchanged", async () => {
  const user = userEvent.setup();
  show({
    "GET /image-sources/s": image({ recognition: read() }),
    [ACCEPT]: inTurn(lost, { id: "s", version: 3, job_id: "j" }),
  });
  await screen.findByRole("region", { name: "Reading of this page" });
  await decide(user);
  await user.click(accept());
  expect(await screen.findByText(/The last reply was lost/)).toBeVisible();
  // What was sent may already be saved, so it cannot change until that is known.
  expect(choice("Keep this reading for part 3")).toBeDisabled();
  expect(screen.getByLabelText("Correct text for part 3")).toBeDisabled();
  await user.click(accept());
  await waitFor(() => expect(sent(calls, ACCEPT)).toHaveLength(2));
  const [first, second] = sent(calls, ACCEPT);
  expect(second).toEqual(first);
});

test.each(["GET /image-sources/s", "GET /image-sources/s/transcript"])(
  "an acceptance whose reload fails still shows as accepted (%s)",
  async (broken) => {
    const user = userEvent.setup();
    let accepted = false;
    let online = false;
    const routes: Record<string, () => unknown> = {
      "GET /image-sources/s": () =>
        image({ version: accepted ? 3 : 2, recognition: read() }),
      "GET /image-sources/s/transcript": () =>
        accepted ? words(3, ACCEPTED) : words(2),
    };
    const works = routes[broken];
    routes[broken] = () => (accepted && !online ? lost() : works());
    show({
      ...routes,
      [ACCEPT]: () => {
        accepted = true;
        return { id: "s", version: 3, job_id: "j" };
      },
    });
    await screen.findByRole("region", { name: "Reading of this page" });
    await decide(user);
    await user.click(accept());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The reading is saved as text version 3, but the text could not be loaded.",
    );
    expect(screen.getByText("Accepted as text version 3.")).toBeVisible();
    expect(screen.queryByText(/Nothing is saved/)).toBeNull();
    expect(part(12)).toHaveTextContent("Decision: Correct it · 35 minutes");
    online = true;
    await user.click(button("Load the saved text"));
    await waitFor(() => expect(typed()).toHaveValue(ACCEPTED));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Load the saved text" }),
    ).toBeNull();
  },
);

test("a request whose reload fails is asked for again", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  show({
    "GET /image-sources/s": inTurn(
      image(),
      lost,
      image({ recognition: recognition("submitted") }),
    ),
    [ASK]: { id: "s", version: 2, job_id: "j" },
  });
  await user.click(
    await screen.findByRole("button", { name: "Read this page" }),
  );
  expect(await screen.findByText(/^The request was saved/)).toBeVisible();
  expect(button("Read this page")).toBeDisabled();
  expect(screen.queryByRole("alert")).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(3100));
  expect(await screen.findByText("Waiting in the local queue.")).toBeVisible();
  expect(screen.queryByText(/^The request was saved/)).toBeNull();
});

test("a reading accepted on another device says so", async () => {
  const user = userEvent.setup();
  let moved = false;
  show({
    "GET /image-sources/s": () =>
      image({
        version: moved ? 3 : 2,
        recognition: read({
          reading: {
            spans: SPANS,
            accepted_version: moved ? 3 : null,
            decisions: moved ? [{ span_id: "s3", action: "keep" }] : null,
          },
        }),
      }),
    "GET /image-sources/s/transcript": () =>
      moved ? words(3, "Theirs") : words(2),
    [ACCEPT]: () => {
      moved = true;
      return refuse(409, {
        code: "transcript_changed",
        message: "This transcript changed elsewhere.",
        version: 3,
      });
    },
  });
  await screen.findByRole("region", { name: "Reading of this page" });
  await decide(user);
  await user.click(accept());
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This transcript changed elsewhere.",
  );
  expect(screen.getByText("Accepted as text version 3.")).toBeVisible();
  expect(typed()).toHaveValue("Theirs");
  expect(screen.queryByText(/Your own text is still/)).toBeNull();
});

test("a lost acceptance never blocks one for newer text", async () => {
  const user = userEvent.setup();
  const view = show({
    "GET /image-sources/s": image({ recognition: read() }),
    [ACCEPT]: lost,
  });
  await screen.findByRole("region", { name: "Reading of this page" });
  await decide(user);
  await user.click(accept());
  await screen.findByText(/The last reply was lost/);
  view.unmount();
  show({
    "GET /image-sources/s": image({ version: 3, recognition: read() }),
    "GET /image-sources/s/transcript": words(3, "Saved on the phone"),
    [ACCEPT]: inTurn(lost, { id: "s", version: 4, job_id: "j" }),
  });
  expect(await screen.findByLabelText("Correct text for part 3")).toBeEnabled();
  await user.click(accept());
  await waitFor(() => expect(sent(calls, ACCEPT)).toHaveLength(2));
  expect(sent(calls, ACCEPT).map((call) => call.body.version)).toEqual([2, 3]);
});

test("words typed while accepting are offered beside the accepted text", async () => {
  const user = userEvent.setup();
  const { reply, release } = held();
  let accepted = false;
  show({
    "GET /image-sources/s": () =>
      image({ version: accepted ? 3 : 2, recognition: read() }),
    "GET /image-sources/s/transcript": () =>
      accepted ? words(3, ACCEPTED) : words(2),
    [ACCEPT]: () => reply,
  });
  await screen.findByRole("region", { name: "Reading of this page" });
  await decide(user);
  await user.click(accept());
  await user.type(typed(), " typed late");
  accepted = true;
  await act(async () => release({ id: "s", version: 3, job_id: "j" }));
  const elsewhere = await screen.findByRole("group", {
    name: "Text changed elsewhere",
  });
  expect(elsewhere).toHaveTextContent("½ cup sugar");
  expect(typed()).toHaveValue("Typed text typed late");
});

test("reload keeps the decisions and signing out clears them", async () => {
  const user = userEvent.setup();
  const routes = { "GET /image-sources/s": image({ recognition: read() }) };
  const view = show(routes);
  await screen.findByRole("region", { name: "Reading of this page" });
  await decide(user);
  view.unmount();
  const again = show(routes);
  expect(await screen.findByLabelText("Correct text for part 3")).toHaveValue(
    "½",
  );
  expect(accept()).toBeEnabled();
  again.unmount();
  clearPrivateDrafts();
  expect(JSON.stringify(sessionStorage)).not.toContain("35 minutes");
  show(routes);
  await screen.findByRole("region", { name: "Reading of this page" });
  expect(screen.queryByLabelText("Correct text for part 3")).toBeNull();
});

test("decisions made before a newer text still apply to it", async () => {
  const user = userEvent.setup();
  const view = show({ "GET /image-sources/s": image({ recognition: read() }) });
  await screen.findByRole("region", { name: "Reading of this page" });
  await decide(user);
  view.unmount();
  show({
    "GET /image-sources/s": image({ version: 3, recognition: read() }),
    "GET /image-sources/s/transcript": words(3, "Saved on the phone"),
    [ACCEPT]: { id: "s", version: 4, job_id: "j" },
  });
  expect(await screen.findByLabelText("Correct text for part 3")).toHaveValue(
    "½",
  );
  expect(screen.getByLabelText("Saved text")).toHaveTextContent(
    "Saved on the phone",
  );
  await user.click(accept());
  await waitFor(() => expect(sent(calls, ACCEPT)).toHaveLength(1));
  expect(sent(calls, ACCEPT)[0].body.version).toBe(3);
});

test("a newer reading replaces the one on screen", async () => {
  const user = userEvent.setup();
  let newer = false;
  show({
    "GET /image-sources/s": () =>
      newer
        ? image({
            recognition: read({ job_id: "k", attempt: 2 }, [
              span("s1", 1, [0, 0, 1, 1], "amount", "Second reading"),
            ]),
          })
        : image({ recognition: read() }),
    [ACCEPT]: () => {
      newer = true;
      return refuse(409, {
        code: "recognition_changed",
        message: "This page was read again. Check the newer reading.",
        current_job_id: "k",
      });
    },
  });
  await screen.findByRole("region", { name: "Reading of this page" });
  await decide(user);
  await user.click(accept());
  expect(await screen.findByText("Second reading")).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "This page was read again. Check the newer reading.",
  );
  expect(
    await screen.findByRole("radio", { name: "Keep this reading for part 1" }),
  ).toBeEnabled();
  expect(accept()).toBeDisabled();
  expect(typed()).toHaveValue("Typed text");
  expect(
    screen.queryByRole("group", { name: "Text changed elsewhere" }),
  ).toBeNull();
});

test("a cancel that comes too late keeps unsaved text", async () => {
  const user = userEvent.setup();
  let done = false;
  show({
    "GET /image-sources/s": () =>
      image({ recognition: done ? read() : recognition("submitted") }),
    "POST /image-sources/s/recognize/cancel": () => {
      done = true;
      return refuse(409, "There is no running request to cancel.");
    },
  });
  await user.type(await screen.findByLabelText("Transcription"), "!");
  await user.click(button("Cancel the local request"));
  expect(
    await screen.findByText("There is no running request to cancel."),
  ).toBeVisible();
  expect(await screen.findByText(/^The page was read/)).toBeVisible();
  expect(typed()).toHaveValue("Typed text!");
  expect(
    screen.queryByRole("group", { name: "Text changed elsewhere" }),
  ).toBeNull();
});

test("late replies are dropped", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const poll = held();
  const acceptance = held();
  show({
    "GET /image-sources/s": inTurn(
      image({ recognition: recognition("submitted") }),
      () => poll.reply,
      image({ recognition: read() }),
    ),
    [ACCEPT]: () => acceptance.reply,
  });
  await screen.findByText("Waiting in the local queue.");
  await act(() => vi.advanceTimersByTimeAsync(3100));
  // Another image is open when the poll answers.
  await user.click(button("All images"));
  await user.click(
    (await screen.findAllByRole("button", { name: /open draft/ }))[1],
  );
  await waitFor(() => expect(typed()).toHaveValue("Other page"));
  await act(async () => poll.release(image({ recognition: read() })));
  expect(screen.queryByText(/^The page was read/)).toBeNull();
  // The same for an acceptance.
  await user.click(button("All images"));
  await user.click(
    (await screen.findAllByRole("button", { name: /open draft/ }))[0],
  );
  await screen.findByRole("region", { name: "Reading of this page" });
  await decide(user);
  await user.click(accept());
  await user.click(button("All images"));
  await user.click(
    (await screen.findAllByRole("button", { name: /open draft/ }))[1],
  );
  await waitFor(() => expect(typed()).toHaveValue("Other page"));
  await act(async () =>
    acceptance.release({ id: "s", version: 3, job_id: "j" }),
  );
  expect(typed()).toHaveValue("Other page");
  expect(screen.queryByText(/The reading is saved/)).toBeNull();
});

test("a poll that finds the image removed says so", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  show({
    "GET /image-sources/s": inTurn(
      image({ recognition: recognition("submitted") }),
      refuse(404, "Image not found"),
    ),
  });
  await screen.findByText("Waiting in the local queue.");
  await act(() => vi.advanceTimersByTimeAsync(3100));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This image was removed on another device.",
  );
  expect(typed()).toHaveValue("Typed text");
});

test("a reply after changing account changes nothing", async () => {
  const user = userEvent.setup();
  const acceptance = held();
  const view = show({
    "GET /image-sources/s": image({ recognition: read() }),
    [ACCEPT]: () => acceptance.reply,
  });
  await screen.findByRole("region", { name: "Reading of this page" });
  await decide(user);
  await user.click(accept());
  sessionStorage.setItem("platform-token", "bob");
  await act(async () =>
    acceptance.release({ id: "s", version: 3, job_id: "j" }),
  );
  expect(typed()).toHaveValue("Typed text");
  expect(view.signOut).not.toHaveBeenCalled();
  expect(screen.queryByText(/The reading is saved/)).toBeNull();
});

test("an abstention shows no reading", async () => {
  show({
    "GET /image-sources/s": image({
      recognition: recognition("complete", { outcome: "abstained" }),
    }),
  });
  expect(await screen.findByText(/^No reading\./)).toBeVisible();
  expect(screen.queryByText(/^The (request failed|answer was)/)).toBeNull();
  expect(
    screen.queryByRole("region", { name: "Reading of this page" }),
  ).toBeNull();
  expect(typed()).toHaveValue("Typed text");
});

test("rejecting a sent page names the queue’s copy", async () => {
  const user = userEvent.setup();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const view = show({
    "GET /image-sources/s": image({ local: { ...local, images: false } }),
  });
  await screen.findByLabelText("Transcription");
  await user.click(button("Reject image"));
  expect(confirm).toHaveBeenLastCalledWith(
    "Reject this image? Its picture and text are deleted.",
  );
  view.unmount();
  // The second case is a request whose reply was lost.
  for (const shown of [
    image({ recognition: read(), local: { ...local, images: false } }),
    image(),
  ]) {
    const next = show({ "GET /image-sources/s": shown });
    await screen.findByLabelText("Transcription");
    await user.click(button("Reject image"));
    expect(confirm).toHaveBeenLastCalledWith(
      "Reject this image? Its picture and text are deleted. If the picture was sent to the local queue, the queue may keep its own copy.",
    );
    next.unmount();
  }
});

test("an approved image keeps its reading without controls", async () => {
  show({
    "GET /image-sources/s": image({
      state: "approved",
      approved_version: 2,
      recognition: read(),
    }),
  });
  expect(await screen.findByText("This reading was not used.")).toBeVisible();
  expect(screen.queryByText(/Nothing is saved/)).toBeNull();
  expect(screen.queryByRole("radio")).toBeNull();
  for (const name of ["Read this page", "Accept this reading"])
    expect(screen.queryByRole("button", { name })).toBeNull();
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
  const parts = words.map((word, i) =>
    span(`s${i}`, 1, [0, 0, 1, 1], "text", word),
  );
  expect(assemble(parts, {})).toBe(line);
});

test("the replacement text matches the server’s worked page", () => {
  expect(assemble(SPANS, DECISIONS)).toBe(ACCEPTED);
  expect(assemble(SPANS.slice(2, 5), { s3: { action: "leave_out" } })).toBe(
    "cup sugar\n[part 3?]",
  );
});
