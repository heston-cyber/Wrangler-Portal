// MT5 step 4 (frames 6 and 8): the line over every page when a business's plan needs its owner, and what someone reads when
// a save is refused because WP is read-only. Staff only; clients and vendors carry on as before.
import { useEffect, useRef, useState } from "react";
import { useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { inIphoneApp } from "../../lib/inApp";
import { onReadOnly } from "../../lib/place";
import { navigate, useLocation } from "../../lib/router";
import { Icon } from "../../ui/Icon";
import { Modal } from "../../ui/kit";
import { Button } from "../../ui/wp";
import { useStripePage } from "./Plan";
import { noticeWords, notSavedWords } from "./words";

const LABEL = { card: "Update card", choose: "Choose a plan" } as const;

export function PlanNotice() {
  const x = useQuery(api.wpBilling.notice, {}), s = useStripePage(), { path } = useLocation();
  const [refused, setRefused] = useState(false), closed = useRef(0);
  // One at a time, and not again for half a minute: a page that keeps trying to save by itself would bring it straight back.
  useEffect(() => onReadOnly(() => { if (Date.now() - closed.current > 30_000) setRefused(true); }), []);
  const close = () => { closed.current = Date.now(); setRefused(false); };
  const act = (what: "card" | "choose") => (what === "card" ? s.manage("card") : (close(), navigate("/settings/plan/choose")));
  const w = x ? noticeWords(x) : null, no = notSavedWords(x), app = inIphoneApp(); // (in the iPhone app it says so, with no way to pay: Plan.tsx)
  return (
    <>
      {w && !(w.act === "choose" && path.startsWith("/settings/plan")) && (
        <div className={`pl-notice ${w.tone}`} role="status">
          <Icon name="alert" size={20} plain />
          <span className="txt"><b>{w.title}</b><span>{w.body}</span>{s.err && !refused && <span className="error" role="alert">{s.err}</span>}</span>
          {w.act && !app && <Button size="sm" loading={s.busy === "card"} onClick={() => act(w.act!)}>{LABEL[w.act]}</Button>}
        </div>
      )}
      {refused && (
        <Modal onClose={close} label="This wasn't saved" width={440}>
          <div className="crm-dialog pl-dialog">
            <div className="dhead"><div><h2 className="headline">This wasn't saved.</h2><p className="caption">{no.body}</p></div></div>
            {s.err && <p className="error" role="alert">{s.err}</p>}
            <div className="dfoot"><button type="button" className="btn ghost" onClick={close}>Close</button>
              {no.act && !app && <Button variant="primary" loading={s.busy === "card"} onClick={() => act(no.act!)}>{LABEL[no.act]}</Button>}</div>
          </div>
        </Modal>
      )}
    </>
  );
}
