import { useEffect, useRef, useState } from "react";
import { useLoad } from "./pages/useLoad";
import { Button } from "./parts/Button";
import { Card } from "./parts/Card";
import { Input } from "./parts/Field";
import { Problem, Section } from "./parts/Section";
import { Failed, Loading } from "./parts/States";
import { errorText, usePanelRequest, whyRefused } from "./usePanelRequest";
import { useRecoverableDraft } from "./useRecoverableDraft";

type Household = { version: number; dinner_at: string };
const PATH = "/preferences/household";
const same = (time: string) => time;

const clock = new Intl.DateTimeFormat(undefined, {
  timeStyle: "short",
  timeZone: "UTC",
});
const shown = (time: string) => clock.format(new Date(`2000-01-01T${time}Z`));

/** When this household usually eats. Whoever saves later is told and keeps what they typed. */
export function DinnerTime() {
  const { state, data, error, again, set } = useLoad((read) =>
    read<Household>(PATH),
  );
  const { write, run, busy, error: problem, setError } = usePanelRequest();
  const [empty, setEmpty] = useState(false);
  /** The time that was saved last. The household can have another one since. */
  const [saved, setSaved] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const draft = useRecoverableDraft<Household, string>({
    scope: () => "household",
    revision: ({ version }) => String(version),
    value: ({ dinner_at }) => dinner_at,
    prepare: same,
    adopt: same,
    merge: same,
    send: ({ id, revision, value }) =>
      write<Household>(PATH, "PUT", {
        operation_id: id,
        version: Number(revision),
        dinner_at: value,
      }),
  });
  const { value, latest, changed, unconfirmed } = draft;

  /** Shows the time the server has, beside one typed here that is not saved. */
  async function open(household: Household) {
    try {
      // Only this browser changed it, so there is nothing to choose.
      if (await draft.open(household)) draft.keep();
    } catch (e) {
      setError(errorText(e));
    }
  }
  useEffect(() => {
    if (data) void open(data);
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = () =>
    run(async () => {
      setSaved(null);
      if (!value) return setEmpty(true);
      // It was sent before the page was loaded again. Whether it arrived comes first.
      if (unconfirmed && latest) {
        await open(latest);
        return setSaved(value);
      }
      if (latest) draft.keep();
      try {
        let reply = await draft.save();
        if (reply?.edited) {
          draft.keep();
          // That was the earlier time, sent again. This press meant the one typed since.
          if (unconfirmed) reply = await draft.save();
          if (reply?.edited) draft.keep();
        }
        if (!reply) return;
        setSaved(reply.saved.dinner_at);
        // An answer to a repeated save can be older than what the household has now.
        if (unconfirmed) await again();
        else set(reply.saved);
      } catch (e) {
        if (!whyRefused(e)?.stale) throw e;
        await again();
        setSaved(value);
      }
    });

  return (
    <Section title="Dinner time">
      <p>When your household usually eats. Everyone here shares it.</p>
      {state === "loading" && <Loading words="Loading the dinner time…" />}
      {state === "failed" && (
        <Failed
          title="The dinner time could not load."
          onRetry={() => void again()}
        >
          <p>{error}</p>
        </Failed>
      )}
      {data && value === null && <Loading words="Checking your last change…" />}
      {data && value !== null && (
        <form
          noValidate
          aria-label="Dinner time"
          className="grid w-full justify-items-start gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Input
            label="We eat at"
            type="time"
            ref={field}
            value={value}
            error={empty && "Enter a time"}
            onChange={(e) => {
              setEmpty(false);
              setSaved(null);
              setError("");
              draft.change(e.target.value);
            }}
          />
          {latest && !unconfirmed && (
            <Card
              role="alert"
              tone="notice"
              className="grid w-full justify-items-start gap-3 p-4"
            >
              <p>
                Someone changed it to {shown(latest.dinner_at)}. Save to use{" "}
                {value ? shown(value) : "your time"} instead.
              </p>
              <Button
                disabled={busy}
                onClick={() => {
                  setSaved(null);
                  draft.start(latest);
                  // This button is about to go.
                  field.current?.focus();
                }}
              >
                Use {shown(latest.dinner_at)}
              </Button>
            </Card>
          )}
          <Button
            type="submit"
            busy={busy && "Saving…"}
            disabled={!changed && !latest && !unconfirmed}
            focusableWhenDisabled
          >
            Save dinner time
          </Button>
          {!busy && unconfirmed && (
            <Problem>
              The app does not know whether this was saved. Press “Save dinner
              time” again.
            </Problem>
          )}
          {!busy && !unconfirmed && (problem || error) && (
            <Problem>{problem || error}</Problem>
          )}
          <p role="status" className="empty:hidden">
            {saved &&
              !(busy || latest || unconfirmed) &&
              (changed
                ? `${shown(saved)} was saved, but not what you typed since.`
                : saved === value
                  ? "Saved."
                  : `${shown(saved)} was saved. Then someone changed it to ${shown(value)}.`)}
          </p>
        </form>
      )}
    </Section>
  );
}
