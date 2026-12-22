// MT4-D5 (Heston, Dec 22): a new business's starting limits, as its owner and team see them: a line in Settings › Business,
// and a note over the page on a day its email has run out. A business without starting limits sees neither.
import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { Icon } from "../ui/Icon";

export const gb = (bytes: number) => `${(bytes / 1e9).toFixed(bytes < 9.95e9 && bytes > 0 ? 1 : 0)} GB`;
export const hoursOf = (s: number) => (s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(s % 3600 ? 1 : 0)} hours`);
/** "12 of 50 emails today · 3.2 GB of 20 GB of video · 41 min of 3 hours of transcripts" */
export const limitsLine = (used: { emails: number; bytes: number; seconds: number }, max = { emails: 50, bytes: 20e9, seconds: 10_800 }) =>
  `${used.emails} of ${max.emails} emails today · ${gb(used.bytes)} of ${gb(max.bytes)} of video · ${hoursOf(used.seconds)} of ${hoursOf(max.seconds)} of transcripts`;

export function EmailLimitNote() {
  const l = useQuery(api.limits.mine, {});
  if (!l || l.used.emails < l.max.emails) return null;
  return (
    <div className="wp-page wp-invites"><p className="wp-limitnote" role="status"><Icon name="alert" size={16} plain /><span><b>Today's {l.max.emails} emails are used.</b> New businesses start with a daily limit. Emails you send now don't go out; sign-in codes, signed copies and receipts still do. It starts again at {resetsAt()}.</span></p></div>
  );
}
/** When the day's count starts again (midnight UTC, convex/lib/newLimits.ts), in the reader's own time. */
const resetsAt = () => { const d = new Date(); d.setUTCHours(24, 0, 0, 0); return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }); };

export function StartingLimits() {
  const l = useQuery(api.limits.mine, {});
  if (!l) return null;
  return (
    <section className="wp-biz glass wp-limits" aria-label="Starting limits">
      <span className="wp-eyebrow">Starting limits</span>
      <p className="wp-small">{limitsLine(l.used, l.max)}</p>
      <p className="wp-small secondary">Every new business starts with these. Reply to any email from WranglerPortal to have them lifted.</p>
    </section>
  );
}
