import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { Button } from "./Button";
import { Card } from "./Card";
import { Checkbox } from "./Checkbox";
import { Chip } from "./Chip";
import { Close, Dialog, Sheet } from "./Dialog";
import { AmountInput, Input, Select } from "./Field";
import { Failed, Loading } from "./States";
import { say, Toaster } from "./Toast";
import { useDeviceTheme } from "./useDeviceTheme";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(Element.prototype, "getAnimations");
});

const later = (ms: number) =>
  act(() => vi.advanceTimersByTimeAsync(ms).then(() => {}));

const undoable = (words: string) => act(() => void say(words, () => {}));
const shown = () =>
  ["First", "Second", "Third"].filter((words) => screen.queryByText(words));
/** jsdom has no `PointerEvent`. */
const pointer = (
  type: "pointerover" | "pointerout",
  node: Element,
  pointerType: "mouse" | "touch",
) =>
  fireEvent(
    node,
    Object.assign(new MouseEvent(type, { bubbles: true }), { pointerType }),
  );
/** What the browser says when one comes onto this. After a finger has left, the mouse events come too. */
const comesOn = (node: Element, pointerType: "mouse" | "touch") => {
  pointer("pointerover", node, pointerType);
  if (pointerType === "touch") pointer("pointerout", node, pointerType);
  fireEvent.mouseEnter(node);
  fireEvent.mouseMove(node);
};
const see = (state: "hidden" | "visible") => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
  fireEvent(document, new Event("visibilitychange"));
};

it("a toast with Undo stays for 10 seconds, and longer under the mouse or visible focus", async () => {
  vi.useFakeTimers();
  render(<Toaster />);
  undoable("Soup removed");
  await later(9_900);
  const words = screen.getByText("Soup removed");
  comesOn(words, "mouse");
  await later(60_000);
  expect(words).toBeInTheDocument();
  act(() => screen.getByRole("button", { name: "Undo" }).focus());
  pointer("pointerover", document.body, "mouse");
  await later(60_000);
  expect(words).toBeInTheDocument();
  act(() => (document.activeElement as HTMLElement).blur());
  await later(1_000);
  expect(screen.queryByText("Soup removed")).toBeNull();
});

it.each([
  ["with Undo", () => {}],
  ["without Undo", undefined],
])("a tap on the words of a toast %s holds nothing", async (_, undo) => {
  vi.useFakeTimers();
  render(<Toaster />);
  act(() => void say("First", undo));
  await later(5_000);
  comesOn(screen.getByText("First"), "touch");
  await later(4_900);
  expect(shown()).toEqual(["First"]);
  await later(1_000);
  expect(shown()).toEqual([]);
});

it("a hold stops the time of every toast and keeps the rest of each", async () => {
  vi.useFakeTimers();
  render(<Toaster />);
  undoable("First");
  await later(2_000);
  undoable("Second");
  await later(2_000);
  undoable("Third");
  await later(2_000);
  comesOn(screen.getByText("Third"), "mouse");
  await later(14_000);
  expect(shown()).toEqual(["First", "Second", "Third"]);
  // The mouse leaves the window.
  pointer("pointerout", screen.getByText("Third"), "mouse");
  await later(3_500);
  expect(shown()).toEqual(["First", "Second", "Third"]);
  await later(1_000);
  expect(shown()).toEqual(["Second", "Third"]);
  await later(2_000);
  expect(shown()).toEqual(["Third"]);
  await later(2_000);
  expect(shown()).toEqual([]);
});

it("a toast that goes from under a mouse holds no other", async () => {
  vi.useFakeTimers();
  render(<Toaster />);
  undoable("First");
  undoable("Second");
  const close = screen.getAllByRole("button", { name: "Close message" })[0];
  comesOn(close, "mouse");
  fireEvent.click(close);
  await later(11_000);
  expect(shown()).toEqual([]);
});

it("hidden time does not count, and a window without the focus does", async () => {
  vi.useFakeTimers();
  render(<Toaster />);
  undoable("First");
  await later(4_000);
  see("hidden");
  fireEvent.blur(window);
  undoable("Second");
  await later(60_000);
  // No focus event follows.
  see("visible");
  await later(5_500);
  expect(shown()).toEqual(["First", "Second"]);
  await later(1_000);
  expect(shown()).toEqual(["Second"]);
  await later(3_000);
  expect(shown()).toEqual(["Second"]);
  await later(1_000);
  expect(shown()).toEqual([]);
});

it("a toast that stays has no time, and only its caller or Close takes it away", async () => {
  vi.useFakeTimers();
  render(<Toaster />);
  let close = () => {};
  act(() => {
    close = say("First", undefined, true);
    say("Second", undefined, true);
  });
  comesOn(screen.getByText("First"), "touch");
  see("hidden");
  await later(1_000);
  see("visible");
  await later(60_000);
  expect(shown()).toEqual(["First", "Second"]);
  act(() => close());
  await later(0);
  expect(shown()).toEqual(["Second"]);
  fireEvent.click(screen.getByRole("button", { name: "Close message" }));
  await later(0);
  expect(shown()).toEqual([]);
});

