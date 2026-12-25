import { Link } from "react-router-dom";
import { AnswerSource, LatestRequest, QueueConnection } from "../LocalRequest";
import { buttonLook } from "../parts/Button";
import { More } from "../parts/More";
import { pathOf, type ImageSource } from "./image";
import { ACTIONS, KINDS } from "./PageReading";
import type { Region } from "../pageReading";
import { WholeImage } from "./WholeImage";

const whole = (value: number) => Math.round(value * 100);
const place = ({ left, right, top, bottom }: Region) =>
  `about ${whole(left)}–${whole(right)}% across, ${whole(top)}–${whole(bottom)}% down`;

/** What only dev mode shows of an image and its reading, also once it is saved. */
export function ImageTools({
  source,
  recipe,
  image,
}: {
  source: ImageSource;
  /** The recipe that was made of it. */
  recipe: string | null;
  image: Blob;
}) {
  const { recognition: job, local } = source;
  const spans = job?.reading?.spans ?? [];
  return (
    <div className="border-t border-line pt-3">
      <More title="Tools">
        <p className="wrap-anywhere">Image digest · {source.digest}</p>
        <p>
          {source.width} × {source.height} pixels, {source.byte_size} bytes ·
          text version {source.version}
          {source.approved_version &&
            ` · its recipe was made of version ${source.approved_version}`}
        </p>
        {recipe && (
          <Link
            to={`/recipes/${recipe}/convert`}
            className={buttonLook({ className: "justify-self-start" })}
          >
            Convert to engineering
          </Link>
        )}
        <div data-old>
          <section aria-label="Local reading">
            <h2>Local reading</h2>
            <QueueConnection
              path={pathOf(source.id) + "/availability"}
              local={local}
            >
              <p>
                Sent: the stored picture, fixed instructions and why an earlier
                answer was rejected. Everything visible in the picture is sent
                as it is.
              </p>
              <p>Not sent: your text, the attribution and the origin URL.</p>
              <p>
                The queue runs on this computer and may keep its own copy.
                Rejecting the image here does not remove that copy.
              </p>
              <p>
                Stockpot cannot check that the model reads pictures. It may
                answer without seeing the page.
              </p>
            </QueueConnection>
            {local.reason && <p>Request unavailable: {local.reason}</p>}
            {job && (
              <>
                <LatestRequest
                  job={job}
                  outcomes={{
                    complete:
                      job.outcome === "abstained"
                        ? "No reading. The local model could not read this page, so it changed nothing."
                        : "The page was read.",
                    superseded:
                      "The answer was not used because the text changed or the image was approved.",
                  }}
                  // The page itself has the button to stop it.
                  open={false}
                  warning=""
                  workerAlive={local.worker.alive}
                  onCancel={() => undefined}
                />
                <AnswerSource
                  digest={["Image digest", job.image_digest, "Text version"]}
                  job={job}
                />
              </>
            )}
          </section>
        </div>
        {job?.reading && (
          <More title="Where each part stands">
            <p>
              {job.reading.decisions
                ? `Used as text version ${job.reading.accepted_version}.`
                : "This reading was not used."}{" "}
              The model often places its boxes a few lines away from the words.
            </p>
            <WholeImage
              image={image}
              alt="The saved image with its numbered parts"
              marks={spans.map(({ region }) => region)}
            />
            <ol className="grid gap-2">
              {spans.map((span, i) => {
                const decision = job.reading!.decisions?.find(
                  ({ span_id }) => span_id === span.id,
                );
                return (
                  <li key={span.id} className="wrap-anywhere">
                    Part {i + 1} · {KINDS[span.kind]} · line {span.line} ·{" "}
                    {place(span.region)} · {span.reading ?? "no reading"}
                    {span.uncertain && " · not sure"}
                    {decision &&
                      ` · Decision: ${ACTIONS[decision.action]}` +
                        (decision.text ? `, ${decision.text}` : "")}
                  </li>
                );
              })}
            </ol>
          </More>
        )}
      </More>
    </div>
  );
}
