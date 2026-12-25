import { useLayoutEffect, useRef } from "react";

/** What has the focus, or the button of its menu, which lies outside everything else on the page. */
function focused() {
  const now = document.activeElement;
  const button = now?.closest("[role=menu]")?.getAttribute("aria-labelledby");
  return button ? document.getElementById(button) : now;
}

/** A ref for what can leave the screen while something in it has the focus, which `onGone` then puts elsewhere. */
export function useFocusLost<T extends HTMLElement>(onGone: (gone: T) => void) {
  const box = useRef<T>(null);
  const gone = useRef(onGone);
  gone.current = onGone;
  useLayoutEffect(() => {
    const node = box.current;
    return () => {
      if (node?.contains(focused())) gone.current(node);
    };
  }, []);
  return box;
}
