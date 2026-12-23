// MT5 step 4: the numbers and dates on Settings › Plan, in words. No React here, so tests can read it.
export const money = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
export const dayOf = (t: number, now = Date.now()) => new Date(t).toLocaleDateString("en-US", { month: "long", day: "numeric", ...(new Date(t).getFullYear() !== new Date(now).getFullYear() && Math.abs(t - now) > 300 * 86_400_000 ? { year: "numeric" } : {}) });
export const daysLeft = (t: number, now = Date.now()) => { const n = Math.max(1, Math.ceil((t - now) / 86_400_000)); return n === 1 ? "1 day" : `${n} days`; };
const n = (x: number, one: string) => `${x} ${one}${x === 1 ? "" : "s"}`;
const size = (b: number) => (b >= 1e12 ? `${+(b / 1e12).toFixed(1)} TB` : b > 0 && b < 9.95e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e9)} GB`);
const hours = (s: number) => (s > 0 && s < 36_000 && s % 3600 ? (s / 3600).toFixed(1) : String(Math.round(s / 3600)));

type Use = {
  plan: { seats: number; mobile: number; desktop: number; web: number; bytes: number | null; seconds: number | null } | null;
  seats: { used: number; waiting: number }; used: { bytes: number; seconds: number };
};
/** "3 of 3 seats", who they are, and how full each bar is. A limit that isn't there is said as it is: just what's used. */
export function planUse({ plan, seats, used }: Use) {
  const team = Math.max(0, seats.used - seats.waiting - 1), full = !!plan && seats.used >= plan.seats && seats.used > 1;
  const list = ["You", ...(team ? [n(team, "team member")] : []), ...(seats.waiting ? [`${n(seats.waiting, "invite")} still waiting`] : [])];
  const who = list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list.at(-1)}.` : "Just you.";
  const part = (x: number, max: number | null | undefined) => (max ? x / max : 0);
  return {
    people: plan ? `${seats.used} of ${n(plan.seats, "seat")}` : n(seats.used, "person").replace("persons", "people"), peoplePart: part(seats.used, plan?.seats),
    who: full ? `${who} ${seats.waiting ? "Remove someone or cancel an invite" : "Remove someone"} to free a seat.` : who,
    video: plan?.bytes ? `${size(used.bytes)} of ${size(plan.bytes)}` : size(used.bytes), videoPart: part(used.bytes, plan?.bytes),
    hours: plan?.seconds ? `${hours(used.seconds)} of ${n(plan.seconds / 3600, "hour")}` : `${hours(used.seconds)} hours`, hoursPart: part(used.seconds, plan?.seconds),
    devices: plan ? `${n(plan.mobile, "mobile app")}, ${n(plan.desktop, "desktop app")} and ${n(plan.web, "browser")} at a time.` : "",
  };
}

type Notice = { stage: string; why: string | null; owner: boolean; failedAt: number | null; readOnlyAt: number | null; ownerName: string | null };
/** The line over every page (frame 6) and what its button does. */
export function noticeWords(x: Notice): { tone: "warn" | "danger"; title: string; body: string; act: "card" | "choose" | null } {
  if (!x.owner) return { tone: "danger", title: "WP is read-only for now.", body: `You can look and export, but not add or send. ${x.ownerName ?? "The owner"} can turn it back on.`, act: null };
  if (x.stage === "grace") return { tone: "warn", title: x.why === "card" ? "Your card didn't go through." : "You haven't chosen a plan yet.", body: `Everything still works. ${x.why === "card" ? "Update your card" : "Choose one"}${x.readOnlyAt && x.readOnlyAt > Date.now() ? ` by ${dayOf(x.readOnlyAt)}` : ""} to keep it that way.`, act: x.why === "card" ? "card" : "choose" };
  if (x.why === "card") return { tone: "danger", title: "WP is read-only.", body: `Your card hasn't gone through since ${x.failedAt ? dayOf(x.failedAt) : "last month"}. You can look and export, but not add or send. Clients can still sign what you sent, pay and download.`, act: "card" };
  return { tone: "danger", title: x.why === "trial" ? "Your free trial is over." : "Your plan has ended.", body: "Nothing was deleted. WP is read-only until you choose a plan.", act: "choose" };
}
/** "This wasn't saved." (frame 8) */
export function notSavedWords(x: Notice | null | undefined): { body: string; act: "card" | "choose" | null } {
  const copy = "Copy what you typed if you need it";
  if (!x || !x.owner) return { body: `WP is read-only for now. ${copy}. ${x?.ownerName ?? "The owner"} can turn it back on.`, act: null };
  return x.why === "card" ? { body: `WP is read-only until your card goes through. ${copy}, then update your card.`, act: "card" } : { body: `WP is read-only until you choose a plan. ${copy}, then choose one.`, act: "choose" };
}
