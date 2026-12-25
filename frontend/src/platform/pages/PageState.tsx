import type { ReactNode } from "react";
import { Failed, Loading } from "../parts/States";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { usePageTitle } from "./address";
import { NotFound } from "./NotFound";

function Waiting({ title, children }: { title: string; children: ReactNode }) {
  useDeviceTheme();
  usePageTitle(title);
  return (
    <main data-ui>
      <h1 className="sr-only">Stockpot</h1>
      <div className="mx-auto max-w-page px-4 py-5 md:px-6">{children}</div>
    </main>
  );
}

/** The other states of `useLoad`, as a whole page. */
export function PageState({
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
    <Waiting title={title}>
      {state === "failed" ? (
        <Failed title="This page could not load." onRetry={onRetry}>
          <p>{error}</p>
        </Failed>
      ) : (
        <Loading words={words} />
      )}
    </Waiting>
  );
}
