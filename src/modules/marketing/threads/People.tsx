// Marketing › Threads › People: the list. Everyone on it asked to hear from the business, and how they asked is kept.
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import { readPeople, type Person } from "../../../../convex/lib/contacts";
import { usePerms } from "../../../lib/teamAccess";
import { Menu, MenuItem, Modal, useConfirm } from "../../../ui/kit";
import { Button, Card, Checkbox, DialogHeader, EmptyState, PillTabs, SkeletonRows, StatusChip, TextArea, TextField } from "../../../ui/wp";
import { Icon } from "../../../ui/Icon";
import { errLine } from "../../../ui/hold";
import { Find, TagField, type Show } from "../shared/parts";

type List = FunctionReturnType<typeof api.mktPeople.list>;
type One = List["people"][number];
export const num = (n: number) => n.toLocaleString("en-US");
const day = (t: number) => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const OFF: Record<Exclude<One["status"], "on">, string> = { off: "Unsubscribed", bounced: "Address doesn't work", complained: "Marked as spam" };

export function People({ show, adding, setAdding }: { show: Show; adding: boolean; setAdding: (on: boolean) => void }) {
  const [tab, setTab] = useState<"on" | "off">("on"), [tag, setTag] = useState("");
  const [typed, setTyped] = useState(""), [asked, setAsked] = useState("");
  useEffect(() => { const h = window.setTimeout(() => setAsked(typed.trim()), 250); return () => clearTimeout(h); }, [typed]);
  const now = useQuery(api.mktPeople.list, { show: tab, ...(asked ? { text: asked } : {}), ...(tag ? { tag } : {}) });
  const last = useRef<List | undefined>(undefined);
  if (now) last.current = now;
  const got = now ?? last.current;
  const stop = useMutation(api.mktPeople.stop), remove = useMutation(api.mktPeople.remove);
  const [ask, confirmNode] = useConfirm();
  const [editing, setEditing] = useState<One | null>(null);
  const run = (f: Promise<unknown>, said: string) => void f.then(() => show(said), (e) => show(errLine(e)));
  const called = (p: One) => p.name || p.email;
  return (
    <>
      {got === undefined ? <Card label="Loading"><SkeletonRows n={5} /></Card> : !got.on && !got.off ? <div className="wp-tablecard glass"><EmptyState icon="user" title="Nobody on your list yet." body="Add people who asked to hear from you: at an event, on a form, or when you asked them. Everyone gets a link to stop in each email." actions={<Button variant="primary" icon="plus" onClick={() => setAdding(true)}>Add people</Button>} /></div> : (
        <>
          <div className="mk-bar"><Find value={typed} onChange={setTyped} label="Search people" />
            <PillTabs label="Which people" value={tab} onChange={setTab} items={[{ key: "on", label: "Getting emails", count: got.on }, { key: "off", label: "Not getting them", count: got.off }]} />
            {got.tags.length > 0 && <span className="mk-home"><Menu label="Tag" trigger={(p) => <button {...p} type="button" className="td-home"><span>{tag ? `#${tag}` : "Any tag"}</span><Icon name="chevron-down" size={14} /></button>}>
              <MenuItem checked={!tag} onSelect={() => setTag("")}>Any tag</MenuItem><hr className="sep" /><div className="nt-options">{got.tags.map((t) => <MenuItem key={t.name} checked={t.name === tag} onSelect={() => setTag(t.name)}>#{t.name} ({num(t.count)})</MenuItem>)}</div></Menu></span>}</div>
          {got.people.length ? <div className="mk-rows">{got.people.map((p) => (
            <div key={p._id} className="mk-row plain">
              <span style={{ minWidth: 0 }}><b>{called(p)}</b>{p.name && <p>{p.email}</p>}<span className="foot"><span>{p.how}, {day(p.consentAt)}</span>{p.tags.map((t) => <span key={t}>#{t}</span>)}</span></span>
              <span className="end">{p.status !== "on" && <StatusChip tone={p.status === "off" ? "neutral" : "danger"}>{OFF[p.status]}</StatusChip>}
                <Menu label={`Options for ${called(p)}`} align="end" trigger={(b) => <button {...b} type="button" className="nt-tool" aria-label={`Options for ${called(p)}`}><Icon name="more" size={16} /></button>}>
                  <MenuItem icon={<Icon name="edit" size={16} />} onSelect={() => setEditing(p)}>Name and tags</MenuItem>
                  {p.status === "on" && <MenuItem icon={<Icon name="close" size={16} />} onSelect={async () => { if (await ask({ title: `Stop emailing ${called(p)}?`, body: "For when they asked you to stop. Only they can turn it back on, from the link in an email you sent them.", yes: "Stop", danger: true })) run(stop({ contactId: p._id }), "They won't get any more."); }}>They asked to stop</MenuItem>}
                  <hr className="sep" /><MenuItem danger icon={<Icon name="trash" size={16} />} onSelect={async () => { if (await ask({ title: `Remove ${called(p)}?`, body: "They leave your list. If they had asked to stop, that's still remembered.", yes: "Remove", danger: true })) run(remove({ contactId: p._id }), "Removed."); }}>Remove</MenuItem>
                </Menu></span>
            </div>))}</div> : <p className="mk-none">{asked ? `Nobody found for “${asked}”.` : tab === "off" ? "Nobody has unsubscribed." : "Nobody here."}</p>}
          {got.found > got.people.length && <p className="mk-none">Showing {num(got.people.length)} of {num(got.found)}. Search to find someone else.</p>}
        </>
      )}
      {adding && <Add onClose={() => setAdding(false)} show={show} />}
      {editing && <Edit p={editing} onClose={() => setEditing(null)} show={show} />}
      {confirmNode}
    </>
  );
}

function Edit({ p, onClose, show }: { p: One; onClose: () => void; show: Show }) {
  const set = useMutation(api.mktPeople.set);
  const [name, setName] = useState(p.name), [tags, setTags] = useState(p.tags), [busy, setBusy] = useState(false);
  const go = async () => { setBusy(true); try { await set({ contactId: p._id, name, tags }); onClose(); } catch (e) { show(errLine(e)); setBusy(false); } };
  return <Modal onClose={onClose} label="Name and tags" width={440}><div className="mk-dlg"><DialogHeader eyebrow="Threads" title={p.email} onClose={onClose} /><TextField label="Name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} autoFocus /><TagField tags={tags} onChange={setTags} /><div className="dfoot"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => void go()}>Save</Button></div></div></Modal>;
}

const GROUP = 500; // as the server takes them (mktPeople.ts ADD_MAX)
function Add({ onClose, show }: { onClose: () => void; show: Show }) {
  const add = useMutation(api.mktPeople.add), { perms } = usePerms();
  const [from, setFrom] = useState<"paste" | "clients">("paste"), [typed, setTyped] = useState(""), [picked, setPicked] = useState<Map<string, Person>>(new Map());
  const [how, setHow] = useState(""), [tags, setTags] = useState<string[]>([]), [sure, setSure] = useState(false), [busy, setBusy] = useState(false), [err, setErr] = useState("");
  const read = useMemo(() => readPeople(typed), [typed]);
  const people = from === "paste" ? read.people : [...picked.values()];
  const go = async () => {
    setBusy(true); setErr("");
    const sum = { added: 0, already: 0, off: 0, bad: 0 };
    try {
      for (let i = 0; i < people.length; i += GROUP) { const r = await add({ people: people.slice(i, i + GROUP), how, sure, tags }); for (const k of ["added", "already", "off", "bad"] as const) sum[k] += r[k]; }
      show([`${num(sum.added)} added.`, sum.already ? `${num(sum.already)} already on your list.` : "", sum.off ? `${num(sum.off)} left off: they unsubscribed before, or their address doesn't work.` : ""].filter(Boolean).join(" "));
      onClose();
    } catch (e) { setErr(`${errLine(e)}${sum.added ? ` ${num(sum.added)} were added before that.` : ""}`); setBusy(false); }
  };
  return (
    <Modal onClose={onClose} label="Add people" width={560}>
      <form className="mk-dlg" onSubmit={(e) => { e.preventDefault(); if (!busy && people.length && how.trim() && sure) void go(); }}>
        <DialogHeader eyebrow="Threads" title="Add people" body="Only people who asked to hear from you. Emailing anyone else is against the email service's rules, and it can shut off your sending." onClose={onClose} />
        {perms.clients && <PillTabs label="Where from" value={from} onChange={setFrom} items={[{ key: "paste", label: "Type or paste" }, { key: "clients", label: "From your clients" }]} />}
        {from === "paste" ? <>
          <TextArea label="One person on each line" rows={6} value={typed} maxLength={400_000} onChange={(e) => setTyped(e.target.value)} placeholder={"Maya Brooks, maya@example.com\nsam@example.com"} autoFocus />
          {read.bad.length > 0 && <p className="mk-hint">{read.bad.length === 1 ? "One line has" : `${num(read.bad.length)} lines have`} no address we can use: {read.bad.slice(0, 3).join("; ")}{read.bad.length > 3 ? "…" : ""}</p>}
        </> : <FromClients picked={picked} setPicked={setPicked} />}
        <TextField label="How did they ask?" value={how} maxLength={200} onChange={(e) => setHow(e.target.value)} placeholder="Signed up at our open house" />
        <TagField tags={tags} onChange={setTags} label="Tags (optional)" />
        <Checkbox checked={sure} onChange={setSure} label="Each of these people said yes to news and offers by email." />
        {err && <p className="error" role="alert">{err}</p>}
        <div className="dfoot"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" loading={busy} disabled={!people.length || !how.trim() || !sure}>{people.length ? `Add ${num(people.length)} ${people.length === 1 ? "person" : "people"}` : "Add"}</Button></div>
      </form>
    </Modal>
  );
}

function FromClients({ picked, setPicked }: { picked: Map<string, Person>; setPicked: (m: Map<string, Person>) => void }) {
  const got = useQuery(api.mktPeople.fromClients, {});
  if (!got) return <SkeletonRows n={3} />;
  if (!got.length) return <p className="mk-none">Everyone on your client records is on this list already, or there's nobody yet.</p>;
  const flip = (p: (typeof got)[number]) => { const m = new Map(picked); if (!m.delete(p.email)) m.set(p.email, { email: p.email, name: p.name }); setPicked(m); };
  return <div className="mk-choices short" role="group" aria-label="People on your client records">{got.map((p) => <div key={p.email} className="mk-pick"><Checkbox checked={picked.has(p.email)} onChange={() => flip(p)} label={p.name || p.email} hint={[p.client, p.name ? p.email : ""].filter(Boolean).join(" · ")} /></div>)}</div>;
}
