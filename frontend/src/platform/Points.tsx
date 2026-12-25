import type { ReactNode } from "react";

/** Short lines below each other. */
export const Points = ({
  label,
  children,
}: {
  label?: string;
  children: ReactNode;
}) => (
  <ul aria-label={label} className="grid list-disc gap-1 pl-5">
    {children}
  </ul>
);

/** What is wrong in a document: where, what and how to put it right. */
export const Issues = ({
  items,
}: {
  items: Array<{ path: string; message: string; hint?: string }>;
}) => (
  <Points>
    {items.map((item, index) => (
      <li key={index}>
        <code className="font-mono text-sm">{item.path}</code>: {item.message}
        {item.hint && <span className="block text-quiet">{item.hint}</span>}
      </li>
    ))}
  </Points>
);
