import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { Button } from "./Button";
import { Dialog, Sheet } from "./Dialog";

type Place = [x: number, y: number];
const touches = (...places: Place[]) => ({
  touches: places.map(([clientX, clientY]) => ({ clientX, clientY })),
});
/** Whether the app holds a move from 100, 100 to there. */
function held(on: Element, to: Place, ...others: Place[]) {
  const and = others.map((): Place => [200, 200]);
  fireEvent.touchStart(on, touches([100, 100], ...and));
  // It is false once somebody prevented what the browser does.
  return !fireEvent.touchMove(on, touches(to, ...others));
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
    // Up, sideways, more sideways than down, and two fingers.
    expect(held(on, [100, 20])).toBe(false);
    expect(held(on, [180, 100])).toBe(false);
    expect(held(on, [180, 140])).toBe(false);
    expect(held(on, [100, 180], [200, 260])).toBe(false);
  }
  // The field or the sheet around it can still scroll up.
  field.scrollTop = 10;
  expect(held(field, [100, 180])).toBe(false);
  expect(held(sheet, [100, 180])).toBe(true);
  field.scrollTop = 0;
  sheet.scrollTop = 200;
  expect(held(field, [100, 180])).toBe(false);
  expect(held(beside, [100, 180])).toBe(true);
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
