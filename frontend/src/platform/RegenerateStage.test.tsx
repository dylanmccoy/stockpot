import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { inTurn, lost, refuse, renderPanel, sent, serve } from "./fakeServer";
import { RegenerateStage, type Stage } from "./RegenerateStage";

const PREVIEW = "POST /imports/imp/regenerate/preview";
const CONFIRM = "POST /imports/imp/regenerate";

const preview = (over: Record<string, unknown> = {}) => ({
  selected: { index: 1, title: "Glaze" },
  input_digest: "abc123",
  previous_id: "run-1",
  previous_version: { extractor: "recipe-cards/1" },
  previous_result: {
    title: "Glaze",
    ingredients: [{ text: "20 g sugar" }],
    steps: [{ text: "Whisk" }],
  },
  current_version: { extractor: "recipe-cards/2" },
  base_revision: "head",
  blocked_reason: null,
  ...over,
});

function stage(
  routes: Record<string, unknown>,
  name: Stage = "extraction",
  onRegenerated = vi.fn(),
  revision: string | undefined = "r1",
) {
  const element = (head: string | undefined) => (
    <RegenerateStage
      importId="imp"
      revision={head}
      stage={name}
      onRegenerated={onRegenerated}
    />
  );
  const calls = serve(routes);
  const view = renderPanel(element(revision));
  return {
    ...view,
    calls,
    move: (head: string) => view.rerender(element(head)),
  };
}

const open = async (name: string) =>
  userEvent.click(
    screen.getByRole("button", { name: `Preview ${name} regeneration` }),
  );

test("shows digest, versions and previous result", async () => {
  stage({ [PREVIEW]: preview() });
  await open("extraction");
  const panel = screen.getByRole("region", { name: "Regenerate extraction" });
  for (const text of [
    "abc123",
    "extractor recipe-cards/1",
    "extractor recipe-cards/2",
    "20 g sugar",
    "Whisk",
  ])
    expect(panel).toHaveTextContent(text);
  expect(panel).toHaveTextContent("Nothing is fetched or sent");
});

test("cancel sends nothing", async () => {
  const { calls } = stage({ [PREVIEW]: preview() });
  await open("extraction");
  await userEvent.click(
    screen.getByRole("button", { name: "Cancel extraction regeneration" }),
  );
  expect(calls).toHaveLength(1);
  expect(screen.queryByRole("region")).toBeNull();
});

test("says what is sent and confirms with what was previewed", async () => {
  const onRegenerated = vi.fn();
  const { calls } = stage(
    {
      [PREVIEW]: preview(),
      [CONFIRM]: inTurn(lost, { outcome: "queued", proposal_import_id: null }),
    },
    "source-selection",
    onRegenerated,
  );
  await open("source selection");
  expect(screen.getByText(/local AI queue/)).toHaveTextContent("“Glaze” card");

  const confirm = screen.getByRole("button", {
    name: "Regenerate source selection",
  });
  await userEvent.click(confirm);
  expect(await screen.findByRole("alert")).toHaveTextContent("Failed to fetch");
  await userEvent.click(confirm);

  const [first, second] = sent(calls, CONFIRM);
  expect(second).toEqual(first);
  expect(first.body).toEqual({
    operation_id: expect.any(String),
    revision: "r1",
    stage: "source-selection",
    input_digest: "abc123",
    previous_id: "run-1",
    base_revision: "head",
  });
  expect(onRegenerated).toHaveBeenCalledOnce();
});

test("a blocked reason disables the action and stands beside it", async () => {
  stage({
    [PREVIEW]: preview({
      blocked_reason: "A newer source was applied to this recipe.",
    }),
  });
  await open("extraction");
  expect(
    screen.getByRole("button", { name: "Regenerate extraction" }),
  ).toBeDisabled();
  expect(screen.getByRole("status")).toHaveTextContent("newer source");
});

test("a removed source disables regeneration with its reason", async () => {
  stage({ [PREVIEW]: refuse(404, "Import not found") });
  await open("extraction");
  expect(
    await screen.findByRole("button", {
      name: "Preview extraction regeneration",
    }),
  ).toBeDisabled();
  expect(screen.getByRole("status")).toHaveTextContent(
    "The saved source was removed.",
  );
});

test("late replies are dropped", async () => {
  let reply: (value: unknown) => void = () => undefined;
  const view = stage({
    [PREVIEW]: () => new Promise((resolve) => (reply = resolve)),
  });
  await open("extraction");
  view.move("r2");
  await act(async () => reply(preview()));
  expect(screen.queryByRole("region")).toBeNull();

  await open("extraction");
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => reply(preview()));
  expect(screen.queryByRole("region")).toBeNull();
});

test("states, reasons and names are text", async () => {
  stage(
    { [PREVIEW]: preview({ blocked_reason: "Unarchive it first." }) },
    "supplemental-notes",
  );
  await open("notes");
  expect(
    screen.getAllByRole("button").map((button) => button.textContent),
  ).toEqual(["Regenerate notes", "Cancel notes regeneration"]);
  expect(screen.getByRole("status")).toHaveTextContent("Unarchive it first.");
});

test("a late confirmation reply changes nothing", async () => {
  let reply: (value: unknown) => void = () => undefined;
  const onRegenerated = vi.fn();
  const view = stage(
    {
      [PREVIEW]: preview(),
      [CONFIRM]: () => new Promise((resolve) => (reply = resolve)),
    },
    "extraction",
    onRegenerated,
  );
  await open("extraction");
  await userEvent.click(
    screen.getByRole("button", { name: "Regenerate extraction" }),
  );
  view.move("r2");
  await act(async () =>
    reply({ outcome: "proposed", proposal_import_id: "p" }),
  );
  expect(onRegenerated).not.toHaveBeenCalled();
  expect(screen.queryByRole("region")).toBeNull();
});

test("another import drops the open preview and its late reply", async () => {
  let reply: (value: unknown) => void = () => undefined;
  serve({
    "POST /imports/one/regenerate/preview": () =>
      new Promise((resolve) => (reply = resolve)),
  });
  const element = (importId: string) => (
    <RegenerateStage
      importId={importId}
      revision="r1"
      stage="extraction"
      onRegenerated={vi.fn()}
    />
  );
  const view = renderPanel(element("one"));
  await open("extraction");
  view.rerender(element("two"));
  await act(async () => reply(preview()));
  expect(screen.queryByRole("region")).toBeNull();
});
