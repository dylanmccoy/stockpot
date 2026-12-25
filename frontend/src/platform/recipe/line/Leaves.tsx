import type { ReactNode } from "react";
import { useFocusLost } from "../../useFocusLost";

/** Around what can leave while it has the focus, which `onGone` then puts elsewhere. */
export function Leaves({
  onGone,
  children,
}: {
  onGone: () => void;
  children: ReactNode;
}) {
  return <div ref={useFocusLost<HTMLDivElement>(onGone)}>{children}</div>;
}
