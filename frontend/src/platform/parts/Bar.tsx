import type { ReactNode } from "react";

/** The dark bar at the bottom of every page, such as for a cook that runs. Its words are a `<p>` and its buttons `look="bar"`. */
export function Bar({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <section
      data-ui
      aria-label={label}
      className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-bar-edge bg-bar px-4 py-2 text-on-bar md:px-10 [&>p]:grow [&>p]:basis-40"
    >
      {children}
    </section>
  );
}

/**
 * How much there is, from 0 to 1, with a line for how much is needed. Always say the same in words
 * beside it. `low` marks what is nearly gone, and `thin` is for a dense list.
 */
export function Level({
  label,
  words,
  part,
  need,
  low = false,
  thin = false,
}: {
  label: string;
  /** What a screen reader says for it, such as "250 g, 400 g needed". */
  words: string;
  part: number;
  need?: number;
  low?: boolean;
  thin?: boolean;
}) {
  const percent = (value: number) =>
    Math.min(1, Math.max(0, value)) * 100 + "%";
  return (
    <div
      data-ui
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={1}
      aria-valuenow={Math.min(1, Math.max(0, part))}
      aria-valuetext={words}
      className={
        "relative rounded-sm border border-edge bg-line " +
        (thin ? "h-2" : "h-4")
      }
    >
      <div
        className={"h-full rounded-sm " + (low ? "bg-bad" : "bg-accent")}
        style={{ width: percent(part) }}
      />
      {need !== undefined && (
        <div
          className="absolute -inset-y-1 w-1 bg-ink"
          // Its whole width stays inside the bar.
          style={{ left: percent(need), translate: "-" + percent(need) }}
        />
      )}
    </div>
  );
}
