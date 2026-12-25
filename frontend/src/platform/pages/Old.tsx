import type { ReactNode } from "react";
import { usePageTitle } from "./address";

/**
 * Around a screen that still has an old sheet. It keeps the old look and stays light. The ticket
 * that finishes the screen replaces it with a `<main data-ui>` and `useDeviceTheme()`.
 */
export function Old({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  usePageTitle(title);
  return (
    <main>
      <h1 className="sr-only">Stockpot</h1>
      {children}
    </main>
  );
}
