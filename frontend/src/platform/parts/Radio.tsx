import type { ComponentProps, ReactNode } from "react";

/** One answer of several. Put those of one question in a `<fieldset>` with a `<legend>`, under one `name`. */
export function Radio({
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
          type="radio"
          className="peer block size-7 appearance-none rounded-round border-2 border-ink checked:border-accent disabled:border-dashed disabled:border-edge forced-colors:appearance-auto"
        />
        <span className="pointer-events-none absolute inset-0 m-auto hidden size-4 rounded-round bg-accent peer-checked:block forced-colors:peer-checked:hidden" />
      </span>
      <span>{children}</span>
    </label>
  );
}
