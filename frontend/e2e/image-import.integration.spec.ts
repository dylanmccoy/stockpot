import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

const source = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAUAAAAB4CAIAAAAMrLyJAAAHOklEQVR4nO3dXUhTfRzA8f+2UJfmhpQF+UIvV0YlJQbGlgsdUq43yBAk01F0URRZQXRRVxp0E9714kiistReQEq6idILKZAieoHMqBDEGg7ZhYu181yc5znsmfPZLNfDL7+fq7//zpnnSF/O2Th/ZtI0TQGQyfx/HwCAn0fAgGAEDAhGwIBgBAwIRsCAYAQMCEbAgGAEDAhGwIBgBAwIljjgwcFBt9vtcrkqKyu/fPnyG44JQJJMCRczFBcX9/T05OXldXd33759+9atW7/nyAAkNC/hFmNjY5OTk0qpbdu25ebmjo6ONjY2BoPBrKwsn8+3ZMkSu90eCAT0jY2x3W7fv3//wMCAyWRqb29ftmxZCk8CmKsS30I3Nzc7HA6v19vf3+9wOJqammpra58+fVpbW3v8+PHp9gqFQiUlJX19fQcOHDh27NisHjOAvyW+hVZKjY+P37t378KFCzt37rx8+fLw8HB6enooFFq+fPnIyEj0FTg7O3tiYkIpNX/+/EAgkJaWFgqFCgsLR0dHU3oawNyU4Bb669ev79+/Lysra2hoqK6uXr16tdkce9GORCL6IBAIfP/+XR+bzWaLxaKP09PTZ/WYAfwtwS20yWSqqanRP3z2+/0FBQUul6urq0sp1dXVVV5erpSy2WyvX79WSl2/ft1kMuk7hsPhBw8eKKU6OztdLlcqTwGYuxJcgRcuXHjp0qXdu3dbrVaLxeLz+XJycrxe78WLFzMzM30+n1KqtbW1pqYmNze3tLTUuNhmZGR0d3efP3/ebre3tbWl/DyAOSmp98A/IfqNMYAU4UksQLBUXYEB/AZcgQHBCBgQjIABwRIHHAgE9u3bZ7PZoie9Xm8kEvH5fA6Ho7i4+NGjR7N1QHa7PZnNzp07FzMA5qDEAXs8nvXr1xtPaCilQqFQWlqa3+9vb29/8uRJR0fHkSNHUnmQcRAwoJIJuLOz8/Dhw9Ezjx8/drlcfr//0KFDZrM5Pz/f7/cb//rt27ddu3aVl5e73e6xsTH174uqMbbb7SdOnHA4HE6n8+PHj9GvHzM/dfczZ84Eg0G3220MxsfH6+rqKioqnE7ns2fPjI0bGhpaW1tn8PcAZNGSY7PZjPHRo0cDgYDx49WrVxsbG40f9+7de+PGDU3TfD7fwYMHY/Y1xhkZGR0dHZqmXbt2bceOHcYGU+fj7h4z8Hq9AwMDmqZ9+vRp7dq1xkv19vYmeYKARD8TcHSuQ0NDq1atGhsbM2aWLl0aCoU0TQuHw3rn0fsuWLBAH1itVn2zycnJxYsXGxtMnY+7e0zAeXl5m/6xcuXKcDisaVpmZuaPHz+SPEFAosQL+mO8efOmqKhIHweDwT179rS1tS1atMjYQG9GKWWxWPSPvma0XGnqfNzdY4TD4d7e3oyMjEgk0t/fr7/CvHnzpq6dAv4kM/7/3dPTU11drZTSNK2+vr6pqWnDhg3RG5SWlt6/f18pdeXKlVOnTqkZLleaOh9390gkooetDzZu3Hj37l2l1MOHD1taWmb8ZwCESvJKbdyyer1efeDz+TIzM/W71q1btxpbDg0Nbdq0yel0ejye8fFxTdPu3LlTVFRUXl5+8uTJ6Fvf+vp6h8Ph8Xii78CnzsfdfcuWLfov1QefP3+uqqpyOp2bN2/+8OFDzDEDf6oZPwttXIF/EcuVgF/3vy1mIGDg17EaCRCMD2kBwQgYEIyAAcESB2y1Wmtqaowf6+rqrFbrdBsbzy3HrDFgjRGQCok/xLLb7YWFhYODgxaLRdO0srKyt2/fTvcBcvRXq0Rvk+RnztPtDiCupG6h161b9/z5c6XUixcv1qxZo0/GXQCkMxYJRU+yxgiYfQkf9bDZbDdv3jx79qymaS0tLd3d3f+xAGjqaiEda4yAVEjqFnp4eHj79u19fX1ut7urq6ugoCAQCOTn569YsULfZmRk5N27dxaLZbp74KlflRT3G5Vido/7K7KysiYmJlilAKhkvl5UKZWTk2M2m/UvWMnOztYn4y4Amg5rjIBUSLaEqqqq06dPV1RUGDP/vQDIWC2kS8Uao2AwOIMTBf5ICW+y9bejL1++NJlMr169MmbiLgAqKSlpbm7WolYLGS8y62uMKisrf/kdBCAbz0IDgvFmEhCMgAHBCBgQjIABwQgYEIyAAcEIGBCMgAHBCBgQjIABwQgYEIyAAcEIGBCMgAHBCBgQjIABwQgYEIyAAcEIGBCMgAHBCBgQjIABwQgYEIyAAcEIGBCMgAHBCBgQjIABwQgYEIyAAcEIGBCMgAHBCBgQjIABwQgYEIyAAcEIGBCMgAHBCBgQjIABwQgYEIyAAcEIGBCMgAHBCBgQjIABwQgYEIyAAcEIGBCMgAHBCBgQjIABwQgYEIyAAcEIGBCMgAHBCBgQjIABwQgYEIyAAcEIGBCMgAHBCBgQjIABwQgYEIyAAcEIGBCMgAHBCBgQjIABwQgYEOwv3W/nc+oxdbkAAAAASUVORK5CYII=",
  "base64",
);

