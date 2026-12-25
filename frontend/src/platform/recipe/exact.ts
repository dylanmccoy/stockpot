/** Exact amounts. A value is a whole number, a decimal or a fraction, as the server writes them. */
export type Exact = readonly [over: bigint, under: bigint];

const shared = (a: bigint, b: bigint): bigint => (b ? shared(b, a % b) : a);
const reduced = (over: bigint, under: bigint): Exact => {
  const by = shared(over, under) || 1n;
  return [over / by, under / by];
};

/** The server leaves out what it does not know, or sends null. */
export const isNone = (value: unknown): value is null | undefined =>
  value === null || value === undefined;

export function exact(raw: string): Exact {
  const part = (text: string): Exact => {
    const [whole, decimal = ""] = text.split(".");
    return [BigInt(whole + decimal), 10n ** BigInt(decimal.length)];
  };
  const [over, under] = raw.split("/").map(part);
  return under
    ? reduced(over[0] * under[1], over[1] * under[0])
    : reduced(...over);
}
export const times = (a: Exact, b: Exact) => reduced(a[0] * b[0], a[1] * b[1]);
export const over = (a: Exact, b: Exact) => reduced(a[0] * b[1], a[1] * b[0]);
export const plus = (a: Exact, b: Exact) =>
  reduced(a[0] * b[1] + b[0] * a[1], a[1] * b[1]);
export const same = (a: Exact, b: Exact) => a[0] === b[0] && a[1] === b[1];
export const written = ([n, d]: Exact) => (d === 1n ? String(n) : `${n}/${d}`);

const GLYPHS: Record<string, string> = {
  ...{ "1/2": "½", "1/3": "⅓", "2/3": "⅔", "1/4": "¼", "3/4": "¾" },
  ...{ "1/5": "⅕", "2/5": "⅖", "3/5": "⅗", "4/5": "⅘", "1/6": "⅙" },
  ...{ "5/6": "⅚", "1/8": "⅛", "3/8": "⅜", "5/8": "⅝", "7/8": "⅞" },
};
export const FRACTION_GLYPHS = Object.fromEntries(
  Object.entries(GLYPHS).map(([text, glyph]) => [glyph, text]),
);

/** As a cook reads it: "1½", "⅓" or "1 2/7". */
export function mixed([n, d]: Exact): string {
  if (d === 1n) return String(n);
  const rest = `${n % d}/${d}`;
  const part = GLYPHS[rest] ?? rest;
  const whole = n / d;
  return !whole ? part : part === rest ? `${whole} ${rest}` : `${whole}${part}`;
}
