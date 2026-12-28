import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ignoreSecondTaps } from "./secondTap";

// A page of rows of 50 px. What stands in them is drawn anew by each test.
const ROW_PX = 50;
let pressed: string[] = [];
let end: () => void;
const draw = (html: string) => (document.body.innerHTML = html);
const rows = () =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-row]"));

beforeEach(() => {
  pressed = [];
  document.elementFromPoint = (_, y) => rows()[Math.floor(y / ROW_PX)] ?? null;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const at = rows().findIndex((row) => row === this || row.contains(this));
      return new DOMRect(0, at * ROW_PX, 300, ROW_PX);
    },
  );
  const note = ({ target }: Event) =>
    pressed.push((target as Element).textContent || (target as Element).id);
  document.body.addEventListener("click", note);
  const stop = ignoreSecondTaps();
  end = () => {
    stop();
    document.body.removeEventListener("click", note);
  };
});
afterEach(() => {
  end();
  history.replaceState(null, "", "/");
  vi.restoreAllMocks();
});

function send(type: string, target: Element, at: number, more: object) {
  const event = new MouseEvent(type, {
    ...{ bubbles: true, cancelable: true, detail: 1 },
    ...more,
  });
  Object.defineProperty(event, "timeStamp", { value: at });
  if (type === "pointerdown")
    Object.defineProperty(event, "isPrimary", { value: true });
  target.dispatchEvent(event);
}
/** A tap on what is in a row, at a time in milliseconds. */
function tap(row: number, at: number, dy = 25, long = 0) {
  const target = document.elementFromPoint(100, row * ROW_PX + dy)!;
  const place = { clientX: 100, clientY: row * ROW_PX + dy };
  for (const type of ["pointerdown", "mousedown", "click"])
    send(type, target, type === "pointerdown" ? at : at + long, place);
}
const button = (name: string, more = "") =>
  `<button data-row ${more}>${name}</button>`;
const list = (...names: string[]) =>
  `<ul>${names.map((name) => `<li>${button(name)}</li>`).join("")}</ul>`;

test("something else that came under the finger", () => {
  for (const [start, then, counts] of [
    [0, 100, false],
    [5000, 699, false],
    [10000, 700, true],
  ] as const) {
    pressed = [];
    draw(button("Finish"));
    tap(0, start);
    draw(button("Clean plates"));
    tap(0, start + then);
    expect(pressed).toEqual(counts ? ["Finish", "Clean plates"] : ["Finish"]);
  }
});

test("a button that goes away under the finger", () => {
  /** A tap whose finger is still down when the page is drawn anew. */
  const during = (first: string, then: string, at: number) => {
    const place = { clientX: 100, clientY: 25 };
    draw(first);
    send("pointerdown", rows()[0], at, place);
    draw(then);
    send("click", rows()[0], at + 80, place);
  };
  const behind = '<a data-row href="#x">Finish together</a>';
  during(button("Tap to turn on sound"), behind, 0);
  expect(pressed).toEqual([]);
  tap(0, 1000);
  expect(pressed).toEqual(["Finish together"]);
  // Drawn anew it is still the same.
  during(button("+"), button("+"), 5000);
  expect(pressed).toEqual(["Finish together", "+"]);
  // Also when its name comes from what is around it.
  const row = `<div data-own="Bread">${button("Undo")}</div>`;
  const place = { clientX: 100, clientY: 25 };
  draw(row);
  send("pointerdown", rows()[0], 9000, place);
  rows()[0].outerHTML = button("Undo");
  send("click", rows()[0], 9080, place);
  expect(pressed).toEqual(["Finish together", "+", "Undo"]);
});

test("a third tap is no longer for the first one", () => {
  draw(button("Finish"));
  tap(0, 0);
  draw(button("Clean plates"));
  for (const at of [250, 500, 750]) tap(0, at);
  expect(pressed).toEqual(["Finish", "Clean plates"]);
});

test("a tap somewhere else", () => {
  draw(button("Finish") + button("Settings"));
  tap(0, 0);
  draw(button("Clean plates") + button("Done"));
  tap(1, 200);
  expect(pressed).toEqual(["Finish", "Done"]);
});

test("the same button, as fast as anyone can", () => {
  draw(button("+"));
  for (let at = 0; at < 500; at += 100) tap(0, at);
  // Drawn anew it is still the same.
  draw(button("+"));
  tap(0, 550);
  expect(pressed).toHaveLength(6);
  // Of another page it is another one.
  history.replaceState(null, "", "/meals");
  draw(button("+"));
  tap(0, 600);
  expect(pressed).toHaveLength(6);
});

