import { useEffect, useId, useRef, useState } from "react";
import type { Body, Reply } from "../api";
import { FoodPicker } from "../Catalog";
import { sameValue } from "../draftMerge";
import { Button } from "../parts/Button";
import { Card } from "../parts/Card";
import { Checkbox } from "../parts/Checkbox";
import { Close, Dialog } from "../parts/Dialog";
import { AmountInput, Input } from "../parts/Field";
import { Radio } from "../parts/Radio";
import { Problem } from "../parts/Section";
import { say } from "../parts/Toast";
import { isFinal, usePanelRequest, whyRefused } from "../usePanelRequest";
import {
  asNew,
  changesOf,
  fieldsOf,
  fits,
  isSettled,
  movedOnto,
  problemsOf,
  says,
  typedSince,
  wasDone,
  type Edit,
  type Fields,
} from "./edits";
import {
  counted,
  headingOf,
  reasonOf,
  titleOf,
  type Item,
  type ShownItem,
} from "./lines";
import { useShoppingList } from "./ShoppingList";
import { offered, sizeFor, useSizes } from "./useSizes";

/**
 * One item of a line, to change or remove. An edit stays in this tab until it is saved, also
 * after a reload. `item` is what the list has now, and undefined once it is gone.
 */
export function ItemPart({
  item,
  title,
  edit,
  me,
  alone,
  onEdit,
  onDone,
}: {
  item: ShownItem | undefined;
  /** What its buttons call it, which no other part here has. */
  title: string;
  edit: Edit | undefined;
  me: string;
  /** The sheet has no other part, so its title names this one. */
  alone: boolean;
  onEdit: (edit: Edit | null) => void;
  /** It was saved or removed. */
  onDone: () => void;
}) {
  const { bought, look, add } = useShoppingList();
  const { write, run, busy, error, setError } = usePanelRequest();
  const [picking, setPicking] = useState(false);
  const [tried, setTried] = useState(false);
  const heading = useId();
  const choice = useId();
  const base = edit?.base ?? item;
  const fields = edit?.fields ?? (item && fieldsOf(item));
  const { sizes, look: lookAtSizes } = useSizes(fields?.food?.id);

  const newest = useRef(edit);
  newest.current = edit;

  // The list can also be older than what was just saved here.
  const moved = !!edit && !!item && item.version > edit.base.version;
  // A tick, this tab's own save or someone who changed it to the same leaves nothing to choose.
  const settled = moved && isSettled(item, edit);
  const buyer =
    !item && base ? bought.find(({ id }) => id === base.id) : undefined;
  // `EditsProvider` drops it before anything is drawn.
  const over = !item && !!edit && wasDone(edit, buyer);

  const top = useRef<HTMLHeadingElement>(null);
  const answered = useRef(false);
  useEffect(() => {
    if (!answered.current || !top.current) return;
    answered.current = false;
    top.current.focus();
  });
  const picker = useRef<HTMLButtonElement>(null);
  if (!base || !fields || over) return null;

  const change = (next: Partial<Fields>) => {
    setError("");
    onEdit({ ...edit, base, fields: { ...fields, ...next } });
  };
  const problems = tried ? problemsOf(fields) : {};
  const { food, how } = fields;
  const kind = { state: base.state, basis: base.basis };
  const offers =
    food && food.id === base.food?.id
      ? offered(sizes, {
          ...kind,
          ...(how === "packages"
            ? { amount: base.amount ?? "", unit: base.unit ?? "" }
            : { amount: fields.amount.trim(), unit: fields.unit || "unit" }),
        })
      : [];

  async function saveSize(saved: Item, now: Fields) {
    const known = await lookAtSizes();
    if (!known) return false;
    const unit = now.unit.trim() || "unit";
    const stocked = counted(now.size.trim(), unit)?.unit ?? unit;
    const body: Body<"Default"> = {
      ...{ food_id: saved.food!.id, unit, size: now.size.trim() },
      ...{ state: saved.state, basis: saved.basis },
      version: sizeFor(known, stocked, saved)?.version ?? 0,
    };
    return !!(await write("/groceries/purchase-defaults", "POST", body));
  }
  const send = ({ key, body }: NonNullable<Edit["sent"]>) =>
    write<Reply<"ListedItem">>("/shopping-list/items/" + base.id, "PATCH", {
      operation_id: key,
      ...body,
    });
  /** Ahead of `newest` between a change and its render. */
  const put = (next: Edit | null) => {
    newest.current = next ?? undefined;
    onEdit(next);
  };
  const save = () =>
    run(async () => {
      setTried(true);
      if (!fits(fields)) return;
      let now: Edit = { ...edit, base, fields };
      /** Keeps what was typed while a request was under way. */
      const move = (to: (fields: Fields) => Edit) => {
        now = to(now.fields);
        if (newest.current) put(to(newest.current.fields));
      };
      /** Returns what was saved. The list can have shown a later state of it by now. */
      const got = (reply: Item, sent: Fields) => {
        const shown = newest.current;
        // What was typed after the press waits for the next one.
        if (shown && shown.base.version > reply.version)
          now = typedSince(shown.base, sent, now.fields);
        else move((typed) => typedSince(reply, sent, typed));
        return now.base;
      };
      if (now.sent && !sameValue(now.sent.fields, fields)) {
        // What was typed since is a change of what this save made, if it was made.
        const { sent } = now;
        try {
          const reply = await send(sent);
          if (!reply) return;
          got(reply, sent.fields);
        } catch (e) {
          if (!isFinal(e)) throw e;
          move((typed) => ({ base, fields: typed }));
          if (says(base, fields)) {
            await look();
            throw e;
          }
        }
        // It was given up meanwhile.
        if (!newest.current) return;
      }
      let saved = now.base;
      const goOn = async () => {
        say(`Saved ${titleOf([saved])}`);
        await look();
      };
      if (now.sent || !says(saved, now.fields)) {
        const sent = now.sent ?? {
          key: crypto.randomUUID(),
          body: { version: saved.version, ...changesOf(saved, now.fields) },
          fields: now.fields,
        };
        put({ ...now, fields: newest.current?.fields ?? now.fields, sent });
        try {
          const reply = await send(sent);
          if (!reply) return;
          saved = got(reply, sent.fields);
        } catch (e) {
          if (isFinal(e) && newest.current)
            put({ ...newest.current, sent: undefined });
          const why = whyRefused(e);
          // The list says what is there now, and this part then offers what to do. The reason stands
          // for a mere tick, after which another press saves.
          if (
            why?.stale ||
            ["already_bought", "not_found"].includes(why?.code ?? "")
          )
            await look();
          throw e;
        }
        if (newest.current && !says(saved, newest.current.fields))
          return goOn();
        now = newest.current ?? now;
      }
      if (now.fields.usual && saved.food && now.fields.how === "packages") {
        // Only this is left if it fails.
        put({ base: saved, fields: now.fields });
        if (!(await saveSize(saved, now.fields))) return;
        if (newest.current && !says(saved, newest.current.fields)) {
          const { fields } = newest.current;
          put({ base: saved, fields: { ...fields, usual: false } });
          return goOn();
        }
      }
      put(null);
      // Before the next wait, after which someone else can be signed in.
      say(`Saved ${titleOf([saved])}`);
      await look();
      onDone();
    });

  if (!item) {
    const by = buyer?.received_by;
    return (
      <Card
        tone="notice"
        role="group"
        aria-label={"Your change of " + titleOf([base])}
        className="grid gap-3 p-4"
      >
        <p>
          <strong className="font-bold">
            “{titleOf([base])}”{" "}
            {by
              ? `was bought by ${by === me ? "you" : by}`
              : "is no longer on the list"}
            .
          </strong>{" "}
          Your change was not saved: {titleOf([asShown(base, fields)])}.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            look="main"
            onClick={() => {
              setTried(true);
              if (!fits(fields)) return;
              add([asNew(fields)]);
              onEdit(null);
              onDone();
            }}
          >
            Add as a new thing
          </Button>
          <Button
            onClick={() => {
              onEdit(null);
              onDone();
            }}
          >
            Give up my change
          </Button>
        </div>
      </Card>
    );
  }
  if (moved && !settled) {
    const mine = movedOnto(item, edit);
    return (
      <Card
        tone="notice"
        role="group"
        aria-label="Someone else changed this"
        className="grid gap-3 p-4"
      >
        <p className="font-bold">Someone else changed this.</p>
        <p>Theirs: {titleOf([item])}</p>
        <p>Yours: {titleOf([asShown(item, mine.fields)])}</p>
        <div className="flex flex-wrap gap-2">
          <Button
            look="main"
            onClick={() => {
              setError("");
              answered.current = true;
              onEdit(mine);
            }}
          >
            Keep mine
          </Button>
          <Button
            onClick={() => {
              answered.current = true;
              onEdit(null);
            }}
          >
            Use theirs
          </Button>
        </div>
      </Card>
    );
  }
  const name = headingOf([item]);
  return (
    <section
      aria-labelledby={heading}
      className="grid gap-4 border-b border-line pb-5 last:border-0"
    >
      <div>
        <h3
          ref={top}
          tabIndex={-1}
          id={heading}
          className={alone ? "sr-only" : "text-lg leading-snug font-bold"}
        >
          {name}
        </h3>
        <p className="text-sm text-quiet">{reasonOf(item, me)}</p>
      </div>
      <form
        noValidate
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Input
          label="Name"
          maxLength={300}
          error={problems.name}
          value={fields.name}
          onChange={(e) => change({ name: e.target.value })}
        />
        <div className="grid justify-items-start gap-2">
          <p>
            <span className="font-semibold">Food: </span>
            {food ? food.name : "none"}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              ref={picker}
              aria-expanded={picking}
              onClick={() => setPicking((now) => !now)}
            >
              {food ? "Another food" : "Choose a food"}
            </Button>
            {food && (
              <Button
                onClick={() => {
                  change({ food: null, usual: false });
                  picker.current?.focus();
                }}
              >
                No food
              </Button>
            )}
          </div>
          {picking && (
            <FoodPicker
              initial={food?.name ?? fields.name}
              onSelect={(picked) => {
                change({ food: { id: picked.id, name: picked.name } });
                setPicking(false);
              }}
            />
          )}
        </div>
        <fieldset className="grid gap-2">
          <legend className="float-left mb-1 font-semibold">How much</legend>
          <div className="flex flex-wrap gap-x-6">
            {(["amount", "packages"] as const).map((each) => (
              <Radio
                key={each}
                name={choice}
                checked={how === each}
                onChange={() =>
                  change({
                    how: each,
                    usual: false,
                    ...(each === "packages" &&
                      !fields.packages && { packages: "1" }),
                  })
                }
              >
                {each === "amount" ? "An amount" : "Packages"}
              </Radio>
            ))}
          </div>
          <div className="flex flex-wrap items-start gap-3">
            {how === "packages" ? (
              <>
                <Input
                  label="Packages"
                  inputMode="numeric"
                  className="grow basis-24"
                  error={problems.packages}
                  value={fields.packages}
                  onChange={(e) => change({ packages: e.target.value })}
                />
                <AmountInput
                  label="Size of one"
                  className="grow basis-24"
                  error={problems.size}
                  value={fields.size}
                  unit={fields.unit}
                  onEdit={(size) => change({ size })}
                />
              </>
            ) : (
              <AmountInput
                label="Amount"
                className="grow basis-24"
                error={problems.amount}
                value={fields.amount}
                unit={fields.unit}
                onEdit={(amount) => change({ amount })}
              />
            )}
            <Input
              label="Unit"
              className="grow basis-24"
              maxLength={80}
              autoCapitalize="none"
              placeholder="pieces"
              value={fields.unit}
              onChange={(e) => change({ unit: e.target.value })}
            />
          </div>
        </fieldset>
        {offers.length > 0 && (
          <div className="grid justify-items-start gap-2">
            <p className="text-sm text-quiet">You usually buy this size</p>
            <div className="flex flex-wrap gap-2">
              {offers.map(({ words, packages, size, unit }) => (
                <Button
                  key={words}
                  onClick={() =>
                    change({
                      ...{ how: "packages", packages: String(packages) },
                      ...{ size, unit: unit === "unit" ? "" : unit },
                    })
                  }
                >
                  {words}
                </Button>
              ))}
            </div>
          </div>
        )}
        {how === "packages" && food && (
          <Checkbox
            checked={fields.usual}
            onChange={(e) => change({ usual: e.target.checked })}
          >
            I usually buy this size
          </Checkbox>
        )}
        {error && <Problem>{error}</Problem>}
        <div className="flex flex-wrap justify-between gap-2">
          <RemoveItem
            item={item}
            title={title}
            me={me}
            onRemoved={() => onEdit(null)}
            onDone={onDone}
          />
          <Button
            look="main"
            type="submit"
            busy={busy && "Saving…"}
            aria-label={alone ? undefined : "Save " + title}
          >
            Save
          </Button>
        </div>
      </form>
    </section>
  );
}

