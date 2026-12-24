import { Component, type ReactNode } from "react";
import { Band } from "../parts/Band";
import { Failed } from "../parts/States";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { usePageTitle } from "./address";

type Props = { at: string; children: ReactNode };
type State = { broken: boolean; at: string };

/** Catches a fault in one page, so that the menu around it still works. `at` names the visit to it. */
export class PageFault extends Component<Props, State> {
  state: State = { broken: false, at: this.props.at };
  static getDerivedStateFromError = () => ({ broken: true });
  /** Another page, or the same one opened again, gets a new chance. */
  static getDerivedStateFromProps = ({ at }: Props, state: State) =>
    at === state.at ? null : { broken: false, at };
  render() {
    return this.state.broken ? (
      <BrokenPage onRetry={() => this.setState({ broken: false })} />
    ) : (
      this.props.children
    );
  }
}

function BrokenPage({ onRetry }: { onRetry: () => void }) {
  useDeviceTheme();
  usePageTitle("Something went wrong");
  return (
    <main data-ui>
      <Band title="Something went wrong" />
      <div className="mx-auto max-w-text px-4 py-5">
        <Failed title="This page stopped working." onRetry={onRetry}>
          <p>
            What you saved is safe. Try again, or open another page from the
            menu.
          </p>
        </Failed>
      </div>
    </main>
  );
}
