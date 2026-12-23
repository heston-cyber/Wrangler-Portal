// MT3 (Heston, Dec 22): one login, many businesses. The switcher (the approved "Working for" one, 734:5189, for everyone
// now), the invites waiting for a yes, and what a tab shows when another one has moved this browser to another business.
// Someone in one business, with no invite waiting, sees none of it.
import { Component, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../convex/_generated/api";
import { errText } from "../lib/errText";
import { isMoving, isQuiet, moveQuietly, moveTo, onMoving, onThisSite, setPlace } from "../lib/place";
import { useUploads } from "../lib/uploads";
import { Menu, MenuItem, MenuLabel, MenuSep, Modal, useConfirm } from "../ui/kit";
import { Icon } from "../ui/Icon";
import { Badge, Button, Card, Checkbox, TextField } from "../ui/wp";
import { SystemPage } from "./SignIn";

type Mine = NonNullable<FunctionReturnType<typeof api.switcher.mine>>;
export type PlaceRow = Mine["places"][number];
type Invite = Mine["invites"][number];

export const usePlaces = () => useQuery(api.switcher.mine);

/** Moves this browser to another of the person's businesses. Asks first while a video is uploading (loading again ends it). */
export function useMove() {
  const go = useMutation(api.switcher.go), leave = useMutation(api.switcher.leave), accept = useMutation(api.switcher.accept), decline = useMutation(api.switcher.decline);
  const busy = useUploads().filter((u) => u.status === "starting" || u.status === "uploading").length;
  const [ask, dialog] = useConfirm();
  const [err, setErr] = useState<string | null>(null), [starting, setStarting] = useState(false);
  const clear = async (doing: string) => !busy || ask({ title: "Stop the upload?", body: `${busy === 1 ? "A video is" : `${busy} videos are`} still uploading. ${doing} now stops ${busy === 1 ? "it" : "them"}, and you'd have to start again.`, yes: "Stop and switch", no: "Keep uploading" });
  const run = async (f: () => Promise<unknown>, to = "/") => { setErr(null); try { await moveTo(f, to); } catch (e) { setErr(errText(e, "That didn't work. Try again.")); } };
  return {
    err, busy,
    start: () => setStarting(true), // MT4 step 4: another business of their own
    node: <>{dialog}{starting && <StartBusiness clear={() => clear("Starting a business")} onClose={() => setStarting(false)} />}{err && <Modal label="Couldn't switch" width={420} onClose={() => setErr(null)}><div className="wp-placeask"><h2 className="headline">That didn't work.</h2><p className="secondary">{err}</p><div className="dfoot"><Button onClick={() => setErr(null)}>Close</Button></div></div></Modal>}</>,
    to: async (p: Pick<PlaceRow, "id">, page = "/") => { if (await clear("Switching")) await run(() => go({ to: p.id }), page); },
    accept: async (i: Pick<Invite, "id">) => { if (await clear("Joining")) await run(() => accept({ invite: i.id })); },
    decline: async (i: Pick<Invite, "id" | "name">) => {
      if (!(await ask({ title: `Decline ${i.name}'s invite?`, body: `${i.name} will see that you declined. They can invite you again.`, yes: "Decline", no: "Keep it" }))) return;
      try { await decline({ invite: i.id }); } catch (e) { setErr(errText(e, "That didn't work. Try again.")); }
    },
    leave: async (p: PlaceRow) => {
      if (!(await ask({ title: `Leave ${p.name}?`, body: `${p.name} comes off your login. What you did there stays with them, and coming back takes a new invite.`, yes: "Leave", no: "Stay" }))) return;
      if (await clear("Leaving")) await run(() => leave({ from: p.id }));
    },
  };
}

/** MT4 step 4 (only while sign-up is open to everyone): someone signed in makes a business; this browser moves to its setup. */
function StartBusiness({ clear, onClose }: { clear: () => Promise<boolean>; onClose: () => void }) {
  const make = useMutation(api.signup.startMine), terms = useQuery(api.signup.page, {})?.terms ?? null;
  const [name, setName] = useState(""), [agree, setAgree] = useState(false), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const go = async () => {
    if (!(await clear())) return;
    setBusy(true); setErr(null);
    try { await moveTo(() => make({ business: name, ...(terms ? { terms: agree ? terms.version : "" } : {}) }), "/"); }
    catch (e) { setErr(errText(e, "That didn't work. Try again.")); setBusy(false); }
  };
  return (
    <Modal onClose={onClose} label="Start a business" width={480}>
      <form className="crm-dialog" onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <div className="dhead"><div><h2 className="headline">Start a business.</h2><p className="caption">It gets its own space on your login, separate from your other businesses. Next you set up its look and your first client.</p></div></div>
        <TextField label="Business name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus required />
        {terms && <Checkbox checked={agree} onChange={setAgree} label={<>I agree to the <a href={terms.url} target="_blank" rel="noreferrer">terms</a>.</>} />}
        {err && <p className="error" role="alert">{err}</p>}
        <div className="dfoot"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><Button type="submit" variant="primary" loading={busy} disabled={name.trim().length < 2 || (!!terms && !agree)}>Start it</Button></div>
      </form>
    </Modal>
  );
}

const LABEL: Record<PlaceRow["kind"], (p: PlaceRow) => string> = { owner: () => "Business", team: () => "Working at", client: () => "Client of", vendor: () => "Working for" };
const Row = ({ p }: { p: PlaceRow }) => (
  <span className="vp-swrow"><span className="wp-placename"><span>{p.name}</span><span className="secondary">{p.role}</span></span>{p.here ? <Icon name="check" size={14} plain /> : p.fresh ? <span className="secondary">{p.fresh} new</span> : null}</span>
);

/** The top of the menu: the business you're in, and the others. `name`: shown (without a menu) to a vendor of one business. */
export function PlaceSwitch({ name }: { name?: string }) {
  const mine = usePlaces();
  const move = useMove();
  const here = mine?.places.find((p) => p.here) ?? null;
  const others = mine?.places.filter((p) => !p.here) ?? [];
  if (!mine || (!others.length && !mine.invites.length)) return name ? <div className="vp-switch one"><span className="wp-label">Working for</span><b>{name}</b></div> : null;
  const fresh = others.reduce((n, p) => n + p.fresh, 0) + mine.invites.length;
  return (
    <>
      <Menu label="Your businesses" className="wp-placemenu" trigger={(p) => (
        <button {...p} className="vp-switch" type="button"><span className="wp-label">{here ? LABEL[here.kind](here) : "Business"}</span><b>{here?.name ?? "Pick one"}</b>
          <span className="wp-placeend">{fresh > 0 && <Badge n={fresh} label={`${fresh} new in your other businesses`} />}<Icon name="chevron-down" size={16} /></span></button>
      )}>
        <MenuLabel>Your businesses</MenuLabel>
        {mine.places.map((p) => <MenuItem key={p.id} onSelect={() => { if (!p.here) void move.to(p); }}><Row p={p} /></MenuItem>)}
        {mine.invites.length > 0 && <><MenuSep /><MenuLabel>Invites</MenuLabel></>}
        {mine.invites.map((i) => <MenuItem key={i.id} onSelect={() => void move.accept(i)}><span className="vp-swrow"><span className="wp-placename"><span>{i.name}</span><span className="secondary">{i.role}</span></span><span className="secondary">Accept</span></span></MenuItem>)}
        {mine.canStart && <><MenuSep /><MenuItem onSelect={() => move.start()}>Start a business</MenuItem></>}
        {here?.canLeave && others.length > 0 && <><MenuSep /><MenuItem onSelect={() => void move.leave(here)}>Leave {here.name}</MenuItem></>}
      </Menu>
      {move.node}
    </>
  );
}

/** The account menu's rows: the person's other businesses. (`move` is the menu's owner's: a menu's own rows are gone once picked.) */
export function PlaceItems({ move }: { move: ReturnType<typeof useMove> }) {
  const mine = usePlaces(), others = mine?.places.filter((p) => !p.here) ?? [];
  if (!others.length && !mine?.canStart) return null;
  return <><MenuSep />{others.map((p) => <MenuItem key={p.id} icon={<Icon name="building" size={20} />} onSelect={() => void move.to(p)}>Switch to {p.name}{others.some((o) => o !== p && o.name === p.name) ? ` (${p.role})` : ""}</MenuItem>)}{mine?.canStart && <MenuItem icon={<Icon name="plus" size={20} />} onSelect={() => move.start()}>Start a business</MenuItem>}</>;
}

/** Home: each invite waiting for this person's answer. `inCard`: on the page of a login with no business left. */
export function InviteCards({ inCard }: { inCard?: boolean }) {
  const mine = usePlaces();
  const move = useMove();
  if (!mine?.invites.length) return null;
  return (
    <div className={inCard ? "wp-invites" : "wp-page wp-invites"}>
      {mine.invites.map((i) => (
        <Card key={i.id} label={`Invite from ${i.name}`}>
          <div className="wp-invite">
            <span className="wp-invitetext"><b>{i.kind === "business" ? `Set up ${i.name} on WranglerPortal` : `${i.name} invited you`}</b>
              <span className="wp-small secondary">{INVITE[i.kind](i)}</span></span>
            <span className="wp-inviteacts"><Button size="sm" onClick={() => void move.decline(i)}>Decline</Button><Button size="sm" variant="primary" onClick={() => void move.accept(i)}>Accept</Button></span>
          </div>
        </Card>
      ))}
      {move.node}
    </div>
  );
}
const INVITE: Record<Invite["kind"], (i: Invite) => string> = {
  business: () => "It gets its own space on your login, separate from your other businesses.",
  team: (i) => `As ${/^[AEIOU]/.test(i.role) ? "an" : "a"} ${i.role}. It's added to your login and stays separate from your other businesses.`,
  client: () => "As a client. It's added to your login and stays separate from your other businesses.",
  vendor: () => "As a vendor. It's added to your login and stays separate from your other businesses.",
};

// ---------- which business this tab is showing ----------

const strip = (...keys: string[]) => { const u = new URL(window.location.href); for (const k of keys) u.searchParams.delete(k); return onThisSite(`${u.pathname}${u.search}${u.hash}`); };

/**
 * The gate every signed-in page opens behind. It holds the business this tab opened in, so each save can name it
 * (lib/place.ts); follows a link to another business (`?in=`, or an older invite link's `?side=`); and when this browser
 * moves to another business from another tab, keeps the page as it is under a cover instead of filling it with the other
 * business's records.
 */
export function usePlaceGate<M>(me: M): { me: M; wait: boolean; moved: boolean; cover: React.ReactNode } {
  const mine = usePlaces();
  const go = useMutation(api.switcher.go);
  const moving = useSyncExternalStore(onMoving, isMoving);
  const shown = useRef<{ id: string | null; name: string } | null>(null);
  const kept = useRef(me);
  const followed = useRef(false);
  const [follow, setFollow] = useState(true);
  const here = mine?.places.find((p) => p.here) ?? null;
  if (mine !== undefined) {
    const now = { id: here?.id ?? null, name: here?.name ?? "" };
    if (!shown.current || !shown.current.id || !now.id || isQuiet(now.id)) shown.current = now;
    setPlace(mine ? shown.current.id : null, !!mine && mine.places.length > 1);
  }
  const moved = !!mine && !!here && !!shown.current?.id && shown.current.id !== here.id;
  if (!moved && !moving) kept.current = me;
  useEffect(() => {
    // Two-step sign-in: a link's business waits until the second step is passed (until then they have no places here).
    if (mine === undefined || followed.current || (me as { step?: string | null } | null | undefined)?.step) return;
    followed.current = true;
    const q = new URLSearchParams(window.location.search), want = q.get("in"), side = q.get("side");
    const at = mine?.places ?? [];
    let to: PlaceRow | undefined;
    if (want) { const there = at.filter((p) => p.businessId === want); if (!there.some((p) => p.here)) to = (["owner", "team", "client", "vendor"] as const).map((k) => there.find((p) => p.kind === k)).find(Boolean); }
    else if (side && here && here.kind !== side && !mine?.invites.some((i) => i.kind === side)) to = [...at].reverse().find((p) => p.kind === side); // the newest they joined
    const clean = strip("in", ...(mine ? ["side", "invited", "have"] : []));
    if (to) { void moveTo(() => go({ to: to!.id }), clean).catch(() => setFollow(false)); return; }
    if (clean !== strip()) window.history.replaceState(null, "", clean);
    setFollow(false);
  }, [mine, (me as { step?: string | null } | null | undefined)?.step]); // eslint-disable-line react-hooks/exhaustive-deps
  const old = mine?.places.find((p) => p.id === shown.current?.id) ?? null;
  return {
    me: kept.current, wait: mine === undefined || (follow && /[?&](in|side)=/.test(window.location.search)),
    moved: moved || moving,
    cover: moved && !moving ? <Moved from={shown.current!.name} to={here!.name} back={old ? () => go({ to: old.id }) : null} /> : null,
  };
}

/** The page under the cover. Its records belong to the business this browser just left, so it may well fail now: that
 *  shows as nothing rather than an error page. Any other failure goes on to the site's own error page. */
export class UnderCover extends Component<{ moved: boolean; children: React.ReactNode }, { error: unknown; moved: boolean }> {
  state = { error: null as unknown, moved: false };
  static getDerivedStateFromError(error: unknown) { return { error: error ?? new Error("The page failed.") }; }
  static getDerivedStateFromProps(p: { moved: boolean }, s: { moved: boolean }) { return p.moved === s.moved ? null : s.moved ? { moved: false, error: null } : { moved: true }; } // back again: the page opens fresh
  render() {
    if (!this.state.error) return this.props.children;
    if (this.props.moved) return null;
    throw this.state.error;
  }
}

function Moved({ from, to, back }: { from: string; to: string; back: (() => Promise<unknown>) | null }) {
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { // nothing under the cover can be clicked, typed in or read out
    const root = document.getElementById("root");
    root?.setAttribute("inert", "");
    return () => root?.removeAttribute("inert");
  }, []);
  return createPortal(
    <div className="wp-moved" role="dialog" aria-modal="true" aria-label={`You're in ${to} now`}>
      <SystemPage eyebrow="WranglerPortal" title={`You're in ${to} now.`} body={back ? `You switched in another tab. This one was showing ${from}, so nothing here can be saved until you choose.` : `${from} isn't on your login any more.`}>
        {err && <p className="error" role="alert">{err}</p>}
        <span className="wp-inviteacts">
          <Button variant="primary" autoFocus onClick={() => window.location.assign("/")}>Open {to}</Button>
          {back && <Button onClick={() => { setErr(null); back().catch((e) => setErr(errText(e, "That didn't work. Try again."))); }}>Go back to {from}</Button>}
        </span>
      </SystemPage>
    </div>, document.body);
}

/** The vendor side: a record of another business they work for was opened (or its name picked), so this browser follows it. */
export function useVendorPlace() {
  const mine = usePlaces();
  const go = useMutation(api.switcher.go);
  const at = mine?.places.filter((p) => p.kind === "vendor") ?? [];
  return {
    here: at.find((p) => p.here)?.businessId ?? null,
    set: (businessId: string) => { const p = at.find((x) => x.businessId === businessId); if (p && !p.here) void moveQuietly(p.id, () => go({ to: p.id })).catch(() => undefined); },
  };
}

/** A client page (an email's link to a cut, an invoice, a project…) opened while in a business as its vendor: one tap to
 *  see it as a client. */
export function ClientSidePrompt() {
  const clients = usePlaces()?.places.filter((p) => p.kind === "client") ?? [];
  const move = useMove();
  if (!clients.length) return null;
  const page = `${window.location.pathname}${window.location.search}`;
  return (
    <div className="wp-page"><div className="wp-empty glass" style={{ maxWidth: 560, margin: "48px auto", padding: 32, display: "grid", gap: 12, textAlign: "center" }}>
      <h1 className="wp-h3">This is on your client side.</h1>
      <p className="secondary">You're signed in as a vendor. Switch to see it; you can switch back from the menu.</p>
      <div className="wp-inviteacts" style={{ justifyContent: "center" }}>{clients.map((p) => <Button key={p.id} variant="primary" onClick={() => void move.to(p, page)}>Switch to {p.name}</Button>)}</div>
      {move.node}
    </div></div>
  );
}
