import { memo, useLayoutEffect, useRef, type CSSProperties } from "react";
import { arrange } from "./arrange";
import { COLOR_TONES, dishTone } from "./colors";
import { VESSELS, type Part, type Placed } from "./dishes";
import { PIECES } from "./pieces";
import { NONE, type Shape } from "./shapes";
import type { DishWords } from "./words";

const OWN = ["food", "edge", "rim"];
const paint = (name: string) =>
  name === NONE
    ? name
    : `var(--${OWN.includes(name) ? "" : "color-"}dish-${name})`;

function element(name: "path" | "g", attributes: Record<string, string>) {
  const made = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attributes))
    made.setAttribute(key, value);
  return made;
}

const shape = ([d, fill, line, width]: Shape) =>
  element("path", {
    d,
    fill: paint(fill),
    ...(line && { stroke: paint(line), "stroke-width": `${width}` }),
  });

function put(parts: readonly Part[], at: Placed["at"], word?: string) {
  const [x, y, size = 1, turn = 0] = at;
  const group = element("g", {
    transform: `translate(${x} ${y}) rotate(${turn}) scale(${size})`,
    ...(word && { "data-word": word }),
  });
  group.append(copy(parts));
  return group;
}

/** One entry of a table, made once. A copy of it is much faster than making it again. */
const made = new Map<readonly Part[], DocumentFragment>();
function copy(parts: readonly Part[]): Node {
  let first = made.get(parts);
  if (!first) {
    first = document.createDocumentFragment();
    first.append(
      ...parts.map((part) =>
        "shapes" in part ? put(part.shapes, part.at) : shape(part),
      ),
    );
    made.set(parts, first);
  }
  return first.cloneNode(true);
}
const NOTHING: Part[] = [];

const SWIRL: Part[] = [
  [
    "M88 138C104 84 198 78 214 140 226 202 154 236 118 196 92 162 132 118 166 138 184 150 180 172 162 172",
    NONE,
    "swirl",
    8,
  ],
];

/** The name of the food's two shades. Only fried rice has another than its color word. */
function shades(words: DishWords | null | undefined) {
  if (!words || !COLOR_TONES.has(words.color)) return "golden";
  return words.dish_type === "stir_fry" && words.color === "cream"
    ? "toasted"
    : words.color;
}

function draw(words: DishWords | null | undefined) {
  const { look, swirl, pieces } = arrange(words);
  return [
    copy(VESSELS[look.vessel]),
    copy(look.food),
    ...(swirl ? [put(SWIRL, [0, 0], "cream")] : []),
    ...pieces.map(({ word, x, y, size, turn }) =>
      put(PIECES.get(word)?.shapes ?? NOTHING, [x, y, size, turn], word),
    ),
    copy(look.over ?? NOTHING),
  ];
}

const SVG = {
  "aria-hidden": true,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;
/** The browser skips a drawing that is not on the screen. */
const SKIPPED = "aspect-square [content-visibility:auto] ";

/**
 * Draws a dish from its words. Without words, or with a type it does not know, it is an empty
 * plate. It says nothing to a screen reader, so the title has to stand beside it. `dishTone` gives
 * the color of the card. `className` is for its place and has to set its width.
 *
 * It puts in its shapes itself: 300 drawings have 10,000, and copies are faster than elements that
 * React makes.
 */
export const DishDrawing = memo(Dish);
function Dish({
  words,
  className,
}: {
  words: DishWords | null | undefined;
  className: string;
}) {
  const svg = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => svg.current?.replaceChildren(...draw(words)), [words]);
  const food = shades(words);
  return (
    <svg
      {...SVG}
      ref={svg}
      viewBox="0 0 300 300"
      className={SKIPPED + className}
      style={
        {
          "--dish-food": `var(--color-dish-food-${food})`,
          "--dish-edge": `var(--color-dish-edge-${food})`,
          "--dish-rim": `var(--color-dish-rim-${dishTone(words)})`,
        } as CSSProperties
      }
    />
  );
}

/** Three pieces of an ingredient, for a place where it is chosen or explained. */
export const IngredientDrawing = memo(Ingredient);
function Ingredient({ word, className }: { word: string; className: string }) {
  const svg = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    const { many, shapes } = PIECES.get(word) ?? { many: 0, shapes: NOTHING };
    svg.current?.replaceChildren(
      ...(many > 1 ? THREE : many ? ALONE : []).map((at) => put(shapes, at)),
    );
  }, [word]);
  return (
    <svg
      {...SVG}
      ref={svg}
      viewBox="-48 -45 96 96"
      className={SKIPPED + className}
    />
  );
}
const ALONE: Array<Placed["at"]> = [[0, 0]];
const THREE: Array<Placed["at"]> = [
  [-19, -15, 1, -20],
  [20, -11, 1, 25],
  [-1, 21, 1, 5],
];
