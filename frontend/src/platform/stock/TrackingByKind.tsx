import { useState } from "react";
import { Select } from "../parts/Field";
import { Tracking, type Tracked } from "./Tracking";
import type { Kind } from "./useStock";

/** How every food of one kind is tracked, apart from those with a setting of their own. */
export function TrackingByKind({
  kinds,
  onTracked,
}: {
  kinds: Kind[];
  onTracked: Tracked;
}) {
  const [kind, setKind] = useState("");
  return (
    <>
      <Select
        label="Kind of food"
        className="max-w-text"
        value={kind}
        onChange={(e) => setKind(e.target.value)}
      >
        <option value="">Choose a kind</option>
        {kinds.map(({ id, name }) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </Select>
      {kind && (
        <Tracking
          key={kind}
          scope="category"
          target={kind}
          onTracked={onTracked}
        />
      )}
    </>
  );
}