it("the next press of Undo counts once, also while the toast fades after its time", async () => {
  vi.useFakeTimers();
  // The fade takes until this is called.
  let fades = true;
  let end = () => {};
  const finished = new Promise<void>((resolve) => (end = resolve));
  Element.prototype.getAnimations = () =>
    (fades
      ? [{ finished, pending: false, playState: "running" }]
      : []) as never;
  const undo = vi.fn();
  render(<Toaster />);
  act(() => void say("First", undo));
  await later(10_500);
  const button = screen.getByRole("button", { name: "Undo" });
  expect(button.closest("[data-ending-style]")).not.toBeNull();
  fireEvent.click(button);
  fireEvent.click(button);
  expect(undo).toHaveBeenCalledTimes(1);
  fades = false;
  end();
  // The library waits for a real frame.
  vi.useRealTimers();
  await waitFor(() => expect(shown()).toEqual([]));
});

it("Undo runs once and closes its own toast", async () => {
  const undo = vi.fn();
  render(<Toaster />);
  act(() => {
    say("Soup removed", undo);
    say("Saved");
  });
  await userEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(undo).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("Soup removed")).toBeNull();
  expect(screen.getByText("Saved")).toBeInTheDocument();
});

it("a screen can say something before the Toaster is there", async () => {
  const Screen = () => {
    useEffect(() => say("Saved on the way"), []);
    return null;
  };
  render(
    <>
      <Screen />
      <Toaster />
    </>,
  );
  expect(await screen.findByText("Saved on the way")).toBeInTheDocument();
});

it("a field keeps the description and the mark of its caller", () => {
  render(
    <>
      <p id="note">From the label</p>
      <Input label="Milk" hint="In cups" aria-describedby="note" aria-invalid />
      <Select label="Unit" aria-describedby="note" />
    </>,
  );
  const milk = screen.getByRole("textbox", { name: "Milk" });
  expect(milk).toBeInvalid();
  expect(milk).toHaveAccessibleDescription("From the label In cups");
  expect(
    screen.getByRole("combobox", { name: "Unit" }),
  ).toHaveAccessibleDescription("From the label");
});

it("the page follows the device until the last screen that asked is gone", () => {
  const Screen = () => {
    useDeviceTheme();
    return null;
  };
  const marked = () => document.documentElement.dataset.theme;
  const first = render(<Screen />);
  const second = render(<Screen />);
  first.unmount();
  expect(marked()).toBe("device");
  second.unmount();
  expect(marked()).toBeUndefined();
});

it("every toast stays, however many come", () => {
  render(<Toaster />);
  act(() => {
    for (let n = 1; n <= 5; n++) say(`Removed ${n}`, () => {});
  });
  const undos = screen.getAllByRole("button", { name: "Undo" });
  expect(undos.length).toBeGreaterThanOrEqual(5);
  for (const undo of undos)
    expect(undo.closest("[data-limited], [inert]")).toBeNull();
});

it("a toast and an error are announced", async () => {
  render(
    <>
      <Toaster />
      <Failed title="Your recipes did not load" />
      <Loading words="Loading your recipes…" />
    </>,
  );
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Your recipes did not load",
  );
  expect(screen.getByRole("status")).toHaveTextContent("Loading your recipes…");
  act(() => void say("Heard by everyone"));
  const words = await screen.findAllByText("Heard by everyone");
  expect(words.some((word) => word.closest('[aria-live="polite"]'))).toBe(true);
  expect(document.body).toHaveFocus();
});

it("states are told without color", () => {
  render(
    <>
      <Chip chosen>All</Chip>
      <Chip chosen={false}>Quick</Chip>
      <Checkbox defaultChecked>Butter</Checkbox>
      <Button disabled>Print</Button>
      <Button busy="Saving…">Save</Button>
      <Input label="Link" error="Start with https://" />
    </>,
  );
  const button = (name: string) => screen.getByRole("button", { name });
  expect(button("All")).toHaveAttribute("aria-pressed", "true");
  expect(button("All").querySelector("svg")).not.toBeNull();
  expect(button("Quick").querySelector("svg")).toBeNull();
  expect(screen.getByRole("checkbox", { name: "Butter" })).toBeChecked();
  expect(button("Print")).toHaveClass("border-dashed");
  expect(button("Saving…")).toHaveClass("border-dashed");
  const link = screen.getByRole("textbox", { name: "Link" });
  expect(link).toBeInvalid();
  expect(link).toHaveAccessibleDescription("Start with https://");
});

it("a busy button keeps the focus and takes no press", async () => {
  const press = vi.fn();
  const { rerender } = render(<Button onClick={press}>Save</Button>);
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  rerender(
    <Button onClick={press} busy="Saving…">
      Save
    </Button>,
  );
  const busy = screen.getByRole("button", { name: "Saving…" });
  expect(busy).toHaveFocus();
  await userEvent.click(busy);
  expect(press).toHaveBeenCalledTimes(1);
});

