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
/** What lies beside a dialog closes it. */
const CONTROLS = `a[href], button, summary, [data-beside], [role^=menuitem], ${ROLES}, ${INPUTS}`;
const LISTS = "ul, ol, tbody, fieldset, [role=group], [role=list]";
/** Rows that keep their room do not follow each other under the finger, so none of them is meant. */
const ROOMS = "[data-rooms]";

type Known = { node: Element; name: string; box: DOMRect };
type Press = {
  x: number;
  y: number;
  at: number;
  there: Known[];
  /** What the finger came down on. */
  hit: EventTarget | null;
};
type Made = Press & {
  on: Known;
  list: Element | null;
  path: string;
  /** Every control that there was. None of them can be another one drawn anew. */
  before: WeakSet<Element>;
};

/** Typing starts in a field and nothing is lost by it, so a field is no control here. */
function controlOf(target: EventTarget | null) {
  if (!(target instanceof Element)) return null;
  return (
    target.closest(CONTROLS) ??
    (target.closest("label")?.control?.closest(INPUTS) || null)
  );
}
/** Every message has its own Undo. */
const nameOf = (node: Element) =>
  (node.closest<HTMLElement>("[data-own]")?.dataset.own ?? "") +
  (node.getAttribute("aria-label") ??
    (node instanceof HTMLInputElement ? node.labels?.[0] : node)?.textContent ??
    "");
const know = (node: Element): Known => ({
  node,
  name: nameOf(node),
  // The whole of a row can be pressed, and not only its box.
  box: (node.closest("label") ?? node).getBoundingClientRect(),
});
/** How far a place is from a control. */
const awayFrom = ({ box }: Known, x: number, y: number) =>
  Math.hypot(
    Math.max(box.left - x, 0, x - box.right),
    Math.max(box.top - y, 0, y - box.bottom),
  );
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
 * since, such as the next row or a page that opened, it does nothing. Nor does the click of a tap
 * whose control went away under the finger. A press without a finger or
 * mouse, as by keyboard, always counts. Call the result to end it.
 */
export function ignoreSecondTaps() {
  let down: Press | null = null;
  let last: Made | null = null;

  /** The same one, or the same one drawn anew. */
  const isSame = (node: Element, known: Known, { path, before }: Made) =>
    node === known.node ||
    (!known.node.isConnected &&
      !before.has(node) &&
      node.tagName === known.node.tagName &&
      nameOf(node) === known.name &&
      location.pathname === path);
  const isAstray = (node: Element, { x, y, at }: Press) => {
    if (!last || at - last.at >= SOON_MS) return false;
    if (Math.hypot(x - last.x, y - last.y) > NEAR_PX) return false;
    const { on, there, list } = last;
    if (isSame(node, on, last)) return false;
    // Just outside of both, a finger means the nearer one.
    const wasThere = there.some((known) => {
      const away = awayFrom(known, x, y);
      return isSame(node, known, last!) && (!away || away < awayFrom(on, x, y));
    });
    if (wasThere) return false;
    const nextRow =
      list?.isConnected &&
      list.contains(node) &&
      node.tagName === on.node.tagName &&
      node.className === on.node.className;
    return !nextRow || at - last.at < NEXT_ROW_MS;
  };

  /** What the finger came down on went away under it, so the click fell on what was behind. */
  const isBehind = (node: Element, { hit, there }: Press) => {
    const meant = controlOf(hit);
    if (!meant || meant.isConnected) return false;
    // Its name can come from what is around it, which it has left.
    const name = there.find(({ node }) => node === meant)?.name;
    return (
      node.tagName !== meant.tagName || nameOf(node) !== (name ?? nameOf(meant))
    );
  };

  const onDown = (event: PointerEvent) => {
    if (!event.isPrimary) return;
    const { clientX: x, clientY: y, timeStamp: at } = event;
    down = { x, y, at, there: around(x, y), hit: event.target };
  };
  /** Menus open with the first, all else acts on the second. */
  const onPress = (event: MouseEvent) => {
    // One without a place is by keyboard, or what a label passes on.
    if (!down || !event.detail) return;
    const isClick = event.type === "click";
    // A menu closes when the finger comes down beside it, and then the click hits nothing.
    const closed = isClick && event.target !== down.hit && !controlOf(down.hit);
    const node = controlOf(event.target) ?? (closed ? down.hit : null);
    if (!(node instanceof Element)) return;
    if (isAstray(node, down) || (isClick && isBehind(node, down))) {
      event.preventDefault();
      event.stopImmediatePropagation();
    } else if (isClick) {
      const on = down.there.find((known) => known.node === node) ?? know(node);
      const list = node.closest(ROOMS) ? null : node.closest(LISTS);
      last = {
        ...{ ...down, on, list, path: location.pathname },
        // A long first tap leaves as much time for the second one.
        at: event.timeStamp,
        before: new WeakSet(document.querySelectorAll(CONTROLS)),
      };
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
