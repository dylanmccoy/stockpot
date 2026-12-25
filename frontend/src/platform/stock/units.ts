import { placeOf, type Place, type StockedFood } from "./words";

const WEIGHTS = ["g", "kg", "mg", "oz", "lb"];
const VOLUMES = ["ml", "l"];
const COUNTS = ["unit", "dozen"];
const PACKAGES = [
  "clove",
  "bulb",
  "can",
  "jar",
  "bunch",
  "bag",
  "bottle",
  "box",
  "package",
];
export const UNITS = [...WEIGHTS, ...VOLUMES, ...COUNTS, ...PACKAGES];
export const unitName = (unit: string) => (unit === "unit" ? "pieces" : unit);

/** The unit that the server keeps such a balance in. */
export const baseUnit = (unit: string) =>
  WEIGHTS.includes(unit)
    ? "g"
    : VOLUMES.includes(unit)
      ? "ml"
      : COUNTS.includes(unit)
        ? "unit"
        : unit;

export const balanceAt = (food: StockedFood, place: Place) =>
  food.balances.find(
    (balance) =>
      placeOf(balance) === placeOf({ ...place, unit: baseUnit(place.unit) }),
  );
export const levelBalance = (food: StockedFood) =>
  food.balances.find(({ unit }) => unit === "presence");

/** A quarter of a package that was typed in, exact. */
export function packagePart(size: string, quarters: number) {
  const [whole, decimal = ""] = size.split(".");
  const numerator = BigInt(whole + decimal) * BigInt(quarters);
  const denominator = 10n ** BigInt(decimal.length) * 4n;
  const divisorOf = (a: bigint, b: bigint): bigint =>
    b === 0n ? a : divisorOf(b, a % b);
  const divisor = divisorOf(numerator, denominator);
  const [n, d] = [numerator / divisor, denominator / divisor];
  return d === 1n ? String(n) : String(n) + "/" + String(d);
}
