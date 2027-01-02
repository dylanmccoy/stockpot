import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Reply } from "../api";
import { useOnline } from "../pages/useOnline";
import { errorText, usePanelRequest } from "../usePanelRequest";
import { useConfirmed } from "./useStock";
import type { StockedFood } from "./words";

export type Named = Pick<StockedFood, "id" | "name">;
type Read = {
  foods: StockedFood[];
  known: ReturnType<typeof useConfirmed>["newest"]["current"];
};

/**
 * The stock of a few foods, with the versions that a change needs, for a page that is about something
 * else. Nothing is read before `look` names a food. What is on screen stays until the new is in.
 */
export function useFoodStock() {
  const { read } = usePanelRequest();
  const online = useOnline();
  const { newest, confirm, onto } = useConfirmed();
  const [data, setData] = useState<Read | null>(null);
  const [problem, setProblem] = useState("");
  const asked = useRef(new Map<string, string>());
  const turn = useRef(0);

  const again = useCallback(async () => {
    if (!asked.current.size) return;
    const mine = ++turn.current;
    const known = newest.current;
    try {
      const found = await Promise.all(
        [...asked.current].map(async ([id, name]) => {
          const at = "/stock?view=all&q=" + encodeURIComponent(name);
          const stock = await read<Reply<"Stock">>(at);
          return stock?.foods.filter((food) => food.id === id);
        }),
      );
      if (mine !== turn.current || found.includes(undefined)) return;
      setData({ foods: found.flatMap((each) => each ?? []), known });
      setProblem("");
    } catch (e) {
      if (mine === turn.current) setProblem(errorText(e));
    }
  }, [read, newest]);
  /** Reads these foods, and from then on again with each change. */
  const look = useCallback(
    (foods: Named[]) => {
      for (const { id, name } of foods) asked.current.set(id, name);
      void again();
    },
    [again],
  );
  useEffect(() => {
    if (online) void again();
  }, [online, again]);

  /** Whether `look` named this food since the page came. */
  const askedFor = useCallback((id: string) => asked.current.has(id), []);

  const foods = useMemo(() => data && onto(data), [data, onto]);
  return { foods, problem, look, again, asked: askedFor, confirm };
}
