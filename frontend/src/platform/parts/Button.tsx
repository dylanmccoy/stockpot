import { Button as BaseButton } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";

const button = cva(
  "max-w-full items-center justify-center text-center font-semibold data-disabled:cursor-not-allowed motion-safe:transition motion-safe:not-data-disabled:active:scale-95",
  {
    variants: {
      look: {
        /** The one thing to do next. */
        main: "bg-accent text-on-accent not-data-disabled:hover:bg-accent-strong",
        /** Anything else worth a border. */
        plain: "border border-edge not-data-disabled:hover:bg-hover",
        /** Fills a place where nothing is yet, such as a day without a dinner. */
        empty:
          "border-2 border-dashed border-edge not-data-disabled:hover:bg-hover",
        /** Turns to the one before or after, beside what turns. */
        turn: "bg-notice not-data-disabled:hover:bg-hover",
        /** Beside others, such as the + of a stepper. */
        bare: "not-data-disabled:hover:bg-hover",
        /** Deletes or gives up something. */
        danger: "border border-bad text-bad not-data-disabled:hover:bg-hover",
        /** Inside a Bar or a toast. */
        bar: "bg-bar-button text-on-bar",
        /** Inside a sentence, such as a time that starts a timer. */
        inline: "border-b-2 border-dotted border-accent",
        /** One of a few answers in a row beside words. */
        link: "underline underline-offset-4 not-data-disabled:hover:bg-hover",
      },
      shape: {
        text: "inline-flex min-h-11 min-w-11 gap-2 rounded-lg px-5 py-2",
        /** As high as the box beside it. */
        field: "inline-flex min-h-12 min-w-11 gap-2 rounded-lg px-5 py-2",
        /** The one press that a page is for. */
        big: "inline-flex min-h-14 min-w-11 gap-2 rounded-lg px-5 py-2 text-lg",
        icon: "inline-flex size-11 flex-none rounded-lg text-xl",
        inline: "inline-flex min-h-7",
        link: "inline-flex min-h-11 min-w-11 rounded-lg px-2",
      },
      off: {
        // Told by its shape as well: no fill and a dashed edge.
        true: "border border-dashed border-edge text-quiet",
        false: "",
        bar: "border border-dashed border-bar-edge text-on-bar",
      },
    },
  },
);

type Props = Omit<BaseButton.Props, "className"> & {
  look?: VariantProps<typeof button>["look"];
  /** `field` is as high as the box beside it. `big` is for the one press that a page is for. */
  size?: "field" | "big";
  /** One sign instead of words. Give it an `aria-label`. */
  icon?: boolean;
  /** What it is doing, such as "Saving…". It replaces the words, keeps the focus and takes no press. */
  busy?: string | false;
  /** Only for its place: margin, width or grid. */
  className?: string;
};

const shapeOf = ({
  look,
  icon,
  size,
}: Pick<Props, "look" | "icon" | "size">) =>
  look === "inline" || look === "link"
    ? look
    : icon
      ? "icon"
      : (size ?? "text");

/** The look alone, for a link: `<a data-ui href="…" className={buttonLook({ look: "main" })}>`. */
export const buttonLook = ({
  look = "plain",
  icon,
  className,
}: Pick<Props, "look" | "icon" | "className"> = {}) =>
  button({
    look,
    shape: shapeOf({ look, icon }),
    className,
  });

export function Button({
  look = "plain",
  size,
  icon,
  busy,
  disabled,
  className,
  children,
  ...props
}: Props) {
  const off = !!(disabled || busy);
  return (
    <BaseButton
      data-ui
      {...props}
      disabled={off}
      focusableWhenDisabled={!!busy || props.focusableWhenDisabled}
      className={button({
        look: off ? null : look,
        shape: shapeOf({ look, icon, size }),
        off: off && look === "bar" ? "bar" : off,
        className,
      })}
    >
      {busy || children}
    </BaseButton>
  );
}
