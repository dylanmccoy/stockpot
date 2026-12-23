/** Parse the server's exact fractions, for example "1/2". */
export function toNumber(raw: string): number {
  const [n, d] = raw.split("/");
  return d ? Number(n) / Number(d) : Number(n);
}

/**
 * Round an exact stock amount for reading, such as "473176473/1000000" to
 * "473". It keeps three digits and every whole one, so no real amount reads as
 * zero. Anything that is not a plain amount comes back unchanged.
 */
export function readable(raw: string, unit?: string | null): string {
  if (!/^\d+(\.\d+)?(\/[1-9]\d*)?$/.test(raw) || /^\d+$/.test(raw)) return raw;
  const value = toNumber(raw);
  const metric = unit === "g" || unit === "ml";
  if (!metric && value < 1 && Number(raw.split("/")[1]) <= 16) return raw;
  const cents = Number(value.toFixed(2));
  if (cents && Math.abs(cents - value) < 1e-9) return String(cents);
  if (value < 0.001) return raw;
  return value < 100 ? String(Number(value.toPrecision(3))) : value.toFixed(0);
}

/** An amount with its unit. Counted things need none. */
export const measured = (amount: string, unit: string | null) =>
  readable(amount, unit) + (unit && unit !== "unit" ? " " + unit : "");

/** The exact amount behind a box the cook left as it was filled in. */
export function exact(
  shown: string,
  raw: string | null | undefined,
  unit?: string | null,
): string {
  return raw && shown.trim() === readable(raw, unit) ? raw : shown;
}

const METRIC =
  /^(g|kg|mg|ml|l|grams?|kilograms?|millilit(er|re)s?|lit(er|re)s?)$/i;

/**
 * A recipe amount written as a fraction. "1/3" and "4/3 cup" read well as they
 * are. "100/3 g" and "59147/250" do not.
 */
export function readableFraction(raw: string, unit = ""): string {
  const [n, d] = raw.split("/");
  if (!d || n === "1" || (Number(d) <= 16 && !METRIC.test(unit))) return raw;
  return readable(raw, "g");
}

/**
 * Round an amount the server wrote out, such as "59147/250–100 ml + 1/2 tsp".
 * Only the number that starts each term is an amount. A size can follow it, as
 * in "3/2 16/20 bag".
 */
export function readableText(amount: string): string {
  return amount
    .split(" + ")
    .map((term) =>
      term.replace(
        /^((?:about |approximately )?)([\d./]+)(?:–([\d./]+))?(?= ([a-z]*)|$)/i,
        (_, about: string, low: string, high?: string, unit?: string) =>
          about +
          [low, high]
            .filter((n) => n !== undefined)
            .map((n) => readableFraction(n!, unit))
            .join("–"),
      ),
    )
    .join(" + ");
}

/** Round the amount that ends a plan adjustment, such as "Use 16/20 shrimp · 500/3 g". */
export function readableAdjustment(text: string): string {
  const [, use, amount] = /^(Use .* · )(.*)$/.exec(text) ?? [];
  return use ? use + readableText(amount) : text;
}

/** Round the amounts in a requirement detail. The author's own size and form wording stays. */
export function readableDetail(text: string): string {
  if (/^(size|form constraint|basis):/.test(text)) return text;
  return text.replace(
    /^(Additional |[^:]+: )(.*?)(?= · | for |$)/,
    (_, label: string, amounts: string) =>
      label + amounts.split(" × ").map(readableText).join(" × "),
  );
}

/**
 * The exact decimal behind an amount someone typed, such as "59147/250". Nobody can tell a
 * typed 1/2 from a typed 0.5, so a simple part of one stays a fraction, except in a metric
 * unit. A value with no finite decimal, such as 1/3, stays too.
 */
export function typedAmount(raw: string, unit = ""): string {
  const [, n, d] = /^(\d+)\/([1-9]\d*)$/.exec(raw) ?? [];
  const over = Number(d);
  if (!d || 1e9 % over !== 0) return raw;
  if (Number(n) < over && over <= 16 && !METRIC.test(unit)) return raw;
  const digits = (BigInt(n) * (10n ** 9n / BigInt(d)))
    .toString()
    .padStart(10, "0");
  return (digits.slice(0, -9) + "." + digits.slice(-9)).replace(/\.?0+$/, "");
}
