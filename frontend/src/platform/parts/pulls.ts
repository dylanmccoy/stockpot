/** What the finger is on, from the inside out, up to `over`. */
function boxesUnder(target: EventTarget | null, over: Element) {
  const boxes: Element[] = [];
  let box = target instanceof Element ? target : null;
  for (; box; box = box === over ? null : box.parentElement) boxes.push(box);
  return boxes;
}
const SCROLLS = /auto|scroll/;
const scrollsSideways = (box: Element) =>
  box.scrollWidth > box.clientWidth &&
  SCROLLS.test(getComputedStyle(box).overflowX);
/** How far what is above it can still come down. The newest message is last, so there 0 is the end. */
const above = (box: Element) =>
  getComputedStyle(box).flexDirection === "column-reverse"
    ? box.scrollHeight - box.clientHeight + box.scrollTop
    : box.scrollTop;
const scrollsUpOrDown = (box: Element) =>
  box.scrollHeight > box.clientHeight &&
  SCROLLS.test(getComputedStyle(box).overflowY);

/** Whether a finger moves the end of a selection. */
function selects(target: EventTarget | null, over: Element) {
  const chosen = getSelection();
  if (chosen?.type === "Range" && over.contains(chosen.anchorNode)) return true;
  return (
    (target instanceof HTMLTextAreaElement ||
      target instanceof HTMLInputElement) &&
    target.selectionStart !== target.selectionEnd
  );
}

/**
 * A ref for what lies over the page. While a sheet or question is open, a pull that nothing in it
 * can scroll ends there. Safari can else pull the page behind it, and load it again.
 *
 * Safari decides with the first move who gets the finger, so one that goes up first is held too.
 * `overscroll-behavior` does not do this for a box that has nothing to scroll. React adds its
 * `onTouchMove` as passive, and then it cannot hold a move.
 */
export function keepsPulls(over: HTMLElement | null) {
  if (!over) return;
  let from: { x: number; y: number } | null = null;
  const start = ({ touches }: TouchEvent) => {
    from =
      touches.length === 1
        ? { x: touches[0].clientX, y: touches[0].clientY }
        : null;
  };
  const move = (event: TouchEvent) => {
    // Two fingers zoom.
    if (!from || event.touches.length !== 1) return;
    // A message stays when the sheet under it is gone.
    if (!document.querySelector("[data-beside]")) return;
    const [{ clientX, clientY }] = event.touches;
    const down = clientY - from.y;
    const across = Math.abs(clientX - from.x);
    // A swipe is the browser's, such as the one that goes back.
    if (across >= 2 * Math.abs(down)) return;
    const { target } = event;
    const boxes = boxesUnder(target, over);
    if (across >= Math.abs(down) && boxes.some(scrollsSideways)) return;
    // A zoomed page, or one with the keyboard open, moves under the finger.
    const view = window.visualViewport;
    const free =
      down > 0
        ? boxes.some((box) => above(box) >= 1) || (view?.offsetTop ?? 0) >= 1
        : boxes.some(scrollsUpOrDown) ||
          (!!view && (view.scale > 1 || view.height < window.innerHeight - 1));
    if (!free && !selects(target, over)) event.preventDefault();
  };
  over.addEventListener("touchstart", start, { passive: true });
  over.addEventListener("touchmove", move, { passive: false });
  return () => {
    over.removeEventListener("touchstart", start);
    over.removeEventListener("touchmove", move);
  };
}
