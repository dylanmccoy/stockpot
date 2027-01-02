import { useEffect, type RefObject } from "react";

const TICK_MS = 250;
/** 10 seconds (U02-D1). */
const TICKS = 40;

/** What the mouse is on. */
let underMouse: EventTarget | null = null;

/**
 * Follows the mouse until the result is called. After a tap the browser sends mouse events too, and
 * `:hover` stays until the next tap, so only a pointer event tells a mouse from a finger.
 */
export function followMouse() {
  const over = (event: PointerEvent) => {
    if (event.pointerType === "mouse") underMouse = event.target;
  };
  const out = (event: PointerEvent) => {
    if (event.pointerType === "mouse") underMouse = event.relatedTarget;
  };
  document.addEventListener("pointerover", over, true);
  document.addEventListener("pointerout", out, true);
  return () => {
    document.removeEventListener("pointerover", over, true);
    document.removeEventListener("pointerout", out, true);
    underMouse = null;
  };
}

/** Whether the time of all messages stands still. If one below went, this one would move away from the mouse. */
const isHeld = (messages: Element) =>
  document.visibilityState === "hidden" ||
  (underMouse instanceof Node && messages.contains(underMouse)) ||
  messages.matches(":focus-visible") ||
  messages.querySelector(":focus-visible") !== null;

/**
 * Calls `end` once this message has stood for its time. The library has a time too, but after a tap
 * or a window that lost the focus it can wait forever.
 *
 * It asks in short steps instead of waiting for an event that says that a hold has ended, because
 * an iPhone may send none. A page that was asleep misses its steps, so that time does not count.
 */
export function useMessageTime(
  message: RefObject<Element | null>,
  runs: boolean,
  end: () => void,
) {
  useEffect(() => {
    if (!runs) return;
    let left = TICKS;
    const clock = setInterval(() => {
      const messages = message.current?.parentElement;
      if (!messages || isHeld(messages) || --left > 0) return;
      clearInterval(clock);
      end();
    }, TICK_MS);
    return () => clearInterval(clock);
    // `end` is new with each render, and always closes the same message.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [message, runs]);
}
