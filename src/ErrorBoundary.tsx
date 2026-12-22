// If the page throws, show what happened instead of going black (Oct 23), and offer a reload.
import { Component, type ReactNode } from "react";
import { SystemPage } from "./shell/SignIn";
import { Button } from "./ui/wp";
import { errSaid } from "./lib/errText";
import { PausedLink } from "./shell/Paused";
import { PAUSED } from "../convex/lib/pausedText";
import { captureError } from "./lib/sentry";

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null; ref: string | null }> {
  state = { error: null as Error | null, ref: null as string | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error, info: { componentStack?: string }) {
    console.error("Page error", error, info.componentStack);
    if (errSaid(error).includes(PAUSED)) return; // MT4: not a fault
    // H3-D3 (Dec 16): the page shows a short reference to the report, not the error's own text, which can hold a client's data.
    const id = captureError(error, info.componentStack);
    if (id) this.setState({ ref: id.slice(0, 8) });
  }
  render() {
    if (!this.state.error) return this.props.children;
    const e = this.state.error;
    if (errSaid(e).includes(PAUSED)) return <PausedLink />; // MT4: a link page (a share, a quote…) of a paused business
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

/** A page's question the server didn't answer (it ran out of its one second, or something slipped on its side), not a refusal:
 *  those carry the server's own words. On live every one of these reads "[CONVEX Q(…)] … Server Error". */
export const unanswered = (e: unknown): boolean => {
  const { data, message } = (e ?? {}) as { data?: unknown; message?: unknown };
  return data === undefined && typeof message === "string" && message.startsWith("[CONVEX Q(") && !/Not allowed|ConvexError/.test(message);
};

const TRIES = 3, WITHIN = 60_000, WAIT = 1_000;
let asked: number[] = []; // when a page last asked again, across the whole site, so a question that never works ends on the error page
export const forgetAsked = () => { asked = []; };

/**
 * Dec 22: one slow answer took the whole page down ("Something broke on this page", and a reload fixed it). Asking is safe to
 * repeat, so the page waits a second and asks again, up to three times a minute, before the error page shows.
 */
export class AskAgain extends Component<{ children: ReactNode; waiting: ReactNode }, { error: Error | null; waiting: boolean }> {
  state = { error: null as Error | null, waiting: false };
  timer: ReturnType<typeof setTimeout> | undefined;
  static getDerivedStateFromError(error: Error) {
    return { error, waiting: unanswered(error) && asked.filter((t) => Date.now() - t < WITHIN).length < TRIES };
  }
  componentDidCatch(error: Error) {
    asked = [...asked.filter((t) => Date.now() - t < WITHIN), Date.now()];
    console.warn("The page asks again:", error.message.split("\n")[0]);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.setState({ error: null, waiting: false }), WAIT);
  }
  componentWillUnmount() { clearTimeout(this.timer); }
  render() {
    if (this.state.waiting) return this.props.waiting;
    if (this.state.error) throw this.state.error; // on to the no-access page or the error page
    return this.props.children;
  }
}
