import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { preferencesApi } from "../api/preferences";
import { useToast } from "../components";
import type { RecipeFormat } from "../types";

export function useRecipeFormat(id: number, userId: number | undefined) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const key = ["format-preferences", userId];
  const preferences = useQuery({
    queryKey: key,
    queryFn: preferencesApi.formats,
    enabled: userId !== undefined,
  });
  const [preview, setPreview] = useState<RecipeFormat | null>(null);
  const sequence = useRef(0);
  const save = useMutation({
    scope: { id: `format-preferences-${userId}` },
    mutationFn: (change: {
      kind: "recipe" | "default" | "clear";
      format: RecipeFormat;
      sequence: number;
    }) => {
      if (change.kind === "recipe")
        return preferencesApi.setRecipe(id, change.format);
      if (change.kind === "default")
        return preferencesApi.setDefault(change.format);
      return preferencesApi.clearRecipe(id);
    },
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: key });
    },
    onSuccess: (data, change) => {
      queryClient.setQueryData(key, data);
      if (change.sequence === sequence.current) setPreview(null);
    },
    onError: (_error, change) => {
      if (change.sequence === sequence.current) {
        setPreview(null);
        void queryClient.invalidateQueries({ queryKey: key });
        toast.show("Could not save format preferences. Try again.", {
          variant: "error",
        });
      }
    },
  });
  const defaultFormat = preferences.data?.default_format ?? "traditional";
  const override = preferences.data?.recipe_overrides[id];
  const format = preview ?? override ?? defaultFormat;

  function change(kind: "recipe" | "default" | "clear", next: RecipeFormat) {
    const current = ++sequence.current;
    setPreview(next);
    if (userId === undefined) return;
    if (preferences.isError) {
      setPreview(null);
      toast.show("Could not load format preferences. Try again.", {
        variant: "error",
      });
      return;
    }
    save.mutate({ kind, format: next, sequence: current });
  }

  return {
    format,
    select: (next: RecipeFormat) => change("recipe", next),
    setDefault: () => change("default", format),
    clear: () => change("clear", defaultFormat),
    override,
    canSave: userId !== undefined && preferences.isSuccess,
    loadError: userId !== undefined && preferences.isError,
    retry: preferences.refetch,
  };
}
