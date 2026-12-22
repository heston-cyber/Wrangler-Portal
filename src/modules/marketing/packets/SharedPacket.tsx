// /pk/<token>: a packet's view-only page for a client, no account needed. The server decides what's on it
// (mktPackets.shared): the brand kit, videos by name and picture, published articles, links, files and words.
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import { useLinkWindow } from "../../../lib/linkWindow";
import { hostOf } from "../../../lib/marketing";
import { useToast } from "../../../ui/kit";
import { Card, EmptyState, ListRow, SkeletonRows } from "../../../ui/wp";
import { Icon } from "../../../ui/Icon";
import { copyText, sizeText } from "../shared/parts";

type Shared = NonNullable<FunctionReturnType<typeof api.mktPackets.shared>>;
type Of<K extends Shared["items"][number]["kind"]> = Extract<Shared["items"][number], { kind: K }>;
const web = (u: string) => (/^https?:\/\//i.test(u) ? u : `https://${u}`);

export default function SharedPacket({ token }: { token: string }) {
  const at = useLinkWindow();
  const p = useQuery(api.mktPackets.shared, { token, at });
  const [toast, show] = useToast();
  if (p === undefined) return <div className="cr-public"><SkeletonRows n={4} /></div>;
  if (p === null) return <div className="cr-public"><EmptyState icon="package" title="This link isn't working." body="It may have been turned off. Ask whoever sent it." /></div>;
  const of = <K extends Shared["items"][number]["kind"]>(kind: K) => p.items.filter((i) => i.kind === kind) as Of<K>[];
  const cuts = of("video"), files = of("file"), pics = files.filter((f) => f.picture && f.url), rest = files.filter((f) => !(f.picture && f.url)), links = [...of("link").map((l) => ({ ...l, sub: hostOf(l.url) })), ...of("article").map((a) => ({ ...a, sub: a.summary || hostOf(a.url) }))];
  return (
    <div className="cr-public mk-pub">
      <header className="cr-pubhead">{p.from && <span className="wp-eyebrow">{p.from}</span>}<h1 className="headline">{p.name}</h1>{p.about && <p className="about">{p.about}</p>}</header>
      {!p.items.length && <Card><EmptyState icon="package" title="Nothing here yet." body="Whoever sent this is still putting it together." /></Card>}
      {cuts.length > 0 && <Card label="Videos" head={<div className="cr-head"><b>Videos</b></div>}><div className="cr-pad mk-pubcuts">{cuts.map((v) => <figure key={v.id}>{v.picture ? <img src={v.picture} alt="" loading="lazy" /> : <span className="pic"><Icon name="video" size={24} /></span>}<figcaption>{v.title}</figcaption></figure>)}</div></Card>}
      {of("brandKit").map((k) => (
        <Card key={k.id} label={`${k.title} brand kit`} head={<div className="cr-head"><b>{k.title} brand kit</b>{k.colors.length > 0 && <span className="secondary wp-small">Tap a colour to copy its code.</span>}</div>}>
          <div className="cr-pad" style={{ display: "grid", gap: 16 }}>
            {k.logo && <div className="bk-logo dark"><img src={k.logo} alt={`${k.title} logo`} /></div>}
            {k.colors.length > 0 && <div className="bk-swatches">{k.colors.map((c, i) => <button key={i} type="button" className="bk-swatch" onClick={() => copyText(c.hex, show, `Copied ${c.hex}`)}><i style={{ background: c.hex }} />{c.hex}{c.name ? ` · ${c.name}` : ""}</button>)}</div>}
            {(k.fonts.heading || k.fonts.body) && <div>{k.fonts.heading && <p>Headings: <b>{k.fonts.heading}</b></p>}{k.fonts.body && <p>Body: <b>{k.fonts.body}</b></p>}</div>}
            {k.tone.length > 0 && <div className="bk-tones">{k.tone.map((t) => <span key={t} className="bk-tone on">{t}</span>)}</div>}
          </div>
          {k.links.map((l, i) => <ListRow key={i} lead={{ icon: "globe" }} title={<a href={web(l.url)} target="_blank" rel="noreferrer">{l.label || hostOf(web(l.url))}</a>} meta={hostOf(web(l.url))} />)}
        </Card>
      ))}
      {of("words").map((w) => <Card key={w.id} label={w.title} head={<div className="cr-head"><b>{w.title}</b><button type="button" className="btn sm ghost" onClick={() => copyText(w.text, show)}><Icon name="copy" size={16} />Copy</button></div>}><div className="cr-pad"><p className="mk-pubwords">{w.text}</p></div></Card>)}
      {links.length > 0 && <Card label="Links" head={<div className="cr-head"><b>Links</b></div>}>{links.map((l) => <ListRow key={l.id} lead={{ icon: l.kind === "article" ? "note" : "globe" }} title={<a href={web(l.url)} target="_blank" rel="noreferrer">{l.title}</a>} meta={l.sub} />)}</Card>}
      {files.length > 0 && <Card label="Files" head={<div className="cr-head"><b>Files</b></div>}>
        {pics.length > 0 && <div className="cr-pad"><div className="mk-pics big">{pics.map((f) => <figure key={f.id}><a href={f.url!} target="_blank" rel="noreferrer" title={f.title}><img src={f.url!} alt={f.title} loading="lazy" /></a></figure>)}</div></div>}
        {rest.map((f) => <ListRow key={f.id} lead={{ icon: "document" }} title={f.url ? <a href={f.url} target="_blank" rel="noreferrer">{f.title}</a> : f.title} meta={sizeText(f.size)} />)}
      </Card>}
      {toast}
    </div>
  );
}
