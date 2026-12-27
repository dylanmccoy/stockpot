import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps, ReactNode } from "react";

const card = cva("relative overflow-hidden rounded-xl", {
  variants: {
    tone: {
      plain: "border border-line bg-card",
      /** Something the cook should know. */
      notice: "bg-notice",
      good: "bg-notice-good",
      bad: "border-2 border-bad bg-card",
      peach: "bg-tint-peach",
      yellow: "bg-tint-yellow",
      rose: "bg-tint-rose",
      blue: "bg-tint-blue",
      green: "bg-tint-green",
      sand: "bg-tint-sand",
      pink: "bg-tint-pink",
      amber: "bg-tint-amber",
    },
    /** It holds a CardLink or a CardButton, so all of it can be pressed. It fills an `<li>`, and rises while a mouse is on that. A button, checkbox or other link in it still takes its own press. */
    opens: {
      true: "[&_:is(button,label,a):not([data-card-link])]:relative [&_:is(button,label,a):not([data-card-link])]:z-10 [&_[data-card-link]]:outline-none has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-focus motion-safe:transition motion-safe:raised:-translate-y-1 motion-safe:raised:shadow-lift",
      false: "",
    },
  },
});

export type Tone = NonNullable<VariantProps<typeof card>["tone"]>;

export function Card({
  tone = "plain",
  opens = false,
  className,
  ...props
}: ComponentProps<"div"> & { tone?: Tone; opens?: boolean }) {
  return (
    <div
      data-ui
      data-opens={opens || undefined}
      {...props}
      className={card({ tone, opens, className })}
    />
  );
}

const WHOLE = "font-bold after:absolute after:inset-0";

/** The name of a card that opens something. The whole card takes the press. */
export function CardLink({
  children,
  ...props
}: Omit<ComponentProps<"a">, "className"> & { children: ReactNode }) {
  return (
    <a {...props} data-card-link className={WHOLE}>
      {children}
    </a>
  );
}

/** The same for a card that opens something on this page. */
export const CardButton = ({
  children,
  ...props
}: Omit<ComponentProps<"button">, "className" | "type">) => (
  <button
    {...props}
    type="button"
    data-card-link
    className={"text-left " + WHOLE}
  >
    <span className="presses-inside block motion-safe:transition">
      {children}
    </span>
  </button>
);
