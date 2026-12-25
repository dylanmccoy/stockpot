import { useLayoutEffect, useRef } from "react";

/** A ref for what can leave the screen while something in it has the focus, which `onGone` then puts elsewhere. */
export function useFocusLost<T extends HTMLElement>(onGone: (gone: T) => void) {
  const box = useRef<T>(null);
  const gone = useRef(onGone);
  gone.current = onGone;
  useLayoutEffect(() => {
    const node = box.current;
    return () => {
      if (node?.contains(document.activeElement)) gone.current(node);
    };
  }, []);
  return box;
}