it("a part hands on its ref and its place", () => {
  const input = { current: null as HTMLInputElement | null };
  const select = { current: null as HTMLSelectElement | null };
  const button = { current: null as HTMLButtonElement | null };
  render(
    <Card data-testid="card" className="mt-4">
      <Input label="Name" ref={input} />
      <Select label="Unit" ref={select} />
      <Button ref={button} className="ml-4">
        Go
      </Button>
    </Card>,
  );
  const card = within(screen.getByTestId("card"));
  expect(card.getByRole("textbox", { name: "Name" })).toBe(input.current);
  expect(card.getByRole("combobox", { name: "Unit" })).toBe(select.current);
  expect(card.getByRole("button", { name: "Go" })).toBe(button.current);
  expect(screen.getByTestId("card")).toHaveClass("mt-4");
  expect(button.current).toHaveClass("ml-4");
});

it("the amount input keeps the exact amount until someone edits it", async () => {
  const edit = vi.fn();
  render(<AmountInput label="Milk" value="2.5000000" unit="g" onEdit={edit} />);
  const box = screen.getByRole("textbox", { name: "Milk" });
  await userEvent.click(box);
  await userEvent.tab();
  expect(edit).not.toHaveBeenCalled();
  await userEvent.type(box, "1");
  expect(edit).toHaveBeenCalledTimes(1);
});

it.each([
  ["Keep", "Delete soup"],
  ["Delete", "Soup is gone"],
])("after %s in a dialog the focus is on “%s”", async (press, focused) => {
  const heading = { current: null as HTMLHeadingElement | null };
  render(
    <>
      <h1 ref={heading} tabIndex={-1}>
        Soup is gone
      </h1>
      <Dialog
        title="Delete it?"
        trigger={<Button>Delete soup</Button>}
        actions={
          <>
            <Close>
              <Button>Keep</Button>
            </Close>
            <Close>
              <Button onClick={() => heading.current!.focus()}>Delete</Button>
            </Close>
          </>
        }
      />
    </>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Delete soup" }));
  await userEvent.click(await screen.findByRole("button", { name: press }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await act(async () => {});
  expect(screen.getByText(focused)).toHaveFocus();
});

/** Closes every watcher that is there with one request, as a browser may. */
function closeWatchers() {
  const live = new Set<Fake>();
  class Fake {
    onclose: (() => void) | null = null;
    constructor() {
      live.add(this);
    }
    destroy() {
      live.delete(this);
    }
  }
  vi.stubGlobal("CloseWatcher", Fake);
  const request = () =>
    act(() => {
      const all = [...live];
      live.clear();
      all.forEach((each) => each.onclose?.());
    });
  return { live, request };
}
const sheets = () =>
  screen.queryAllByRole("dialog").map((each) => each.textContent);

it("a close request closes the topmost sheet only", async () => {
  const { live, request } = closeWatchers();
  const user = userEvent.setup();
  render(
    <Sheet title="First" trigger={<Button>Open first</Button>}>
      <Dialog title="Second" trigger={<Button>Open second</Button>}>
        Sure?
      </Dialog>
    </Sheet>,
  );
  expect(live.size).toBe(0);
  await user.click(screen.getByRole("button", { name: "Open first" }));
  await user.click(screen.getByRole("button", { name: "Open second" }));
  expect(live.size).toBe(1);
  const before = window.history.length;
  request();
  await waitFor(() =>
    expect(sheets()).toEqual([expect.stringMatching(/^First/)]),
  );
  expect(live.size).toBe(1);
  request();
  await waitFor(() => expect(sheets()).toEqual([]));
  expect(screen.getByRole("button", { name: "Open first" })).toHaveFocus();
  // Back leaves the page again, also after a sheet that was closed in another way.
  expect(live.size).toBe(0);
  await user.click(screen.getByRole("button", { name: "Open first" }));
  expect(live.size).toBe(1);
  await user.click(screen.getByRole("button", { name: "Close" }));
  expect(live.size).toBe(0);
  expect(window.history.length).toBe(before);
});

it("a sheet that stays open takes the next one too", () => {
  const { live, request } = closeWatchers();
  const asked = vi.fn();
  function Saving() {
    const [busy, setBusy] = useState(true);
    const [open, setOpen] = useState(true);
    return (
      <Sheet
        title="Saving"
        open={open}
        onOpenChange={(next) => {
          asked(next);
          if (busy) setBusy(false);
          else setOpen(next);
        }}
      />
    );
  }
  const { unmount } = render(<Saving />);
  request();
  expect(asked.mock.calls).toEqual([[false]]);
  expect(live.size).toBe(1);
  request();
  expect(asked).toHaveBeenCalledTimes(2);
  expect(live.size).toBe(0);
  unmount();
  // A page that is left with a sheet open leaves nothing behind.
  const { unmount: leave } = render(<Saving />);
  expect(live.size).toBe(1);
  leave();
  expect(live.size).toBe(0);
});

it("without close requests of the browser a sheet works as before", async () => {
  const user = userEvent.setup();
  render(<Sheet title="First" trigger={<Button>Open</Button>} />);
  await user.click(screen.getByRole("button", { name: "Open" }));
  expect(sheets()).toHaveLength(1);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(sheets()).toEqual([]));
});