/** The item as it would be with these boxes, for its title. */
function asShown(item: Item, fields: Fields): Item {
  const { how, food } = fields;
  if (!fits(fields)) return { ...item, name: fields.name };
  const packed = how === "packages";
  return {
    ...item,
    name: fields.name,
    food: food && { ...food, category: null },
    unit: fields.unit.trim() || "unit",
    amount: packed ? null : fields.amount.trim() || null,
    package_size: packed ? fields.size.trim() : null,
    packages: packed ? Number(fields.packages) : null,
  };
}

function RemoveItem({
  item,
  title,
  me,
  onRemoved,
  onDone,
}: {
  item: ShownItem;
  title: string;
  me: string;
  /** Its changes go with it. */
  onRemoved: () => void;
  onDone: () => void;
}) {
  const { look } = useShoppingList();
  const { write, run, busy, error, setError } = usePanelRequest();
  const [open, setOpen] = useState(false);
  const remove = () =>
    run(async () => {
      try {
        const body: Body<"Versioned"> = { version: item.version };
        const gone = await write(
          "/shopping-list/items/" + item.id,
          "DELETE",
          body,
        );
        if (!gone) return;
      } catch (e) {
        if (whyRefused(e)?.code !== "not_found") {
          await look();
          throw e;
        }
      }
      say(`Removed ${titleOf([item])}`);
      onRemoved();
      setOpen(false);
      await look();
      onDone();
    });
  return (
    <Dialog
      title={`Remove ${title}?`}
      description={`${reasonOf(item, me)}. This cannot be undone.`}
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setError("");
      }}
      trigger={
        <Button look="danger" aria-label={"Remove " + title}>
          Remove
        </Button>
      }
      actions={
        <>
          <Close>
            <Button>Keep it</Button>
          </Close>
          <Button
            look="danger"
            busy={busy && "Removing…"}
            onClick={() => void remove()}
          >
            Remove
          </Button>
        </>
      }
    >
      {error && <Problem>{error}</Problem>}
    </Dialog>
  );
}
