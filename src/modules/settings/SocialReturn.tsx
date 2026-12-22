// Back from Instagram's or Google's own sign-in page (MK4): /connect/instagram and /connect/youtube. The code in the
// address is used once and taken off it at once, then Settings › Social posting says how it went. The reason a platform
// gives comes from outside (anyone can make this link), so only our own words are shown.
import { useEffect, useRef, useState } from "react";
import { useAction } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { PLATFORM_NAMES } from "../../../convex/lib/posts";
import { Button, Spinner } from "../../ui/wp";
import { navigate } from "../../lib/router";
import { errText } from "../docs/pages/common";
import { SettingsFrame, SetHead } from "./Frame";

export default function SocialReturn({ platform }: { platform: "instagram" | "youtube" }) {
  const finish = useAction(api.social.finish), once = useRef(false), name = PLATFORM_NAMES[platform];
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (once.current) return;
    once.current = true;
    const q = new URLSearchParams(location.search), code = q.get("code"), state = q.get("state");
    history.replaceState(null, "", location.pathname);
    if (!code || !state) { setError(q.get("error") === "access_denied" ? `You didn't let WP in on ${name}'s page, so nothing was connected.` : `${name} didn't finish the sign-in. Try again.`); return; }
    finish({ platform, code, state }).then(() => navigate(`/settings/social?connected=${platform}`), (e) => setError(errText(e)));
  }, [finish, name, platform]);
  return (
    <SettingsFrame section="social">
      <SetHead title={error ? `${name} isn't connected yet.` : `Connecting ${name}…`} />
      {error ? <div className="soc-back"><p className="error" role="alert">{error}</p><Button variant="primary" onClick={() => navigate("/settings/social")}>Back to Social posting</Button></div>
        : <p className="soc-back" role="status"><Spinner size={16} />This takes a few seconds.</p>}
    </SettingsFrame>
  );
}
