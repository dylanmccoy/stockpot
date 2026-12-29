import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { Button } from "./Button";
import { Dialog, Sheet } from "./Dialog";
import { say, Toaster } from "./Toast";

afterEach(() => vi.unstubAllGlobals());

type Place = [x: number, y: number];
const touches = (...places: Place[]) => ({
  touches: places.map(([clientX, clientY]) => ({ clientX, clientY })),
});
/** Whether the app holds a move from 100, 100 to there. */
function held(on: Element, to: Place, ...others: Place[]) {
  const starts = others.map((): Place => [200, 200]);
  fireEvent.touchStart(on, touches([100, 100], ...starts));
  // It is false once somebody prevented what the browser does.
  return !fireEvent.touchMove(on, touches(to, ...others));
}
/** jsdom lays nothing out. */
function scrolls(
  box: HTMLElement,
  size: "Width" | "Height",
  overflow: "overflowX" | "overflowY",
) {
  Object.defineProperty(box, "scroll" + size, { value: 500 });
  Object.defineProperty(box, "client" + size, { value: 100 });
  box.style[overflow] = "auto";
}
const open = (name: string) =>
  userEvent.click(screen.getByRole("button", { name }));

it("which pull is cancelled", async () => {
  render(
    <Sheet title="Garlic" trigger={<Button>Open</Button>}>
      <textarea aria-label="Words" />
    </Sheet>,
  );
  await open("Open");
  const sheet = await screen.findByRole("dialog");
  const field = screen.getByLabelText("Words");
  const beside = document.querySelector("[data-beside]")!;
  for (const on of [sheet, field, beside]) {
    expect(held(on, [100, 101])).toBe(true);
    expect(held(on, [140, 180])).toBe(true);
    // Slantwise, and up where nothing scrolls. The browser would keep the finger for the way down.
    expect(held(on, [118, 117])).toBe(true);
    expect(held(on, [100, 60])).toBe(true);
    // Sideways, far more sideways than down, and two fingers.
    expect(held(on, [180, 100])).toBe(false);
    expect(held(on, [180, 140])).toBe(false);
    expect(held(on, [100, 180], [200, 260])).toBe(false);
  }
  // What is under the finger scrolls: the field up and down, the sheet sideways.
  scrolls(field, "Height", "overflowY");
  expect(held(field, [100, 60])).toBe(false);
  expect(held(field, [100, 180])).toBe(true);
  scrolls(sheet, "Width", "overflowX");
  expect(held(sheet, [118, 117])).toBe(false);
  expect(held(sheet, [117, 118])).toBe(true);
  // The field or the sheet around it can still scroll up.
  field.scrollTop = 10;
  expect(held(field, [100, 180])).toBe(false);
  expect(held(sheet, [100, 180])).toBe(true);
  field.scrollTop = 0;
  sheet.scrollTop = 200;
  expect(held(field, [100, 180])).toBe(false);
  expect(held(beside, [100, 180])).toBe(true);
});

it("a zoomed page and a selection move under the finger", async () => {
  render(
    <Sheet title="Garlic" trigger={<Button>Open</Button>}>
      <textarea aria-label="Words" defaultValue="Chop it" />
    </Sheet>,
  );
  await open("Open");
  const sheet = await screen.findByRole("dialog");
  const field = screen.getByLabelText<HTMLTextAreaElement>("Words");
  const view = { scale: 2, height: window.innerHeight / 2, offsetTop: 0 };
  vi.stubGlobal("visualViewport", view);
  // At its top there is nothing above to bring back.
  expect(held(sheet, [100, 180])).toBe(true);
  expect(held(sheet, [100, 20])).toBe(false);
  view.offsetTop = 100;
  expect(held(sheet, [100, 180])).toBe(false);
  vi.unstubAllGlobals();
  expect(held(field, [100, 180])).toBe(true);
  field.setSelectionRange(0, 4);
  expect(held(field, [100, 180])).toBe(false);
});

it("a message holds a pull only over a sheet", async () => {
  render(
    <>
      <Sheet title="Garlic" trigger={<Button>Open</Button>} />
      <Toaster />
    </>,
  );
  act(() => void say("Recipe archived"));
  const words = await screen.findByText("Recipe archived");
  expect(held(words, [100, 180])).toBe(false);
  await open("Open");
  await screen.findByRole("heading", { name: "Garlic", hidden: true });
  expect(held(words, [100, 180])).toBe(true);
  // With many, an older one above comes down until the first is there. The newest is at 0.
  const all = words.closest<HTMLElement>("[data-ui].flex-col-reverse")!;
  scrolls(all, "Height", "overflowY");
  all.style.flexDirection = "column-reverse";
  expect(held(words, [100, 180])).toBe(false);
  all.scrollTop = -400;
  expect(held(words, [100, 180])).toBe(true);
});

it("a question holds a pull too, and no move is cancelled once it is closed", async () => {
  render(<Dialog title="Sure?" trigger={<Button>Ask</Button>} />);
  expect(held(document.body, [100, 180])).toBe(false);
  await open("Ask");
  expect(held(await screen.findByRole("dialog"), [100, 180])).toBe(true);
  await open("Close");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(document.querySelector("[data-beside]")).toBeNull();
  expect(held(document.body, [100, 180])).toBe(false);
  expect(held(screen.getByRole("button"), [100, 180])).toBe(false);
});
