// D248 step 5 (Dec 8): linking, to S9 "Link an item" (1236:158522). A thing lives in one place; a link lets it also
// show on this project. "An item can sit in more than one project. Linking never moves it."
// The rules are the backend's (convex/links.ts): Projects plus each kind's own switch; never across businesses; a thing
// addressed to a client only links to that client's projects.
import { useEffect, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { linkProps } from "../../lib/router";
import { Modal } from "../../ui/kit";
import { Button, EmptyState, SkeletonRows } from "../../ui/wp";
import { Icon, type IconName } from "../../ui/Icon";
import { errLine } from "../../ui/hold";
import type { LinkGroup, LinkKind } from "../../../convex/links";

const ICON: Record<LinkKind, IconName> = { task: "flag", todoList: "check", cut: "video", creativeDoc: "document", proposal: "presentation", quote: "quote", estimate: "chart", invoice: "invoice", shoot: "camera", shotList: "shot-list", brief: "questionnaire", fileRequest: "upload", canvas: "creative" };
/** Where a linked thing opens (a cut opens on the Cuts tab of the project it lives on). */
export function openLink(kind: LinkKind, id: string, livesOnId: string | null): string | null {
  switch (kind) {
    case "task": return `/work/all?task=${id}`;
    case "todoList": return `/work/lists?list=${id}`;
    case "cut": return livesOnId ? `/projects/${livesOnId}?tab=cuts` : null;
    case "creativeDoc": return `/creative/docs/${id}`;
    case "proposal": return `/proposals/${id}`;
    case "quote": return `/payments/quotes/${id}`;
    case "estimate": return `/clients/estimates/${id}`;
    case "invoice": return `/payments/invoices/${id}`;
    case "shoot": return `/production/shoots/${id}`;
    case "shotList": return `/production/shot-lists/${id}`;
    case "canvas": return `/creative/canvas/${id}`;
    default: return livesOnId ? `/projects/${livesOnId}` : null;
  }
}

/** The project's linked items (the ones that live somewhere else), with Link an item. */
export function LinkedItems({ projectId, show }: { projectId: string; show: (t: string) => void }) {
  const items = useQuery(api.links.forProject, { projectId });
  const unlink = useMutation(api.links.unlink);
  const [picking, setPicking] = useState(false);
  const groups = [...new Set((items ?? []).map((i) => i.group))];
  return (
    <section className="lk" aria-label="Linked from elsewhere">
      <header className="lk-head"><h3>Linked from elsewhere</h3>{items && items.length > 0 && <span className="n">{items.length}</span>}<span className="sp" /><button type="button" className="mg-tool" onClick={() => setPicking(true)}><Icon name="attach" size={14} />Link an item</button></header>
      {items === undefined ? <SkeletonRows n={2} /> : items === null || items.length === 0 ? <p className="lk-none">Nothing linked yet. Link a task, a cut, an invoice or anything else that lives on another project, and it shows here too.</p> : groups.map((g) => (
        <div key={g} className="lk-group"><p className="lk-cap">{g}</p>
          {(items ?? []).filter((i) => i.group === g).map((i) => { const to = openLink(i.kind, i.id, i.livesOnId); return (
            <div key={`${i.kind}:${i.id}`} className="lk-row">
              <Icon name={ICON[i.kind]} size={16} />
              <span className="main">{to ? <a className="ttl" {...linkProps(to)}>{i.title}</a> : <span className="ttl">{i.title}</span>}<span className="sub">{[i.sub, i.livesOn ? `Lives on ${i.livesOn}` : "Not attached anywhere"].filter(Boolean).join(" · ")}</span></span>
              <button type="button" className="td-more on" aria-label={`Unlink ${i.title}`} title="Unlink (it stays where it lives)" onClick={() => void unlink({ projectId, kind: i.kind, itemId: i.id }).then(() => show("Unlinked. It's still where it lives."), (e) => show(errLine(e)))}><Icon name="close" size={14} /></button>
            </div>
          ); })}
        </div>
      ))}
      {picking && <LinkPicker projectId={projectId} onClose={() => setPicking(false)} show={show} />}
    </section>
  );
}

export function LinkPicker({ projectId, onClose, show }: { projectId: string; onClose: () => void; show: (t: string) => void }) {
  const [text, setText] = useState(""), [q, setQ] = useState(""), [group, setGroup] = useState<"All" | LinkGroup>("All");
  useEffect(() => { const h = window.setTimeout(() => setQ(text.trim()), 200); return () => clearTimeout(h); }, [text]);
  const data = useQuery(api.links.candidates, { projectId, ...(q ? { q } : {}), group });
  const link = useMutation(api.links.link);
  const unlink = useMutation(api.links.unlink);
  const [busy, setBusy] = useState<string | null>(null);
  // The last answer stays up while the next one loads, so the list doesn't blink as you type.
  const [last, setLast] = useState<typeof data>(undefined);
  useEffect(() => { if (data !== undefined) setLast(data); }, [data]);
  const d = data ?? last;
  const groups = d ? d.groups.filter((g) => d.items.some((i) => i.group === g)) : [];
  const act = async (i: NonNullable<typeof d>["items"][number]) => {
    setBusy(`${i.kind}:${i.id}`);
    try { if (i.state === "linked") await unlink({ projectId, kind: i.kind, itemId: i.id }); else await link({ projectId, kind: i.kind, itemId: i.id }); }
    catch (e) { show(errLine(e)); } finally { setBusy(null); }
  };
  return (
    <Modal onClose={onClose} label="Link an item" width={640}>
      <div className="lkp">
        <header className="lkp-head"><div><h2>Link an item</h2><p>Search everything in Wrangler Portal and link it to {d?.project ?? "this project"}.</p></div><button type="button" className="icon-btn sm" aria-label="Close" onClick={onClose}><Icon name="close" size={16} /></button></header>
        <label className="lkp-search"><Icon name="search" size={16} /><input autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="Search tasks, cuts, documents, invoices…" aria-label="Search" /></label>
        <div className="lkp-chips" role="group" aria-label="Kind">{(["All", ...(d?.groups ?? [])] as Array<"All" | LinkGroup>).map((g) => <button key={g} type="button" aria-pressed={group === g} onClick={() => setGroup(g)}>{g}</button>)}</div>
        <div className="lkp-list">
          {d === undefined ? <SkeletonRows n={5} /> : d === null ? <EmptyState icon="folder" title="This project isn't here any more." /> : groups.length === 0 ? <EmptyState icon="search" title={q ? `Nothing matches “${q}”.` : "Nothing to link yet."} /> : groups.map((g) => (
            <div key={g} className="lk-group"><p className="lk-cap">{g}</p>
              {d.items.filter((i) => i.group === g).map((i) => { const on = i.state === "here" || i.state === "linked"; return (
                <div key={`${i.kind}:${i.id}`} className={`lk-row${on ? " on" : ""}`}>
                  <Icon name={ICON[i.kind]} size={16} />
                  <span className="main"><span className="ttl">{i.title}</span><span className="sub">{i.sub}</span></span>
                  <span className={`state${on ? " on" : ""}`}>{i.state === "here" ? "Lives on this project" : i.state === "linked" ? "Already linked" : i.blocked ? i.blocked : i.alsoIn.length ? `Also in ${i.alsoIn.join(", ")}` : "Not linked yet"}</span>
                  {i.state === "here" ? null : i.state === "linked" ? <Button size="sm" loading={busy === `${i.kind}:${i.id}`} onClick={() => void act(i)}>Unlink</Button> : <Button size="sm" variant="primary" disabled={!!i.blocked} loading={busy === `${i.kind}:${i.id}`} onClick={() => void act(i)}>Link</Button>}
                </div>
              ); })}
            </div>
          ))}
        </div>
        <footer className="lkp-foot"><p>An item can sit in more than one project. Linking never moves it.</p><Button variant="primary" onClick={onClose}>Done</Button></footer>
      </div>
    </Modal>
  );
}
