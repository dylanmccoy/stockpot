import type { ComponentProps, ReactNode } from "react";

/** The words are its name, and pressing them works too. */
export function Checkbox({
  children,
  className = "",
  ...props
}: Omit<ComponentProps<"input">, "type"> & { children: ReactNode }) {
  return (
    <label
      data-ui
      className={
        "flex min-h-11 w-fit max-w-full cursor-pointer items-center gap-3 py-1 has-disabled:cursor-not-allowed has-disabled:text-quiet " +
        className
      }
    >
      <span className="relative flex-none">
        <input
          {...props}
          type="checkbox"
          className="peer block size-7 appearance-none rounded-md border-2 border-ink checked:border-accent checked:bg-accent disabled:border-dashed disabled:border-edge forced-colors:appearance-auto"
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
