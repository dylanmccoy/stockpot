import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import type { Reply } from "../src/platform/api";
import { tabToken } from "./fixtures";

const escaped = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;");

type Lines = { ingredients: string[]; steps: string[] };
/** A page with one recipe on it and in its data. `data` is what the data says instead. */
export function recipePage({
  title,
  ingredients,
  steps,
  data = {},
  extra = "",
}: Lines & { title: string; data?: Partial<Lines>; extra?: string }) {
  const told = { ingredients, steps, ...data };
  const items = (lines: string[]) =>
    lines.map((text) => `<li>${escaped(text)}</li>`).join("");
  const block = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "Recipe",
    name: title,
    recipeIngredient: told.ingredients,
    recipeInstructions: told.steps.map((text) => ({
      "@type": "HowToStep",
      text,
    })),
  }).replace(/</g, "\\u003c");
  return (
    `<html><script type="application/ld+json">${block}</script><h1>${escaped(title)}</h1>` +
    `<h2>Ingredients</h2><ul>${items(ingredients)}</ul>` +
    `<h2>Directions</h2><ol>${items(steps)}</ol>${extra}</html>`
  );
}

export type Imported = Reply<"CapturedImport"> & {
  document: {
    title: string;
    ingredients: Array<{ id: string; text: string; unresolved?: boolean }>;
    steps: Array<{ id: string; text: string }>;
  };
};
/** Imports a page for the person this tab shows, without saving it, and opens nothing. */
export async function imported(
  page: Page,
  body: string,
  { media = "text/html", origin = "" } = {},
) {
  const reply = await page.request.post("/api/imports", {
    data: Buffer.from(body),
    headers: {
      Authorization: "Bearer " + (await tabToken(page)),
      "Content-Type": media,
      "X-Operation-Key": randomUUID(),
      "X-Source-Method": "paste",
      ...(origin && { "X-Source-Origin": origin }),
    },
  });
  expect(reply.ok(), await reply.text()).toBeTruthy();
  return (await reply.json()) as Imported;
}
