import { useEffect, useState } from "react";
import { Sheet } from "../parts/Dialog";
import { Problem } from "../parts/Section";
import { Loading } from "../parts/States";
import { errorText, usePanelRequest } from "../usePanelRequest";
import type { Import } from "./draft";
import { PlainLines } from "./Lines";
import { endedText, nameOf } from "./words";

/** What an earlier import of the same page says, to compare with. */
export function Earlier({
  id,
  open,
  onClose,
}: {
  id: string;
  open: boolean;
  onClose: () => void;
}) {
  const { read } = usePanelRequest();
  const [item, setItem] = useState<Import | null>(null);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    if (!open || item) return;
    setProblem("");
    read<Import>("/imports/" + id).then(
      (found) => found && setItem(found),
      (e: unknown) => setProblem(errorText(e)),
    );
  }, [open, item, read, id]);
  return (
    <Sheet
      title="The earlier import"
      open={open}
      onOpenChange={(next) => !next && onClose()}
    >
      {problem ? (
        <Problem>It could not load. {problem}</Problem>
      ) : !item ? (
        <Loading words="Loading the earlier import…" />
      ) : (
        <>
          <p className="text-lg font-bold">{nameOf(item.document.title)}</p>
          {item.state !== "review" && <p>{endedText(item)}</p>}
          <PlainLines document={item.document} field="ingredients" />
          <PlainLines document={item.document} field="steps" />
        </>
      )}
    </Sheet>
  );
}
