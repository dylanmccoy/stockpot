import { useCallback, useMemo, useRef, useState } from "react";
import { useVisit } from "../../pages/visit";
import { useCorrections } from "../../stock/useCorrections";
import { useFoodStock } from "../../stock/useFoodStock";

/**
 * What a cook says of the stock of a food, in the sheet of a line. The recipe page has it and not the
 * sheet, because an answer can come after the sheet was closed.
 */
export function useSettling(
  /** The household has another stock now, so what the page says of it is old. */
  onChanged: () => void,
) {
  const stock = useFoodStock();
  const { stockPage } = useVisit();
  /** Nothing comes or goes above what was pressed here, so the page needs no room to scroll back. */
  const room = useRef<HTMLElement>(null);
  const [changes, setChanges] = useState(0);
  const corrections = useCorrections(
    stock,
    () => {
      setChanges((n) => n + 1);
      onChanged();
    },
    room,
  );
  const { foods, problem, look, again, asked } = stock;
  /** A food is tracked another way now. The page that is open by then reads it, also a later one. */
  const onTracked = useCallback(
    (changed: string[]) => stockPage.current?.look(changed),
    [stockPage],
  );
  return useMemo(
    () => ({
      ...{ foods, problem, look, again, asked, corrections, onTracked },
      /** Goes up with each change of the stock. */
      changes,
    }),
    [foods, problem, look, again, asked, corrections, onTracked, changes],
  );
}
export type Settling = ReturnType<typeof useSettling>;
