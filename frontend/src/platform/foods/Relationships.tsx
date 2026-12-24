import { useState } from "react";
import {
  FoodPicker,
  foodTitle,
  relationText,
  type Detail,
  type Food,
  type Relation,
} from "../Catalog";
import { Button } from "../parts/Button";
import { Input, Select } from "../parts/Field";
import { More } from "../parts/More";
import { Problem, Section } from "../parts/Section";
import { usePanelRequest } from "../usePanelRequest";

/** Which other foods this one counts as or can replace, and the form that adds one. */
export function Relationships({
  food,
  dev,
  onSaved,
}: {
  food: Detail;
  /** Also take the ID of the other food. */
  dev: boolean;
  onSaved: () => Promise<void>;
}) {
  const [added, setAdded] = useState(0);
  return (
    <Section title="In place of other foods">
      {food.relations.length ? (
        <ul className="grid gap-1">
          {food.relations.map((r) => (
            <li key={r.id}>{relationText(r)}</li>
          ))}
        </ul>
      ) : (
        <p>Nothing is saved about using it in place of another food.</p>
      )}
      <More title="Add a relationship" className="w-full">
        <NewRelationship
          key={added}
          food={food}
          dev={dev}
          onSaved={async () => {
            await onSaved();
            setAdded((count) => count + 1);
          }}
        />
      </More>
    </Section>
  );
}

function NewRelationship({
  food,
  dev,
  onSaved,
}: {
  food: Food;
  dev: boolean;
  onSaved: () => Promise<void>;
}) {
  const { write, run, busy, error } = usePanelRequest();
  const [target, setTarget] = useState<{ id: string; name?: string }>({
    id: "",
  });
  const [kind, setKind] = useState<Relation["kind"]>("satisfies");
  const [factor, setFactor] = useState("");
  const [requestedUnit, setRequestedUnit] = useState("");
  const [substituteUnit, setSubstituteUnit] = useState("");
  const [note, setNote] = useState("");
  const add = () =>
    run(async () => {
      const saved = await write(
        `/catalog/foods/${encodeURIComponent(food.id)}/relations`,
        "POST",
        {
          target_id: target.id,
          kind,
          note,
          ...(kind === "substitute"
            ? {
                quantity_factor: factor,
                requested_unit: requestedUnit,
                substitute_unit: substituteUnit,
              }
            : {}),
        },
      );
      if (saved) await onSaved();
    });
  const missing = [!target.id && "the other food", !note.trim() && "a reason"]
    .filter(Boolean)
    .join(" and ");
  return (
    <>
      <p>
        Other food:{" "}
        {target.name ? (
          <b className="font-bold">{target.name}</b>
        ) : target.id ? (
          "the one with the ID below"
        ) : (
          "not chosen yet"
        )}
      </p>
      <FoodPicker
        initial=""
        subject="the other food"
        onSelect={(other) =>
          setTarget({ id: other.id, name: foodTitle(other) })
        }
      />
      {dev && (
        <Input
          label="Target food ID"
          autoComplete="off"
          value={target.id}
          onChange={(e) => setTarget({ id: e.target.value })}
        />
      )}
      <Select
        label="Relationship"
        value={kind}
        onChange={(e) => setKind(e.target.value as typeof kind)}
      >
        <option value="satisfies">{food.name} counts as the other food</option>
        <option value="substitute">
          {food.name} can replace the other food
        </option>
      </Select>
      {kind === "substitute" && (
        <>
          <Input
            label="How much of it replaces one unit"
            hint="Such as 1/3 or 1.5"
            autoComplete="off"
            value={factor}
            onChange={(e) => setFactor(e.target.value)}
          />
          <Input
            label="Unit of the other food"
            hint="Such as clove"
            autoComplete="off"
            value={requestedUnit}
            onChange={(e) => setRequestedUnit(e.target.value)}
          />
          <Input
            label={"Unit of " + food.name}
            hint="Such as tsp"
            autoComplete="off"
            value={substituteUnit}
            onChange={(e) => setSubstituteUnit(e.target.value)}
          />
        </>
      )}
      <Input
        label="Reason"
        autoComplete="off"
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      {error && <Problem>{error}</Problem>}
      {missing && (
        <p className="text-sm text-quiet">It still needs {missing}.</p>
      )}
      <Button
        className="justify-self-start"
        disabled={!!missing}
        busy={busy && "Saving…"}
        onClick={() => void add()}
      >
        Save relationship
      </Button>
    </>
  );
}
