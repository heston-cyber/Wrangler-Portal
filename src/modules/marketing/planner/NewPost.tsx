// A new post: from the Planner, or from a day on the Calendar (then it's set for that day).
import { useState } from "react";
import { useMutation } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { Button, DialogHeader, TextArea, TextField } from "../../../ui/wp";
import { Modal } from "../../../ui/kit";
import { errLine } from "../../../ui/hold";
import { navigate } from "../../../lib/router";
import { postHref, whenText } from "./parts";

export function NewPost({ day, time, onClose }: { day?: string; time?: string; onClose: () => void }) {
  const create = useMutation(api.posts.create);
  const [title, setTitle] = useState(""), [notes, setNotes] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  return (
    <Modal onClose={onClose} label="New post" width={480}>
      <form className="crm-dialog" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setError(null);
        try { navigate(postHref(await create({ title, ...(notes.trim() ? { notes } : {}), ...(day ? { day } : {}), ...(time ? { time } : {}) }))); } catch (x) { setError(errLine(x)); setBusy(false); }
      }}>
        <DialogHeader title="New post" body={day ? `It starts as an Idea for ${whenText({ day, time: time ?? null }, { weekday: true })}. You add the video and caption next.` : "It starts as an Idea. You add the video, caption and date next."} onClose={onClose} />
        <TextField label="What it's about" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Behind the scenes at the harbor" maxLength={120} autoFocus />
        <TextArea label="Notes (optional)" compact value={notes} onChange={(e) => setNotes(e.target.value)} hint="For your team. Never posted." maxLength={5000} />
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dfoot"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" loading={busy} disabled={!title.trim()}>Make it</Button></div>
      </form>
    </Modal>
  );
}
