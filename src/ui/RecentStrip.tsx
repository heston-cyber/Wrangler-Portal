// M5 (C-040): the recents strip on a section dashboard: a thin row that scrolls sideways, newest first. Hidden when empty.
import { linkProps } from "../lib/router";
import { useSectionRecent, type SectionKey } from "../lib/recent";
import { Icon } from "./Icon";

function ago(t: number, now = Date.now()) {
  const m = Math.round((now - t) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
}

export function RecentStrip({ section }: { section: SectionKey }) {
  const items = useSectionRecent(section);
  if (!items.length) return null;
  return (
    <nav className="rs" aria-label="Recently opened">
      <span className="rs-head">Recent</span>
      <div className="rs-row">
        {items.map((r) => (
          <a key={r.path} className="rs-chip" {...linkProps(r.path)} title={r.label}>
            <Icon name="clock" size={14} /><span className="rs-t">{r.label}</span><span className="rs-s">{ago(r.at)}</span>
          </a>
        ))}
      </div>
    </nav>
  );
}
