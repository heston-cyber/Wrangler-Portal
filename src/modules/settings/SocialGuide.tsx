// The setup guide for a business's own Meta and Google apps (MK4). The words follow Meta's and Google's own guides as they
// stood on Dec 22, 2026; their screens move, so each step names what to look for as well as where it is.
import { useState } from "react";
import { Button, DialogHeader, Segmented } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { Modal } from "../../ui/kit";
import { Address, type Account } from "./SocialSettings";

type On = Account["platform"];
const SITE: Record<On, { href: string; name: string }> = { instagram: { href: "https://developers.facebook.com/apps", name: "Meta for Developers" }, youtube: { href: "https://console.cloud.google.com", name: "Google Cloud" } };
const NEED: Record<On, string> = {
  instagram: "You need the Instagram account set to Business or Creator, and public. You also need a Facebook login, because Meta's developer site uses one. It takes about 20 minutes.",
  youtube: "You need the Google account that owns or manages the channel. It takes about 20 minutes.",
};
const STEPS: Record<On, { t: string; p: string; at?: "redirect" | "hooks" }[]> = {
  instagram: [
    { t: "Make the app", p: "On Meta for Developers, press Create App. Give it a name such as “Our marketing” and your email. For the use case, pick managing messaging and content on Instagram. If that isn't offered, pick Other, then Business." },
    { t: "Open Instagram's API setup", p: "On the app's dashboard, open Instagram, then API setup with Instagram login. The Instagram app ID and Instagram app secret are at the top. They aren't the same as the app ID under App settings." },
    { t: "Add your Instagram account", p: "Under Generate access tokens, press Add account and sign in to the Instagram account you post from." },
    { t: "Paste WP's address", p: "Under Set up Instagram business login, open the settings and paste this as the OAuth redirect URI.", at: "redirect" },
    { t: "Put the keys in WP", p: "Close this guide, press Keys or Connect on the Instagram card, and paste the app ID and secret." },
    { t: "Paste the two callback addresses", p: "They're beside the redirect address in Meta's form. WP shows them once the keys are saved.", at: "hooks" },
    { t: "Sign in", p: "Press Sign in with Instagram and leave every switch on. You can skip Meta's App Review: it's only for apps other people's accounts use." },
  ],
  youtube: [
    { t: "Make a project", p: "In Google Cloud, press New project and give it a name such as “Our marketing”." },
    { t: "Turn on YouTube", p: "Open APIs & Services, then Library. Search for YouTube Data API v3 and press Enable." },
    { t: "Set up the sign-in screen", p: "Open Google Auth Platform. Fill in the app's name and your email. For the audience, pick Internal if your channel's account is in your own Google Workspace. Otherwise pick External." },
    { t: "Publish the app", p: "If you picked External, press Publish app. An app left in Testing has to sign in again every 7 days." },
    { t: "Make the keys", p: "Under Clients, press Create client and pick Web application. Paste this under Authorized redirect URIs, then press Create. Google shows you the client ID and client secret.", at: "redirect" },
    { t: "Put the keys in WP", p: "Close this guide, press Keys or Connect on the YouTube card, and paste both." },
    { t: "Sign in", p: "Press Sign in with Google and pick the account, or the brand, that has the channel. If Google says it hasn't verified the app, press Advanced, then continue: it's your own app. Tick the YouTube box." },
  ],
};

export function SocialGuide({ at, accounts, onClose, back }: { at: On; accounts: Account[]; onClose: () => void; back: boolean }) {
  const [on, setOn] = useState<On>(at), a = accounts.find((x) => x.platform === on);
  return (
    <Modal onClose={onClose} label="Setup guide" width={620}>
      <div className="crm-dialog soc-guide">
        <DialogHeader title="Setup guide" body="Each business makes its own free app on each site, once. Keep this open in one window and the other site in another." onClose={onClose} />
        <Segmented value={on} onChange={setOn} label="Which account" items={[{ key: "instagram", label: "Instagram" }, { key: "youtube", label: "YouTube" }]} />
        <p>{NEED[on]}</p>
        <a className="btn sm" href={SITE[on].href} target="_blank" rel="noreferrer noopener"><Icon name="external" size={16} />Open {SITE[on].name}</a>
        <ol>
          {STEPS[on].map((s, i) => (
            <li key={s.t}><b className="no">{i + 1}</b><div><h3>{s.t}</h3><p>{s.p}</p>
              {s.at === "redirect" && a && <Address label="Redirect address" value={a.redirect} />}
              {s.at === "hooks" && a && "deauthorize" in a && a.deauthorize && <><Address label="Deauthorize callback URL" value={a.deauthorize} /><Address label="Data deletion request URL" value={a.deletion!} /></>}
            </div></li>
          ))}
        </ol>
        <p className="soc-note"><Icon name="lock" size={16} />Paste the secret only into WP. Never put it in an email or a chat.</p>
        <div className="dfoot"><Button variant="primary" onClick={onClose}>{back ? "Back to the steps" : "Done"}</Button></div>
      </div>
    </Modal>
  );
}
