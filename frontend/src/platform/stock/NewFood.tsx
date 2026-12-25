import { useState } from "react";
import type { Body, Reply } from "../api";
import { foodTitle } from "../Catalog";
import { Button } from "../parts/Button";
import { Input, Select } from "../parts/Field";
import { Problem, Section } from "../parts/Section";
import { useKept } from "../recipes/useKept";
import { sentence } from "../recipes/words";
import { isFinal, usePanelRequest, whyRefused } from "../usePanelRequest";
import type { Kind } from "./useStock";

type Found = Reply<"FoundFood">;
type Keyed = { operation_id: string };
/** Kept until the food is there, so a reload or a lost reply never makes a second one. */
type Form = {
  name: string;
  /** The ID of a category, `other` for none, or empty while nobody chose. */
  kind: string;
  /** Close to the name, to choose instead. */
  close: Array<Pick<Found, "id" | "name" | "form">>;
  /** The request that makes it was sent with this key and has no answer. */
  sent?: string;
  /** It was made with this ID. It still has to be approved, with this key. */
  made?: { id: string; key: string };
};
const NO_FORM: { form: Form | null } = { form: null };
const OTHER = "other";
/** The search gives this to the same name in one or several, and 1 to the very name. */
const SAME = 0.95;

/** Opens a food on the page. `says` is what the cook should know of it. */
export type OpenFound = (
  food: { id: string; name: string },
  says?: string,
) => Promise<void>;

/**
 * Finds the food that a typed name means, or makes it. A name that the household uses for another
 * food opens that one.
 */
export function useNewFood(onOpen: OpenFound) {
  const { read, write, run, busy, error, setError } = usePanelRequest();
  const { shown, change, keep, latest, refresh } = useKept("new-food", NO_FORM);
  const { form } = shown;
  const edit = (next: Partial<Form>) =>
    change(({ form }) => ({ form: form && { ...form, ...next } }));

  async function find(name: string) {
    const found = await read<Reply<"FoodResults">>(
      "/catalog/search?q=" + encodeURIComponent(name),
    );
    if (!found) return null;
    const [first] = found.foods;
    return {
      same: first && first.score >= SAME ? first : null,
      close: found.foods.slice(0, 5).map(({ id, name, form }) => ({
        id,
        name,
        form,
      })),
    };
  }
  const openSame = (typed: string, food: Found) =>
    onOpen(
      food,
      food.name.toLowerCase() === typed.toLowerCase()
        ? undefined
        : `“${typed}” is ${foodTitle(food)} here.`,
    );

  return {
    form,
    busy,
    error,
    edit,
    /** Forgets the form. A food that was made stays. */
    discard: () => {
      change(() => NO_FORM);
      setError("");
    },
    start: (name: string) =>
      run(async () => {
        const found = await find(name);
        if (!found) return;
        if (found.same) return openSame(name, found.same);
        change(() => ({ form: { name, kind: "", close: found.close } }));
      }),
    choose: (food: Form["close"][number]) =>
      run(async () => {
        change(() => NO_FORM);
        await onOpen(food);
      }),
    save: () =>
      run(async () => {
        const now = latest().form;
        if (!now) return;
        const name = now.name.trim();
        let { made } = now;
        if (!made) {
          const sent = now.sent ?? crypto.randomUUID();
          edit({ sent });
          try {
            const food = await write<Reply<"SavedFood">>(
              "/catalog/foods",
              "POST",
              {
                operation_id: sent,
                name,
                category_id: now.kind === OTHER ? null : now.kind,
              } satisfies Body<"FoodCreate"> & Keyed,
              // Also once the page was left, so the form does not doubt what is there.
              ({ id }) =>
                keep((all) =>
                  all.form?.sent === sent
                    ? {
                        form: {
                          ...all.form,
                          made: { id, key: crypto.randomUUID() },
                          sent: undefined,
                        },
                      }
                    : all,
                ),
            );
            if (!food) return;
            refresh();
            made = latest().form?.made;
            if (!made) return;
          } catch (e) {
            if (isFinal(e)) edit({ sent: undefined });
            if (whyRefused(e)?.code !== "already_exists") throw e;
            const found = await find(name);
            if (!found?.same) throw e;
            change(() => NO_FORM);
            return openSame(name, found.same);
          }
        }
        const { id, key } = made;
        const done = await write<Reply<"SavedFood">>(
          `/catalog/foods/${encodeURIComponent(id)}/approve`,
          "POST",
          { operation_id: key } satisfies Body<"Mutation"> & Keyed,
          () => keep((all) => (all.form?.made?.id === id ? NO_FORM : all)),
        );
        if (!done) return;
        refresh();
        await onOpen(done);
      }),
    problem: error && sentence(error),
  };
}
export type NewFood = ReturnType<typeof useNewFood>;

/** A food that the app does not know yet. */
export function NewFoodForm({
  adding,
  kinds,
}: {
  adding: NewFood;
  kinds: Kind[];
}) {
  const { form, busy, problem, edit, save, discard, choose } = adding;
  const [tried, setTried] = useState(false);
  if (!form) return null;
  // Its answer is on its way or got lost, so what was sent stays as it is.
  const fixed = !!form.sent || !!form.made;
  const lacks = !form.name.trim()
    ? "Type a name first."
    : !form.kind
      ? "Choose a kind first."
      : "";
  return (
    <Section title="Add a food">
      <form
        className="grid w-full gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (lacks) return;
          setTried(true);
          void save();
        }}
      >
        <Input
          label="Name"
          autoComplete="off"
          maxLength={300}
          disabled={fixed}
          value={form.name}
          onChange={(e) => edit({ name: e.target.value })}
        />
        <Select
          label="Kind of food"
          disabled={fixed}
          value={form.kind}
          onChange={(e) => edit({ kind: e.target.value })}
        >
          <option value="">Choose a kind</option>
          {kinds.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
          <option value={OTHER}>Other</option>
        </Select>
        {lacks && <p className="text-sm text-quiet">{lacks}</p>}
        {fixed && !busy && (
          <p role="status" className="font-semibold">
            {form.made
              ? `${form.name} was made, but is not ready to use yet.`
              : `It is not certain that ${form.name} was added. No answer came.`}
          </p>
        )}
        {problem && <Problem>{problem}</Problem>}
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            look="main"
            disabled={!!lacks}
            busy={busy && "Adding…"}
          >
            {fixed || (problem && tried) ? "Try again" : "Add"}
          </Button>
          <Button disabled={busy} onClick={discard}>
            Discard
          </Button>
        </div>
      </form>
      {!!form.close.length && !fixed && (
        <div className="grid gap-2">
          <p>Or is it one of these?</p>
          <ul className="flex flex-wrap gap-2">
            {form.close.map((food) => (
              <li key={food.id}>
                <Button disabled={busy} onClick={() => void choose(food)}>
                  {foodTitle(food)}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Section>
  );
}
