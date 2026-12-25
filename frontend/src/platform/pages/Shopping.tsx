import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Reply } from "../api";
import { Empty, Failed, Loading } from "../parts/States";
import { Band } from "../parts/Band";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { AddBox, OnTheirWay } from "../shopping/AddBox";
import { AmountSheet } from "../shopping/AmountSheet";
import { BoughtLately } from "../shopping/BoughtLately";
import { isLeft } from "../shopping/edits";
import { aislesOf, linesOf, type Line } from "../shopping/lines";
import { Aisle } from "../shopping/Lines";
import { LineSheet, LostEdits, useEdits } from "../shopping/LineSheet";
import { Offers } from "../shopping/Offers";
import { NeedsCount, PutInStock } from "../shopping/PutInStock";
import { useShoppingList } from "../shopping/ShoppingList";
import { useOffers } from "../shopping/useOffers";
import { usePageTitle } from "./address";
import { useLoad } from "./useLoad";

/** What the household still has to buy, one line for each food. It ends in stock with one press. */
export function Shopping() {
  useDeviceTheme();
  usePageTitle("Shopping");
  const { items, problem, waiting, look, follow } = useShoppingList();
  const title = useRef<HTMLHeadingElement>(null);
  const room = useRef<HTMLDivElement>(null);
  useEffect(() => follow(room), [follow]);
  const { data: account } = useLoad((read) =>
    read<Reply<"Account">>("/account"),
  );
  const me = account?.username ?? "";
  const offers = useOffers({
    // A tick or another amount changes no offer.
    changed: items?.map(({ id, food }) => id + food?.id).join(" "),
    // What Undo takes off is gone here before the server knows, so an answer would be too old.
    wait: !items || waiting.some(({ kind }) => kind === "takeOff"),
    room,
  });
  const kept = useEdits();
  const { edits } = kept;
  const edited = useMemo(
    () =>
      new Set(
        items
          ?.filter((item) => edits[item.id] && isLeft(edits[item.id], item))
          .map(({ id }) => id),
      ),
    [edits, items],
  );
  const lines = useMemo(() => (items ? linesOf(items) : []), [items]);
  const [opened, setOpened] = useState<{ line: Line; open: boolean } | null>(
    null,
  );
  const close = useCallback(
    () => setOpened((now) => now && { line: now.line, open: false }),
    [],
  );
  // What was added to the line since shows too, and what is gone stays while it has an edit.
  const line = opened && {
    ...opened.line,
    items: [
      ...(lines.find(({ id }) => id === opened.line.id)?.items ?? []),
      ...opened.line.items.filter(
        ({ id }) =>
          !lines
            .find((each) => each.id === opened.line.id)
            ?.items.some((item) => item.id === id),
      ),
    ],
  };
  const nothing = items?.length === 0 && !waiting.length;
  return (
    <main data-ui>
      <Band title="Shopping" titleRef={title}>
        <AddBox />
      </Band>
      <div ref={room} />
      <div className="mx-auto grid max-w-list gap-5 px-4 py-4 md:py-5">
        <OnTheirWay />
        <NeedsCount title={title} />
        {!opened?.open && <LostEdits kept={kept} me={me} title={title} />}
        <Offers offers={offers} title={title} />
        {!items && !problem && <Loading words="Loading your shopping list…" />}
        {!items && problem && (
          <Failed
            title="Your shopping list could not load."
            onRetry={() => void look()}
          >
            <p>{problem}</p>
          </Failed>
        )}
        {items && problem && (
          <p className="text-sm text-quiet">
            This may not be the latest list. It is read again by itself.
          </p>
        )}
        {nothing && (
          <Empty title="Nothing to buy">
            <p>Type something above, or add what a recipe or a meal needs.</p>
          </Empty>
        )}
        {aislesOf(lines).map((aisle) => (
          <Aisle
            key={aisle.id}
            aisle={aisle}
            me={me}
            edited={edited}
            title={title}
            onOpen={(line) => setOpened({ line, open: true })}
          />
        ))}
        <BoughtLately me={me} title={title} />
      </div>
      <PutInStock lines={lines} title={title} />
      <LineSheet
        line={line}
        open={!!opened?.open}
        kept={kept}
        me={me}
        onClose={close}
        returnTo={() =>
          lines.some(({ id }) => id === opened?.line.id) ? null : title.current
        }
      />
      <AmountSheet me={me} returnTo={() => title.current} />
    </main>
  );
}