test("another button of the same name", () => {
  draw(button("Undo") + button("Undo"));
  tap(1, 0);
  rows()[1].remove();
  document.body.prepend(document.createElement("p"));
  document.querySelector("p")!.dataset.row = "";
  tap(1, 250);
  expect(pressed).toEqual(["Undo"]);
});

test("Undo of a message that came in between", () => {
  const message = (id: string) =>
    `<div data-own="${id}">${button("Undo")}</div>`;
  draw(message("Bread"));
  tap(0, 0);
  draw(message("Bread"));
  tap(0, 200);
  draw(message("Soup"));
  tap(0, 400);
  expect(pressed).toEqual(["Undo", "Undo"]);
});

test("a long first tap", () => {
  draw(button("Finish"));
  tap(0, 0, 25, 400);
  draw(button("Clean plates"));
  tap(0, 1000);
  expect(pressed).toEqual(["Finish"]);
});

test("a button that was beside it all the time", () => {
  draw(button("−") + button("+"));
  tap(0, 0, 40);
  tap(1, 150, 5);
  expect(pressed).toEqual(["−", "+"]);
});

test("a button from beside it that slid under the finger", () => {
  draw(button("Pasta") + button("Eggs", "class=stop"));
  tap(1, 0, 5);
  draw("<p data-row></p>" + button("Pasta"));
  tap(1, 150, 5);
  expect(pressed).toEqual(["Eggs"]);
});

test("the next row of the same list, at an even pace", () => {
  draw(list("Flour", "Milk", "Eggs"));
  tap(0, 0);
  const next = () => document.querySelector("li")!.remove();
  next();
  tap(0, 200);
  expect(pressed).toEqual(["Flour"]);
  tap(0, 400);
  next();
  tap(0, 800);
  expect(pressed).toEqual(["Flour", "Milk", "Eggs"]);
});

test("the next row of a list that keeps its rooms", () => {
  draw(list("Rice", "Pasta").replace("<ul>", "<ul data-rooms>"));
  tap(0, 0);
  document.querySelector("li")!.remove();
  tap(0, 600);
  expect(pressed).toEqual(["Rice"]);
  tap(0, 700);
  expect(pressed).toEqual(["Rice", "Pasta"]);
});

test("beside a menu, which closes before the click", () => {
  draw("<div data-row></div>");
  const place = { clientX: 100, clientY: 25 };
  for (const type of ["pointerdown", "mousedown"])
    send(type, rows()[0], 0, place);
  draw(button("Milk"));
  send("click", document.body, 0, place);
  pressed = [];
  tap(0, 400);
  expect(pressed).toEqual([]);
  tap(0, 800);
  expect(pressed).toEqual(["Milk"]);
});

test("a button drawn anew under the finger can be pressed again", () => {
  draw(button("Save"));
  const place = { clientX: 100, clientY: 25 };
  for (const type of ["pointerdown", "mousedown"])
    send(type, rows()[0], 0, place);
  draw(button("Save"));
  send("click", document.body, 0, place);
  pressed = [];
  tap(0, 300);
  expect(pressed).toEqual(["Save"]);
});

test("a label and its box are one control", () => {
  const box = (name: string) =>
    `<label data-row>${name}<input type="checkbox" id="${name}"></label>`;
  draw(box("Flour"));
  tap(0, 0);
  tap(0, 150);
  // Each tap reaches the words, and through them the box.
  expect(pressed).toEqual(["Flour", "Flour", "Flour", "Flour"]);
  draw(box("Milk"));
  tap(0, 300);
  expect(pressed).toHaveLength(4);
  expect(document.querySelector("input")!.checked).toBe(false);
});

test("a field, and words", () => {
  draw(button("Edit"));
  tap(0, 0);
  draw(`<input data-row id="field">`);
  tap(0, 200);
  draw(`<p data-row>Knead the dough</p>`);
  tap(0, 300);
  expect(pressed).toEqual(["Edit", "field", "Knead the dough"]);
});

test("a press without a place", () => {
  draw(button("Finish"));
  tap(0, 0);
  draw(button("Clean plates"));
  // As a keyboard sends it.
  document.querySelector("button")!.click();
  expect(pressed).toEqual(["Finish", "Clean plates"]);
});

test("whoever scrolls or types in between", () => {
  for (const [i, type] of ["pointercancel", "wheel", "keydown"].entries()) {
    pressed = [];
    draw(button("Finish"));
    tap(0, i * 5000);
    draw(button("Clean plates"));
    window.dispatchEvent(new Event(type));
    tap(0, i * 5000 + 300);
    expect(pressed).toEqual(["Finish", "Clean plates"]);
  }
});

test("a tap that hit nothing", () => {
  draw(`<p data-row>Loading…</p>`);
  tap(0, 0);
  draw(button("Cook"));
  tap(0, 200);
  expect(pressed).toEqual(["Loading…", "Cook"]);
});
