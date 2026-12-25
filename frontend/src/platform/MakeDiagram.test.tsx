import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { MakeDiagram } from "./diagramCheck/MakeDiagram";
import {
  ACTIONS,
  drawnBy,
  generationOf,
  listOf,
  reviewOf,
  sauce,
} from "./diagramCheck/review.fixture";
import type { Review } from "./diagramCheck/review";
import { useDiagramDrafts } from "./diagramCheck/useDiagramDrafts";
import { inTurn, lost, refuse, renderPanel, sent, serve } from "./fakeServer";
import type { Recipe } from "./api";
import type * as Polling from "./usePoll";

const LIST = "/recipes/r1/engineering-conversions";
const DRAFT = "/engineering-conversions/d1";
const OFFER =
  "The model on this computer reads the recipe. The recipe changes only when you accept.";
const WORKING =
  "The model is making a diagram. This can take a few minutes, and you can leave this page.";
const ASLEEP = "The model is not running right now.";

vi.mock("./usePoll", async (original) => {
  const real = await original<typeof Polling>();
  return {
    ...real,
    usePoll: (options: Parameters<typeof real.usePoll>[0]) =>
      real.usePoll({ ...options, every: 5 }),
  };
});

/** A draft that nobody drew anything in yet. */
const empty = (over: Partial<Review> = {}) =>
  reviewOf({
    version: 1,
    ...{ answer_ready: false, document: drawnBy([]) },
    ...over,
  });
const working = (over: Partial<Review> = {}) =>
  empty({ generation: generationOf(), ...over });

const reloaded = vi.fn();
function Tab({ recipe }: { recipe: Recipe }) {
  const drafts = useDiagramDrafts(recipe, reloaded);
  return (
    <>
      {drafts.ready && <p>Ready {drafts.ready.id}</p>}
      <MakeDiagram recipe={recipe} drafts={drafts} />
    </>
  );
}
beforeEach(() => reloaded.mockReset());
function open(routes: Record<string, unknown>, recipe = sauce()) {
  const calls = serve({ ["GET " + LIST]: listOf(), ...routes });
  return { calls, ...renderPanel(<Tab recipe={recipe} />, undefined, "chef") };
}
const press = (name: string) =>
  userEvent.click(screen.getByRole("button", { name }));
const make = () => screen.queryByRole("button", { name: "Make a diagram" });
const settle = () => act(async () => new Promise((r) => setTimeout(r, 30)));

test("when one is offered, and why not", async () => {
  const cases: Array<[Parameters<typeof listOf>, Review | null, string]> = [
    [[], null, OFFER],
    [
      [[], { reason: "Too long" }],
      null,
      "This recipe is too long for the model.",
    ],
    [
      [[], { worker: { alive: false } }],
      null,
      "The model is not running right now. Try again later.",
    ],
    [[[], { configured: false, reason: "Off" }], null, ""],
    [
      [[empty({ document: drawnBy(ACTIONS) })]],
      empty({ document: drawnBy(ACTIONS) }),
      "Someone is writing a diagram in dev mode.",
    ],
    // It was opened and never sent, so it can be used again.
    [[[empty()]], empty(), OFFER],
    // One is ready, so its line says so.
    [[[reviewOf()]], null, ""],
  ];
  for (const [list, draft, words] of cases) {
    const { container, unmount } = open({
      ["GET " + LIST]: listOf(...list),
      ["GET " + DRAFT]: draft,
    });
    await settle();
    expect(container.querySelector("div")).toHaveTextContent(words);
    expect(!!make()).toBe(words === OFFER);
    if (!words) expect(container.querySelector("div")!.textContent).toBe("");
    unmount();
  }
  const none = sauce();
  none.document = { ...none.document, steps: [] };
  open({}, none);
  await settle();
  expect(make()).toBeNull();
});

test("a failed list says so and can be asked again", async () => {
  open({ ["GET " + LIST]: inTurn(refuse(500, "Out of order"), listOf()) });
  expect(
    await screen.findByText("Whether a diagram waits could not be loaded."),
  ).toBeVisible();
  await press("Try again");
  await waitFor(() => expect(make()).toBeVisible());
});

test("a press opens a draft, asks for its answer and waits", async () => {
  const { calls } = open({
    ["GET " + LIST]: inTurn(
      listOf(),
      listOf([working()]),
      listOf([reviewOf()]),
    ),
    ["POST " + LIST]: empty(),
    [`POST ${DRAFT}/generate`]: working(),
    ["GET " + DRAFT]: inTurn(working(), working(), reviewOf()),
  });
  await waitFor(() => expect(make()).toBeVisible());
  await press("Make a diagram");
  expect(await screen.findByText(WORKING)).toBeVisible();
  expect(await screen.findByText("Ready d1")).toBeVisible();
  expect(screen.queryByText(WORKING)).toBeNull();
  expect(sent(calls, "POST " + LIST).map(({ body }) => body)).toEqual([
    {
      operation_id: expect.any(String),
      base_revision: "rev1",
      document: {
        ...sauce().document,
        engineering: { complete: false, totals: [], actions: [] },
      },
    },
  ]);
  expect(sent(calls, `POST ${DRAFT}/generate`)[0].body).toMatchObject({
    version: 1,
  });
});

test("a model that stopped says so while it is waited for", async () => {
  const asleep = working({
    local: { ...working().local, worker: { alive: false } },
  });
  open({ ["GET " + LIST]: listOf([asleep]), ["GET " + DRAFT]: asleep });
  expect(await screen.findByText(WORKING)).toBeVisible();
  expect(screen.getByText(ASLEEP)).toBeVisible();
});

