import { useEffect, useRef, type RefObject } from "react";
import { Card } from "../parts/Card";
import { Sheet } from "../parts/Dialog";
import type { useEdits } from "./EditsProvider";
import { ItemPart } from "./ItemPart";
import { headingOf, titleAmong, type Line } from "./lines";
import { useShoppingList } from "./ShoppingList";

type Kept = ReturnType<typeof useEdits>;

/** The items behind one line, each with what can be changed. */
export function LineSheet({
  line,
  open,
  kept: { edits, set, setTyping },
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
  const { items, leaving } = useShoppingList();
  const parts = (line?.items ?? []).filter(
    ({ id }) =>
      items?.some((item) => item.id === id) || (edits[id] && !leaving.has(id)),
  );
  const room = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setTyping(open);
    return () => setTyping(false);
  }, [open, setTyping]);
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
      <div ref={room} tabIndex={-1} className="grid gap-5 outline-none">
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
                // What was pressed can be gone with its part.
                else if (!room.current?.contains(document.activeElement))
                  room.current?.focus();
              }}
            />
          );
        })}
      </div>
    </Sheet>
  );
}

/** Changes of things that are gone, which no line can open any more. */
export function LostEdits({
  kept: { edits, set },
  me,
  title,
}: {
  kept: Kept;
  me: string;
  /** Takes the focus from a change that was dealt with. */
  title: RefObject<HTMLElement | null>;
}) {
  const { items, leaving } = useShoppingList();
  if (!items) return null;
  // The answer to a removal of this cook decides what becomes of its edit.
  const lost = Object.keys(edits).filter(
    (id) => !leaving.has(id) && !items.some((item) => item.id === id),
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
          onDone={() => title.current?.focus()}
        />
      ))}
    </Card>
  );
}
