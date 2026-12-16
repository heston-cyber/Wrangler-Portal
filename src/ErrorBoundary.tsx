// If the page throws, show what happened instead of going black (Oct 23), and offer a reload.
import { Component, type ReactNode } from "react";
import { SystemPage } from "./shell/SignIn";
import { Button } from "./ui/wp";
import { errSaid } from "./lib/errText";
import { captureError } from "./lib/sentry";

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null; ref: string | null }> {
  state = { error: null as Error | null, ref: null as string | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error, info: { componentStack?: string }) {
    console.error("Page error", error, info.componentStack);
    // H3-D3 (Dec 16): the page shows a short reference to the report, not the error's own text, which can hold a client's data.
    const id = captureError(error, info.componentStack);
    if (id) this.setState({ ref: id.slice(0, 8) });
  }
  render() {
    if (!this.state.error) return this.props.children;
    const e = this.state.error;
    return (
      <SystemPage icon="alert" eyebrow="WranglerPortal" title="Something broke on this page." body={this.state.ref ? "Reloading usually fixes it. If it keeps happening, send this reference to whoever runs your portal:" : "Reloading usually fixes it. If it keeps happening, send this line to whoever runs your portal:"}>
        {this.state.ref
          ? <code className="wp-errline">Reference: {this.state.ref}</code>
          : <code className="wp-errline">{e.name}: {e.message}{"\n"}{(e.stack ?? "").split("\n").slice(1, 4).join("\n")}</code>}
        <div style={{ display: "flex", gap: 10 }}>
          <Button variant="primary" size="sm" onClick={() => location.reload()}>Reload</Button>
          <Button size="sm" onClick={() => { location.href = "/"; }}>Home</Button>
        </div>
      </SystemPage>
    );
  }
}

/**
 * Phase 5e: around a team member's page. A call their role can't make ("Not allowed") shows the no-access page instead
 * of the error page; anything else is passed on.
 */
export class NotAllowedBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { denied: boolean }> {
  state = { denied: false };
  static getDerivedStateFromError(error: Error) {
    if (/Not allowed/.test(errSaid(error))) return { denied: true }; // Dec 9: on live the words are in the error's data
    throw error;
  }
  render() { return this.state.denied ? this.props.fallback : this.props.children; }
}
