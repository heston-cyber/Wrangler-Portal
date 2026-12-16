// @vitest-environment jsdom
// H3-T7 (Dec 16): nothing a signer types may appear in an error report. The signing pages are this same app, so a real
// Sentry client (started with the site's own options, a fake transport) takes an error thrown from a signing-style
// component that holds a signer's typed name, initials and email in props, state and its inputs after typing and
// clicking. The report is read as the transport received it.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import * as Sentry from "@sentry/react";
import { sentryOptions } from "../src/lib/sentry";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const TYPED = { name: "Zebediah Quillfeather", initials: "ZQ", email: "zeb.quill@example.com", sig: "Zebediah Q." };

describe("H3-T7 a signing page's error carries nothing the signer typed", () => {
  const sent: string[] = [];
  afterEach(async () => { await Sentry.close(0); sent.length = 0; });

  it("props, state, input values and the clicks that followed are absent from the report", async () => {
    Sentry.init({
      ...sentryOptions("https://k@o1.ingest.us.sentry.io/1", "preview", "rel1"),
      transport: () => ({ send: async (env: unknown) => { sent.push(JSON.stringify(env)); return {}; }, flush: async () => true }),
    });
    Sentry.setUser({ id: "acct1" });
    const Signer = ({ typed }: { typed: typeof TYPED }) => {
      const [value, setValue] = (require("react") as typeof import("react")).useState("");
      if (value === "boom") throw new Error("Signing page failed to draw");
      return <div><input aria-label="Type your name" defaultValue={typed.name} onChange={(e) => setValue(e.target.value)} /><button id="sign" onClick={() => setValue("boom")}>Adopt and sign</button></div>;
    };
    class Boundary extends (require("react") as typeof import("react")).Component<{ children: React.ReactNode }, { e: boolean }> {
      state = { e: false };
      static getDerivedStateFromError() { return { e: true }; }
      componentDidCatch(e: Error, info: { componentStack?: string }) { Sentry.captureException(e, { contexts: { react: { componentStack: info.componentStack ?? "" } } }); }
      render() { return this.state.e ? null : this.props.children; }
    }
    history.replaceState(null, "", "/x/nNhd2kkMd5O7FEDNOpgdpg?name=Zebediah");
    const host = document.createElement("div"); document.body.appendChild(host);
    const root = createRoot(host);
    const err = console.error; console.error = () => {};
    try {
      act(() => root.render(<Boundary><Signer typed={TYPED} /></Boundary>));
      const input = host.querySelector("input")!;
      act(() => { input.value = TYPED.sig; input.dispatchEvent(new Event("input", { bubbles: true })); });
      act(() => { host.querySelector<HTMLButtonElement>("#sign")!.click(); });
    } finally { console.error = err; }
    await Sentry.flush(2000);
    expect(sent.length).toBeGreaterThan(0);
    const all = sent.join("\n");
    expect(all).toContain("Signing page failed to draw");
    for (const typed of Object.values(TYPED)) expect(all, typed).not.toContain(typed);
    expect(all).not.toContain("nNhd2kkMd5O7FEDNOpgdpg");
    expect(all).not.toContain("?name=");
    expect(all).toContain("/x/:token");
    expect(all).toContain("acct1");
    root.unmount(); host.remove();
  });
});
