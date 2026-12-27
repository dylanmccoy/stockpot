import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { pressOver } from "./steadyPage";

/** Two taps this close are one press, and the page has moved nothing between them. */
const ROOM_MS = 1000;
/** With an alarm that still rings the next Stop may take a moment longer. Nobody hurries after that. */
const HELD_MS = 5000;
type Room = { id: string; index: number; width: number; height: number };
type Leave = (id: string, row: HTMLElement) => void;

/**
 * For a list whose rows go when they are pressed. A row that goes leaves its room empty, so that no
 * other button comes under the finger before the second tap of a double tap. The rooms go together,
 * a second after the last row went, or five while `held`, because closing them moves the other rows.
 * The list has `data-rooms`, so that `secondTap` lets no quick tap through to the next row.
 * Gives the rows in their order, with the size of those that have gone.
 */
export function useRooms(ids: string[], held: boolean) {
  const [rooms, setRooms] = useState<Room[]>([]);
  const rows: Array<{ id: string; room?: Room }> = ids.map((id) => ({ id }));
  // In the order of their places, so that each one is right for those after it.
  for (const room of [...rooms].sort((a, b) => a.index - b.index))
    if (!ids.includes(room.id))
      rows.splice(room.index, 0, { id: room.id, room });
  const drawn = useRef(rows);
  useLayoutEffect(() => {
    drawn.current = rows;
  });
  const leave = useCallback<Leave>((id, row) => {
    const { width, height } = row.getBoundingClientRect();
    const index = drawn.current.findIndex((each) => each.id === id);
    setRooms((all) => [
      ...all.filter((room) => room.id !== id),
      { id, index, width, height },
    ]);
  }, []);
  useEffect(() => {
    if (!rooms.length) return;
    let over = false;
    const close = async () => {
      await pressOver();
      if (!over) setRooms([]);
    };
    const wait = setTimeout(() => void close(), held ? HELD_MS : ROOM_MS);
    return () => {
      over = true;
      clearTimeout(wait);
    };
  }, [rooms, held]);
  return { rows, leave };
}

/** In a row of such a list: tells how large it was when it goes. */
export function useLeaves(
  id: string,
  row: RefObject<HTMLElement | null>,
  leave: Leave,
) {
  useLayoutEffect(() => {
    const node = row.current;
    return () => {
      if (node) leave(id, node);
    };
  }, [id, row, leave]);
}

/** Where a row was. */
export const EmptyRoom = ({ room: { width, height } }: { room: Room }) => (
  <li aria-hidden="true" className="max-w-full" style={{ width, height }} />
);
