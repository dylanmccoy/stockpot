const NUMBER = String.raw`(?:about\s+)?[\d½¼¾⅓⅔⅛⅜⅝⅞][\d½¼¾⅓⅔⅛⅜⅝⅞\s/.,–⁄-]*`;
const UNIT =
  "tsp|teaspoons?|tbsp|tbs|tablespoons?|cups?|g|kg|mg|ml|l|oz|ounces?|lbs?|pounds?|grams?|kilograms?|milliliters?|millilitres?|liters?|litres?|" +
  "pints?|quarts?|gallons?|dozen|cloves?|cans?|tins?|jars?|bags?|box(?:es)?|packs?|packets?|packages?|sticks?|slices?|bunch(?:es)?|heads?|" +
  "handfuls?|pinch(?:es)?|dash(?:es)?|sprigs?|stalks?|knobs?|blocks?|bulbs?|fl\\.? oz|fluid ounces?";
const AMOUNT = new RegExp(
  `^(${NUMBER}(?<!\\s)(?:\\s*(?:${UNIT})(?![\\p{L}])\\.?)?(?:\\s*\\([^()]*\\d[^()]*\\))?)(\\s+\\S.*)$`,
  "isu",
);

/** An ingredient as its amount and the rest, only to show the amount in bold. */
export function amountOf(text: string): [amount: string, rest: string] {
  const found = AMOUNT.exec(text);
  return found ? [found[1], found[2]] : ["", text];
}
