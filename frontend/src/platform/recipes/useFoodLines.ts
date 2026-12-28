import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { foodLine, shownNames, type CardRecipe, type Fits } from "./words";

/** How the names of foods look on a card. */
export const FOOD_LINE = "text-sm font-semibold whitespace-nowrap";

/** How wide each text is on a card. One pass for all of them, because each pass lays out the page. */
function widths(texts: Iterable<string>, beside: Element) {
  const box = document.createElement("div");
  box.className = FOOD_LINE;
  box.ariaHidden = "true";
  box.style.cssText =
    "position:absolute;top:0;left:0;visibility:hidden;contain:strict;width:1px;height:1px;white-space:pre";
  const words = [...new Set(texts)].map((text) => {
    const span = document.createElement("span");
    span.style.position = "absolute";
    span.textContent = text;
    return span;
  });
  box.append(...words);
  beside.append(box);
  const found = new Map(
    words.map((span) => [
      span.textContent ?? "",
      span.getBoundingClientRect().width,
    ]),
  );
  box.remove();
  return found;
}

/**
 * The line about food of each recipe, with as many names as its card has room for. It measures each
 * name once, and again only when the letters change size. A recipe without an answer says `unknown`.
 */
export function useFoodLines(
  recipes: CardRecipe[],
  unknown: string,
  grid: RefObject<HTMLElement | null>,
) {
  const [room, setRoom] = useState({ width: 0, rem: 0, font: 0 });
  const known = useRef({ like: "", widths: new Map<string, number>() });

  useLayoutEffect(() => {
    const node = grid.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const width = parseFloat(getComputedStyle(node).gridTemplateColumns) || 0;
      const rem = parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      );
      setRoom((now) =>
        now.width === width && now.rem === rem ? now : { ...now, width, rem },
      );
    };
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(node);
    // Until our own font is in, the letters are those of another one.
    let here = true;
    void document.fonts?.ready.then(
      () => here && setRoom((now) => ({ ...now, font: now.font + 1 })),
    );
    return () => {
      here = false;
      seen.disconnect();
    };
  }, [grid]);

  const [lines, setLines] = useState(new Map<string, string>());
  useLayoutEffect(() => {
    const words = grid.current?.querySelector("[data-food]")?.parentElement;
    const { paddingLeft, paddingRight } = words
      ? getComputedStyle(words)
      : { paddingLeft: "", paddingRight: "" };
    const inside =
      room.width - parseFloat(paddingLeft) - parseFloat(paddingRight);
    let fits: Fits | undefined;
    const beside = grid.current?.parentElement;
    if (beside && inside > 0) {
      const looks = [room.rem, room.font].join(" ");
      if (known.current.like !== looks)
        known.current = { like: looks, widths: new Map() };
      const { widths: measured } = known.current;
      const texts = ["Missing ", ", ", " +", ..."0123456789"];
      for (const recipe of recipes)
        if (recipe.status) texts.push(...shownNames(recipe));
      const missing = texts.filter((text) => !measured.has(text));
      for (const [text, width] of missing.length ? widths(missing, beside) : [])
        measured.set(text, width);
      const wide = (text: string) => measured.get(text) ?? Infinity;
      fits = (names, others) =>
        wide("Missing ") +
          names.reduce((sum, name) => sum + wide(name), 0) +
          wide(", ") * (names.length - 1) +
          (others ? [" +", ...String(others)] : []).reduce(
            (sum, text) => sum + wide(text),
            0,
          ) <=
        inside - 1;
    }
    setLines(
      new Map(
        recipes.map((r) => [r.id, r.status ? foodLine(r, fits) : unknown]),
      ),
    );
  }, [recipes, unknown, room, grid]);
  return lines;
}
