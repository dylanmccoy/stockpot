import { useState } from "react";
import type { Category } from "../Catalog";
import { useLoad } from "../pages/useLoad";
import { Button } from "../parts/Button";
import { Input } from "../parts/Field";
import { Problem } from "../parts/Section";
import { Failed, Loading } from "../parts/States";
import { usePanelRequest } from "../usePanelRequest";

/** The household's categories, and a way to add one. */
export function Categories() {
  const { state, data, error, again } = useLoad(
    async (read) =>
      (await read<{ categories: Category[] }>("/catalog/categories"))
        ?.categories ?? null,
  );
  const saving = usePanelRequest();
  const [name, setName] = useState("");
  const add = () =>
    saving.run(async () => {
      const made = await saving.write("/catalog/categories", "POST", { name });
      if (!made) return;
      setName("");
      await again();
    });
  return (
    <>
      {state === "loading" && <Loading words="Loading categories…" />}
      {error && (
        <Failed
          title="The categories could not load."
          onRetry={() => void again()}
        >
          <p>{error}</p>
        </Failed>
      )}
      {data && (
        <ul className="grid gap-1">
          {data.map((category) => (
            <li key={category.id}>{category.name}</li>
          ))}
        </ul>
      )}
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) void add();
        }}
      >
        <Input
          label="New category"
          className="min-w-[min(100%,10rem)] flex-1"
          autoComplete="off"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Button
          type="submit"
          disabled={!name.trim()}
          busy={saving.busy && "Saving…"}
        >
          Create category
        </Button>
      </form>
      {saving.error && <Problem>{saving.error}</Problem>}
    </>
  );
}
