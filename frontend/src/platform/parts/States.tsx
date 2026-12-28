import type { ReactNode } from "react";
import { Button } from "./Button";
import { Card } from "./Card";

/** Nothing here yet: say what belongs here and give the first step. */
export function Empty({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div
      data-ui
      className="grid justify-items-center gap-3 rounded-xl border border-dashed border-edge px-4 py-10 text-center"
    >
      <p className="text-xl font-bold">{title}</p>
      {children}
    </div>
  );
}

/** Keeps the room of what comes. The words show, and a screen reader says them. */
export function Loading({ words = "Loading…" }: { words?: string }) {
  return (
    <div data-ui role="status" className="grid gap-3">
      <p className="text-quiet">{words}</p>
      {["w-full", "w-10/12", "w-8/12"].map((width) => (
        <div
          key={width}
          className={"h-6 rounded-md bg-line motion-safe:animate-wait " + width}
        />
      ))}
    </div>
  );
}

/** It did not work: what happened, what is still safe and a way to try again. With `quiet` the page announces it itself. */
export function Failed({
  title,
  children,
  onRetry,
  quiet,
}: {
  title: string;
  children?: ReactNode;
  onRetry?: () => void;
  quiet?: boolean;
}) {
  return (
    <Card
      role={quiet ? undefined : "alert"}
      tone="bad"
      className="grid justify-items-start gap-3 p-4"
    >
      <p className="font-bold text-bad">{title}</p>
      {children}
      {onRetry && <Button onClick={onRetry}>Try again</Button>}
    </Card>
  );
}
