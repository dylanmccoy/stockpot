import type { RefObject } from "react";
import { useFocusLost } from "../useFocusLost";

/**
 * A ref for one of several alike that goes once it was pressed. The focus moves to the next of
 * them, else to the one before, and to `title` when none is left.
 */
export function useNextFocus<T extends HTMLElement>(
  title: RefObject<HTMLElement | null>,
) {
  const box = useFocusLost<T>((gone) => {
    const beside = [gone.nextElementSibling, gone.previousElementSibling];
    const button = beside
      .map((each) =>
        each?.matches("button") ? each : each?.querySelector("button"),
      )
      .find((each) => each instanceof HTMLElement);
    ((button as HTMLElement | undefined) ?? title.current)?.focus();
  });
  return box;
}
