import { useQueries } from "@tanstack/react-query";
import { recipesApi } from "../api/recipes";
import { formatAmount } from "../lib/format";
import type { PreparedLine, RecipeComponentPlan } from "../types";
import { printResolvedRecipe, type PrintSheet } from "./RecipePrintSheet";

export function componentOrder(plan: RecipeComponentPlan): number[] {
  const children = new Map<number | null, number[]>();
  plan.batches.forEach((batch, index) => {
    const parent = batch.parent_batch_index ?? null;
    children.set(parent, [...(children.get(parent) ?? []), index]);
  });
  const ordered: number[] = [];
  const visit = (parent: number | null) => {
    for (const index of children.get(parent) ?? []) {
      visit(index);
      ordered.push(index);
    }
  };
  visit(null);
  return ordered;
}

export function useRecipeSources(ids: number[]) {
  const uniqueIds = [...new Set(ids)];
  const queries = useQueries({
    queries: uniqueIds.map((id) => ({
      queryKey: ["recipe", id],
      queryFn: () => recipesApi.get(id),
    })),
  });
  return {
    queries,
    sourceOf: (id: number) => queries[uniqueIds.indexOf(id)]?.data,
  };
}

export function useResolvedScales(
  scales: Array<{ id: number; factor: number }>,
) {
  const uniqueScales = [
    ...new Map(
      scales.map((scale) => [`${scale.id}:${scale.factor}`, scale] as const),
    ).values(),
  ];
  const queries = useQueries({
    queries: uniqueScales.map(({ id, factor }) => ({
      queryKey: ["recipe-resolved", id, {}, factor],
      queryFn: () => recipesApi.resolve(id, {}, factor),
    })),
  });
  return {
    queries,
    resolvedOf: (id: number, factor: number) => {
      const index = uniqueScales.findIndex(
        (entry) => entry.id === id && entry.factor === factor,
      );
      return queries[index]?.data;
    },
  };
}

export function useOrderedComponentBatches(
  plan: RecipeComponentPlan | undefined,
  multiplier: number,
) {
  const batches = plan?.batches ?? [];
  const sources = useRecipeSources(batches.map((batch) => batch.recipe_id));
  const resolved = useResolvedScales(
    batches.map((batch) => ({
      id: batch.recipe_id,
      factor: batch.multiplier * multiplier,
    })),
  );
  const queries = [...sources.queries, ...resolved.queries];
  const order = plan ? componentOrder(plan) : [];
  const items = order.flatMap((index) => {
    const batch = batches[index];
    const factor = batch.multiplier * multiplier;
    const source = sources.sourceOf(batch.recipe_id);
    const result = resolved.resolvedOf(batch.recipe_id, factor);
    return source && result ? [{ index, batch, factor, source, result }] : [];
  });
  return {
    order,
    items,
    isPending: queries.some((query) => query.isPending),
    isSuccess: queries.every((query) => query.isSuccess),
    isError: queries.some((query) => query.isError),
    retry: () => {
      queries.forEach((query) => {
        void query.refetch();
      });
    },
  };
}

// Resolve linked methods at their required batch scale before allowing printing.
export function useComponentPrintSheets(
  plan: RecipeComponentPlan | undefined,
  multiplier: number,
  format: PrintSheet["format"],
) {
  const resolved = useOrderedComponentBatches(plan, multiplier);
  const sheets: PrintSheet[] = resolved.items.map(
    ({ index, batch, factor, source, result }) => ({
      recipe: printResolvedRecipe(source, result),
      multiplier: 1,
      servings: source.servings === null ? null : source.servings * factor,
      format,
      referenceScope: "C" + (index + 1),
      heading:
        "C" +
        (index + 1) +
        " · " +
        batch.path +
        " · " +
        formatAmount(batch.required_amount * multiplier, batch.yield_unit) +
        " required",
    }),
  );
  return {
    sheets,
    ready: resolved.isSuccess && !plan?.repairs.length,
    failed: resolved.isError,
    retry: resolved.retry,
  };
}

// Resolve the portions that the meal plan says must be made. Stock and purchases
// need no preparation sheet. Each occurrence keeps its own reference scope.
export function useMealComponentPrintSheets(components: PreparedLine[]) {
  const batches = components.filter((line) => line.make > 0);
  const sources = useRecipeSources(batches.map((line) => line.recipe_id));
  const entries = batches.map((line) => {
    const source = sources.sourceOf(line.recipe_id);
    const yieldQuantity = source?.yield_quantity;
    const valid = Boolean(yieldQuantity && source?.yield_unit === line.unit);
    return {
      line,
      source,
      valid,
      factor: valid && yieldQuantity ? line.make / yieldQuantity : 1,
    };
  });
  const resolved = useResolvedScales(
    entries
      .filter((entry) => entry.valid)
      .map((entry) => ({ id: entry.line.recipe_id, factor: entry.factor })),
  );
  const invalid = entries.some((entry) => entry.source && !entry.valid);
  const queries = [...sources.queries, ...resolved.queries];
  const sheets: PrintSheet[] = entries
    .flatMap(({ line, source, valid, factor }, index) => {
      const result = resolved.resolvedOf(line.recipe_id, factor);
      if (!source || !valid || !result) return [];
      const scope = "C" + (index + 1);
      return [
        {
          recipe: printResolvedRecipe(source, result),
          multiplier: 1,
          servings: source.servings === null ? null : source.servings * factor,
          format: "engineering" as const,
          referenceScope: scope,
          heading:
            scope +
            " · " +
            line.title +
            " · " +
            formatAmount(line.make, line.unit) +
            " to make",
        },
      ];
    })
    .reverse(); // Nested preparations are allocated after their parents.
  return {
    sheets,
    ready: !invalid && queries.every((query) => query.isSuccess),
    failed: invalid || queries.some((query) => query.isError),
    retry: () => {
      queries.forEach((query) => {
        void query.refetch();
      });
    },
  };
}
