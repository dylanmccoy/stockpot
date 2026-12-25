import { useState, type ReactNode } from "react";
import { More } from "../../parts/More";

/** `More` whose content asks the server for something, so it is only made once it opens. */
export function Later({
  title,
  className,
  children,
}: {
  title: string;
  className?: string;
  children: ReactNode;
}) {
  const [opened, setOpened] = useState(false);
  return (
    <More
      title={title}
      className={className}
      onToggle={(e) => {
        if (e.currentTarget.open) setOpened(true);
      }}
    >
      {opened && children}
    </More>
  );
}
