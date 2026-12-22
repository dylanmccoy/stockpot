/** Exact amounts from the server, such as "473176473/1000000", made readable. */

const EXACT = /^(\d+)(?:\/(\d+))?$/;
const SIMPLE = 16; // The server also keeps fractions up to sixteenths as written.

function parts(value: string): [bigint, bigint] | null {
  const found = EXACT.exec(value);
  const over = BigInt(found?.[2] ?? 1);
  return found && over ? [BigInt(found[1]), over] : null;
}

/** The same number for an input: a decimal when one is exact, otherwise the fraction. */
export function exactDecimal(value: string) {
  const exact = parts(value);
  if (!exact || exact[1] <= SIMPLE) return value;
  let [top] = exact;
  const over = exact[1];
  let digits = "";
  const whole = top / over;
  for (top %= over; top && digits.length < 20; top %= over) {
    top *= 10n;
    digits += top / over;
  }
  return top ? value : whole + (digits && "." + digits);
}

/** A short form for reading. "about" marks a rounded one, so it never passes for the exact amount. */
export function amountText(value: string) {
  const exact = parts(value);
  if (!exact || exact[1] === 1n) return value;
  const [top, over] = exact;
  if (over <= SIMPLE && top < over) return value;
  const number = Number(top) / Number(over);
  if (number >= 1e15) return value; // Past the digits a number can hold.
  if (top && number < 0.001) return "under 0.001";
  const short = String(
    Number(number < 1 ? number.toPrecision(3) : number.toFixed(2)),
  );
  return isExact(short, top, over) ? short : "about " + short;
}

function isExact(short: string, top: bigint, over: bigint) {
  const [whole, digits = ""] = short.split(".");
  return BigInt(whole + digits) * over === top * 10n ** BigInt(digits.length);
}

/** A planned amount the server wrote out, such as "59147/250 ml". Simple fractions stay as written. */
export function plannedText(shown: {
  display: string | null;
  estimated?: boolean | null;
}) {
  const text = (shown.display ?? "").replace(/\d+\/(\d+)/g, (found, over) =>
    Number(over) <= SIMPLE ? found : amountText(found),
  );
  return shown.estimated
    ? "Approximately " + text.replace(/\babout /g, "")
    : text;
}
