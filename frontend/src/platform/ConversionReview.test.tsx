import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ConversionReview, type Conversion } from "./ConversionReview";
import type * as api from "./api";
import { RequestError, request, type Document, type Recipe } from "./api";
import { clearPrivateDrafts } from "./draftStorage";

vi.mock("./api", async importOriginal => ({ ...await importOriginal<typeof api>(), request: vi.fn() }));

const saved: Document = { version: 1, title: "Butter sauce",
  ingredients: [{ id: "butter", text: "100 g butter" }],
  steps: [{ id: "melt", text: "Melt 60 g butter." }, { id: "stir", text: "Stir in the rest." }] };
const recipe: Recipe = { id: "r", revision_id: "v", number: 1, document: saved };
const proposal: Document = { ...saved, engineering: { complete: true,
  totals: [{ ingredient_id: "butter", quantity: "100", unit: "g" }],
  actions: [
    { id: "a", step_id: "melt", label: "Melt", prerequisites: [], outputs: [],
      inputs: [{ source: "ingredient", source_id: "butter", quantity: "60" }] },
    { id: "b", step_id: "stir", label: "Stir", prerequisites: ["a"], outputs: [],
      inputs: [{ source: "ingredient", source_id: "butter", remainder: true }] },
  ] } };
const conversion: Conversion = { id: "c", recipe_id: "r", state: "review", version: 1,
  base_revision: "v", current_revision: "v", stale: false, source: saved,
  provenance: { method: "manual", revision_number: 1, import_method: "url", origin: "https://example.org/soup" },
  document: proposal, blockers: [], applied_revision: null,
  warnings: [{ kind: "duration", field: "actions.a.active_minutes", subject: "Melt", message: "Timing is unknown." }],
  allocations: [{ action_id: "b", source: "ingredient", source_id: "butter", remainder: true, quantity: "40" }],
  passages: [] };

function serve(handlers: Record<string, (body?: unknown) => unknown>) {
  vi.mocked(request).mockImplementation((async (path: string, method = "GET", body?: unknown) => {
    const handler = handlers[method + " " + path];
    if (!handler) throw new Error("Unexpected request " + method + " " + path);
    return handler(body);
  }) as typeof request);
}
const calls = (method: string) => vi.mocked(request).mock.calls.filter(c => (c[1] ?? "GET") === method);
const show = (props: Partial<Parameters<typeof ConversionReview>[0]> = {}) => render(
  <ConversionReview recipe={recipe} onClose={vi.fn()} onApproved={vi.fn()} onUnauthorized={vi.fn()} {...props} />);

beforeEach(() => { vi.mocked(request).mockReset(); sessionStorage.setItem("platform-token", "alice"); });
afterEach(() => sessionStorage.clear());

test("opening creates nothing until the cook starts a draft", async () => {
  serve({ "GET /recipes/r/conversions": () => [],
    "POST /recipes/r/conversions": () => conversion });
  const user = userEvent.setup();
  show();
  const start = await screen.findByRole("button", { name: "Start conversion draft" });
  expect(calls("POST")).toHaveLength(0);
  await user.click(start);
  await screen.findByRole("region", { name: "Source" });
  expect(calls("POST")[0][2]).toMatchObject({ base_revision: "v",
    document: { title: "Butter sauce", engineering: { complete: false, totals: [], actions: [] } } });
});

test("shows source beside the proposal with provenance, field flags and the remainder", async () => {
  serve({ "GET /recipes/r/conversions": () => [conversion] });
  show();
  const source = await screen.findByRole("region", { name: "Source" });
  expect(source).toHaveTextContent("Melt 60 g butter.");
  expect(source).toHaveTextContent("https://example.org/soup");
  const editor = screen.getByRole("group", { name: "Engineering actions" });
  expect(within(editor).getByText("Check: Timing is unknown.")).toBeInTheDocument();
  expect(screen.getByRole("region", { name: "Uncertain fields" })).toHaveTextContent("duration · Melt: Timing is unknown.");
  expect(screen.getByRole("region", { name: "Resolved amounts" })).toHaveTextContent("Stir · 100 g butter: remainder 40 g");
  expect(calls("POST")).toHaveLength(0);
});