test("a press after a lost reply makes no second draft", async () => {
  // The first reply is lost, and the page opens again before the second press.
  const first = open({ ["POST " + LIST]: lost });
  await waitFor(() => expect(make()).toBeVisible());
  await press("Make a diagram");
  expect(
    await screen.findByText("No answer came. Press again to find out."),
  ).toBeVisible();
  await press("Make a diagram");
  const keys = sent(first.calls, "POST " + LIST).map(
    ({ body }) => body.operation_id,
  );
  expect(keys).toHaveLength(2);
  expect(new Set(keys).size).toBe(1);
  first.unmount();
  const { calls } = open({
    ["GET " + LIST]: inTurn(listOf([empty()]), listOf([working()])),
    ["GET " + DRAFT]: working(),
    [`POST ${DRAFT}/generate`]: working(),
  });
  await waitFor(() => expect(make()).toBeVisible());
  await press("Make a diagram");
  expect(await screen.findByText(WORKING)).toBeVisible();
  expect(sent(calls, "POST " + LIST)).toEqual([]);
});

test("a draft of an earlier recipe is closed first", async () => {
  const old = empty({
    ...{ id: "d0", base_revision: "rev0", stale: true },
  });
  const { calls } = open({
    ["GET " + LIST]: listOf([old]),
    "GET /engineering-conversions/d0": old,
    "POST /engineering-conversions/d0/cancel": { ...old, state: "cancelled" },
    ["POST " + LIST]: refuse(409, { code: "recipe_changed", message: "x" }),
  });
  await waitFor(() => expect(make()).toBeVisible());
  await press("Make a diagram");
  expect(
    await screen.findByText(
      "The recipe changed. This is the latest one. Press again if you still want a diagram of it.",
    ),
  ).toBeVisible();
  expect(reloaded).toHaveBeenCalledOnce();
  expect(
    calls.filter(({ method }) => method === "POST").map(({ path }) => path),
  ).toEqual(["/engineering-conversions/d0/cancel", LIST]);
});

test("no diagram came", async () => {
  const ended = (over: object, local: Partial<Review["local"]> = {}) =>
    empty({
      generation: generationOf({ state: "failed", done: true, ...over }),
      local: { ...empty().local, ...local },
    });
  const abstained = ended({ state: "complete", outcome: "abstained" });
  const { calls, unmount } = open({
    ["GET " + LIST]: inTurn(listOf([abstained]), listOf([working()]), listOf()),
    ["GET " + DRAFT]: working(),
    [`POST ${DRAFT}/generate`]: working(),
    [`POST ${DRAFT}/cancel`]: empty({ state: "cancelled" }),
  });
  expect(
    await screen.findByText(
      "The model could not tell how these steps fit together.",
    ),
  ).toBeVisible();
  await press("Try again");
  expect(await screen.findByText(WORKING)).toBeVisible();
  // It can be stopped at any time, and the offer comes back.
  await press("Stop waiting");
  await waitFor(() => expect(make()).toBeVisible());
  expect(sent(calls, `POST ${DRAFT}/cancel`)[0].body).toMatchObject({
    version: 1,
  });
  unmount();
  for (const [draft, again] of [
    [ended({}), true],
    [ended({ state: "superseded" }, { can_generate: false }), false],
    [ended({}, { worker: { alive: false } }), false],
  ] as const) {
    const shown = open({
      ["GET " + LIST]: listOf([draft]),
      ["GET " + DRAFT]: draft,
    });
    expect(
      await screen.findByText("The model gave no usable answer."),
    ).toBeVisible();
    expect(!!screen.queryByRole("button", { name: "Try again" })).toBe(again);
    expect(screen.getByRole("button", { name: "Leave it" })).toBeVisible();
    shown.unmount();
  }
});

test("Stop waiting after the answer came shows the diagram", async () => {
  open({
    ["GET " + LIST]: inTurn(listOf([working()]), listOf([reviewOf()])),
    ["GET " + DRAFT]: working(),
    [`POST ${DRAFT}/cancel`]: refuse(409, {
      code: "engineering_conversion_changed",
      message: "x",
    }),
  });
  await screen.findByText(WORKING);
  await press("Stop waiting");
  expect(await screen.findByText("Ready d1")).toBeVisible();
});

test("a lost request after the draft opened makes no second draft", async () => {
  const { calls } = open({
    ["GET " + LIST]: inTurn(listOf(), listOf([working()])),
    ["POST " + LIST]: empty(),
    [`POST ${DRAFT}/generate`]: inTurn(lost, working()),
    ["GET " + DRAFT]: working(),
  });
  await waitFor(() => expect(make()).toBeVisible());
  await press("Make a diagram");
  await screen.findByText("No answer came. Press again to find out.");
  await press("Make a diagram");
  expect(await screen.findByText(WORKING)).toBeVisible();
  expect(sent(calls, "POST " + LIST)).toHaveLength(1);
  const [one, two] = sent(calls, `POST ${DRAFT}/generate`);
  expect(two.body).toEqual(one.body);
});

test("an answer shows although the list fails", async () => {
  open({
    ["GET " + LIST]: inTurn(listOf([working()]), refuse(500, "Out of order")),
    ["GET " + DRAFT]: inTurn(
      working(),
      reviewOf({
        generation: generationOf({
          ...{ state: "complete", done: true, outcome: "applied" },
        }),
      }),
    ),
  });
  expect(await screen.findByText("Ready d1")).toBeVisible();
  await settle();
  expect(screen.queryByText("The model gave no usable answer.")).toBeNull();
  expect(screen.queryByRole("button", { name: "Leave it" })).toBeNull();
});
