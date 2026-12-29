import { useEffect, useState, type ReactNode } from "react";
import { Below } from "../pages/Frame";
import { useOnline } from "../pages/useOnline";
import { Button } from "../parts/Button";
import { OPENING_LIMIT_MS } from "../steadyPage";
import type { useCookSession } from "../useCookSession";
import { useFocusLost } from "../useFocusLost";

/**
 * The checks that are not saved and what to press, wherever the page is scrolled. One on its way
 * says so at its line, and here only once it takes long.
 */
export function UnsavedChecks({
  checks,
  describe,
  onGone,
}: {
  checks: ReturnType<typeof useCookSession>["checks"];
  /** A change as the cook reads it, with its dish. */
  describe: (key: string) => string;
  /** This went while something in it had the focus. `key` is one of the changes it was about. */
  onGone: (key: string) => void;
}) {
  const { pending, conflict, saving, stored, error } = checks;
  const online = useOnline();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!saving) return;
    const limit = setTimeout(() => setSlow(true), OPENING_LIMIT_MS);
    return () => {
      clearTimeout(limit);
      setSlow(false);
    };
  }, [saving]);
  // It stays while the same checks are sent again, so that it does not come and go.
  const [failed, setFailed] = useState(false);
  const fails = !!pending.length && !conflict && (failed || !saving);
  if (failed !== fails) setFailed(fails);
  if (!pending.length || !(conflict || fails || slow || !stored)) return null;
  const about = pending[0];
  return (
    <Below>
      {conflict ? (
        <Bar
          key="conflict"
          label="Changed on another device"
          onGone={() => onGone(about)}
          actions={
            <>
              <Button look="main" onClick={checks.apply}>
                Apply my changes again
              </Button>
              <Button onClick={checks.drop}>Drop my changes</Button>
            </>
          }
        >
          <p role="alert">
            <strong className="font-bold">
              Another device changed this cook.
            </strong>{" "}
            The boxes show what is saved and wait for your choice. Not saved
            from this device:
          </p>
          <ul className="list-disc pl-5">
            {pending.map((key) => (
              <li key={key}>{describe(key)}</li>
            ))}
          </ul>
          {!stored && <NoCopy />}
        </Bar>
      ) : (
        <Bar
          key="unsaved"
          label="Checks that are not saved"
          onGone={() => onGone(about)}
          actions={
            <Button
              look="main"
              busy={saving && "Saving…"}
              onClick={checks.save}
            >
              Save checks again
            </Button>
          }
        >
          {/* A new element, because a changed role is not always read aloud. */}
          <p key={String(fails)} role={fails ? "alert" : "status"}>
            <strong className="font-bold">Not saved yet:</strong>{" "}
            {pending.map(describe).join("; ")}.{" "}
            {online ? !saving && error : "There is no connection."}
          </p>
          {!stored && <NoCopy />}
        </Bar>
      )}
    </Below>
  );
}

const NoCopy = () => (
  <p>This tab cannot keep a copy if you leave before it saves.</p>
);

function Bar({
  label,
  actions,
  onGone,
  children,
}: {
  label: string;
  actions: ReactNode;
  onGone: () => void;
  children: ReactNode;
}) {
  const box = useFocusLost<HTMLElement>(onGone);
  return (
    <section
      ref={box}
      data-ui
      aria-label={label}
      className="border-t border-line bg-notice py-2 bleeds-notice"
    >
      <div className="mx-auto grid max-w-page gap-2 px-4 md:flex md:items-center md:gap-6 md:px-6">
        {/* Many changes scroll in here, and the buttons stay. */}
        <div
          tabIndex={0}
          role="group"
          aria-label="What is not saved"
          className="grid max-h-[25dvh] flex-1 content-start gap-1 overflow-y-auto wrap-anywhere"
        >
          {children}
        </div>
        <div className="flex flex-wrap gap-2">{actions}</div>
      </div>
    </section>
  );
}
