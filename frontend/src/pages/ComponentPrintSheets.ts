import { useQueries } from "@tanstack/react-query";
import { recipesApi } from "../api/recipes";
import { formatAmount } from "../lib/format";
import type { PreparedLine, RecipeComponentPlan } from "../types";
import { componentOrder } from "./ComponentEngineeringView";
import { printResolvedRecipe, type PrintSheet } from "./RecipePrintSheet";

// Resolve linked methods at their required batch scale before allowing printing.
export function useComponentPrintSheets(
  plan: RecipeComponentPlan | undefined,
  multiplier: number,
  format: PrintSheet["format"],
) {
  const batches = plan?.batches ?? [];
  const ids = [...new Set(batches.map((batch) => batch.recipe_id))];
  const sources = useQueries({
    queries: ids.map((id) => ({
      queryKey: ["recipe", id],
      queryFn: () => recipesApi.get(id),
    })),
  });
  const scales = [...new Map(batches.map((batch) => {
    const factor = batch.multiplier * multiplier;
    return [batch.recipe_id + ":" + factor, { id: batch.recipe_id, factor }] as const;
  })).values()];
  const resolved = useQueries({
    queries: scales.map(({ id, factor }) => ({
      queryKey: ["recipe-resolved", id, {}, factor],
      queryFn: () => recipesApi.resolve(id, {}, factor),
    })),
  });
  const queries = [...sources, ...resolved];
  const ready = queries.every((query) => query.isSuccess) && !plan?.repairs.length;
  const sheets: PrintSheet[] = !plan ? [] : componentOrder(plan).flatMap((index) => {
    const batch = batches[index];
    const source = sources[ids.indexOf(batch.recipe_id)]?.data;
    const scale = scales.findIndex((entry) =>
      entry.id === batch.recipe_id && entry.factor === batch.multiplier * multiplier);
    const result = resolved[scale]?.data;
    if (!source || !result) return [];
    return [{
      recipe: printResolvedRecipe(source, result),
      multiplier: 1,
      servings: source.servings === null ? null : source.servings * batch.multiplier * multiplier,
      format,
      referenceScope: "C" + (index + 1),
      heading: "C" + (index + 1) + " · " + batch.path + " · " +
        formatAmount(batch.required_amount * multiplier, batch.yield_unit) + " required",
    }];
  });
  return {
    sheets,
    ready,
    failed: queries.some((query) => query.isError),
    retry: () => queries.forEach((query) => { void query.refetch(); }),
  };
}


// Resolve the portions that the meal plan says must be made. Stock and purchases
// need no preparation sheet. Each occurrence keeps its own reference scope.
export function useMealComponentPrintSheets(components: PreparedLine[]) {
  const batches = components.filter((line) => line.make > 0);
  const ids = [...new Set(batches.map((line) => line.recipe_id))];
  const sources = useQueries({
    queries: ids.map((id) => ({
      queryKey: ["recipe", id],
      queryFn: () => recipesApi.get(id),
    })),
  });
  const entries = batches.map((line) => {
    const source = sources[ids.indexOf(line.recipe_id)]?.data;
    const valid = Boolean(source?.yield_quantity && source.yield_unit === line.unit);
    return { line, source, valid, factor: valid ? line.make / source!.yield_quantity! : 1 };
  });
  const scales = [...new Map(entries.filter((entry) => entry.valid).map((entry) => [
    entry.line.recipe_id + ":" + entry.factor,
    { id: entry.line.recipe_id, factor: entry.factor },
  ])).values()];
  const resolved = useQueries({
    queries: scales.map(({ id, factor }) => ({
      queryKey: ["recipe-resolved", id, {}, factor],
      queryFn: () => recipesApi.resolve(id, {}, factor),
    })),
  });
  const invalid = entries.some((entry) => entry.source && !entry.valid);
  const queries = [...sources, ...resolved];
  const sheets: PrintSheet[] = entries.flatMap(({ line, source, valid, factor }, index) => {
    const scale = scales.findIndex((entry) => entry.id === line.recipe_id && entry.factor === factor);
    const result = resolved[scale]?.data;
    if (!source || !valid || !result) return [];
    const scope = "C" + (index + 1);
    return [{
      recipe: printResolvedRecipe(source, result), multiplier: 1,
      servings: source.servings === null ? null : source.servings * factor,
      format: "engineering" as const, referenceScope: scope,
      heading: scope + " · " + line.title + " · " + formatAmount(line.make, line.unit) + " to make",
    }];
  }).reverse(); // Nested preparations are allocated after their parents.
  return {
    sheets,
    ready: !invalid && queries.every((query) => query.isSuccess),
    failed: invalid || queries.some((query) => query.isError),
    retry: () => queries.forEach((query) => { void query.refetch(); }),
  };
}
