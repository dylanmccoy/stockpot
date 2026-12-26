import { useId, type ComponentProps, type ReactNode } from "react";
import { AmountBox } from "../AmountBox";

type Words = {
  /** Always given. `hideLabel` keeps it for screen readers only. */
  label: ReactNode;
  hideLabel?: boolean;
  hint?: ReactNode;
  /** What is wrong and how to put it right. */
  error?: ReactNode;
  /** Only for its place: margin, width or grid. */
  className?: string;
  /**
   * `line` is one of many short texts below each other, such as an ingredient. `code` is YAML, JSON
   * or another text where each space counts.
   */
  look?: "box" | "line" | "code";
};
const LOOKS = {
  box: "min-h-12 rounded-lg bg-card px-4 ",
  line: "block min-h-11 resize-none rounded-md bg-transparent px-3 field-sizing-content ",
  code: "min-h-12 rounded-lg bg-card px-4 font-mono text-sm ",
};
type Control = {
  id: string;
  className: string;
  "aria-describedby"?: string;
  "aria-invalid"?: ComponentProps<"input">["aria-invalid"];
};

function Field({
  label,
  hideLabel,
  hint,
  error,
  className = "",
  look = "box",
  children,
}: Words & { children: (control: Control) => ReactNode }) {
  const id = useId();
  const about = [hint && id + "hint", error && id + "error"].filter(Boolean);
  return (
    <div data-ui className={"grid gap-1 " + className}>
      <label
        htmlFor={id}
        className={hideLabel ? "sr-only" : "justify-self-start font-semibold"}
      >
        {label}
      </label>
      {children({
        id,
        className:
          LOOKS[look] +
          "w-full border py-2 text-ink disabled:cursor-not-allowed disabled:border-dashed disabled:text-quiet " +
          (error
            ? "border-2 border-bad"
            : look === "line"
              ? "border-line hover:border-edge"
              : "border-edge"),
        "aria-describedby": about.join(" ") || undefined,
        "aria-invalid": error ? true : undefined,
      })}
      {hint && (
        <small id={id + "hint"} className="text-sm text-quiet">
          {hint}
        </small>
      )}
      {error && (
        <small id={id + "error"} className="text-sm font-semibold text-bad">
          {error}
        </small>
      )}
    </div>
  );
}

function apart<P extends Words>(all: P) {
  const { label, hideLabel, hint, error, className, look, ...props } = all;
  return [{ label, hideLabel, hint, error, className, look }, props] as const;
}

/** The caller's own description and mark stay beside those of the field. */
const joined = <P extends Partial<Control>>(props: P, field: Control) => ({
  ...props,
  ...field,
  "aria-describedby":
    [props["aria-describedby"], field["aria-describedby"]]
      .filter(Boolean)
      .join(" ") || undefined,
  "aria-invalid": field["aria-invalid"] ?? props["aria-invalid"],
});

export function Input(all: Words & Omit<ComponentProps<"input">, "id">) {
  const [words, props] = apart(all);
  return (
    <Field {...words}>{(field) => <input {...joined(props, field)} />}</Field>
  );
}

/** Several lines of text. */
export function TextArea(all: Words & Omit<ComponentProps<"textarea">, "id">) {
  const [words, props] = apart(all);
  return (
    <Field {...words}>
      {(field) => <textarea rows={3} {...joined(props, field)} />}
    </Field>
  );
}

/** An exact amount. See AmountBox for `value`, `unit` and `onEdit`. */
export function AmountInput(
  all: Words & Omit<ComponentProps<typeof AmountBox>, "id">,
) {
  const [words, props] = apart(all);
  return (
    <Field {...words}>
      {(field) => <AmountBox inputMode="decimal" {...joined(props, field)} />}
    </Field>
  );
}

/** The device's own list. Its children are `<option>`s. */
export function Select(all: Words & Omit<ComponentProps<"select">, "id">) {
  const [words, props] = apart(all);
  return (
    <Field {...words}>
      {({ className, ...field }) => (
        // Safari cuts off the words of a long option, and still lets the page scroll as far as they go.
        <select
          {...joined(props, {
            ...field,
            className: "contain-paint " + className,
          })}
        />
      )}
    </Field>
  );
}
