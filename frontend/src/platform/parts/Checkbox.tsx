import type { ComponentProps, ReactNode } from "react";

/** The words are its name, and pressing them works too. */
export function Checkbox({
  children,
  row,
  className = "",
  ...props
}: Omit<ComponentProps<"input">, "type"> & {
  children: ReactNode;
  /** A whole row of a list, with room for a title and words under it. */
  row?: boolean;
}) {
  return (
    <label
      data-ui
      className={
        "flex w-fit max-w-full cursor-pointer items-center gap-3 has-disabled:cursor-not-allowed has-disabled:text-quiet has-aria-disabled:cursor-not-allowed has-aria-disabled:text-quiet " +
        (row ? "min-h-18 py-2 pl-1 " : "min-h-11 py-1 ") +
        className
      }
    >
      <span className="relative flex-none">
        <input
          {...props}
          type="checkbox"
          className="peer block size-7 appearance-none rounded-md border-2 border-ink checked:border-accent checked:bg-accent disabled:border-dashed disabled:border-edge aria-disabled:border-dashed forced-colors:appearance-auto"
        />
        <Tick className="absolute inset-0 m-auto hidden size-5 text-on-accent peer-checked:block forced-colors:peer-checked:hidden" />
      </span>
      <span>{children}</span>
    </label>
  );
}

export function Tick({ className }: { className: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      aria-hidden="true"
      className={"pointer-events-none " + className}
      fill="none"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 11l4 4 8-9" />
    </svg>
  );
}
