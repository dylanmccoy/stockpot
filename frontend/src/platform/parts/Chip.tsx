import type { ComponentProps, ReactNode } from "react";
import { Tick } from "./Checkbox";

/** A choice that is on or off. A tick tells which, as well as the fill. Without `chosen` it only does something. */
export function Chip({
  chosen,
  children,
  ...props
}: Omit<ComponentProps<"button">, "className" | "aria-pressed"> & {
  chosen?: boolean;
}) {
  return (
    <button
      data-ui
      type="button"
      {...props}
      aria-pressed={chosen}
      className={
        "inline-flex min-h-11 min-w-11 flex-none items-center justify-center gap-2 rounded-round border px-4 disabled:cursor-not-allowed disabled:border-dashed motion-safe:transition motion-safe:active:scale-95 " +
        (chosen
          ? "border-ink bg-ink text-page"
          : "border-edge enabled:hover:bg-hover disabled:text-quiet")
      }
    >
      {chosen && <Tick className="size-4" />}
      {children}
    </button>
  );
}

/**
 * A row of chips. On a phone it scrolls sideways, and the page does not. With `wrap` all of them
 * are in sight there too.
 */
export function Chips({
  label,
  children,
  wrap,
  className = "",
}: {
  label: string;
  children: ReactNode;
  wrap?: boolean;
  className?: string;
}) {
  return (
    <div
      data-ui
      role="group"
      aria-label={label}
      className={
        "-m-1 flex gap-2 overflow-x-auto p-1 " +
        (wrap ? "flex-wrap " : "md:flex-wrap ") +
        className
      }
    >
      {children}
    </div>
  );
}
