import { useState } from "react";
import type { Detail } from "../Catalog";
import { Button } from "../parts/Button";
import { Input } from "../parts/Field";
import { Problem, Section } from "../parts/Section";
import { usePanelRequest } from "../usePanelRequest";

/** What else the food is called. A recipe that uses such a name finds this food. */
export function FoodNames({
  food,
  onSaved,
}: {
  food: Detail;
  onSaved: () => Promise<void>;
}) {
  const { write, run, busy, error } = usePanelRequest();
  const [name, setName] = useState("");
  const add = () =>
    run(async () => {
      const saved = await write(
        `/catalog/foods/${encodeURIComponent(food.id)}/aliases`,
        "POST",
        { name },
      );
      if (!saved) return;
      setName("");
      await onSaved();
    });
  return (
    <Section title="Other names">
      {food.aliases.length ? (
        <ul className="grid gap-1">
          {food.aliases.map((alias) => (
            <li key={alias.id}>{alias.name}</li>
          ))}
        </ul>
      ) : (
        <p>It has no other names yet.</p>
      )}
      <form
        className="flex w-full flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) void add();
        }}
      >
        <Input
          label="Another name"
          className="min-w-[min(100%,10rem)] flex-1"
          autoComplete="off"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Button type="submit" disabled={!name.trim()} busy={busy && "Saving…"}>
          Add name
        </Button>
      </form>
      {error && <Problem>{error}</Problem>}
    </Section>
  );
}
