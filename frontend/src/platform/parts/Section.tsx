import { useId, type ReactNode, type Ref } from "react";
import { Card } from "./Card";

/** A box about one thing on a page, such as one setting, with its name as a heading. */
export function Section({
  title,
  label,
  headingRef,
  children,
}: {
  title: string;
  /** Names the box for a screen reader, if its title is the name of what is in it. */
  label?: string;
  /** To move the focus here once the control that had it is gone. */
  headingRef?: Ref<HTMLHeadingElement>;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <Card
      role="region"
      aria-label={label}
      aria-labelledby={label ? undefined : id}
      className="grid content-start justify-items-start gap-4 p-4 md:p-5"
    >
      <h2
        id={id}
        ref={headingRef}
        tabIndex={headingRef ? -1 : undefined}
        className="text-xl leading-snug font-bold"
      >
        {title}
      </h2>
      {children}
    </Card>
  );
}

/** Why something did not work, beside the control that did it. */
export const Problem = ({
  ref,
  children,
}: {
  /** To move the focus here once the control that had it is gone. */
  ref?: Ref<HTMLParagraphElement>;
  children: ReactNode;
}) => (
  <p
    ref={ref}
    tabIndex={ref ? -1 : undefined}
    role="alert"
    className="font-semibold text-bad"
  >
    {children}
  </p>
);
