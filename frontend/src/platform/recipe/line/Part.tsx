import { useId, type ReactNode, type Ref } from "react";

/** One of the things that the sheet of a line answers, under its own heading. */
export function Part({
  title,
  headingRef,
  children,
}: {
  title: string;
  /** To move the focus here once the control that had it is gone. */
  headingRef?: Ref<HTMLHeadingElement>;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className="grid min-w-0 gap-3 border-t border-line pt-4"
    >
      <h3
        id={id}
        ref={headingRef}
        tabIndex={headingRef ? -1 : undefined}
        className="font-bold"
      >
        {title}
      </h3>
      {children}
    </section>
  );
}
