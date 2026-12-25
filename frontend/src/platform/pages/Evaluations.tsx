import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { EvaluationPanel } from "../EvaluationPanel";
import { Band } from "../parts/Band";
import { buttonLook } from "../parts/Button";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { useGo, usePageTitle } from "./address";
import { DevPage } from "./mode";

const RUNS = "Evaluation runs";
const MODELS = "Compare two models";

export function Evaluations() {
  const go = useGo();
  return (
    <DevPage title={RUNS}>
      <Tool title={RUNS}>
        <EvaluationPanel onClose={() => go("/recipes")} />
      </Tool>
    </DevPage>
  );
}

/** The comparison alone, with the run opened from it. */
export const CompareModels = () => (
  <DevPage title={MODELS}>
    <Tool
      title={MODELS}
      way={
        <Link
          to="/evaluations"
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

function Tool({
  title,
  way,
  children,
}: {
  title: string;
  /** Beside the title: the way to the other tool. */
  way?: ReactNode;
  children: ReactNode;
}) {
  useDeviceTheme();
  usePageTitle(title);
  return (
    <main data-ui>
      <Band title={title}>{way}</Band>
      <div className="mx-auto max-w-page px-4 py-5 md:px-6">{children}</div>
    </main>
  );
}