test("saves edits before approval, keeps them across reload and reuses the retry key", async () => {
  let fail = true;
  serve({ "GET /recipes/r/conversions": () => [conversion],
    "PATCH /conversions/c": body => {
      if (fail) { fail = false; throw new TypeError("offline"); }
      return { ...conversion, version: 2, document: (body as { document: Document }).document };
    } });
  const user = userEvent.setup();
  const view = show();
  await screen.findByRole("region", { name: "Source" });
  await user.type(screen.getAllByLabelText("label")[0], " gently");
  expect(screen.getByRole("button", { name: "Approve and save recipe" })).toBeDisabled();
  view.unmount();
  show();
  await waitFor(() => expect(screen.getAllByLabelText("label")[0]).toHaveValue("Melt gently"));
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByRole("alert");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Draft saved.");
  const [first, second] = calls("PATCH");
  expect(second[2]).toEqual(first[2]);
  expect(screen.getByRole("button", { name: "Approve and save recipe" })).toBeEnabled();
});

test("approval of a changed source keeps the edits and explains the next step", async () => {
  serve({ "GET /recipes/r/conversions": () => [conversion],
    "POST /conversions/c/decision": () => {
      throw new RequestError("changed", 409, { message: "Recipe changed", current_revision: "w" });
    } });
  const user = userEvent.setup();
  show();
  await user.click(await screen.findByRole("button", { name: "Approve and save recipe" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("The recipe changed since this draft was pinned");
  expect(screen.getAllByLabelText("label")[0]).toHaveValue("Melt");
  expect(screen.getByRole("button", { name: "Cancel draft" })).toBeEnabled();
});

test("approval reloads the saved recipe", async () => {
  const approved = { ...recipe, revision_id: "w", number: 2, document: proposal };
  serve({ "GET /recipes/r/conversions": () => [conversion],
    "POST /conversions/c/decision": () => ({ ...conversion, state: "approved" }),
    "GET /recipes/r": () => approved });
  const onApproved = vi.fn();
  const user = userEvent.setup();
  show({ onApproved });
  await user.click(await screen.findByRole("button", { name: "Approve and save recipe" }));
  await waitFor(() => expect(onApproved).toHaveBeenCalledWith(approved));
  expect(calls("POST")[0][2]).toMatchObject({ version: 1, decision: "approve" });
});

test("a draft saved elsewhere lets the cook keep their edits", async () => {
  const other = { ...conversion, version: 2 };
  let patched = 0;
  serve({ "GET /recipes/r/conversions": () => [conversion],
    "PATCH /conversions/c": body => {
      if (!patched++) throw new RequestError("This draft changed elsewhere.", 409, { message: "x", version: 2 });
      return { ...other, version: 3, document: (body as { document: Document }).document };
    },
    "GET /conversions/c": () => other });
  const user = userEvent.setup();
  show();
  await screen.findByRole("region", { name: "Source" });
  await user.type(screen.getAllByLabelText("label")[0], " gently");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await user.click(await screen.findByRole("button", { name: "Keep my edits" }));
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Draft saved.");
  expect(calls("PATCH")[1][2]).toMatchObject({ version: 2 });
  expect(screen.getAllByLabelText("label")[0]).toHaveValue("Melt gently");
});

test("reloading before choosing still warns about the draft saved elsewhere", async () => {
  let current = conversion;
  serve({ "GET /recipes/r/conversions": () => [current] });
  const user = userEvent.setup();
  const view = show();
  await screen.findByRole("region", { name: "Source" });
  await user.type(screen.getAllByLabelText("label")[0], " gently");
  view.unmount();
  current = { ...conversion, version: 2 };
  const second = show();
  await screen.findByRole("button", { name: "Keep my edits" });
  second.unmount();
  show();
  await screen.findByRole("button", { name: "Keep my edits" });
  expect(screen.getByRole("button", { name: "Save draft" })).toBeDisabled();
});

test("a recipe that will not reload after approval is not reported as a failed save", async () => {
  serve({ "GET /recipes/r/conversions": () => [conversion],
    "POST /conversions/c/decision": () => ({ ...conversion, state: "approved" }),
    "GET /recipes/r": () => { throw new TypeError("offline"); } });
  const user = userEvent.setup();
  show();
  await user.click(await screen.findByRole("button", { name: "Approve and save recipe" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("The recipe was saved but could not be reloaded");
  expect(screen.getByRole("status")).toHaveTextContent("Approved and saved.");
  expect(screen.queryByRole("button", { name: "Start conversion draft" })).not.toBeInTheDocument();
});

test("an expired session signs out", async () => {
  serve({ "GET /recipes/r/conversions": () => { throw new RequestError("Sign in required", 401); } });
  const onUnauthorized = vi.fn();
  show({ onUnauthorized });
  await waitFor(() => expect(onUnauthorized).toHaveBeenCalled());
});

const twoButters: Conversion = { ...conversion,
  source: { ...saved, ingredients: [...saved.ingredients, { id: "butter2", text: "100 g butter" }],
    steps: [{ id: "melt", text: "Melt twenty grams of butter." }, saved.steps[1]] } };

test("a cook chooses the occurrence and the passage that states an amount", async () => {
  serve({ "GET /recipes/r/conversions": () => [twoButters],
    "PATCH /conversions/c": body => ({ ...twoButters, version: 2, passages: (body as { passages: unknown[] }).passages }) });
  const user = userEvent.setup();
  show();
  const mark = await screen.findByRole("group", { name: "Mark the passage that states an amount" });
  const button = within(mark).getByRole("button", { name: "Mark passage" });
  await user.selectOptions(within(mark).getByLabelText("Source line"), "melt");
  expect(within(mark).getByLabelText("Passage")).toHaveValue("Melt twenty grams of butter.");
  expect(button).toBeDisabled();   // two identical names: the cook has to say which
  await user.selectOptions(within(mark).getByLabelText("Amount of"), "butter2");
  await user.clear(within(mark).getByLabelText("Passage"));
  await user.type(within(mark).getByLabelText("Passage"), "Thirty grams");
  expect(button).toBeDisabled();
  expect(mark).toHaveTextContent("Copy the words exactly as the source has them.");
  await user.clear(within(mark).getByLabelText("Passage"));
  await user.type(within(mark).getByLabelText("Passage"), "twenty grams of butter");
  await user.click(button);
  expect(screen.getByRole("region", { name: "Source" }))
    .toHaveTextContent("Marked for ingredient 2, 100 g butter: “twenty grams of butter”");
  expect(screen.getByRole("button", { name: "Approve and save recipe" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Draft saved.");
  expect(calls("PATCH")[0][2]).toMatchObject({ version: 1,
    passages: [{ ingredient_id: "butter2", line_id: "melt", text: "twenty grams of butter" }] });
});

test("a saved passage shows on reopening, and removing it survives a reload before saving", async () => {
  const marked = { ...twoButters,
    passages: [{ ingredient_id: "butter", line_id: "melt", text: "twenty grams of butter" }] };
  serve({ "GET /recipes/r/conversions": () => [marked] });
  const user = userEvent.setup();
  const view = show();
  expect(await screen.findByRole("region", { name: "Source" })).toHaveTextContent("“twenty grams of butter”");
  await user.click(screen.getByRole("button", { name: "Remove marked passage “twenty grams of butter”" }));
  view.unmount();
  show();
  expect(await screen.findByRole("region", { name: "Source" })).not.toHaveTextContent("“twenty grams of butter”");
  expect(screen.getByRole("button", { name: "Save draft" })).toBeEnabled();
});

test("shows the saved version and how the last review ended", async () => {
  serve({ "GET /recipes/r/conversions": () => [{ ...conversion, version: 4 }] });
  const view = show();
  expect(await screen.findByText("Draft in review · saved version 4")).toBeInTheDocument();
  view.unmount();
  serve({ "GET /recipes/r/conversions": () => [{ ...conversion, state: "rejected" }] });
  show();
  expect(await screen.findByText("The last review was rejected.")).toBeInTheDocument();
});

test("a save that answers after sign-out or an account switch changes nothing", async () => {
  let finish: (value: unknown) => void = () => {};
  serve({ "GET /recipes/r/conversions": () => [conversion],
    "PATCH /conversions/c": () => new Promise(resolve => { finish = resolve; }) });
  const user = userEvent.setup();
  show();
  await screen.findByRole("region", { name: "Source" });
  await user.type(screen.getAllByLabelText("label")[0], " gently");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  sessionStorage.setItem("platform-token", "bob");
  finish({ ...conversion, version: 2 });
  await waitFor(() => expect(screen.getByRole("button", { name: "Reject proposal" })).toBeEnabled());
  expect(screen.queryByText("Draft saved.")).not.toBeInTheDocument();
  expect(screen.getByText("Draft in review · saved version 1")).toBeInTheDocument();
});

test("signing out removes the unsaved conversion draft from the browser", async () => {
  serve({ "GET /recipes/r/conversions": () => [conversion] });
  const user = userEvent.setup();
  const view = show();
  await screen.findByRole("region", { name: "Source" });
  await user.type(screen.getAllByLabelText("label")[0], " gently");
  view.unmount();
  const stored = () => Object.keys(sessionStorage).map(key => sessionStorage.getItem(key)).join();
  expect(stored()).toContain("Melt gently");
  clearPrivateDrafts();
  expect(stored()).not.toContain("Melt gently");
});

test("every control is named and state is said in words", async () => {
  serve({ "GET /recipes/r/conversions": () => [{ ...conversion, stale: true, blockers: ["Add at least one action."] }] });
  show();
  await screen.findByRole("region", { name: "Source" });
  for (const role of ["button", "textbox", "combobox", "checkbox"]) {
    for (const control of screen.queryAllByRole(role)) expect(control).toHaveAccessibleName();
  }
  expect(screen.getByText(/so it cannot be approved/)).toBeInTheDocument();
  expect(screen.getByRole("region", { name: "Before approval" })).toHaveTextContent("Add at least one action.");
  expect(screen.getByRole("button", { name: "Approve and save recipe" })).toBeDisabled();
});

test("an approval that answers after the review closed updates nothing", async () => {
  let finish: (value: unknown) => void = () => {};
  serve({ "GET /recipes/r/conversions": () => [conversion],
    "POST /conversions/c/decision": () => new Promise(resolve => { finish = resolve; }) });
  const onApproved = vi.fn();
  const user = userEvent.setup();
  const view = show({ onApproved });
  await user.click(await screen.findByRole("button", { name: "Approve and save recipe" }));
  view.unmount();
  finish({ ...conversion, state: "approved" });
  await Promise.resolve();
  expect(onApproved).not.toHaveBeenCalled();
  expect(calls("GET").map(call => call[0])).toEqual(["/recipes/r/conversions"]);
});

test("the last state follows the draft that was just closed", async () => {
  serve({ "GET /recipes/r/conversions": () => [{ ...conversion, state: "rejected" }],
    "POST /recipes/r/conversions": () => conversion,
    "POST /conversions/c/decision": () => ({ ...conversion, state: "cancelled" }) });
  const user = userEvent.setup();
  show();
  await user.click(await screen.findByRole("button", { name: "Start conversion draft" }));
  await user.click(await screen.findByRole("button", { name: "Cancel draft" }));
  expect(await screen.findByText("The last review was cancelled.")).toBeInTheDocument();
  expect(screen.queryByText("The last review was rejected.")).not.toBeInTheDocument();
});

test("marking the same passage twice keeps one", async () => {
  serve({ "GET /recipes/r/conversions": () => [twoButters] });
  const user = userEvent.setup();
  show();
  const mark = await screen.findByRole("group", { name: "Mark the passage that states an amount" });
  for (let i = 0; i < 2; i++) {
    await user.selectOptions(within(mark).getByLabelText("Amount of"), "butter");
    await user.selectOptions(within(mark).getByLabelText("Source line"), "melt");
    await user.click(within(mark).getByRole("button", { name: "Mark passage" }));
  }
  expect(screen.getAllByRole("button", { name: /^Remove marked passage/ })).toHaveLength(1);
});

test("a marked passage is highlighted inside its whole source step", async () => {
  const text = "Melt twenty grams of butter in each tin.";
  serve({ "GET /recipes/r/conversions": () => [{ ...twoButters,
    source: { ...twoButters.source, steps: [{ id: "melt", text }, saved.steps[1]] },
    passages: [{ ingredient_id: "butter", line_id: "melt", text: "twenty grams of butter" },
      { ingredient_id: "butter2", line_id: "melt", text: "butter in each tin" }] }] });
  show();
  const source = await screen.findByRole("region", { name: "Source" });
  const marks = source.querySelectorAll("mark");
  expect([...marks].map(mark => mark.textContent)).toEqual(["twenty grams of butter in each tin"]);
  expect(marks[0]?.closest("li")).toHaveTextContent(text);
  expect(screen.getByRole("group", { name: "Mark the passage that states an amount" }))
    .toHaveTextContent("check the rest of its step");
});

test("a conversion from an image names its image, attribution, capture time and pinned text", async () => {
  const provenance = { method: "manual", revision_number: 1, import_method: "image", origin: null, source_image_id: "image-1",
    attribution: "Nan’s card", captured_at: "2026-12-21T10:00:00Z", transcript_version: 4, approved_revision: "revision-1" };
  serve({ "GET /recipes/r/conversions": () => [{ ...conversion, provenance }] });
  show();
  const facts = await screen.findByLabelText("Image provenance");
  for (const value of ["image-1", "Nan’s card", new Date("2026-12-21T10:00:00Z").toLocaleString(), "4", "revision-1"])
    expect(within(facts).getByText(value)).toBeVisible();
});
