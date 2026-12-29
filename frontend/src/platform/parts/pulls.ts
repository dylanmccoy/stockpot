/** Whether something from `node` up to `end` is scrolled down, so that a pull down scrolls it. */
function canScrollUp(node: EventTarget | null, end: Element) {
  for (
    let box = node instanceof Element ? node : null;
    box;
    box = box === end ? null : box.parentElement
  )
    if (box.scrollTop > 0) return true;
  return false;
}

/**
 * A ref for what lies over the page. A pull down that nothing in it can scroll ends there. An
 * iPhone would else pull the page behind it, and load it again.
 *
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
    const [{ clientX, clientY }] = event.touches;
    const down = clientY - from.y;
    if (down > Math.abs(clientX - from.x) && !canScrollUp(event.target, over))
      event.preventDefault();
  };
  over.addEventListener("touchstart", start, { passive: true });
  over.addEventListener("touchmove", move, { passive: false });
  return () => {
    over.removeEventListener("touchstart", start);
    over.removeEventListener("touchmove", move);
  };
}
