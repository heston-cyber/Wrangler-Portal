// MT5 step 1 (Heston, Dec 23: "a place to see all new login activity across all devices"): Settings › Security › Sign-in
// activity, on a client's and a vendor's account page too. No frame of its own: drawn from the kit, like the devices above it.
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import type { IconName } from "../../ui/Icon";
import { Button, Card, ListRow, SectionHead, Segmented, StatusChip } from "../../ui/wp";
import { useConfirm } from "../../ui/kit";
import { errText } from "../docs/pages/common";

type Line = FunctionReturnType<typeof api.signInLog.mine>["rows"][number];
const PAGE = 20;
const SILENT = "A device that didn't say which it is";
const STEP = { app: "Passed with the authenticator app", passkey: "Passed with Face ID, Touch ID or a passkey", recovery: "Passed with a recovery code" } as const;
const clock = (ms: number) => new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
export function whenText(ms: number, now = Date.now()) {
  const d = new Date(ms), day = (x: number) => new Date(new Date(x).setHours(0, 0, 0, 0)).getTime(), days = Math.round((day(now) - day(ms)) / 86_400_000);
  return `${days <= 0 ? "Today" : days === 1 ? "Yesterday" : d.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, ${clock(ms)}`;
}
/** When a line's tries happened: one time, or from the first to the last. */
const span = (r: Pick<Line, "at" | "since">) => (r.at - r.since < 60_000 ? whenText(r.at) : `${whenText(r.since)} to ${new Date(r.since).toDateString() === new Date(r.at).toDateString() ? clock(r.at) : whenText(r.at)}`);
const n = (r: Line) => (r.many ? `${(r.count ?? 1).toLocaleString("en-US")} or more` : String(r.count));
const phone = (device: string | null) => !!device && /iPhone|Android|iPad/.test(device);

/** What a line says: its title, what's under it, its icon and its chip. */
export function lineText(r: Line): { title: string; meta: string; icon: IconName; chip?: { tone: "success" | "warning"; text: string } } {
  const device = r.device ?? (r.naming ? null : SILENT), join = (...x: Array<string | number | null | undefined>) => x.filter(Boolean).join(" · ");
  switch (r.kind) {
    case "in":
      // The password was right and the second step hasn't come: the one line that says someone may know the password.
      if (r.step === "waiting") return { title: "Right password, no second step", meta: join(whenText(r.at), "They didn't get in. If that wasn't you, change your password"), icon: "lock", chip: { tone: "warning", text: "Not signed in" } };
      return { title: "Signed in", meta: join(whenText(r.at), device, r.step && STEP[r.step]), icon: phone(r.device) ? "phone" : "globe", chip: r.current ? { tone: "success", text: "This device" } : r.isNew ? { tone: "warning", text: "New device" } : undefined };
    case "wrong":
      return { title: r.count === 1 ? "Wrong password" : `Wrong password, ${n(r)} times`, meta: span(r), icon: "lock" };
    case "stepWrong":
      return { title: r.count === 1 ? "Wrong second step" : `Wrong second step, ${n(r)} times`, meta: join(span(r), "After the right password"), icon: "lock" };
    case "password":
      return { title: r.by === "reset" ? "Password reset with an emailed code" : "Password changed", meta: join(whenText(r.at), r.device, "Other devices were signed out"), icon: "lock" };
    case "email":
      return { title: "Email changed", meta: join(whenText(r.at), r.device, "Other devices were signed out"), icon: "mail" };
    case "out":
      if (r.by === "others") return { title: "Signed out everywhere else", meta: join(whenText(r.at), r.count && `${r.count} ${r.count === 1 ? "device" : "devices"}`), icon: "globe" };
      return { title: r.by === "device" ? "Signed out from another device" : r.by === "pins" ? "Signed out after too many wrong PINs" : "Signed out", meta: join(whenText(r.at), r.device ?? SILENT), icon: phone(r.device) ? "phone" : "globe" };
  }
}

export function ActivityCard({ show }: { show: (m: string) => void }) {
  const [whose, setWhose] = useState<"you" | "team">("you"), [limit, setLimit] = useState(PAGE);
  const mine = useQuery(api.signInLog.mine, { limit: whose === "you" ? limit : PAGE });
  const team = useQuery(api.signInLog.team, mine?.team && whose === "team" ? { limit } : "skip");
  const others = useMutation(api.signInLog.signOutOthers);
  const [ask, confirmNode] = useConfirm();
  const [busy, setBusy] = useState(false);
  const last = whose === "team" && mine?.team ? team : mine;
  const out = async () => {
    if (!(await ask({ title: "Sign out everywhere else?", body: "Every other phone, computer and browser will need your email and password to come back in. This one stays signed in.", yes: "Sign out" }))) return;
    setBusy(true);
    try { const { count, more } = await others({}); show(more ? "Signed out of every other device." : count ? `Signed out of ${count} other ${count === 1 ? "device" : "devices"}.` : "You weren't signed in anywhere else."); }
    catch (e) { show(errText(e)); } finally { setBusy(false); }
  };
  if (!mine) return null;
  return (
    <Card label="Sign-in activity" head={<SectionHead label="Sign-in activity" action={<Button size="sm" loading={busy} onClick={() => void out()}>Sign out everywhere else</Button>} />}>
      {mine.team && <div className="team-pad"><Segmented label="Whose sign-ins" value={whose} onChange={(k) => { setWhose(k); setLimit(PAGE); }} items={[{ key: "you", label: "You" }, { key: "team", label: "Your team" }]} /></div>}
      {whose === "team" && mine.team ? (team === undefined ? null : !team.rows.length
        ? <p className="wp-small secondary team-pad">{team.people ? "Your team's sign-ins to this business show here, from their next one on." : "When someone joins your team, their sign-ins to this business show here."}</p>
        : team.rows.map((r) => (
          <ListRow key={r._id} lead={{ icon: phone(r.device) ? "phone" : "globe" }} title={r.who} className="sia-row" meta={`${whenText(r.at)} · ${r.device ?? SILENT} · ${r.role}`} chip={r.isNew ? <StatusChip tone="warning">New device</StatusChip> : undefined} />
        ))) : !mine.rows.length
        ? <p className="wp-small secondary team-pad">Sign-ins, wrong passwords and sign-outs show here, from your next one on.</p>
        : mine.rows.map((r) => {
          const t = lineText(r);
          return <ListRow key={r._id} className="sia-row" lead={{ icon: t.icon }} title={t.title} meta={t.meta} chip={t.chip ? <StatusChip tone={t.chip.tone}>{t.chip.text}</StatusChip> : undefined} />;
        })}
      {last?.more ? <div className="team-pad"><Button size="sm" onClick={() => setLimit(limit + 50)}>Show earlier</Button></div> : null}
      <p className="wp-small secondary team-pad">{whose === "team" && mine.team ? "Kept for 90 days. You see when each person signed in to this business and on what, never their other businesses or their wrong passwords."
        : "Kept for 90 days. WP can't tell which device a wrong password came from. Don't recognize something? Change your password: it signs every other device out."}</p>
      {confirmNode}
    </Card>
  );
}
