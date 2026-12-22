import { useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { recipesApi } from "../api/recipes";
import { preparedStockApi } from "../api/preparedStock";
import { Button, Field, Input, Select, useToast } from "../components";

export function PreparedInventory() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const stock = useQuery({
    queryKey: ["prepared-stock"],
    queryFn: preparedStockApi.list,
  });
  const recipes = useQuery({
    queryKey: ["recipes"],
    queryFn: () => recipesApi.list(),
  });
  const eligible = (recipes.data ?? []).filter(
    (r) => r.yield_quantity && r.yield_unit,
  );
  const [recipeId, setRecipeId] = useState("");
  const [actual, setActual] = useState("");
  const [used, setUsed] = useState("");
  const [retained, setRetained] = useState("");
  const [unit, setUnit] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const suggested =
    actual && Number.isFinite(Number(actual) - Number(used))
      ? String(
          Number(Math.max(0, Number(actual) - Number(used)).toPrecision(12)),
        )
      : "";
  const retainedValue = retained || suggested;
  const request = useRef<{ key: string; body: string } | null>(null);
  const record = useMutation({
    mutationFn: preparedStockApi.record,
    onSuccess: () => {
      request.current = null;
      setActual("");
      setUsed("");
      setRetained("");
      setSubmitted(false);
      void queryClient.invalidateQueries({ queryKey: ["prepared-stock"] });
      void queryClient.invalidateQueries({ queryKey: ["meal-requirements"] });
      toast.show("Prepared yield recorded.", { variant: "success" });
    },
    onError: () =>
      toast.show("Could not record the prepared yield.", { variant: "error" }),
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    setSubmitted(true);
    const recipe = eligible.find((r) => r.id === Number(recipeId));
    const quantities = [Number(actual), Number(used), Number(retainedValue)];
    if (
      !recipe ||
      !unit.trim() ||
      !actual ||
      quantities.some((n) => !Number.isFinite(n) || n < 0) ||
      quantities[0] <= 0 ||
      quantities[1] + quantities[2] > quantities[0] + 1e-9
    )
      return;
    const body = {
      recipe_id: recipe.id,
      recipe_created_at: recipe.created_at,
      actual: quantities[0],
      used_now: quantities[1],
      retained: quantities[2],
      unit: unit.trim(),
    };
    const signature = JSON.stringify(body);
    if (request.current?.body !== signature) {
      request.current = { key: crypto.randomUUID(), body: signature };
    }
    record.mutate({ ...body, request_key: request.current.key });
  }
  return (
    <section aria-labelledby="prepared-inventory-heading">
      <h2 id="prepared-inventory-heading">Prepared food</h2>
      {stock.isPending && <p role="status">Loading prepared food…</p>}
      {stock.isError && (
        <p role="status">
          Could not load prepared food.{" "}
          <button onClick={() => void stock.refetch()}>Retry</button>
        </p>
      )}
      {recipes.isError && (
        <p role="status">
          Could not load recipes.{" "}
          <button onClick={() => void recipes.refetch()}>Retry</button>
        </p>
      )}
      {stock.data &&
        (stock.data.length ? (
          <ul>
            {stock.data.map((row) => (
              <li key={row.id}>
                {row.title} · {row.quantity} {row.unit}
              </li>
            ))}
          </ul>
        ) : (
          <p>No prepared food recorded.</p>
        ))}
      <form onSubmit={submit}>
        <h3>Record actual yield</h3>
        <Field
          label="Source recipe"
          error={submitted && !recipeId ? "Choose a source recipe." : undefined}
        >
          <Select
            value={recipeId}
            onChange={(event) => {
              setRecipeId(event.target.value);
              setUnit(
                eligible.find((r) => r.id === Number(event.target.value))
                  ?.yield_unit ?? "",
              );
            }}
          >
            <option value="">Choose a recipe with a yield</option>
            {eligible.map((r) => (
              <option key={r.id} value={r.id}>
                {r.title}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="Actual yield"
          error={
            submitted && (!actual || Number(actual) <= 0)
              ? "Enter a positive yield."
              : undefined
          }
        >
          <Input
            type="number"
            min="0"
            step="any"
            value={actual}
            onChange={(e) => setActual(e.target.value)}
          />
        </Field>
        <Field
          label="Used now"
          error={
            submitted &&
            (Number(used) < 0 || Number(used) > Number(actual) + 1e-9)
              ? "Check the used amount."
              : undefined
          }
        >
          <Input
            type="number"
            min="0"
            step="any"
            value={used}
            onChange={(e) => setUsed(e.target.value)}
          />
        </Field>
        <Field
          label="Retained for inventory"
          error={
            submitted &&
            Number(used) + Number(retainedValue) > Number(actual) + 1e-9
              ? "Used and retained amounts exceed the yield."
              : undefined
          }
        >
          <Input
            type="number"
            min="0"
            step="any"
            value={retainedValue}
            onChange={(e) => setRetained(e.target.value)}
          />
        </Field>
        <Field
          label="Yield unit"
          error={submitted && !unit.trim() ? "Enter a unit." : undefined}
        >
          <Input value={unit} onChange={(e) => setUnit(e.target.value)} />
        </Field>
        <Button type="submit" disabled={record.isPending}>
          Record yield
        </Button>
      </form>
    </section>
  );
}
