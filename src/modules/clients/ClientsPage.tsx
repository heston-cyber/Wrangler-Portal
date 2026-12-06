// Clients (P1 / Owner / Clients): every client with its people, projects and what's waiting on them.
import { CLIENTS_TABS, TopBar, viaClientProps } from "../../shell/Shell";
import { useState } from "react";
import { linkProps } from "../../lib/router";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { Button, ButtonLink, Card, Divider, EmptyState, ListRow, PageHeader, SkeletonRows, StatusChip } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { useToast } from "../../ui/kit";
import { NewClient } from "../review/Projects";
import { SelectList, type ItemSpec } from "../../ui/hold";
import type { Id } from "../../../convex/_generated/dataModel";

type ClientRow = NonNullable<ReturnType<typeof useQuery<typeof api.clients.directory>>>[number];
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "1 to sign · 1 to review", only the parts above zero (Heston, Oct 29). */
export function waitingText(c: { toSign: number; toReview: number }) {
  return [c.toSign > 0 && `${c.toSign} to sign`, c.toReview > 0 && `${c.toReview} to review`].filter(Boolean).join(" · ");
}

/** D177 (Heston, Nov 15): a client row's options. A client page is only for the owner, so no Share or Copy link;
 *  "Add follow-up" asks for a date once, whether it's one client or several selected. */
export function clientMenu(c: { _id: string; name: string }, add: (a: { who: string; about: string; due: string; clientId: Id<"clients"> }) => unknown): ItemSpec {
  return {
    id: c._id, title: c.name, noShare: true,
    actions: [{
      key: "followup", label: "Add follow-up", bulk: "Add follow-up", icon: <Icon name="calendar-plus" size={16} />,
      form: {
        title: (n) => (n === 1 ? `Add a follow-up for ${c.name}` : `Add a follow-up for ${n} clients`),
        fields: [{ key: "about", label: "About", optional: true, placeholder: "Follow up" }, { key: "due", label: "Due", type: "date" }],
        yes: (n) => (n === 1 ? "Add follow-up" : `Add ${n} follow-ups`),
      },
      run: (v) => add({ who: c.name, about: v?.about?.trim() || "Follow up", due: v?.due ?? "", clientId: c._id as Id<"clients"> }),
      done: "Follow-up added.",
      doneMany: (ok) => `Added ${ok} follow-up${ok === 1 ? "" : "s"}.`,
    }],
  };
}

/** D247 (Heston, Dec 6): the Clients pages share one tab strip (they were the menu's Clients layer; the menu now lists the clients themselves). */
export function ClientsTabs({ here }: { here: "Overview" | "Companies" | "Testimonials" }) {
  return <nav className="wp-tabstrip" aria-label="Clients">{CLIENTS_TABS.map(([l, to]) => <a key={to} {...linkProps(to)} aria-current={l === here ? "page" : undefined}>{l}</a>)}</nav>;
}

// D247: which clients are folded shut on this page, remembered in this browser (open by default: the page shows every client's projects)
const SHUT = "wp.clients.shut";
const readShut = (): string[] => { try { const v = JSON.parse(localStorage.getItem(SHUT) ?? "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch { return []; } };

function Row({ c, add }: { c: ClientRow; add: Parameters<typeof clientMenu>[1] }) {
  const waiting = waitingText(c);
  const people = plural(c.people, "person", "people"), projects = plural(c.projects, "project", "projects");
  return (
    <ListRow to={`/clients/${c._id}`} lead={{ avatar: c.name, two: true }} title={c.name} menu={clientMenu(c, add)}
      meta={<><span className="pc-only">{people} · {projects}</span><span className="ph-only">{people} · {waiting || projects}</span></>}
      chip={waiting ? <span className="pc-only"><StatusChip tone="warning">{waiting}</StatusChip></span> : undefined} chevron />
  );
}

export default function ClientsPage() {
  const clients = useQuery(api.clients.directory);
  const tree = useQuery(api.clients.menu); // D247: each client's projects, listed inside it
  const projectsOf = (id: string) => tree?.find((c) => c._id === id)?.projects ?? [];
  const [shut, setShut] = useState<string[]>(readShut);
  const fold = (id: string) => setShut((cur) => {
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    try { localStorage.setItem(SHUT, JSON.stringify(next)); } catch { /* private window */ }
    return next;
  });
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);
  const [toast, show] = useToast();
  const addFollowUp = useMutation(api.crm.addFollowUp);
  const needle = q.trim().toLowerCase();
  const rows = (clients ?? []).filter((c) => !needle || c.name.toLowerCase().includes(needle));
  return (
    <>
      {/* Phase 5f: the glass top bar (desktop); one crumb, so it fades in as the title scrolls under it */}
      <TopBar className="deskonly"><span className="here">Clients</span></TopBar>
      <div className="wp-page notop wp-clients">
        <PageHeader title="Clients." actions={<Button variant="primary" icon="plus" onClick={() => setAdding(true)}>New client</Button>} />
        <ClientsTabs here="Companies" />
        <label className="ws-search wp-clientsearch">
          <Icon name="search" size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search clients" aria-label="Search clients" />
        </label>
        {clients === undefined ? <Card label="Clients"><SkeletonRows n={4} /></Card>
          : clients.length === 0 ? (
            <EmptyState icon="users" title="No clients yet." body="Add one, or share a cut to start."
              actions={<><Button variant="primary" icon="plus" onClick={() => setAdding(true)}>New client</Button><ButtonLink to="/review">Share a cut</ButtonLink></>} />
          ) : rows.length === 0 ? (
            <EmptyState icon="search" title="No clients match." body={`Nothing called “${q.trim()}”.`} />
          ) : (
            <SelectList name="clients">
              <Card label="Clients">
                {rows.map((c, i) => {
                  const projects = projectsOf(c._id), open = projects.length > 0 && !shut.includes(c._id);
                  return (
                    <div key={c._id} className="wp-rowwrap cl-wrap">{i > 0 && <Divider />}
                      <div className="cl-line">
                        <Row c={c} add={addFollowUp} />
                        {projects.length > 0 && (
                          <button type="button" className="cl-fold" aria-expanded={open} aria-label={`${open ? "Hide" : "Show"} ${c.name}'s projects`} onClick={() => fold(c._id)}>
                            <Icon name={open ? "chevron-down" : "chevron-right"} size={16} />
                          </button>
                        )}
                      </div>
                      {open && (
                        <div className="cl-projects" role="group" aria-label={`${c.name}'s projects`}>
                          {projects.map((p) => <a key={p._id} className="cl-proj" {...viaClientProps(p._id, `/projects/${p._id}`)}><Icon name="folder" size={16} /><span>{p.label}</span><Icon name="chevron-right" size={14} className="chev" /></a>)}
                        </div>
                      )}
                    </div>
                  );
                })}
              </Card>
            </SelectList>
          )}
        {adding && <NewClient onClose={() => setAdding(false)} onDone={() => { setAdding(false); show("Client added."); }} />}
        {toast}
      </div>
    </>
  );
}
