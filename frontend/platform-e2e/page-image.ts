import type { Page } from "@playwright/test";

/** The page of a cookbook that the tests about images type and check. */
export const CURRY = [
  "Weeknight curry",
  "Serves 4",
  "Ingredients",
  "2 cups flour",
  "1 lb chicken",
  "Salt and pepper, to taste",
  "Steps",
  "Brown the chicken for 5 minutes.",
  "Season with salt and pepper.",
];

/** The size that the test server's local AI reads as the worked page of E03B2. Any other one waits. */
export const READ = { width: 1200, height: 1600 };

/** Draws a page with these lines, so that no real photo is needed. */
export async function pageImage(
  page: Page,
  lines = CURRY,
  { width, height } = { width: 900, height: 700 },
) {
  const data = await page.evaluate(
    ([lines, width, height]) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const pen = canvas.getContext("2d")!;
      pen.fillStyle = "white";
      pen.fillRect(0, 0, width, height);
      pen.fillStyle = "black";
      const row = height / (lines.length + 2);
      lines.forEach((line, i) => {
        pen.font = `${i ? "" : "bold "}${Math.round(row * 0.42)}px serif`;
        pen.fillText(line, width * 0.08, row * (i + 1.5));
      });
      return canvas.toDataURL("image/png").split(",")[1];
    },
    [lines, width, height] as const,
  );
  return {
    name: "page.png",
    mimeType: "image/png",
    buffer: Buffer.from(data, "base64"),
  };
}
