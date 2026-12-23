// C-168: the sun on a shoot's own page: its saved views, and Sun Planner opened on its place, day and call time.
import { useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { linkProps } from "../../lib/router";
import { Icon } from "../../ui/Icon";
import { ButtonLink, Card } from "../../ui/wp";
import { dayWords } from "./day";
import { clockAt } from "./words";

export function ShootSun({ shootId }: { shootId: string }) {
  const views = useQuery(api.sunPlanner.views, { shootId });
  return (
    <Card className="sp-card" label="Sun and shadows">
      <span className="wp-label">Sun and shadows</span>
      {views?.length === 0 && <p className="secondary">See where the shadows fall at this place on the shoot day. A view you save here opens for its booked crew too.</p>}
      {views?.map((v) => <a key={v.id} className="sp-gl" {...linkProps(`/production/sun?view=${v.id}`)}><Icon name="cloud-sun" size={20} /><b>{v.name}</b><span className="v">{dayWords(v.date).replace(/^\w+, /, "")}, {clockAt(v.minute)}</span><Icon name="chevron-right" size={14} /></a>)}
      <div><ButtonLink size="sm" icon="cloud-sun" iconEnd={false} to={`/production/sun?shoot=${shootId}`}>Open Sun Planner</ButtonLink></div>
    </Card>
  );
}