test("image transcription can be corrected, mapped, cancelled and resumed", async ({
  page,
  request,
}) => {
  const registered = await request.post("/api/auth/register", {
    data: {
      username: `image_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      password: "correct-horse-battery",
      code: E2E_REGISTRATION_CODE,
    },
  });
  expect(registered.status()).toBe(201);
  const { token } = (await registered.json()) as { token: string };
  await page.goto("/login");
  await page.evaluate(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
  const providerRequests: string[] = [];
  page.on("request", (req) => {
    if (/\/(hosted-ai|local-ai)(\/|$)/.test(new URL(req.url()).pathname))
      providerRequests.push(req.url());
  });
  await page.goto("/conversions/new");
  await page
    .getByLabel("Recipe image")
    .setInputFiles({ name: "soup.png", mimeType: "image/png", buffer: source });
  await expect(page.getByAltText("Selected recipe source")).toBeVisible();
  await page
    .getByLabel("Manual transcription (optional)")
    .fill("Soup\nIngredients\n1/3 cup butter\nInstructions\nMelt butter.");
  await page.getByLabel("Image attribution").fill("A Cook");
  await page.getByRole("button", { name: "Preview image recipe" }).click();
  await expect(
    page.getByRole("heading", { name: "Review conversion" }),
  ).toBeVisible();
  await page
    .getByLabel("Source transcription")
    .fill("Soup\nIngredients\n1/2 cup butter\nInstructions\nMelt butter.");
  await page.getByRole("button", { name: "Map transcription" }).click();
  await expect(page.getByLabel("Material to include")).toHaveValue(
    /1\/2 cup butter/,
  );
  await expect(page.getByLabel("Structured recipe JSON")).toHaveValue(
    /1\/2 cup butter/,
  );
  await page.getByLabel("Title", { exact: true }).fill("Corrected soup");
  await page.getByRole("button", { name: "Cancel conversion" }).click();
  await expect(
    page.getByRole("heading", { name: "Conversion cancelled" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Back to conversions" }).click();
  await page.getByRole("button", { name: "Show cancelled drafts" }).click();
  await page.getByRole("link", { name: "Corrected soup" }).click();
  await page.getByRole("button", { name: "Resume draft" }).click();
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
    "Corrected soup",
  );
  for (const box of await page.getByRole("checkbox").all()) await box.check();
  await page.getByRole("button", { name: "Approve recipe" }).click();
  await expect(
    page.getByRole("heading", { name: "Corrected soup" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Conversion provenance" }).click();
  await expect(page.getByText("Attribution · A Cook")).toBeVisible();
  await expect(page.getByAltText("soup.png")).toBeVisible();
  expect(providerRequests).toEqual([]);
});
