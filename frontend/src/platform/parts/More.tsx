import type { ComponentProps, ReactNode } from "react";

/** Something that few need: one press on its title shows it in place. */
export function More({
  title,
  className = "",
  children,
  ...props
}: Omit<ComponentProps<"details">, "title"> & {
  /** What it holds. It stays when that is open. */
  title: ReactNode;
}) {
  return (
    <details data-ui {...props} className={"grid " + className}>
      <summary className="flex min-h-11 items-center gap-2 font-semibold">
        <Sign>
          <span className="[[open]>summary>*>&]:hidden">+</span>
          <span className="hidden [[open]>summary>*>&]:inline">−</span>
        </Sign>
        <span>{title}</span>
      </summary>
      <div className="grid gap-3 pt-2 pb-3">{children}</div>
    </details>
  );
}

const Sign = ({ children }: { children: ReactNode }) => (
  <span
    aria-hidden="true"
    className="flex size-7 flex-none items-center justify-center rounded-round border border-edge"
  >
    {children}
  </span>
);
