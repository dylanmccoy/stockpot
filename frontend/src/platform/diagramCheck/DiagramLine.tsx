import { Button } from "../parts/Button";
import { Card } from "../parts/Card";
import type { Listed } from "./review";

/** Says on the recipe that a diagram of it waits for someone. */
export const DiagramLine = ({
  ready: { id, stale },
  onCheck,
}: {
  ready: Listed;
  onCheck: (draft: string) => void;
}) => (
  <Card
    tone="notice"
    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
  >
    <p className="font-bold">
      {stale
        ? "The recipe changed after someone worked on its diagram"
        : "A diagram is ready to check"}
    </p>
    <Button onClick={() => onCheck(id)}>
      {stale ? "Look at it" : "Check it"}
    </Button>
  </Card>
);
