import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { vi } from "vitest";
import type { Reply } from "./api";
import { ModeProvider } from "./pages/mode";
import { Pages } from "./pages/Pages";
import { VisitProvider } from "./pages/visit";
import { SignOutContext } from "./usePanelRequest";

const runs: Reply<"EvaluationRunList"> = {
  manifest_ids: [],
  baselines: [],
  runs: [],
  runs_truncated: false,
  workflows: [],
  model_policies: [],
  eligible_cases: {},
  configured: false,
  worker: { alive: false },
};
/** What “Evaluation runs” asks for. Give them to `serve` for a test of a tool that opens there. */
export const NO_RUNS = {
  "GET /evaluation-runs": runs,
  "GET /evaluation-namespaces": { namespaces: [], namespaces_truncated: false },
};

/** A file to import. jsdom has no `Blob.arrayBuffer`. */
export function bundleFile(content: string, name = "bundle.json") {
  const file = new File([content], name, { type: "application/json" });
  file.arrayBuffer = async () => new TextEncoder().encode(content).buffer;
  return file;
}

/** “Evaluation runs” with the tools that open from it, for a signed-in cook in dev mode. */
export function renderEvaluations() {
  const signOut = vi.fn();
  return {
    signOut,
    ...render(
      <SignOutContext.Provider value={signOut}>
        <MemoryRouter
          initialEntries={["/evaluations"]}
          future={{ v7_startTransition: false, v7_relativeSplatPath: true }}
        >
          <VisitProvider signOut={signOut}>
            <ModeProvider>
              <Pages />
            </ModeProvider>
          </VisitProvider>
        </MemoryRouter>
      </SignOutContext.Provider>,
    ),
  };
}
