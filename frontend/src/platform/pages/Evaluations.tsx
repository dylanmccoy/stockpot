import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Link } from "react-router-dom";
import { BundleImport } from "../BundleImport";
import { BundlePanel } from "../BundlePanel";
import { ChallengePanel } from "../ChallengePanel";
import { EvaluationPanel } from "../EvaluationPanel";
import { Band } from "../parts/Band";
import { Button, buttonLook } from "../parts/Button";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { TrainingExport } from "../TrainingExport";
import { useGo, useInside, usePageTitle } from "./address";
import { DevPage } from "./mode";
import { useVisit } from "./visit";

const HOME = "/evaluations";
const RUNS = "Evaluation runs";
const MODELS = "Compare two models";

const EXPORT = {
  address: HOME + "/export",
  title: "Export cases",
  opener: "Export cases",
  closer: "Close export",
  label: "Evaluation bundle",
};
const IMPORT = {
  address: HOME + "/import",
  title: "Import cases",
  opener: "Import cases",
  closer: "Close import",
  label: "Import evaluation bundle",
};
const TRAINING = {
  address: HOME + "/training",
  title: "Training examples",
  opener: "Export training examples",
  closer: "Close training examples",
  label: "Training examples",
};
const CHALLENGES = {
  address: HOME + "/challenges",
  title: "Challenge cases",
  opener: "Review challenge cases",
  closer: "Close challenge cases",
  label: "Challenge cases",
};
/** The tools for cases, each at an address of its own. */
export const CASE_TOOLS = [EXPORT, IMPORT, TRAINING, CHALLENGES];

export function Evaluations() {
  const go = useGo();
  return (
    <DevPage title={RUNS}>
      <Tool title={RUNS}>
        <EvaluationPanel onClose={() => go("/recipes")} tools={<CaseTools />} />
      </Tool>
    </DevPage>
  );
}

/** Opens each tool. The focus returns to the button of the one that was closed last. */
function CaseTools() {
  const { enter } = useInside();
  const { closedTool } = useVisit();
  const closed = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closed.current?.focus();
    closedTool.current = "";
  }, [closedTool]);
  return CASE_TOOLS.map(({ address, opener }) => (
    <Button
      key={address}
      ref={address === closedTool.current ? closed : undefined}
      onClick={() => enter(address)}
    >
      {opener}
    </Button>
  ));
}

/** The comparison alone, with the run opened from it. */
export const CompareModels = () => (
  <DevPage title={MODELS}>
    <Tool
      title={MODELS}
      way={
        <Link
          to={HOME}
          className={buttonLook({ className: "justify-self-start" })}
        >
          {RUNS}
        </Link>
      }
    >
      <EvaluationPanel comparing />
    </Tool>
  </DevPage>
);

export const ExportCases = () => (
  <DevPage title={EXPORT.title}>
    <CaseTool {...EXPORT}>{() => <BundlePanel />}</CaseTool>
  </DevPage>
);

export function ImportCases() {
  const { unsettledImports } = useVisit();
  return (
    <DevPage title={IMPORT.title}>
      <CaseTool {...IMPORT}>
        {() => <BundleImport unsettled={unsettledImports} />}
      </CaseTool>
    </DevPage>
  );
}

export const TrainingExamples = () => (
  <DevPage title={TRAINING.title}>
    <CaseTool {...TRAINING}>{() => <TrainingExport />}</CaseTool>
  </DevPage>
);

export function ChallengeCases() {
  const [reviewing, setReviewing] = useState(false);
  return (
    <DevPage title={CHALLENGES.title}>
      <CaseTool {...CHALLENGES} busy={reviewing}>
        {(title) => <ChallengePanel title={title} onReviewing={setReviewing} />}
      </CaseTool>
    </DevPage>
  );
}

function CaseTool({
  address,
  title,
  closer,
  label,
  busy = false,
  children,
}: (typeof CASE_TOOLS)[number] & {
  /** Something in it has to be left first, so it cannot be closed now. */
  busy?: boolean;
  children: (title: RefObject<HTMLHeadingElement | null>) => ReactNode;
}) {
  const { from, leave } = useInside();
  const { closedTool } = useVisit();
  const heading = useRef<HTMLHeadingElement>(null);
  const opened = from === HOME;
  useEffect(() => {
    if (opened) heading.current?.focus();
  }, [opened]);
  return (
    <Tool
      title={title}
      titleRef={heading}
      label={label}
      way={
        !busy && (
          <Button
            className="justify-self-start"
            onClick={() => {
              closedTool.current = address;
              leave(HOME);
            }}
          >
            {closer}
          </Button>
        )
      }
    >
      {children(heading)}
    </Tool>
  );
}

function Tool({
  title,
  titleRef,
  label,
  way,
  children,
}: {
  title: string;
  titleRef?: RefObject<HTMLHeadingElement | null>;
  /** Names all of it for a screen reader, if what is in it has no name of its own. */
  label?: string;
  /** Beside the title: the way to the other tool, or out of this one. */
  way?: ReactNode;
  children: ReactNode;
}) {
  useDeviceTheme();
  usePageTitle(title);
  const all = (
    <>
      <Band title={title} titleRef={titleRef}>
        {way}
      </Band>
      <div className="mx-auto max-w-page px-4 py-5 md:px-6">{children}</div>
    </>
  );
  return (
    <main data-ui>
      {label ? <section aria-label={label}>{all}</section> : all}
    </main>
  );
}
