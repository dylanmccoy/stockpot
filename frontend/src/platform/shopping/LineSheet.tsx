import { useCallback, useEffect } from "react";
import { Card } from "../parts/Card";
import { Sheet } from "../parts/Dialog";
import { useKept } from "../recipes/useKept";
import type { Edit, Edits } from "./edits";
import { ItemPart } from "./ItemPart";
import { headingOf, titleAmong, type Line } from "./lines";
import { useShoppingList } from "./ShoppingList";

const NOTHING: Edits = {};
/** The changes of items that this tab keeps until they are saved. */
export function useEdits() {
  const { shown: edits, change } = useKept("shopping-edits", NOTHING);
  const set = useCallback(
    (id: string, edit: Edit | null) =>
      change(({ [id]: _before, ...others }) =>
        edit ? { ...others, [id]: edit } : others,
      ),
    [change],
  );
  return { edits, set };
}

type Kept = ReturnType<typeof useEdits>;

/** The items behind one line, each with what can be changed. */
export function LineSheet({
  line,
  open,
  kept: { edits, set },
  me,
  onClose,
  returnTo,
}: {
  /** As it was when it was opened, or as it is now if it is still there. */
  line: Line | null;
  open: boolean;
  kept: Kept;
  me: string;
  onClose: () => void;
  returnTo: () => HTMLElement | null;
}) {
  const { items } = useShoppingList();
  const parts = (line?.items ?? []).filter(
    ({ id }) => edits[id] || items?.some((item) => item.id === id),
  );
  const empty = open && !!items && !parts.length;
  // Without this it would open by itself once the food is on the list again.
  useEffect(() => {
    if (empty) onClose();
  }, [empty, onClose]);
  return (
    <Sheet
      title={line ? headingOf(line.items) : ""}
      open={open && parts.length > 0}
      onOpenChange={(next) => !next && onClose()}
      returnTo={returnTo}
    >
      {parts.map((part) => {
        const { id } = part;
        const item = items?.find((each) => each.id === id);
        return (
          <ItemPart
            key={id}
            item={item}
            title={titleAmong(parts, part, me)}
            edit={edits[id]}
            me={me}
            alone={parts.length === 1}
            onEdit={(edit) => set(id, edit)}
            onDone={() => {
              if (parts.length === 1) onClose();
            }}
          />
        );
      })}
    </Sheet>
  );
}

/** Changes of things that are gone, which no line can open any more. */
export function LostEdits({
  kept: { edits, set },
  me,
}: {
  kept: Kept;
  me: string;
}) {
  const { items } = useShoppingList();
  if (!items) return null;
  const lost = Object.keys(edits).filter(
    (id) => !items.some((item) => item.id === id),
  );
  if (!lost.length) return null;
  return (
    <Card className="grid gap-3 p-4">
      {lost.map((id) => (
        <ItemPart
          key={id}
          item={undefined}
          title=""
          edit={edits[id]}
          me={me}
          alone
          onEdit={(edit) => set(id, edit)}
          onDone={() => undefined}
        />
      ))}
    </Card>
  );
}
