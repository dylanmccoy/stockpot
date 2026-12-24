import type { ReactNode } from "react";
import { Card } from "../parts/Card";
import { Tag } from "../parts/Tag";

/** One record that a merge, an undo or a split is about, and in words what happens to it. */
export function RecordRow({
  title,
  tags,
  changed,
  children,
}: {
  title: string;
  tags: string[];
  /** Why it needs another look, such as “Changed since you opened it”. */
  changed?: string | false;
  children: ReactNode;
}) {
  return (
    <li>
      <Card className="grid gap-1 p-3">
        <span className="font-semibold">{title}</span>
        <span className="flex flex-wrap gap-1">
          {tags.map((tag) => (
            <Tag key={tag}>{tag}</Tag>
          ))}
          {changed && <Tag strong>{changed}</Tag>}
        </span>
        {children}
      </Card>
    </li>
  );
}
