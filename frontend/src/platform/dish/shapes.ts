/**
 * One shape: its path, what fills it, and the paint and width of its line.
 *
 * A paint is a `--color-dish-…` of the theme without that start, or one of the dish's own:
 * `food`, `edge` (its darker shade) and `rim`.
 */
export type Shape = readonly [
  path: string,
  fill: string,
  line?: string,
  width?: number,
];

export const NONE = "none";

export const oval = (x: number, y: number, rx: number, ry = rx) =>
  `M${x - rx} ${y}a${rx} ${ry} 0 1 0 ${rx * 2} 0a${rx} ${ry} 0 1 0 ${-rx * 2} 0z`;

/** The same oval at several places, as one path. */
export const ovals = (
  places: ReadonlyArray<readonly [number, number]>,
  rx: number,
  ry = rx,
) => places.map(([x, y]) => oval(x, y, rx, ry)).join("");

export const box = (x: number, y: number, w: number, h: number, r = 0) =>
  `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}` +
  `h${2 * r - w}a${r} ${r} 0 0 1 ${-r} ${-r}v${2 * r - h}a${r} ${r} 0 0 1 ${r} ${-r}z`;

/** Points on a circle, for things that go around. */
export const around = (count: number, r: number, x = 150, y = 150, start = 0) =>
  Array.from({ length: count }, (_, i): [number, number] => {
    const angle = start + (i / count) * 2 * Math.PI;
    return [
      Math.round(x + r * Math.cos(angle)),
      Math.round(y + r * Math.sin(angle)),
    ];
  });
