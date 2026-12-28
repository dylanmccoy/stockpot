import type { ReactNode } from "react";

/** A word about the thing beside it, such as “Draft”. It takes no press. */
export const Tag = ({
  strong,
  children,
}: {
  /** It says something that needs a look. */
  strong?: boolean;
  children: ReactNode;
}) => (
  <span
    data-ui
    className={
      "inline-block w-fit max-w-full rounded-md wrap-anywhere border px-2 text-sm " +
      (strong ? "border-ink font-bold" : "border-edge")
    }
  >
    {children}
  </span>
);
