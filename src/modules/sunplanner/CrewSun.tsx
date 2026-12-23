// C-168: Sun Planner for the crew. A view the team saved to a shoot they're booked on, opened just as it was saved: they
// can turn it, slide the hour and the day and press other spots on it, and nothing they do is kept.
import { useContext, useEffect, useRef } from "react";
import { useAction, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { linkProps } from "../../lib/router";
import { Sep, TopBar } from "../../shell/Shell";
import { useToast } from "../../ui/kit";
import { Button, ButtonLink, Card, Divider, EmptyState, ListRow, SectionHead, SkeletonRows } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { Ctx } from "../vendor/ctx";
import { MapRoom, MapView } from "./MapView";
import { dayWords } from "./day";
import { startOf, useOpening } from "./opening";
import { clockAt } from "./words";
import "./sun.css";

/** On the crew's Home, only when there's something to open. */
export function CrewSunCard() {
  const { biz } = useContext(Ctx), views = useQuery(api.vendorSun.views, biz ? { businessId: biz } : "skip");
  if (!views?.length) return null;
  return (
    <Card label="Sun and shadows" head={<SectionHead label="Sun and shadows" count={views.length} />}>
      {views.map((v, i) => <div key={v.id} className="wp-rowwrap">{i > 0 && <Divider />}<ListRow className="ilead" lead={{ icon: "cloud-sun" }} to={`/vendor/sun/${v.id}`} title={v.name} meta={[v.shoot?.name, `${dayWords(v.date)}, ${clockAt(v.minute)}`].filter(Boolean).join(" · ")} chevron /></div>)}
    </Card>
  );
}

export default function CrewSun({ viewId }: { viewId: string }) {
  const { biz } = useContext(Ctx), views = useQuery(api.vendorSun.views, biz ? { businessId: biz } : "skip"), area = useAction(api.vendorSun.area);
  const [toast, show] = useToast(), { now, busy, error, open, close } = useOpening<null>(), opened = useRef("");
  const v = views?.find((x) => x.id === viewId) ?? null, gone = !!views && !v;
  useEffect(() => {
    if (!v) { if (gone) { opened.current = ""; close(); } return; } // taken off the shoot while it's open: it closes
    const key = `${v.id}:${v.at}`; if (key === opened.current) return; // changed by the team while it's open: it opens again as it is now
    opened.current = key; void open(v.middle, true, () => area({ viewId: v.id, ...(biz ? { businessId: biz } : {}) }), (a) => startOf(v, a), null);
  }, [v, gone, open, close, area, biz]);
  return (
    <>
      <TopBar><a {...linkProps("/")}>Home</a><Sep /><span className="here">{v?.name ?? "Sun and shadows"}</span></TopBar>
      {now && v ? (
        <MapRoom>
          <MapView key={now.n} area={now.area} start={now.start} marks={v.shoot} title="The spot" show={show}
            lead={<div className="sun-view"><div className="sun-name"><b>{v.name}</b></div>{v.shoot && <span className="sun-for"><Icon name="clapper" size={14} />{v.shoot.name} · {dayWords(v.shoot.date)}</span>}</div>} />
        </MapRoom>
      ) : (
        <div className="wp-page sun-start">
          {gone ? <EmptyState icon="cloud-sun" title="This view isn't here." body="It was deleted, or you're not booked on its shoot." actions={<ButtonLink to="/">Home</ButtonLink>} />
            : error ? <div className="sun-wait" role="alert"><b>{error.text}</b><Button size="sm" onClick={error.again}>Try again</Button></div>
              : busy || !views ? <div className="sun-wait" role="status"><span className="wp-spin" aria-hidden /><b>Making the map</b><span>It can take up to about 30 seconds.</span></div> : <SkeletonRows n={3} />}
        </div>
      )}
      {toast}
    </>
  );
}
