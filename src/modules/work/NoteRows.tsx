// WP Notes (M1): a client's or a project's notes, on that page. Asked only for someone with Notes on (the pages check);
// the server refuses everyone else. Kept apart from Notes.tsx so those pages don't load the editor.
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { navigate } from "../../lib/router";
import { Button, Card, EmptyState, ListRow, SectionHead, SkeletonRows } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { errLine } from "../../ui/hold";
import { changedAt } from "../../lib/noteList";

export type Home = { clientId: string } | { projectId: string };

/** Starts a note already on this client or project, and opens it. */
export function useNewNote(show: (m: string) => void) {
  const create = useMutation(api.workNotes.create);
  const [busy, setBusy] = useState(false);
  const start = async (at: Partial<{ clientId: string; projectId: string; folder: string }> = {}) => {
    if (busy) return;
    setBusy(true);
    try { navigate(`/work/notes?note=${await create(at)}`); } catch (e) { show(errLine(e)); } finally { setBusy(false); }
  };
  return { start, busy };
}

export function LinkedNotes({ at, where, show }: { at: Home; where: string; show: (m: string) => void }) {
  const notes = useQuery(api.workNotes.linked, at);
  const add = useNewNote(show);
  if (notes === undefined) return <Card label="Loading"><SkeletonRows n={3} /></Card>;
  if (!notes.length) return <EmptyState icon="note" title={`No notes on ${where} yet.`} body="Start one here, or link a note to it from Notes." actions={<Button variant="primary" loading={add.busy} onClick={() => void add.start(at)}>New note</Button>} />;
  return (
    <Card label="Notes" head={<SectionHead label="Notes" count={notes.length} action={<Button size="sm" variant="ghost" icon="plus" loading={add.busy} onClick={() => void add.start(at)}>New note</Button>} />}>
      {notes.map((n) => (
        <ListRow key={n._id} to={`/work/notes?note=${n._id}`} lead={{ icon: "note" }} title={n.title || "Untitled"} chevron meta={n.snippet || undefined}
          trailing={<span className="nt-rowend">{n.private && <Icon name="lock" size={14} label="Only you see this note" />}{changedAt(n.updatedAt)}</span>} />
      ))}
    </Card>
  );
}
