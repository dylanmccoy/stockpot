import { useEffect, useRef, useState, type ReactNode } from "react";
import { isImage } from "../images/image";
import { Button, buttonLook } from "../parts/Button";
import { Sheet } from "../parts/Dialog";
import { useMedia } from "../useMedia";
import {
  doubtsOf,
  lineOf,
  plain,
  sourceOf,
  takenFrom,
  type Field,
  type Import,
} from "./draft";
import { addressOf } from "./words";

/** The text of the original that a line was read from, or null when none is found. */
export function placeInOriginal(item: Import, id: string) {
  const { spans } = item.evidence;
  const source = sourceOf(id);
  const taken = takenFrom(id);
  if (taken !== null) return taken;
  const [doubt] = doubtsOf(item, id);
  const first = item.original_document;
  const line = lineOf(first, source) ?? lineOf(item.document, source);
  const words = [doubt?.page_text, line?.text]
    .filter((text) => !!text)
    .map((text) => plain(text!));
  const same = [...first.ingredients, ...first.steps].filter(
    (each) => line && plain(each.text) === plain(line.text),
  );
  const nth = Math.max(
    0,
    same.findIndex((each) => each.id === source),
  );
  for (const text of words) {
    const alike = spans.filter((span) => plain(span.text) === text);
    if (alike.length) return alike[Math.min(nth, alike.length - 1)].locator;
  }
  for (const text of words) {
    const within = spans.find((span) =>
      ` ${plain(span.text)} `.includes(` ${text} `),
    );
    if (within) return within.locator;
  }
  return null;
}

/** Only the server knows that the page lacks a line. This page may just not find it. */
function notFound(item: Import, id: string) {
  const { rule, page_text, data_text } = doubtsOf(item, id)[0] ?? {};
  return rule === "texts_differ" && page_text === null && data_text
    ? "The page does not show this line."
    : "This line was not found by its words. Look for it below.";
}

type Props = {
  item: Import;
  /** What stands above the texts, such as the image that they were read from. */
  above?: ReactNode;
  /** The texts that no part of the recipe was read from. */
  unused?: number[];
  /** The line tapped last. */
  tapped: string | null;
  /** Puts a text of the page at the end of a list. Left out for a closed import. */
  onAdd?: (field: Field, text: string, locator: number) => void;
};

/** The texts of the original, one below the other. */
export function Texts({ item, above, unused = [], tapped, onAdd }: Props) {
  const [chosen, setChosen] = useState<number | null>(null);
  const marked = tapped === null ? null : placeInOriginal(item, tapped);
  const mark = useRef<HTMLLIElement>(null);
  useEffect(() => {
    // Only the original scrolls, so the recipe beside it stays.
    const box = mark.current?.closest("[data-original]");
    if (!mark.current || !box) return;
    const { top, height } = mark.current.getBoundingClientRect();
    const at = box.getBoundingClientRect().top;
    box.scrollTop += top - at - (box.clientHeight - height) / 2;
  }, [marked, tapped]);
  const address = !isImage(item) && addressOf(item);
  return (
    <>
      {above}
      {address && (
        <a
          href={address.href}
          target="_blank"
          rel="noreferrer"
          className={buttonLook({
            look: "link",
            className: "justify-self-start",
          })}
        >
          Open the page
        </a>
      )}
      {tapped !== null && marked === null && (
        <p role="status" className="rounded-lg bg-notice p-3">
          {notFound(item, tapped)}
        </p>
      )}
      <ul className="grid">
        {item.evidence.spans.map(({ locator, text }) => {
          const here = locator === marked;
          return (
            <li
              key={locator}
              ref={here ? mark : undefined}
              aria-current={here || undefined}
              className={
                here ? "rounded-lg border-2 border-accent bg-notice p-1" : ""
              }
            >
              {here && (
                <p className="px-2 text-sm font-bold">The line you tapped</p>
              )}
              {onAdd ? (
                <button
                  type="button"
                  aria-expanded={chosen === locator}
                  className="presses min-h-11 w-full rounded-lg px-2 py-1 text-left wrap-anywhere hover:bg-hover motion-safe:transition"
                  onClick={() => setChosen(chosen === locator ? null : locator)}
                >
                  {text}
                </button>
              ) : (
                <p className="px-2 py-1 wrap-anywhere">{text}</p>
              )}
              {unused.includes(locator) && (
                <p className="px-2 pb-1 text-sm text-quiet">
                  Not in the recipe
                </p>
              )}
              {onAdd && chosen === locator && (
                <div className="flex flex-wrap">
                  <Button
                    look="link"
                    onClick={() => onAdd("ingredients", text, locator)}
                  >
                    Add to ingredients
                  </Button>
                  <Button
                    look="link"
                    onClick={() => onAdd("steps", text, locator)}
                  >
                    Add to steps
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** What the page itself says: beside the recipe, or over it where there is no room. */
export function Original({
  open,
  onClose,
  returnTo,
  help,
  ...texts
}: Props & {
  /** What helps when it was read badly. */
  help?: ReactNode;
  open: boolean;
  onClose: () => void;
  returnTo: () => HTMLElement | null;
}) {
  // As theme.css sets `md:`.
  const beside = useMedia("(min-width: 44rem)");
  if (!beside)
    return (
      <Sheet
        title="Original"
        open={open}
        onOpenChange={(next) => !next && onClose()}
        returnTo={returnTo}
      >
        <div
          data-original
          // It scrolls by itself, to the line that was tapped.
          className="grid min-h-32 shrink! gap-2 overflow-y-auto"
        >
          {help}
          <Texts {...texts} />
        </div>
      </Sheet>
    );
  if (!open) return null;
  return (
    <aside
      aria-label="Original"
      className="sticky top-[calc(--spacing(4)+var(--spacing-edge-top))] flex max-h-[calc(100dvh-2rem-var(--spacing-edge-top)-var(--spacing-edge-bottom))] flex-col gap-2 self-start rounded-xl border border-line bg-card p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="px-2 text-xl font-bold">Original</h2>
        <Button
          look="bare"
          icon
          aria-label="Close the original"
          onClick={onClose}
        >
          ×
        </Button>
      </div>
      <div
        data-original
        className="grid gap-2 overflow-y-auto overscroll-contain"
      >
        {help}
        <Texts {...texts} />
      </div>
    </aside>
  );
}
