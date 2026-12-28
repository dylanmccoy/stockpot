import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";

const thingsIn = (page: HTMLElement | null) => [
  ...(page?.querySelectorAll<HTMLElement>("[data-check]") ?? []),
];
const idOf = (node: HTMLElement) => node.dataset.check!;

/**
 * The things to check, in the order of the page: whatever has `data-check` with a name of its own.
 * `next` moves to the one after that of the last press, and after the last to the first. When the
 * control in use goes, the focus moves to the next thing to check, or else to the title.
 */
export function useThings(
  page: RefObject<HTMLElement | null>,
  title: RefObject<HTMLElement | null>,
) {
  /** The thing last visited, and the order in which it last stood on the page. */
  const visited = useRef<string | null>(null);
  const order = useRef<string[]>([]);
  const used = useRef<{ node: Element; keys: boolean } | null>(null);
  const wanted = useRef<string | null>(null);

  const after = useCallback(() => {
    const things = thingsIn(page.current);
    const at = order.current.indexOf(visited.current ?? "");
    const following = [
      ...order.current.slice(at + 1),
      ...order.current.slice(0, at + 1),
    ];
    for (const id of following) {
      const found = things.find((thing) => idOf(thing) === id);
      if (found) return found;
    }
    return things[0] ?? null;
  }, [page]);

  useLayoutEffect(() => {
    const node = page.current;
    if (!node) return;
    const entered = ({ target }: FocusEvent) => {
      const control = target as Element;
      used.current = {
        node: control,
        keys: control.matches(":focus-visible"),
      };
      const thing = control.closest<HTMLElement>("[data-check]");
      if (thing && thing !== control) visited.current = idOf(thing);
    };
    const left = ({ target }: FocusEvent) =>
      queueMicrotask(() => {
        // Only a control that is still there was left. One that went is looked for below.
        if ((target as Element).isConnected && used.current?.node === target)
          used.current = null;
      });
    node.addEventListener("focusin", entered);
    node.addEventListener("focusout", left);
    return () => {
      node.removeEventListener("focusin", entered);
      node.removeEventListener("focusout", left);
    };
  }, [page]);

  useLayoutEffect(() => {
    const ids = thingsIn(page.current).map(idOf);
    const gone = used.current && !used.current.node.isConnected;
    const asked = wanted.current && document.getElementById(wanted.current);
    wanted.current = null;
    if (asked)
      (asked.querySelector<HTMLElement>("input, textarea") ?? asked).focus();
    else if (gone && document.activeElement === document.body)
      (after() ?? title.current)?.focus({
        // Someone who taps sees what the press did, and the number leads on.
        preventScroll: !used.current!.keys,
      });
    if (gone) used.current = null;
    if (!visited.current || ids.includes(visited.current)) order.current = ids;
  });

  const visit = (thing: HTMLElement | null | undefined) => {
    if (!thing) return;
    visited.current = idOf(thing);
    thing.focus({ preventScroll: true });
    thing.scrollIntoView({ block: "center" });
  };
  return {
    next: () => visit(after()),
    /** Moves to the thing with this name, once a change that shows it is drawn. */
    lead: (name: string) =>
      setTimeout(() =>
        visit(thingsIn(page.current).find((thing) => idOf(thing) === name)),
      ),
    /** Puts the focus on the control with this ID, or on the box of a form, once it is there. */
    focusOn: (id: string) => {
      wanted.current = id;
    },
  };
}
