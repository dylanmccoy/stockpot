import { toNumber } from "./EngineeringTable";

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

/** The exact amount behind a box the cook left as it was filled in. */
export function exact(
  shown: string,
  raw: string | null | undefined,
  unit?: string | null,
): string {
  return raw && shown.trim() === readable(raw, unit) ? raw : shown;
}
