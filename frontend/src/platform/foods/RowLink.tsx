import type { ReactNode } from "react";
import { useLinkTo } from "../pages/address";
import { Card, CardLink } from "../parts/Card";

/** A row that opens a page. */
export function RowLink({
  to,
  name,
  children,
}: {
  to: string;
  name: string;
  children?: ReactNode;
}) {
  const link = useLinkTo(to);
  return (
    <Card opens className="grid min-h-12 content-center gap-1 px-4 py-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <CardLink {...link}>{name}</CardLink>
      </div>
      {children}
    </Card>
  );
}
