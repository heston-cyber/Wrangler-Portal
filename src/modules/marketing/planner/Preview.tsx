// About how a post will look on each platform: the picture or video and the words that go there. A guide, not the platform's
// own page.
import { useState } from "react";
import { captionFor, formatName, youtubeTitle, PLATFORM_NAMES, type Place, type Platform, type Words } from "../../../../convex/lib/posts";
import { DialogHeader, IconButton, Tabs } from "../../../ui/wp";
import { Modal } from "../../../ui/kit";
import { useMediaUrl } from "./MediaCard";
import { Mark, Pic, type Post } from "./parts";

export function Preview({ post, places, words, onClose }: { post: Post; places: Place[]; words: Words; onClose: () => void }) {
  const [tab, setTab] = useState<Platform | null>(places[0]?.platform ?? null), [i, setI] = useState(0), [more, setMore] = useState(false);
  const place = places.find((p) => p.platform === tab), list = post.mediaList, m = list[Math.min(i, list.length - 1)];
  const { url } = useMediaUrl(post._id, m);
  const text = place ? captionFor(words, place.platform) : words.caption;
  const tall = place && (place.format === "reel" || place.format === "story" || place.format === "short" || place.platform === "tiktok"), wide = place?.platform === "youtube" && place.format === "video";
  const cut = !more && text.length > 125;
  const poster = post.cover?.mediaId === m?.id ? post.cover?.url ?? m?.thumb : m?.thumb;
  return (
    <Modal onClose={onClose} label="Preview" width={440}>
      <div className="crm-dialog">
        <DialogHeader title="Preview" body="About how it will look. Each app draws it a little differently." onClose={onClose} />
        {places.length > 1 && <Tabs label="Platform" value={tab!} onChange={(p) => { setTab(p); setMore(false); }} items={places.map((p) => ({ key: p.platform, label: <span className="mkp-tab"><Mark platform={p.platform} />{PLATFORM_NAMES[p.platform]}</span> }))} />}
        <div className={`mkp-phone ${tall ? "tall" : wide ? "wide" : ""}`}>
          <div className="pic">
            {!m ? <Pic src={null} kind={null} /> : m.kind === "video" && url ? <video key={m.id} src={url} poster={poster ?? undefined} controls playsInline preload="metadata" /> : <Pic src={(m.kind === "photo" ? url : null) ?? m.thumb} kind={m.kind} />}
            {list.length > 1 && <span className="step"><IconButton icon="chevron-left" label="Before" bare disabled={i <= 0} onClick={() => setI(i - 1)} />{i + 1} / {list.length}<IconButton icon="chevron-right" label="Next" bare disabled={i >= list.length - 1} onClick={() => setI(i + 1)} /></span>}
          </div>
          {place?.platform === "youtube" && <strong>{youtubeTitle(words) || "No title yet"}</strong>}
          {place?.format === "story" ? <p className="hint">A Story has no caption.</p> : <p>{text ? (cut ? <>{[...text].slice(0, 125).join("")}… <button type="button" onClick={() => setMore(true)}>more</button></> : text) : <span className="hint">No caption yet</span>}</p>}
          {place && <span className="hint">{PLATFORM_NAMES[place.platform]} · {formatName(place)}</span>}
        </div>
      </div>
    </Modal>
  );
}
