import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("export a manual prompt and review its response without a provider", async ({
  page,
  request,
}) => {
  const registered = await request.post("/api/auth/register", {
    data: {
      username: `manual_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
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
  const external: string[] = [];
  page.on("request", (req) => {
    if (!["localhost", "127.0.0.1"].includes(new URL(req.url()).hostname))
      external.push(req.url());
  });
  await page.goto("/conversions/new");
  await page
    .getByLabel("Source text")
    .fill("Toast bread\n1 slice bread\nToast bread.");
  await page
    .getByLabel("Source URL", { exact: true })
    .fill("https://example.org/private-source");
  await page
    .getByLabel("Attribution", { exact: true })
    .fill("Private household name");
  await page.getByRole("button", { name: "Create review draft" }).click();
  const preview = page.getByLabel("Portable prompt preview");
  await expect(preview).toBeVisible();
  await expect(preview).toHaveValue(/Toast bread/);
  const prompt = await preview.inputValue();
  expect(prompt).not.toContain("private-source");
  expect(prompt).not.toContain("Private household name");
  expect(prompt).not.toContain(token);
  await page.getByLabel("Material to include").fill("Toast bread");
  await expect(preview).not.toHaveValue(/1 slice bread/);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download prompt" }).click();
  expect((await download).suggestedFilename()).toBe(
    "recipe-conversion-prompt.txt",
  );
  await page.getByLabel("Import structured response JSON").fill("{bad");
  await page.getByRole("button", { name: "Import or retry" }).click();
  await expect(page.getByRole("alert")).toContainText("Enter valid JSON");
  await expect(page.getByLabel("Import structured response JSON")).toHaveValue(
    "{bad",
  );
  await page.getByLabel("Import response file").setInputFiles({
    name: "recipe.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        title: "Manual toast",
        ingredients: [{ item: "bread", quantity: 1, unit: "slice" }],
        steps: ["Toast bread."],
      }),
    ),
  });
  await page.getByRole("button", { name: "Import or retry" }).click();
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
    "Manual toast",
  );
  const headers = { authorization: `Bearer ${token}` };
  const before = (await (
    await request.get("/api/recipes", { headers })
  ).json()) as Array<{ title: string }>;
  expect(before.some((recipe) => recipe.title === "Manual toast")).toBe(false);
  await page.getByRole("button", { name: "Approve recipe" }).click();
  await expect(
    page.getByRole("heading", { name: "Manual toast" }),
  ).toBeVisible();
  const recipeId = Number(new URL(page.url()).pathname.split("/").at(-1));
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Manual toast" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Conversion provenance" }).click();
  await expect(
    page.getByText("Toast bread", { exact: false }).first(),
  ).toBeVisible();
  const updated = await request.put("/api/recipes/" + recipeId, {
    headers,
    data: {
      title: "Updated toast",
      ingredients: ["1 slice bread"],
      steps: ["Toast bread."],
    },
  });
  expect(updated.status()).toBe(200);
  await page.goto("/conversions/new?recipe=" + recipeId);
  await page.getByRole("button", { name: "Create review draft" }).click();
  await expect(page.getByLabel("Portable prompt preview")).toHaveValue(
    /Updated toast/,
  );
  expect(external).toEqual([]);
});
