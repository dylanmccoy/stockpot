import { useCallback, useEffect, useState } from "react";
import { Button } from "./parts/Button";
import { Checkbox } from "./parts/Checkbox";
import { Failed, Loading } from "./parts/States";
import { Problem } from "./parts/Section";
import type { Reply } from "./api";
import { usePanelRequest } from "./usePanelRequest";

/** Whether the household's estimates may be taken off stock without asking each time. */
export function EstimatePolicy() {
  const { read, write, run, busy, error } = usePanelRequest();
  const [trusted, setTrusted] = useState<boolean | null>(null);
  const [saved, setSaved] = useState(false);
  const load = useCallback(
    () =>
      run(async () => {
        const policy = await read<Reply<"EstimateTrust">>(
          "/preferences/trusted-estimates",
        );
        if (policy) setTrusted(policy.enabled);
      }),
    [run, read],
  );
  useEffect(() => void load(), [load]);
  if (trusted === null)
    return error ? (
      <Failed
        title="The household's rule could not load."
        onRetry={() => void load()}
      >
        <p>{error}</p>
      </Failed>
    ) : (
      <Loading words="Loading the household's rule…" />
    );
  return (
    <fieldset className="grid justify-items-start gap-2">
      <legend className="float-left font-semibold">
        Household estimate policy
      </legend>
      <Checkbox
        checked={trusted}
        disabled={busy}
        onChange={(e) => {
          setTrusted(e.target.checked);
          setSaved(false);
        }}
      >
        Trust estimated deductions
      </Checkbox>
      <p>
        An estimated amount may then be taken off stock without asking each
        time. It still says that it is an estimate. This is for the whole
        household.
      </p>
      <Button
        busy={busy && "Saving…"}
        onClick={() =>
          void run(async () => {
            setSaved(false);
            const done = await write("/preferences/trusted-estimates", "POST", {
              enabled: trusted,
            });
            if (done) setSaved(true);
          })
        }
      >
        Save estimate policy
      </Button>
      {error && <Problem>{error}</Problem>}
      {saved && <p role="status">Estimate policy saved.</p>}
    </fieldset>
  );
}
