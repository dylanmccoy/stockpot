/** A second press this soon is for what the first one was for. Nobody has read and aimed anew yet. */
const SOON_MS = 700;
/** Rows of one list can be pressed one after the other without a look at each. */
const NEXT_ROW_MS = 350;
/** Half a button. Whoever aims at something else presses farther away. */
const NEAR_PX = 24;

const ROLES = ["button", "link", "checkbox", "radio", "switch", "tab", "option"]
  .map((role) => `[role=${role}]`)
  .join();
const INPUTS = "[type=checkbox], [type=radio], [type=file], [type=range]";
const CONTROLS = `a[href], button, summary, [role^=menuitem], ${ROLES}, ${INPUTS}`;
const LISTS = "ul, ol, tbody, fieldset, [role=group], [role=list]";

type Known = { node: Element; name: string; box: DOMRect };
type Press = { x: number; y: number; at: number; there: Known[] };
type Made = Press & { on: Known; list: Element | null; path: string };

/** Typing starts in a field and nothing is lost by it, so a field is no control here. */
function controlOf(target: EventTarget | null) {
  if (!(target instanceof Element)) return null;
  return (
    target.closest(CONTROLS) ??
    (target.closest("label")?.control?.closest(INPUTS) || null)
  );
}
const nameOf = (node: Element) =>
  node.getAttribute("aria-label") ??
  (node instanceof HTMLInputElement ? node.labels?.[0] : node)?.textContent ??
  "";
const know = (node: Element): Known => ({
  node,
  name: nameOf(node),
  // The whole of a row can be pressed, and not only its box.
  box: (node.closest("label") ?? node).getBoundingClientRect(),
});
/** Every control under the finger and just beside it. */
function around(x: number, y: number) {
  const found = new Set<Element>();
  const steps = [0, -NEAR_PX, NEAR_PX];
  for (const dx of steps)
    for (const dy of steps) {
      const node = controlOf(document.elementFromPoint(x + dx, y + dy));
      if (node) found.add(node);
    }
  return [...found].map(know);
}

/**
 * The second tap of a double tap is for what the first one hit. When something else has come there
 * since, such as the next row or a page that opened, it does nothing. Presses without a place, by
 * keyboard, screen reader or switch, always count. Call the result to end it.
 */
export function ignoreSecondTaps() {
  let down: Press | null = null;
  let last: Made | null = null;

  /** The same one, or the same one drawn anew. */
  const isSame = (node: Element, known: Known, path: string) =>
    node === known.node ||
    (!known.node.isConnected &&
      node.tagName === known.node.tagName &&
      nameOf(node) === known.name &&
      location.pathname === path);
  const isAstray = (node: Element, { x, y, at }: Press) => {
    if (!last || at - last.at >= SOON_MS) return false;
    if (Math.hypot(x - last.x, y - last.y) > NEAR_PX) return false;
    const { on, there, path, list } = last;
    if (isSame(node, on, path)) return false;
    const wasThere = there.some(
      (known) =>
        isSame(node, known, path) &&
        x >= known.box.left &&
        x <= known.box.right &&
        y >= known.box.top &&
        y <= known.box.bottom,
    );
    if (wasThere) return false;
    const nextRow =
      list?.isConnected &&
      list.contains(node) &&
      node.tagName === on.node.tagName &&
      node.className === on.node.className;
    return !nextRow || at - last.at < NEXT_ROW_MS;
  };

  const onDown = (event: PointerEvent) => {
    if (!event.isPrimary) return;
    const { clientX: x, clientY: y, timeStamp: at } = event;
    down = { x, y, at, there: around(x, y) };
  };
  /** Menus open with the first, all else acts on the second. */
  const onPress = (event: MouseEvent) => {
    // One without a place is by keyboard, or what a label passes on.
    if (!down || !event.detail) return;
    const node = controlOf(event.target);
    if (!node) return;
    if (isAstray(node, down)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    } else if (event.type === "click") {
      const on = down.there.find((known) => known.node === node) ?? know(node);
      const list = node.closest(LISTS);
      last = { ...down, on, list, path: location.pathname };
      down = null;
    }
  };
  /** Whoever scrolls or types in between has seen what is there. */
  const forget = () => {
    last = null;
  };
  const listeners = [
    ["pointerdown", onDown],
    ["mousedown", onPress],
    ["click", onPress],
    ...["pointercancel", "wheel", "keydown"].map((type) => [type, forget]),
  ] as Array<[string, EventListener]>;
  for (const [type, act] of listeners)
    window.addEventListener(type, act, {
      capture: true,
      passive: act !== onPress,
    });
  return () => {
    for (const [type, act] of listeners)
      window.removeEventListener(type, act, true);
  };
}
