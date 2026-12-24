import type { ReactNode } from "react";
import { Failed, Loading } from "../parts/States";
import { usePageTitle } from "./address";
import { NotFound } from "./NotFound";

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
      <h1 className="visually-hidden">Stockpot</h1>
      {children}
    </main>
  );
}

/** The other states of `useLoad`, on an old screen. */
export function OldState({
  title,
  words,
  state,
  error,
  onRetry,
}: {
  title: string;
  /** What is loading, such as "Loading the recipe…". */
  words: string;
  state: "loading" | "missing" | "failed" | "ready";
  error: string;
  onRetry: () => void;
}) {
  if (state === "missing") return <NotFound />;
  return (
    <Old title={title}>
      {state === "failed" ? (
        <Failed title="This page could not load." onRetry={onRetry}>
          <p>{error}</p>
        </Failed>
      ) : (
        <Loading words={words} />
      )}
    </Old>
  );
}
