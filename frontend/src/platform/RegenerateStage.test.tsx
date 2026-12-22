import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { RequestError } from "./api";
import { RegenerateStage, type Stage } from "./RegenerateStage";

beforeEach(() => sessionStorage.setItem("platform-token", "alice"));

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
  requestFn: ReturnType<typeof vi.fn>,
  name: Stage = "extraction",
  onRegenerated = vi.fn(),
  revision: string | undefined = "r1",
) {
  const element = (head: string | undefined) => (
    <RegenerateStage
      importId="imp"
      revision={head}
      stage={name}
      requestFn={requestFn}
      onRegenerated={onRegenerated}
    />
  );
  const view = render(element(revision));
  return { ...view, move: (head: string) => view.rerender(element(head)) };
}

const open = async (name: string) =>
  userEvent.click(
    screen.getByRole("button", { name: `Preview ${name} regeneration` }),
  );

test("shows digest, versions and previous result", async () => {
  stage(vi.fn().mockResolvedValue(preview()));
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
  const requestFn = vi.fn().mockResolvedValue(preview());
  stage(requestFn);
  await open("extraction");
  await userEvent.click(
    screen.getByRole("button", { name: "Cancel extraction regeneration" }),
  );
  expect(requestFn).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("region")).toBeNull();
});

test("says what is sent and confirms with what was previewed", async () => {
  const onRegenerated = vi.fn();
  const requestFn = vi
    .fn()
    .mockResolvedValueOnce(preview())
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({ outcome: "queued", proposal_import_id: null });
  stage(requestFn, "source-selection", onRegenerated);
  await open("source selection");
  expect(screen.getByText(/local AI queue/)).toHaveTextContent("“Glaze” card");

  const confirm = screen.getByRole("button", {
    name: "Regenerate source selection",
  });
  await userEvent.click(confirm);
  expect(await screen.findByRole("alert")).toHaveTextContent("offline");
  await userEvent.click(confirm);

  const [first, second] = requestFn.mock.calls.slice(1);
  expect(second).toEqual(first);
  expect(first).toEqual([
    "/imports/imp/regenerate",
    "POST",
    {
      operation_id: expect.any(String),
      revision: "r1",
      stage: "source-selection",
      input_digest: "abc123",
      previous_id: "run-1",
      base_revision: "head",
    },
  ]);
  expect(onRegenerated).toHaveBeenCalledOnce();
});

test("a blocked reason disables the action and stands beside it", async () => {
  stage(
    vi.fn().mockResolvedValue(
      preview({
        blocked_reason: "A newer source was applied to this recipe.",
      }),
    ),
  );
  await open("extraction");
  expect(
    screen.getByRole("button", { name: "Regenerate extraction" }),
  ).toBeDisabled();
  expect(screen.getByRole("status")).toHaveTextContent("newer source");
});

test("a removed source disables regeneration with its reason", async () => {
  stage(
    vi.fn().mockRejectedValue(new RequestError("Import not found", 404)),
    "extraction",
    vi.fn(),
    undefined,
  );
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
  const requestFn = vi.fn(() => new Promise((resolve) => (reply = resolve)));
  const view = stage(requestFn);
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
    vi.fn().mockResolvedValue(preview({ blocked_reason: "Restore it first." })),
    "supplemental-notes",
  );
  await open("notes");
  expect(
    screen.getAllByRole("button").map((button) => button.textContent),
  ).toEqual(["Regenerate notes", "Cancel notes regeneration"]);
  expect(screen.getByRole("status")).toHaveTextContent("Restore it first.");
});

test("a late confirmation reply changes nothing", async () => {
  let reply: (value: unknown) => void = () => undefined;
  const onRegenerated = vi.fn();
  const requestFn = vi
    .fn()
    .mockResolvedValueOnce(preview())
    .mockImplementation(() => new Promise((resolve) => (reply = resolve)));
  const view = stage(requestFn, "extraction", onRegenerated);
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
  const requestFn = vi.fn(() => new Promise((resolve) => (reply = resolve)));
  const element = (importId: string) => (
    <RegenerateStage
      importId={importId}
      revision="r1"
      stage="extraction"
      requestFn={requestFn as never}
      onRegenerated={vi.fn()}
    />
  );
  const view = render(element("one"));
  await open("extraction");
  view.rerender(element("two"));
  await act(async () => reply(preview()));
  expect(screen.queryByRole("region")).toBeNull();
});
