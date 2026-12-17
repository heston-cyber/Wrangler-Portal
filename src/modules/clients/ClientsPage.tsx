// Clients (P1 / Owner / Clients): every client with its people, projects and what's waiting on them.
import { CLIENTS_TABS, TopBar, viaClientProps } from "../../shell/Shell";
import { useState } from "react";
import { usePerms } from "../../lib/teamAccess";
import { NewProject, STAGE_TONE } from "../projects/Homes";
import { kindLines } from "../projects/ProjectHome";
import { stageName, dateText, type Stage } from "../projects/common";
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
// D248 step 9: which projects are unfolded to their kinds (shut by default), remembered in this browser
const OPEN = "wp.clients.openProjects";
const readOpen = (): string[] => { try { const v = JSON.parse(localStorage.getItem(OPEN) ?? "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch { return []; } };
const toggleIn = (key: string, list: string[], id: string) => {
  const next = list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
  try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* private window */ }
  return next;
};
const ownerInitials = (n: string) => n.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();

type Board = NonNullable<ReturnType<typeof useQuery<typeof api.homes.projectsBoard>>>;
type BoardRow = Board["projects"][number];

function Row({ c, add, projectsOpen }: { c: ClientRow; add: Parameters<typeof clientMenu>[1]; projectsOpen: number }) {
  const waiting = waitingText(c);
  const people = plural(c.people, "person", "people");
  const projects = projectsOpen > 0 ? plural(projectsOpen, "project", "projects") : null;
  const line = projects ? `${people} · ${projects}` : c.people ? `${people} · No projects yet` : "No projects yet";
  return (
    <ListRow to={`/clients/${c._id}`} lead={{ avatar: c.name, two: true, src: c.picture }} title={c.name} menu={clientMenu(c, add)}
      meta={<><span className="pc-only">{line}</span><span className="ph-only">{waiting || line}</span></>}
      chip={waiting ? <span className="pc-only"><StatusChip tone="warning">{waiting}</StatusChip></span> : undefined} />
  );
}

/** A project's kinds (S9 1253:169341): read only while it's unfolded. */
function ProjectKinds({ projectId, payOn, today }: { projectId: string; payOn: boolean; today: string }) {
  const page = useQuery(api.projects.page, { projectId });
  const items = useQuery(api.projectItems.forProject, { projectId });
  const linked = useQuery(api.links.forProject, { projectId });
  if (page === undefined || items === undefined || linked === undefined) return <div className="ct-kinds"><SkeletonRows n={3} /></div>;
  if (!page) return null;
  const lines = kindLines(page, items, linked ?? undefined, { tasks: true, payOn, today });
  return (
    <div className="ct-kinds" role="list" aria-label={`What's in ${page.label}`}>
      {lines.map((l) => (
        <a key={l.group} role="listitem" className="ct-kind" {...viaClientProps(page._id, l.to)}>
          <Icon name={l.icon} size={16} /><span className="nm">{l.group}</span><span className="n">{l.count}</span>
          <span className="last">{l.latest}</span><Icon name="chevron-right" size={14} className="chev" />
        </a>
      ))}
    </div>
  );
}

function ProjectLine({ p, row, owner, open, onFold, payOn, today }: { p: { _id: string; label: string }; row: BoardRow | undefined; owner: string | null; open: boolean; onFold: () => void; payOn: boolean; today: string }) {
  const sub = [row?.deadline ? `Deadline ${dateText(row.deadline)}` : row?.date ? dateText(row.date) : null, row ? plural(row.items, "linked item", "linked items") : null].filter(Boolean).join(" · ");
  return (
    <div className={`ct-proj${open ? " open" : ""}`}>
      <div className="ct-pline">
        <button type="button" className="cl-fold ct-pfold" aria-expanded={open} aria-label={`${open ? "Hide" : "Show"} what's in ${p.label}`} onClick={onFold}>
          <Icon name={open ? "chevron-down" : "chevron-right"} size={14} />
        </button>
        <a className="ct-prow" {...viaClientProps(p._id, `/projects/${p._id}`)}>
          <Icon name="folder" size={20} />
          <span className="t"><b>{p.label}</b>{sub && <small>{sub}</small>}</span>
          {row && <span className={`pj-stagechip ct-stage t-${STAGE_TONE[row.stage]}`}>{stageName(row.stage as Stage)}</span>}
          {owner && <i className="pjn-av" title={owner}>{ownerInitials(owner)}</i>}
        </a>
      </div>
      {open && <ProjectKinds projectId={p._id} payOn={payOn} today={today} />}
    </div>
  );
}

export default function ClientsPage() {
  const { perms } = usePerms();
  const clients = useQuery(api.clients.directory);
  const tree = useQuery(api.clients.menu); // D247: each client's projects, listed inside it (open projects only, D248)
  const board = useQuery(api.homes.projectsBoard, perms.projects ? {} : "skip"); // D248 step 9: each project's stage, deadline and count
  const pay = useQuery(api.payments.settings, perms.payments ? {} : "skip");
  const payOn = !!pay?.stripe && perms.payments; // as the project page: the Invoices tab once Stripe is connected
  const rowOf = new Map((board?.projects ?? []).map((r) => [r._id as string, r] as const));
  const projectsOf = (id: string) => tree?.find((c) => c._id === id)?.projects ?? [];
  const [shut, setShut] = useState<string[]>(readShut);
  const [opened, setOpened] = useState<string[]>(readOpen);
  const fold = (id: string) => setShut((cur) => toggleIn(SHUT, cur, id));
  const foldProject = (id: string) => setOpened((cur) => toggleIn(OPEN, cur, id));
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);
  const [making, setMaking] = useState<string | null>(null);
  const [toast, show] = useToast();
  const addFollowUp = useMutation(api.crm.addFollowUp);
  const needle = q.trim().toLowerCase();
  // D248 step 9: the search finds clients and projects; a client shows when its name or one of its projects matches.
  const hit = (s: string) => s.toLowerCase().includes(needle);
  const rows = (clients ?? []).filter((c) => !needle || hit(c.name) || projectsOf(c._id).some((p) => hit(p.label)));
  const today = board?.today ?? new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
  return (
    <>
      {/* Phase 5f: the glass top bar (desktop); one crumb, so it fades in as the title scrolls under it */}
      <TopBar className="deskonly"><span className="here">Clients</span></TopBar>
      <div className="wp-page notop wp-clients">
        <PageHeader title="Clients." actions={<Button variant="primary" icon="plus" onClick={() => setAdding(true)}>New client</Button>} />
        <ClientsTabs here="Companies" />
        <label className="ws-search wp-clientsearch">
          <Icon name="search" size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={perms.projects ? "Search clients and projects" : "Search clients"} aria-label={perms.projects ? "Search clients and projects" : "Search clients"} />
        </label>
        {clients === undefined ? <Card label="Clients"><SkeletonRows n={4} /></Card>
          : clients.length === 0 ? (
            <EmptyState icon="users" title="No clients yet." body="Add one, or share a cut to start."
              actions={<><Button variant="primary" icon="plus" onClick={() => setAdding(true)}>New client</Button><ButtonLink to="/review">Share a cut</ButtonLink></>} />
          ) : rows.length === 0 ? (
            <EmptyState icon="search" title="No clients match." body={`Nothing called “${q.trim()}”.`} />
          ) : (
            <SelectList name="clients">
              <div className="ct-list" role="group" aria-label="Clients">
                {rows.map((c) => {
                  const all = projectsOf(c._id);
                  // searching: a client found by one of its projects shows just those projects, unfolded
                  const projects = needle && !hit(c.name) ? all.filter((p) => hit(p.label)) : all;
                  const canFold = perms.projects || projects.length > 0;
                  const open = canFold && (needle ? projects.length > 0 : !shut.includes(c._id));
                  return (
                    <div key={c._id} className={`wp-rowwrap cl-wrap ct-client${open ? " open" : ""}`}>
                      <div className="cl-line">
                        <Row c={c} add={addFollowUp} projectsOpen={all.length} />
                        {canFold && (
                          <button type="button" className="cl-fold" aria-expanded={open} aria-label={`${open ? "Hide" : "Show"} ${c.name}'s projects`} onClick={() => fold(c._id)}>
                            <Icon name={open ? "chevron-down" : "chevron-right"} size={16} />
                          </button>
                        )}
                        {perms.projects && <button type="button" className="btn sm ct-newp pc-only" onClick={() => setMaking(c._id)}><Icon name="plus" size={14} />New project</button>}
                      </div>
                      {open && (
                        <div className="cl-projects ct-projects" role="group" aria-label={`${c.name}'s projects`}>
                          {projects.map((p) => <ProjectLine key={p._id} p={p} row={rowOf.get(p._id)} owner={board?.owner ?? null} open={opened.includes(p._id)} onFold={() => foldProject(p._id)} payOn={payOn} today={today} />)}
                          {perms.projects && <button type="button" className="ct-addp" onClick={() => setMaking(c._id)}><Icon name="plus" size={14} />New project</button>}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </SelectList>
          )}
        {adding && <NewClient onClose={() => setAdding(false)} onDone={() => { setAdding(false); show("Client added."); }} />}
        {making && <NewProject clientId={making} onClose={() => setMaking(null)} show={show} />}
        {toast}
      </div>
    </>
  );
}
