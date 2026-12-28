// The review page, laid out like Flask: breadcrumb bar, the picture with a floating note box,
// a Notes / Versions panel on the right, and the transport along the bottom.
// Frame-exact: every note is stored as integer frames from frame 0 of its version.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Icon, type IconSize } from "../../ui/Icon";
import { BrandImg } from "../../ui/BrandImg";
import { useAction, useConvex, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { frameTc, frameDuration, fpsValue, isValidTc, nominal, tcToFrames, type Fps } from "../../../convex/lib/frames";
import { DEMO } from "../../config";
import { linkProps, navigate } from "../../lib/router";
import { isVideoFile, useUploads } from "../../lib/uploads";
import { markersEdl } from "../../lib/edl";
import { enterPageFullscreen, enterVideoFullscreen, exitPageFullscreen, fullscreenElement, fullscreenMode, onFullscreenChange } from "../../lib/fullscreen";
import { clockText, projectLabel, statusChip, transcriptChip } from "../../lib/format";
import { useFrame, useFramePlayer, type FrameClock } from "./player/useFramePlayer";
import { Timeline, type Wave } from "./player/Timeline";
import { BRUSH_SIZES, COLORS, DrawingLayer, type Shape, type Tool } from "./player/Drawing";
import { captureAndUpload } from "./player/stills";
import { NotesList, defaultFilter, kindColor, type NoteFilter, type NoteRow } from "./notes/NotesPanel";
import { VersionsList } from "./notes/VersionsPanel";
import { AddToDelivery, deliveryWarning } from "../delivery/FromReview";
import { TranscriptList } from "./notes/TranscriptPanel";
import { canRecord, useVoiceRecorder } from "./voice/useVoiceRecorder";
import { mapWords, playedRange, pointersFrom, transcriptText, type Pointer, type VoiceWord } from "../../../convex/lib/voice";
import { secondsText } from "./notes/NotesPanel";
import { Sep, TopBar } from "../../shell/Shell";
import { inDesktopApp } from "../../lib/inApp";
import { Menu, MenuGroup, MenuItem, MenuSep, MenuSub, Modal, Spinner, useConfirm, useContextMenu, useIsNarrow, useToast } from "../../ui/kit";
import { revealInFinder } from "../../lib/finder";
import { Button, ButtonLink, DialogHeader, EmptyState } from "../../ui/wp";
import { FileName, copyText } from "./Register";
import { REGISTER_ON, shortTitleFrom } from "../../../convex/lib/register";
import { RenameVideo } from "./RenameVideo";
import { FinalBadge } from "./VideoRows";
import { ApproveFinal } from "./ApproveFinal";
import { useLibrarySettings } from "../../lib/details";
import { ShareDialog } from "./Share";
import { useShareArgs, useViewer } from "../../lib/viewer";
import { cameFrom } from "../../lib/trail";
import { canStreamToDisk, saveCut, savedText } from "../../lib/download";
import { makePoster } from "./player/poster";
import { useWatchBeat } from "./player/useWatchBeat";
import { ViewsChip, ViewsDialog } from "./Views";
import { RoundChip } from "./VideoRows";
import { useCanHover, useOverlayControls } from "./player/useOverlayControls";
import { Watermark } from "./player/Watermark";
import { useRoundGate } from "../projects/RoundGate";
import { usePerms } from "../../lib/teamAccess";
import { QUALITY_PREF_KEY, defaultQuality, noticeKey, noticeText, qualityOptions, switchTo, type QualityId } from "./player/quality";
import { errText } from "../../lib/errText";

/** "Original (1.2 GB)": the first choice in a download menu (Dec 9). A cut uploaded in the browser has no original here,
 *  only the biggest copy made of it, and says so ("2160p copy"). */
function originalLabel(d: { bytes: number | null; copy: number | null }) {
  if (d.copy) return `${d.copy}p copy`;
  const b = d.bytes ?? 0;
  return b > 0 ? `Original (${b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`})` : "Original";
}

/** C-201 (Heston, Dec 28): a cut sits under Review. The top bar shows the path you clicked instead when there is one. */
const CUT_PLACE = <><a {...linkProps("/review/overview")}>Review</a><Sep /><a {...linkProps("/review/library")}>All cuts</a><Sep /></>;

export default function VideoPage({ videoId, versionNumber, noteId }: { videoId: Id<"videos">; versionNumber: number | null; noteId: string | null }) {
  const viewer = useViewer();
  const shareArgs = useShareArgs();
  const data = useQuery(api.library.video, { videoId, ...shareArgs });
  const markOpened = useMutation(api.library.markOpened);
  const touch = useMutation(api.shares.touch);
  useEffect(() => {
    if (viewer.can === "owner") void markOpened({ videoId }).catch(() => {});
    else if (viewer.share) void touch({ token: viewer.share.token, passcode: viewer.share.passcode, kind: "viewed", videoId, guestName: viewer.share.guestName, guestKey: viewer.share.guestKey }).catch(() => {});
  }, [videoId, markOpened, touch, viewer.can, viewer.share]);
  if (data === undefined) return <><TopBar>{viewer.can === "owner" ? CUT_PLACE : <span className="secondary">Loading…</span>}</TopBar><div className="content" /></>;
  if (data === null) {
    return (
      <>
        <TopBar>{viewer.can === "owner" ? CUT_PLACE : <a {...linkProps(viewer.home)}>Home</a>}</TopBar>
        <div className="wp-page"><EmptyState icon="video" title="This video doesn't exist any more." actions={<ButtonLink to={viewer.can === "owner" ? "/review/library" : viewer.home}>{viewer.can === "owner" ? "All cuts" : "Back"}</ButtonLink>} /></div>
      </>
    );
  }
  const versions = data.versions;
  const version = (versionNumber && versions.find((x) => x.number === versionNumber)) || versions[versions.length - 1] || null;
  return <ReviewView data={data} version={version} noteId={noteId} key={version?._id ?? "none"} />;
}

type VideoData = NonNullable<FunctionReturnType<typeof api.library.video>>;
type Version = VideoData["versions"][number];
type TimeMode = "tc" | "frames" | "clock";

// Range in and out marks: an editor's bracket with a chevron pointing into the range ("Out" is "in" mirrored).
function InOutIcon({ side, size = 16 }: { side: "in" | "out"; size?: IconSize }) {
  return <Icon name={side === "in" ? "range-in" : "range-out"} size={size} />;
}

// Re-renders only its own children on every frame, not the whole page.
function AtFrame({ clock, children }: { clock: FrameClock; children: (frame: number) => React.ReactNode }) {
  const frame = useFrame(clock);
  return <>{children(frame)}</>;
}

// Largest box of the picture's shape that fits the space (on phones: the width, capped at a share of the screen height,
// `tall`: 60% normally, less while the note box or the drawing tools are open, so they fit under the pinned picture).
function useFit(aspect: number, narrow: boolean, tall = 0.6) {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const W = el.clientWidth;
      const H = narrow ? Math.round(window.innerHeight * tall) : el.clientHeight;
      let w = W, h = W / aspect;
      if (h > H) { h = H; w = H * aspect; }
      setBox({ w: Math.max(0, Math.floor(w)), h: Math.max(0, Math.floor(h)) });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [aspect, narrow, tall]);
  return [ref, box] as const;
}

function readPref<T extends string>(key: string, fallback: T): T {
  try { return (localStorage.getItem(key) as T) || fallback; } catch { return fallback; }
}
function writePref(key: string, v: string) { try { localStorage.setItem(key, v); } catch { /* private mode */ } }
const readFlag = (key: string) => !!key && readPref<string>(key, "") === "1";
const writeFlag = (key: string) => { if (key) writePref(key, "1"); };

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];
// iPhone, iPad (iPadOS reports itself as a Mac with touch).
const IOS = typeof navigator !== "undefined" && (/iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));
// ?noscrub in the address plays the way an iPhone does (no downloaded scrub copy), for testing on a computer.
const NO_SCRUB = IOS || (typeof location !== "undefined" && new URLSearchParams(location.search).has("noscrub"));

function ReviewView({ data, version, noteId }: { data: VideoData; version: Version | null; noteId: string | null }) {
  const convex = useConvex();
  const narrow = useIsNarrow();
  const viewer = useViewer();
  const shareArgs = useShareArgs();
  const owner = viewer.can === "owner";
  const canComment = viewer.can !== "view";
  const uploads = useUploads(data._id);
  // Phase 2 Part A: "Round n of N" for the owner and the client (not guests); the client's last-included notice.
  const isLatest = !!version && version.number === data.versions[data.versions.length - 1]?.number;
  const showRound = !!version && data.roundsIncluded !== null && (owner || viewer.kind === "client");
  const lastKey = version ? `wp.lastround.${version._id}` : "";
  const [lastSeen, setLastSeen] = useState(() => readFlag(lastKey));
  const lastNotice = !owner && viewer.kind === "client" && isLatest && !!version && version.number === data.roundsIncluded && !lastSeen;
  const notes = useQuery(api.notes.forVersion, version ? { versionId: version._id, ...shareArgs } : "skip") as NoteRow[] | undefined;
  const wave = useQuery(api.waveforms.forVersion, version ? { versionId: version._id, ...shareArgs } : "skip") as Wave | undefined;
  // Client approval (Phase 1): the owner sees who approved which version; a signed-in client sees their own.
  const approvals = useQuery(api.approvals.forVideo, owner || viewer.kind === "client" ? { videoId: data._id, ...shareArgs } : "skip");
  const approveIt = useMutation(api.approvals.approve);
  const [approving, setApproving] = useState(false);
  const verApprovals = (approvals ?? []).filter((a) => a.versionNumber === version?.number);
  const myApproval = viewer.kind === "client" ? verApprovals.find((a) => a.mine) ?? null : null;
  const [sharedNotes, setSharedNotes] = useState(() => readFlag("wr.shareNotes")); // the owner's Shared switch on the note box
  const [composerOpen, setComposerOpen] = useState(true); // the note box folds down to a pill (Heston, Oct 23); open on every load
  const createNote = useMutation(api.notes.create);
  const reportFrameCount = useMutation(api.library.reportFrameCount);
  const retryCopy = useMutation(api.library.retryCopy);
  const [toast, showToast] = useToast();
  const [openCtx, ctxMenu] = useContextMenu(); // Nov 2: right-click "Reveal in Finder" on the breadcrumb
  const [uploadVersion, roundGate] = useRoundGate();

  const fps: Fps = useMemo(() => ({ num: version?.fpsNum ?? 24000, den: version?.fpsDen ?? 1001 }), [version?.fpsNum, version?.fpsDen]);
  const startTc = version?.startTimecode ?? "01:00:00:00";
  const tc = useCallback((f: number) => frameTc(f, startTc, fps), [startTc, fps]);
  const startFrames = useMemo(() => { try { return tcToFrames(startTc, nominal(fps)); } catch { return 0; } }, [startTc, fps]);
  // Dec 9 (Heston): a timecode on this version's clock (or a plain frame number) typed when moving a note → its frame.
  const fromTc = useCallback((text: string): number | null => {
    const s = text.trim();
    if (/^\d{1,8}$/.test(s)) return Number(s);
    if (!isValidTc(s)) return null;
    try { const f = tcToFrames(s, nominal(fps)) - startFrames; return f >= 0 ? f : null; } catch { return null; }
  }, [fps, startFrames]);

  // Source: Bunny's 1080p MP4 copy by default (full quality, exact frames); its stream as the fallback.
  // A review render (R3, source "file") plays the render itself from Bunny Storage; its 360p scrub copy is the fallback.
  const isFile = version?.source === "file";
  const fileUrl = isFile ? version?.fileUrl ?? null : null;
  const scrubHls = isFile ? version?.scrub?.hls ?? null : null;
  const mp4H = !version ? 0 : isFile ? (fileUrl ? version.height ?? 1080 : 0) : Math.max(0, ...version.mp4Heights.filter((h) => h <= 2160));
  const hasStream = !isFile || !!scrubHls;
  // A version whose 1080p file failed before opens on the stream (remembered per browser; see the fallback below).
  // (Renamed Oct 22: flags saved by a false error on the iPhone are ignored.)
  const streamOnlyKey = version ? `wr.streamOnly2.${version.bunnyGuid || version._id}` : "";
  // Nov 4 (Heston): versions made since then list only 1080p and, when there is one, 4K; 1080p plays by default and a
  // viewer's own 4K choice (one key per browser) wins. Older versions keep the menu and picture below (see player/quality.ts).
  const qOptions = useMemo(() => qualityOptions(version?.media.quality), [version?.media.quality]);
  const [qPick, setQPick] = useState<QualityId | null>(() => defaultQuality(qOptions, readPref(QUALITY_PREF_KEY, "")));
  const qPicked = qOptions.find((o) => o.id === qPick) ?? null;
  const chose = useRef(false); // the viewer picked in this visit: the default never takes over again
  const [quality, setQuality] = useState<"file" | "stream">(() => ((qPicked || mp4H) && !(version?.streamOnly && !isFile) && !readFlag(streamOnlyKey) ? "file" : "stream"));
  const ready = version?.status === "ready";
  // C8: the owner's browser makes a version's preview picture the first time it opens it (once per version).
  const posterTried = useRef<string | null>(null);
  useEffect(() => {
    if (!owner || !version || !ready || !version.needsPoster || posterTried.current === version._id) return;
    posterTried.current = version._id;
    void makePoster(convex, version._id, version).catch(() => null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [owner, version?._id, ready, version?.needsPoster]);
  // One quiet retry of the full file before falling back (see the error handler below).
  const [retryN, setRetryN] = useState(0);
  const fallbackSrc = !version ? null : isFile ? scrubHls : version.media.hls; // the 360p copy, or the stream
  const src = !version || !ready ? null
    : qPicked ? (quality === "stream" && fallbackSrc ? fallbackSrc : isFile && retryN ? `${qPicked.url}#retry${retryN}` : qPicked.url)
    : isFile ? (quality === "stream" && scrubHls ? scrubHls : fileUrl && retryN ? `${fileUrl}#retry${retryN}` : fileUrl)
    : quality === "file" && mp4H ? version.media.mp4[mp4H] : version.media.hls;
  // Scrub copy: the best MP4 copy up to 720p that fits (80 MB on computers, 30 MB on phones), downloaded once the video is ready.
  // New uploads have only 360p (800 kbps, about 6 MB a minute) and 1080p (Bunny library setting, Oct 21).
  // A review render's scrub copy comes from the scrub library a few minutes after it plays; it's picked up when it lands.
  const scrubMp4 = isFile ? version?.scrub?.mp4 ?? null : null;
  const scrubCopies = useMemo(() => {
    if (!version || !ready) return undefined;
    const maxBytes = (narrow ? 30 : 80) * 1_000_000;
    // iPhones and iPads: no downloaded scrub copy. A second video there never got past its index and slowed the main
    // one down (Oct 22 phone tests); the full render alone jumps in about 0.4 s on the iPhone, so dragging uses it.
    if (NO_SCRUB) return undefined;
    if (isFile) return scrubMp4 ? { urls: [scrubMp4], maxBytes } : undefined;
    const hs = [...version.mp4Heights].filter((h) => h <= 720).sort((a, b) => b - a);
    return { urls: hs.map((h) => version.media.mp4[h]).filter(Boolean), maxBytes };
  }, [version, ready, narrow, isFile, scrubMp4]);
  const player = useFramePlayer(src, fps, version?.frameCountExact ? version.frameCount : null, scrubCopies);
  // Phones (Oct 28, Heston): the keyboard covered the note box. While the box has focus on a narrow screen, the pinned
  // picture lets go (CSS .typing) and the box is scrolled into the part of the screen the keyboard leaves.
  // Only when the keyboard opens (the viewport shrinks), never on the viewer's own scrolling: a scroll listener here
  // fought the user and the page couldn't be scrolled back up (Oct 28, Heston's phone).
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    if (!typing || !narrow) return;
    const vv = window.visualViewport;
    let lastH = vv?.height ?? window.innerHeight;
    // Heston (Oct 28): put the timeline at the very top, so the tags, ruler, waveform and the note box all sit above the keyboard.
    const show = () => {
      if (document.activeElement !== textRef.current) return;
      const timeline = rootRef.current?.querySelector<HTMLElement>(".transport");
      (timeline ?? textRef.current)?.scrollIntoView({ block: "start", behavior: "smooth" });
    };
    const onResize = () => { const h = vv?.height ?? window.innerHeight; if (h < lastH - 80) show(); lastH = h; };
    const t1 = setTimeout(show, 150), t2 = setTimeout(show, 500);
    vv?.addEventListener("resize", onResize);
    return () => { clearTimeout(t1); clearTimeout(t2); vv?.removeEventListener("resize", onResize); };
  }, [typing, narrow]);
  // C9: clients and guests report how much they watch (owners don't).
  useWatchBeat(version && ready ? version._id : null, player.videoRef, viewer.share ?? undefined, !owner);
  const frameCount = player.frameCount ?? version?.frameCount ?? 0;

  // If the 1080p file fails, switch to the stream at the same frame and carry on.
  // Found Oct 21: Chrome 155 couldn't decode some audio packets in Bunny's 1080p MP4 of a 2048×858 upload
  // (13.5 s, 19.9 s…), every time, while the stream of the same version played straight through.
  // The switch is saved on the version too, so every device (phone, other computers) opens it on the stream from then on.
  // Playback problems are logged (owner-only) so ones on devices Claude can't reach can still be diagnosed.
  const logPlayback = useMutation(api.player.log);
  const markFileFailed = useMutation(api.player.fileFailed);
  const resumeAt = useRef<{ f: number; play: boolean } | null>(null);
  const retried = useRef<string | null>(null);
  useEffect(() => {
    if (!player.errorCode || !version) return;
    const d = player.errorDetail.current;
    void logPlayback({ versionId: version._id, kind: "error", code: player.errorCode, msg: d?.msg, t: d?.t, src: quality, ua: navigator.userAgent, ...shareArgs }).catch(() => {});
    if (quality !== "file" || !hasStream) return;
    resumeAt.current = { f: player.clock.get(), play: !!d?.playing };
    // A review render gets one quiet retry first: a phone dropping a big file's connection isn't a broken file.
    if (isFile && retried.current !== version._id) {
      retried.current = version._id;
      void logPlayback({ versionId: version._id, kind: "retry", t: d?.t, src: "file", ua: navigator.userAgent, ...shareArgs }).catch(() => {});
      setRetryN((n) => n + 1);
      return;
    }
    writeFlag(streamOnlyKey);
    // A review render's fallback is only 360p, so other devices keep trying the full file. (Nov 4: so do they when it
    // was a 4K copy that failed here; the 1080p copy may still play there.)
    if (!isFile && qPicked?.id !== "4k") void markFileFailed({ versionId: version._id, code: player.errorCode ?? undefined, ...shareArgs }).catch(() => {});
    void logPlayback({ versionId: version._id, kind: "fallback", t: d?.t, src: "stream", ua: navigator.userAgent, ...shareArgs }).catch(() => {});
    setQuality("stream");
    const what = !qPicked ? null : isFile ? (qPicked.id === "4k" ? `${qPicked.label} render` : "1080p copy") : `${qPicked.label} file`;
    showToast(isFile
      ? `The ${what ?? "full-size render"} hit a playback error here, so this version switched to its 360p copy. Same frames.`
      : `The ${what ?? "1080p file"} hit a playback error here, so this version switched to the stream. Same frames.`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player.errorCode]);
  // Nov 4: picking 1080p or 4K in the cog keeps the frame (and keeps playing), the way the fallback above does.
  const chooseQuality = (id: QualityId) => {
    chose.current = true;
    writePref(QUALITY_PREF_KEY, id);
    if (id === qPick && quality === "file") return;
    resumeAt.current = { f: player.clock.get(), play: player.playing };
    setRetryN(0);
    setQPick(id);
    setQuality("file");
  };
  // When a copy becomes ready (a 4K render's 1080p copy), the default takes over only while the video is paused at its
  // very start, never mid-play; a viewer's own choice stays.
  const qKey = qOptions.map((o) => o.id).join();
  useEffect(() => {
    const next = switchTo({ options: qOptions, current: qPick, pref: readPref(QUALITY_PREF_KEY, ""), chose: chose.current, playing: player.playing, frame: player.clock.get() });
    if (next) setQPick(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qKey, player.playing]);
  // Clients and guests: playing 1080p while a 4K is there gets a small note for a few seconds when playback starts,
  // once per version per browser.
  const qNotice = owner ? null : noticeText(qOptions);
  const [noticeOn, setNoticeOn] = useState(false);
  const noticeDone = useRef(false);
  useEffect(() => {
    if (!player.playing || !qNotice || !version || quality !== "file" || qPick !== "1080" || noticeDone.current) return;
    noticeDone.current = true;
    if (readFlag(noticeKey(version._id))) return;
    writeFlag(noticeKey(version._id));
    setNoticeOn(true);
  }, [player.playing, qNotice, version, quality, qPick]);
  useEffect(() => { if (!noticeOn) return; const t = setTimeout(() => setNoticeOn(false), 5000); return () => clearTimeout(t); }, [noticeOn]);
  useEffect(() => {
    if (!player.ready || resumeAt.current === null) return;
    const { f, play } = resumeAt.current;
    resumeAt.current = null;
    void player.seekToFrame(f).then(() => { if (play) void player.play(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player.ready]);
  // The first drag on each version is logged with the scrub copy's state, so phones that don't scrub can be diagnosed.
  const scrubLogged = useRef<string | null>(null);
  const logScrub = () => {
    if (!version || scrubLogged.current === version._id) return;
    scrubLogged.current = version._id;
    void logPlayback({ versionId: version._id, kind: "scrub", msg: JSON.stringify(player.proxyStatus()).slice(0, 300), src: quality, ua: navigator.userAgent, ...shareArgs }).catch(() => {});
  };
  // Jumps that needed correcting get logged every few seconds (at most 5 per batch).
  useEffect(() => {
    if (!version) return;
    const id = setInterval(() => {
      const r = player.seekReports.current.splice(0);
      if (!r.length) return;
      void logPlayback({ versionId: version._id, kind: "seek", msg: JSON.stringify(r.slice(-5)).slice(0, 300), src: quality, ua: navigator.userAgent, ...shareArgs }).catch(() => {});
    }, 5000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version?._id, quality]);
  // Long stalls while playing (over 4 s of "waiting") get logged too.
  useEffect(() => {
    const v = player.videoRef.current;
    if (!v || !version) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const clear = () => { if (timer) { clearTimeout(timer); timer = null; } };
    const onWaiting = () => {
      clear();
      if (v.paused) return;
      timer = setTimeout(() => { void logPlayback({ versionId: version._id, kind: "stall", t: v.currentTime, src: quality, ua: navigator.userAgent, ...shareArgs }).catch(() => {}); }, 4000);
    };
    v.addEventListener("waiting", onWaiting);
    ["playing", "pause", "seeked", "emptied"].forEach((e) => v.addEventListener(e, clear));
    return () => { clear(); v.removeEventListener("waiting", onWaiting); ["playing", "pause", "seeked", "emptied"].forEach((e) => v.removeEventListener(e, clear)); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version?._id, quality]);

  useEffect(() => {
    const est = player.estimatedFrameCount;
    if (version && !version.frameCountExact && est && est !== version.frameCount) void reportFrameCount({ versionId: version._id, frameCount: est, ...shareArgs });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player.estimatedFrameCount, version, reportFrameCount]);

  // Panel, transport and view state
  // View-only links (C3): no notes at all; the panel opens on the transcript instead.
  const noNotes = viewer.can === "view";
  const firstTab: "notes" | "transcript" = noNotes ? "transcript" : "notes";
  const [panel, setPanel] = useState<"notes" | "versions" | "transcript" | null>(() => (noNotes ? null : window.innerWidth <= 820 ? firstTab : readPref<string>("wr.panel", "notes") === "none" ? null : firstTab));
  const [filter, setFilter] = useState<NoteFilter>(defaultFilter);
  const [timeMode, setTimeMode] = useState<TimeMode>(() => readPref<TimeMode>("wr.timeMode", "tc"));
  const [rate, setRate] = useState(1);
  const [muted, setMuted] = useState(false);
  const [showDrawings, setShowDrawings] = useState(true);
  // The page is full screen (not set on iPhones, where Apple's player takes over instead).
  const [fs, setFs] = useState(() => fullscreenElement() === document.documentElement);
  useEffect(() => onFullscreenChange(() => setFs(fullscreenElement() === document.documentElement)), []);
  // Leaving the video page while full screen: come back out.
  useEffect(() => () => { if (fullscreenElement()) void exitPageFullscreen().catch(() => {}); }, []);
  const [focusId, setFocusId] = useState<string | null>(noteId);
  const [focusTick, setFocusTick] = useState(0);
  const [dialog, setDialog] = useState<null | "rename" | "starttc" | "keys" | "register" | "final" | "share" | "views">(null);
  const { role } = usePerms(); // Phase 5e: an Editor has no share links (the server refuses them)
  const covering = useQuery(api.shares.coveringVideo, owner && role !== "editor" ? { videoId: data._id } : "skip");
  const libSettings = useLibrarySettings();
  const rootRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Composer state
  const [sel, setSel] = useState<{ a: number; b: number } | null>(null);
  const [hl, setHl] = useState<{ a: number; b: number } | null>(null); // the range of the note you jumped to
  const [whole, setWhole] = useState(false);
  const [drawing, setDrawing] = useState(false);
  // Nov 25 (Heston): with a mouse, the play, settings, sound and full-screen buttons sit in a glass box on the picture
  // that shows on hover (useOverlayControls). Phones, iPads and narrow windows keep them under the picture.
  const canHover = useCanHover();
  const overlay = canHover && !narrow;
  const ov = useOverlayControls(player.playing);
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState(COLORS[0]);
  const [brush, setBrush] = useState<number>(() => { const w = Number(readPref("wr.brush", "0.006")); return BRUSH_SIZES.some((b) => b.w === w) ? w : 0.006; });
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [drawFrame, setDrawFrame] = useState<number | null>(null);
  const [text, setText] = useState("");
  const [posting, setPosting] = useState(false);
  const playAfterPost = useRef(false); // space pressed while a note was still saving
  const textRef = useRef<HTMLTextAreaElement>(null);

  // Voice notes (Phase 3)
  const voice = useVoiceRecorder(player.clock);
  type VoiceDraft = { storageId: Id<"_storage">; mime: string; durationMs: number; language?: string; played: boolean; words: VoiceWord[]; pointers: Pointer[]; audioUrl: string };
  const [voiceDraft, setVoiceDraft] = useState<VoiceDraft | null>(null);
  const [voiceBusy, setVoiceBusy] = useState<string | null>(null);
  const shapeTimes = useRef<number[]>([]); // ms into the recording each shape was finished; -1 = before recording
  const recStart = useRef<number | null>(null);
  const mutedBefore = useRef(false);
  const uploadUrl = useMutation(api.notes.voiceUploadUrl);
  const discardVoice = useMutation(api.notes.discardVoice);

  const savedDrawings = useMemo(
    () => (notes ?? [])
      .filter((n) => n.drawing && Array.isArray((n.drawing as { shapes?: unknown }).shapes) && (n.drawFrame ?? n.inFrame) !== undefined)
      .map((n) => ({ frame: (n.drawFrame ?? n.inFrame) as number, shapes: (n.drawing as { shapes: Shape[] }).shapes })),
    [notes],
  );
  const aspect = version?.width && version?.height ? version.width / version.height : 16 / 9;
  // C-021 (Dec 19, Heston's phone): a tall (9:16) picture pinned at 60% left no room under it for the drawing tools and
  // the note bar. While the note box is open the picture gets 45% of the screen, while drawing 35%.
  const [wrapRef, box] = useFit(aspect, narrow && !fs, drawing ? 0.35 : composerOpen && canComment ? 0.45 : 0.6);

  useEffect(() => { const v = player.videoRef.current; if (v) v.playbackRate = rate; }, [rate, player.videoRef, src]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { player.setSound(!muted); }, [muted, src]);

  // Grow the note box with its text.
  useLayoutEffect(() => {
    const t = textRef.current;
    if (!t) return;
    t.style.height = "auto";
    t.style.height = Math.min(160, Math.max(34, t.scrollHeight)) + "px";
  }, [text]);

  const jump = useCallback((n: NoteRow) => {
    setFocusId(n._id);
    setFocusTick((t) => t + 1);
    if (n.inFrame !== undefined) void player.seekToFrame(n.inFrame);
    setHl(n.kind === "range" ? { a: n.inFrame!, b: n.outFrame! } : null);
  }, [player]);

  // A note's mark on the bar was clicked: open the Notes tab, make sure the note is listed, then jump to it.
  const pick = (id: string) => {
    const n = (notes ?? []).find((x) => x._id === id);
    if (!n) return;
    setPanel("notes");
    if (!filter.kinds[n.kind] || (filter.status !== "all" && filter.status !== n.status)) setFilter(defaultFilter);
    jump(n);
  };

  // Opened from a link to one note (?note=…): jump to it once the video is ready.
  const jumped = useRef(false);
  useEffect(() => {
    if (jumped.current || !noteId || !notes || !player.ready) return;
    const n = notes.find((x) => x._id === noteId);
    if (n) { jumped.current = true; setPanel("notes"); jump(n); }
  }, [noteId, notes, player.ready, jump]);

  const onShapes = (s: Shape[]) => {
    if (shapes.length === 0 && s.length > 0) setDrawFrame(player.clock.get());
    if (s.length === 0) setDrawFrame(null);
    const t = recStart.current !== null ? Math.round(performance.now() - recStart.current) : -1;
    shapeTimes.current = s.map((_, i) => (i < shapeTimes.current.length ? shapeTimes.current[i] : t));
    setShapes(s);
  };

  // Voice: start recording (the video is muted while you talk), then on stop: upload, transcribe, pin words to
  // frames, grab a still for each pointing word with what was drawn by then, and leave a draft to check and post.
  async function startVoice() {
    if (!version || !ready || voice.state !== "idle" || voiceBusy) return;
    mutedBefore.current = muted;
    setMuted(true);
    shapeTimes.current = shapeTimes.current.map(() => -1);
    if (await voice.start()) recStart.current = voice.startedAt() ?? performance.now();
    else setMuted(mutedBefore.current);
  }
  async function stopVoice() {
    const rec = await voice.stop();
    recStart.current = null;
    setMuted(mutedBefore.current);
    if (!rec || !version) return;
    if (rec.durationMs < 600) { showToast("That was too short to keep."); return; }
    const v = player.videoRef.current!;
    try {
      player.pause();
      setVoiceBusy("Uploading");
      const url = await uploadUrl({ versionId: version._id, ...shareArgs });
      const up = await fetch(url, { method: "POST", headers: { "Content-Type": rec.mime.split(";")[0] }, body: rec.blob });
      if (!up.ok) throw new Error("The recording didn't upload.");
      const { storageId } = (await up.json()) as { storageId: Id<"_storage"> };
      setVoiceBusy("Transcribing");
      const res = await convex.action(api.transcribe.voiceWords, { storageId, mime: rec.mime, versionId: version._id, ...shareArgs });
      const words = mapWords(res.words, rec.frames);
      const pointers = pointersFrom(words);
      const range = playedRange(rec.frames);
      if (pointers.length) {
        setVoiceBusy("Saving stills");
        for (const p of pointers) {
          try {
            await player.seekToFrame(p.f);
            const drawn = shapes.filter((_, i) => (shapeTimes.current[i] ?? -1) <= p.s);
            p.still = await captureAndUpload(convex, v, drawn, undefined, { versionId: version._id, ...shareArgs });
          } catch { /* a missing still isn't fatal */ }
        }
      }
      await player.seekToFrame(range ? range.a : rec.frames[0][1]);
      if (range && !sel && !whole) setSel(range);
      const said = transcriptText(words);
      setText((t) => (t.trim() ? `${t.trim()} ${said}` : said));
      setVoiceDraft({ storageId, mime: rec.mime, durationMs: rec.durationMs, language: res.language ?? undefined, played: !!range, words, pointers, audioUrl: URL.createObjectURL(rec.blob) });
      if (!words.length) showToast("No words came through. You can still post the recording.");
    } catch (e) {
      showToast("Voice note didn't work: " + errText(e));
    } finally {
      setVoiceBusy(null);
    }
  }
  async function dropVoiceDraft() {
    if (!voiceDraft) return;
    const d = voiceDraft;
    setVoiceDraft(null);
    URL.revokeObjectURL(d.audioUrl);
    setText("");
    await discardVoice({ storageId: d.storageId, ...(version ? { versionId: version._id } : {}), ...shareArgs }).catch(() => null);
  }
  const setIn = () => { const f = player.clock.get(); setWhole(false); setSel((s) => ({ a: f, b: s && s.b >= f ? s.b : f })); };
  const setOut = () => { const f = player.clock.get(); setWhole(false); setSel((s) => ({ a: s && s.a <= f ? s.a : f, b: f })); };

  async function post() {
    if (!version || posting || !ready) return;
    if (!text.trim() && shapes.length === 0 && !voiceDraft) { textRef.current?.focus(); return; }
    // Let go of the note box straight away, so Space plays the video instead of typing a space.
    textRef.current?.blur();
    playAfterPost.current = false;
    setPosting(true);
    const v = player.videoRef.current!;
    try {
      const here = await player.settle();
      const kind = whole ? "general" : sel ? "range" : "frame";
      const inFrame = kind === "range" ? sel!.a : kind === "frame" ? (shapes.length && drawFrame !== null ? drawFrame : here) : undefined;
      const outFrame = kind === "range" ? sel!.b : undefined;
      let still: string | undefined, stillIn: string | undefined, stillOut: string | undefined;
      let stillProblem = false;
      const who = { versionId: version._id, ...shareArgs };
      try {
        if (shapes.length && drawFrame !== null) {
          await player.seekToFrame(drawFrame);
          still = await captureAndUpload(convex, v, shapes, undefined, who);
        }
        if (kind === "frame" && !still) {
          await player.seekToFrame(inFrame!);
          still = await captureAndUpload(convex, v, [], undefined, who);
        }
        if (kind === "range") {
          await player.seekToFrame(inFrame!);
          stillIn = await captureAndUpload(convex, v, [], undefined, who);
          await player.seekToFrame(outFrame!);
          stillOut = await captureAndUpload(convex, v, [], undefined, who);
          if (!still) still = stillIn;
        }
      } catch {
        stillProblem = true;
      }
      const id = await createNote({
        versionId: version._id, kind, inFrame, outFrame,
        drawFrame: shapes.length && drawFrame !== null ? drawFrame : undefined,
        text, drawing: shapes.length ? { shapes } : undefined, still, stillIn, stillOut,
        voice: voiceDraft ? {
          storageId: voiceDraft.storageId, mime: voiceDraft.mime, durationMs: voiceDraft.durationMs, language: voiceDraft.language,
          played: voiceDraft.played, words: voiceDraft.words, pointers: voiceDraft.pointers,
        } : undefined,
        shared: owner ? sharedNotes : undefined,
        ...shareArgs,
      });
      await player.seekToFrame(kind === "range" ? inFrame! : here);
      setText(""); setShapes([]); setDrawFrame(null); setDrawing(false); setSel(null); setWhole(false);
      if (voiceDraft) URL.revokeObjectURL(voiceDraft.audioUrl);
      setVoiceDraft(null); shapeTimes.current = [];
      setFocusId(id); setPanel((p) => p ?? "notes");
      showToast(stillProblem ? "Note added, but the still couldn't be saved." : "Note added");
      if (playAfterPost.current) player.play();
    } catch (e) {
      showToast("Couldn't add the note: " + errText(e));
    } finally {
      setPosting(false);
    }
  }

  // Keyboard, like Resolve. Off while typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [contenteditable]")) {
        if (e.key === "Escape") t.blur();
        return;
      }
      if (document.querySelector(".backdrop, .menu")) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const n = nominal(fps);
      const k = e.key.toLowerCase();
      if ((k === " " || k === "k") && posting) { e.preventDefault(); playAfterPost.current = !playAfterPost.current; }
      else if (k === " " || k === "k") { e.preventDefault(); player.toggle(); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); void player.step(e.shiftKey ? -n : -1); }
      else if (e.key === "ArrowRight") { e.preventDefault(); void player.step(e.shiftKey ? n : 1); }
      else if (k === "j") { e.preventDefault(); void player.step(-n); }
      else if (k === "l") { e.preventDefault(); player.play(); }
      else if (k === "i" && canComment) { e.preventDefault(); setIn(); }
      else if (k === "o" && canComment) { e.preventDefault(); setOut(); }
      else if (k === "x") { e.preventDefault(); setSel(null); }
      else if (k === "d" && canComment) { e.preventDefault(); player.pause(); setDrawing((d) => !d); }
      else if (k === "f") { e.preventDefault(); toggleFullscreen(); }
      else if (e.key === "?") { e.preventDefault(); setDialog("keys"); }
      else if (e.key === "Escape") { if (drawing) setDrawing(false); else if (sel) setSel(null); else setHl(null); }
      else if (e.key === "Home") { e.preventDefault(); void player.seekToFrame(0); }
      else if (e.key === "End") { e.preventDefault(); void player.seekToFrame(frameCount - 1); }
      else if (e.key === "Enter" && canComment) { e.preventDefault(); player.pause(); if (!composerOpen) setComposerOpen(true); setTimeout(() => textRef.current?.focus(), 0); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Full screen: the page shows just the picture and the play bar (computers, iPads, Android);
  // on iPhones, Apple's own player, the only full screen Safari allows there (see lib/fullscreen).
  function toggleFullscreen() {
    if (fullscreenElement()) { void exitPageFullscreen().catch(() => {}); return; }
    const v = player.videoRef.current;
    const mode = fullscreenMode(v);
    if (mode === "page") { void enterPageFullscreen().catch(() => showToast("Full screen didn't open.")); return; }
    if (mode === "video" && v && ready) {
      try { if (enterVideoFullscreen(v)) return; } catch { /* not loaded far enough yet */ }
    }
    showToast(!ready ? "Full screen works once the video has loaded." : mode === "none" ? "Full screen isn't available in this browser." : "Full screen didn't open. Try again in a moment.");
  }

  function downloadEdl() {
    if (!version || !notes) return;
    const edl = markersEdl(`${data.title} v${version.number}`, notes, startTc, fps);
    const blob = new Blob([edl], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${data.title.replace(/[^\w\- ]+/g, "").trim() || "markers"}_v${version.number}_markers.edl`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    showToast("Markers downloaded. In Resolve: right-click the timeline in the Media Pool › Timelines › Import › Timeline Markers from EDL");
  }

  const newVersion = () => fileRef.current?.click();
  // M6 (Mac parity for C-060): the cut's ⋯ menu also moves it to another project, copies its link and deletes it (red, last).
  const libOv = useQuery(api.library.overview, owner ? {} : "skip");
  const moveVideo = useMutation(api.library.moveVideo);
  const deleteVideo = useMutation(api.library.deleteVideo);
  const [confirmDel, confirmDelNode] = useConfirm();
  // Dec 22 (one file, no copies): Delivery points at this video's cuts, so taking one away takes it off the client's page.
  const delivered = useQuery(api.delivery.cuts, owner ? { videoIds: [data._id] } : "skip");
  const inDelivery = delivered?.shown ?? [];
  const [deliver, setDeliver] = useState<{ number: number | null } | null>(null);
  const moveTo = async (projectId: Id<"projects">, name: string) => {
    if (inDelivery.length && !(await confirmDel({ title: `Move to ${name}?`, body: deliveryWarning(inDelivery, "moving")!, yes: "Move" }))) return;
    try { await moveVideo({ videoId: data._id, projectId }); showToast(`Moved to ${name}`); } catch (e) { showToast(errText(e)); }
  };
  const deleteCut = async () => {
    const ok = await confirmDel({ title: `Delete ${data.title}?`, body: `Its ${data.versions.length === 1 ? "version" : `${data.versions.length} versions`} and notes are deleted, with their drawings, recordings and transcripts. Files in Dropbox aren't touched.${inDelivery.length ? ` ${deliveryWarning(inDelivery)}` : ""} This can't be undone.`, yes: "Delete video" });
    if (!ok) return;
    const back = cameFrom() ?? (data.project ? `/projects/${data.project._id}` : "/review");
    try { await deleteVideo({ videoId: data._id }); navigate(back); } catch (e) { showToast(errText(e)); }
  };
  // Download (C3; full resolution since D152): the render itself, or the master from Dropbox, when the share allows it
  // (the owner always may). Review fix H1: the link is made per click by a server check, never sent with the page.
  const downloadLink = useAction(api.library.downloadLink);
  const canDownload = !!version?.download && (owner || viewer.downloads);
  // A plain link to another domain only plays the file, so it's fetched and saved here (lib/download), with progress.
  const [dl, setDl] = useState<{ pct: number } | null>(null);
  // Dec 9 (Heston): Original, or the 1080p copy when there is one (version.download.hd).
  async function downloadFile(quality: "original" | "1080p" = "original") {
    if (!version?.download || dl) return;
    const v = version;
    const hd = quality === "1080p";
    const pick = hd ? { quality } : {};
    const name = hd ? v.download!.name.replace(/\.[A-Za-z0-9]{2,5}$/, "_1080p.mp4") : v.download!.name;
    const bytes = hd ? null : v.download!.bytes ?? null;
    let got: { url: string } | null = null;
    const progress = (p: { done: number; total: number }) => setDl({ pct: p.total ? Math.round((100 * p.done) / p.total) : 0 });
    setDl({ pct: 0 });
    try {
      const r = await saveCut({
        get: async (how) => { const l = await downloadLink({ versionId: v._id as Id<"versions">, ...shareArgs, ...pick, ...how }); got = l.fallback ? null : l; return l; },
        name, bytes, onProgress: progress, ask: confirmDel,
      });
      if (!r) return;
      showToast(savedText(r));
    } catch (e) {
      const g = got as { url: string } | null;
      // (With no save box the tab was already tried, and a tab opened this long after the tap would be blocked.)
      if (g?.url && canStreamToDisk()) { window.open(g.url, "_blank", "noopener"); showToast("Opened the file in a new tab; save it from there."); }
      else showToast(`${errText(e, "Download didn't work.")}${!hd && v.download!.hd && !g?.url ? " The 1080p copy is in the same menu." : ""}`);
    } finally {
      setDl(null);
    }
  }
  const setPanelPref = (p: "notes" | "versions" | "transcript" | null) => { setPanel(p); writePref("wr.panel", p ? "notes" : "none"); };
  const openPanel = () => setPanelPref(panel ? null : firstTab);
  const endFrame = Math.max(0, frameCount - 1);
  const timeText = (f: number) => timeMode === "frames" ? `${f}` : timeMode === "clock" ? clockText(f * frameDuration(fps)) : tc(f);
  const openCount = (notes ?? []).filter((n) => n.status === "open").length;
  const st = version ? statusChip(version.status, version.encodeProgress, isFile) : null;
  const tr = version?.status === "ready" ? transcriptChip(version.transcript) : null;

  // The timeline box (Altar II card pattern: red label, bold value, grey detail boxes).
  // Along the bottom on desktop (like Flask); right under the picture on phones.
  const cycleTime = () => { const m: TimeMode = timeMode === "tc" ? "frames" : timeMode === "frames" ? "clock" : "tc"; setTimeMode(m); writePref("wr.timeMode", m); };
  const shownTime = (f: number) => (timeMode === "frames" ? `Fr ${f}` : timeText(f));
  const playButton = <button className="play" onClick={() => player.toggle()} disabled={!ready} aria-label={player.playing ? "Pause (Space)" : "Play (Space)"}>{player.playing ? <Icon name="pause" size={16} /> : <Icon name="play" size={16} />}</button>;
  // One cog for speed, picture quality, drawings and shortcuts (Heston, Oct 23).
  const settingsMenu = (
    <Menu side="top" align="center" label="Playback settings" trigger={(p) => <button {...p} className={`icon-btn${rate !== 1 ? " on" : ""}`} aria-label="Playback settings" title={`Settings · ${rate}×`}><Icon name="settings" size={16} /></button>}>
      <MenuGroup label="Speed" heading="Speed" value={`${rate}×`}>
        {SPEEDS.map((s) => <MenuItem key={s} keepOpen checked={rate === s} onSelect={() => setRate(s)}>{s}×</MenuItem>)}
      </MenuGroup>
      <MenuSep />
      <MenuGroup label="Picture" heading="Picture">
        {qOptions.length > 0 && qOptions.map((o) => <MenuItem key={o.id} checked={quality === "file" && qPick === o.id} onSelect={() => chooseQuality(o.id)}>{o.label}</MenuItem>)}
        {qOptions.length === 0 && mp4H > 0 && <MenuItem checked={quality === "file" || (isFile && !scrubHls)} onSelect={() => setQuality("file")}>{isFile ? `The render, ${mp4H}p (exact frames)` : `${mp4H}p file (exact frames)`}</MenuItem>}
        {qOptions.length === 0 && hasStream && <MenuItem checked={quality === "stream" && !(isFile && !scrubHls)} onSelect={() => setQuality("stream")}>{isFile ? "Small copy, 360p (slow connections)" : player.streamTop ? `Stream, ${player.streamTop}p (highest; frames approximate)` : version?.height && version.height > mp4H ? `Stream, up to ${version.height}p (adapts to connection)` : "Stream (adapts to connection)"}</MenuItem>}
      </MenuGroup>
      <MenuSep />
      {!noNotes && <MenuItem checked={showDrawings} onSelect={() => setShowDrawings(!showDrawings)}>Show note drawings</MenuItem>}
      <MenuItem icon={<Icon name="keyboard" size={16} />} kbd="?" onSelect={() => setDialog("keys")}>Keyboard shortcuts</MenuItem>
    </Menu>
  );
  const speedMenu = settingsMenu, viewMenu = null;
  const fsButton = (
    <button className="icon-btn fsbtn" onClick={toggleFullscreen} disabled={!ready} aria-label={fs ? "Exit full screen (F)" : "Full screen (F)"} title={fs ? "Exit full screen (F)" : "Full screen (F)"}>
      {fs ? <Icon name="fullscreen-exit" size={16} /> : <Icon name="fullscreen" size={16} />}
    </button>
  );
  const muteButton = <button className="icon-btn" onClick={() => setMuted(!muted)} aria-label={muted ? "Unmute" : "Mute"} title={muted ? "Unmute" : "Mute"}>{muted ? <Icon name="volume-off" size={16} /> : <Icon name="volume" size={16} />}</button>;
  // The glass box on the picture (desktop): hidden until the mouse is over the video, and never while drawing.
  const controlBox = overlay && ready && !drawing ? (
    <div className="vctl" role="toolbar" aria-label="Playback controls" {...ov.box}>
      {playButton}{settingsMenu}{muteButton}{fsButton}
    </div>
  ) : null;
  // On phones the drawing tools sit in the pinned block, under the play bar, so they never scroll behind it (C-021).
  const drawbar = (
                <div className="drawbar" role="toolbar" aria-label="Drawing tools">
                  {([["pen", <Icon name="brush" size={16} key="p" />, "Pen"], ["arrow", <Icon name="arrow-up-right" size={16} key="a" />, "Arrow"], ["box", <Icon name="box" size={16} key="b" />, "Box"], ["ellipse", <Icon name="circle" size={16} key="e" />, "Circle"]] as const).map(([t, icon, name]) => (
                    <button key={t} className={`icon-btn${tool === t ? " on" : ""}`} onClick={() => setTool(t)} aria-label={name} title={name}>{icon}</button>
                  ))}
                  <span className="vr" />
                  {COLORS.map((c) => <button key={c} className={`sw${color === c ? " on" : ""}`} style={{ background: c }} onClick={() => setColor(c)} aria-label={`Colour ${c}`} />)}
                  <span className="vr" />
                  {BRUSH_SIZES.map((b) => (
                    <button key={b.name} className={`icon-btn szbtn${brush === b.w ? " on" : ""}`} onClick={() => { setBrush(b.w); writePref("wr.brush", String(b.w)); }} aria-label={`Brush size: ${b.name}`} title={`Brush size: ${b.name}`}>
                      <i style={{ width: b.dot, height: b.dot }} />
                    </button>
                  ))}
                  <span className="vr" />
                  <button className="icon-btn" disabled={!shapes.length} onClick={() => onShapes(shapes.slice(0, -1))} aria-label="Undo" title="Undo"><Icon name="undo" size={16} /></button>
                  <button className="icon-btn" disabled={!shapes.length} onClick={() => onShapes([])} aria-label="Clear drawing" title="Clear"><Icon name="close" size={16} /></button>
                  <button className="btn sm" onClick={() => setDrawing(false)}><Icon name="check" size={14} />Done</button>
                </div>
  );
  const transportBar = (
    <div className="transport rect">
      {(!narrow || fs) && <div className="thead3">
        <span className="tleft">
          <button className="rbold jump" onClick={cycleTime} title="Switch between timecode, frames and minutes">
            <AtFrame clock={player.clock}>{(f) => <>{timeMode === "frames" ? `Fr ${f}` : timeText(f)}</>}</AtFrame>
          </button>
          <span className="rtags">
            <AtFrame clock={player.clock}>{(f) => <span className="rtag">{timeMode === "frames" ? tc(f) : `Fr ${f}`}</span>}</AtFrame>
            <span className="rtag hide-xs">End {timeMode === "frames" ? endFrame : timeText(endFrame)}</span>
          </span>
        </span>
        <span className="tcenter">
          {!overlay && <>{playButton}{settingsMenu}{muteButton}{fsButton}</>}
        </span>
        <span className="tright">
          <span className="rlabel hide-sm">Timeline{version ? ` · v${version.number}` : ""} · {fpsValue(fps).toFixed(3)} fps</span>
        </span>
      </div>}
      {ready ? (
        <Timeline
          clock={player.clock}
          frameCount={frameCount || 1}
          nom={nominal(fps)}
          startFrames={startFrames}
          fps={fps}
          wave={wave}
          compact={narrow}
          notes={noNotes ? [] : (notes ?? []).map((n) => ({ id: n._id, kind: n.kind, inFrame: n.inFrame, outFrame: n.outFrame, status: n.status, text: n.text }))}
          sel={sel}
          highlight={hl}
          activeId={focusId}
          onPick={pick}
          onScrub={(f, first) => { if (first) { setFocusId(null); setHl(null); logScrub(); } player.scrubTo(f, first); }}
          onSeek={(f) => { void player.endScrub(f); }}
          onSelect={(a, b) => { setWhole(false); setSel({ a, b }); }}
          label={tc}
        />
      ) : null}
    </div>
  );

  // Nov 2 (Heston): "Reveal in Finder": this version's render in Dropbox (else its project's folder), the project's
  // folder, or the Wrangler Review folder for Projects. It copies the path for Finder's ⌘⇧G (lib/finder.ts).
  const versionPath = (version as { dropboxPath?: string | null } | null)?.dropboxPath ?? data.projectFolder ?? null;
  // C-201: the crumbs are the path you clicked now, so all three are on the video's name.
  const revealRow = (label: string, inApp: string | null, what: string) => <MenuItem icon={<Icon name="folder" size={16} />} onSelect={() => void revealInFinder(inApp, showToast, what)}>{label}</MenuItem>;
  const revealMenu = (e: React.MouseEvent) => openCtx(e, <>{revealRow("Reveal in Finder", versionPath, "this video")}{data.project && data.projectFolder && revealRow("Reveal the project's folder", data.projectFolder, "this project's folder")}{revealRow("Reveal the Wrangler Review folder", "/", "the Wrangler Review folder")}</>, "Reveal in Finder");
  return (
    <div className={`review${fs ? " fs" : ""}${typing && narrow ? " typing" : ""}`} ref={rootRef}>
      <TopBar right={
        <>
          {showRound && <span className="hide-sm" style={{ display: "contents" }}><RoundChip n={version!.number} of={data.roundsIncluded!} /></span>}
          {owner && <span className="hide-sm" style={{ display: "contents" }}><ViewsChip videoId={data._id} onOpen={() => setDialog("views")} /></span>}
          {owner && <button className={`btn sm${covering?.some((s) => s.state === "on") ? " on" : ""}`} onClick={() => setDialog("share")} title={covering?.length ? `Shared: ${covering.filter((s) => s.state === "on").length} live ${covering.filter((s) => s.state === "on").length === 1 ? "link" : "links"}` : "Share this video"}><Icon name="share" size={16} /><span className="hide-sm">Share</span></button>}
          {owner && <button className="btn sm hide-sm" onClick={downloadEdl} disabled={!notes?.length} title="Download the notes as Resolve markers (EDL)"><Icon name="download" size={16} />Resolve markers</button>}
          {viewer.kind === "client" && version && (viewer.canApprove || myApproval) && (myApproval
            ? <Button size="sm" disabled title={`You approved v${version.number}`}><Icon name="check" size={16} />Approved</Button>
            : <Button variant="primary" size="sm" onClick={() => setApproving(true)}>Approve v{version.number}</Button>)}
          {!owner && canDownload && !version?.download?.hd && <button className="btn sm" onClick={() => void downloadFile()} disabled={!!dl} title="Download this version">{dl ? <Spinner /> : <Icon name="download" size={16} />}<span className="hide-sm">{dl ? (dl.pct ? `${dl.pct}%` : "Downloading…") : "Download"}</span></button>}
          {!owner && canDownload && version?.download?.hd && (
            <Menu label="Download" trigger={(p) => <button {...p} className="btn sm" disabled={!!dl} title="Download this version">{dl ? <Spinner /> : <Icon name="download" size={16} />}<span className="hide-sm">{dl ? (dl.pct ? `${dl.pct}%` : "Downloading…") : "Download"}</span></button>}>
              <MenuItem icon={<Icon name="download" size={16} />} onSelect={() => void downloadFile("original")}>{originalLabel(version.download)}</MenuItem>
              <MenuItem icon={<Icon name="download" size={16} />} onSelect={() => void downloadFile("1080p")}>1080p</MenuItem>
            </Menu>
          )}
          {!noNotes && <button className={`icon-btn md hide-sm${panel ? " on" : ""}`} onClick={openPanel} aria-label={panel ? "Hide panel" : "Show panel"} title={panel ? "Hide panel" : "Show panel"}><Icon name="panel-right" size={16} /></button>}
        </>
      }>
        <a {...linkProps(viewer.home)} aria-label="Home" className="hide-sm" style={{ display: "flex" }}><BrandImg name="wordmark" className="logo" alt={viewer.from ?? "Home"} logo={viewer.logo} /></a><Sep />
        {owner ? CUT_PLACE : data.project && <><a className="hide-sm" {...linkProps(viewer.home)}>{projectLabel(data.project)}</a><Sep /></>}
        {REGISTER_ON && data.number && <span className="chip num mono hide-sm" title="Register number">{String(data.number).padStart(5, "0")}</span>}
        <span className="here" onContextMenu={owner ? revealMenu : undefined}>{data.title}</span>
        <FinalBadge final={data.final} />
        {owner && verApprovals.length > 0 && <span className="wp-status success hide-sm" title={verApprovals.map((a) => `${a.name} · ${new Date(a.at).toLocaleString()}`).join("\n")}>Approved by {verApprovals.map((a) => a.name).join(", ")} · v{version!.number}</span>}
        {myApproval && <span className="wp-status success hide-sm" title={new Date(myApproval.at).toLocaleString()}>Approved by you · {new Date(myApproval.at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span>}
        {version && (noNotes ? <span className="chip" title="Version">v{version.number}</span> : <button className="chip" onClick={() => setPanel("versions")} title="Versions">v{version.number}{data.versions.length > 1 ? ` of ${data.versions.length}` : ""}</button>)}
        {st && <span className={`chip ${st.tone}`}>{st.busy && <Spinner />}{st.text}</span>}
        {tr?.busy && <span className="chip warn"><Spinner />{tr.text}</span>}
        {owner && dl && <span className="chip"><Spinner />{dl.pct ? `Downloading ${dl.pct}%` : "Downloading…"}</span>}
        {!owner && viewer.can === "view" && <span className="chip fill hide-sm" title="This link is view only">View only</span>}
        {!owner ? (
          <Menu label="Options" trigger={(p) => <button {...p} className="icon-btn" aria-label="Options"><Icon name="more" size={16} /></button>}>
            {canDownload && !version?.download?.hd && <MenuItem icon={<Icon name="download" size={16} />} onSelect={() => void downloadFile()}>Download this version</MenuItem>}
            {canDownload && version?.download?.hd && <MenuItem icon={<Icon name="download" size={16} />} onSelect={() => void downloadFile("original")}>Download · {originalLabel(version.download)}</MenuItem>}
            {canDownload && version?.download?.hd && <MenuItem icon={<Icon name="download" size={16} />} onSelect={() => void downloadFile("1080p")}>Download · 1080p</MenuItem>}
            <MenuItem icon={<Icon name="keyboard" size={16} />} onSelect={() => setDialog("keys")} kbd="?">Keyboard shortcuts</MenuItem>
          </Menu>
        ) : (
        <Menu label="Video options" trigger={(p) => <button {...p} className="icon-btn" aria-label="Video options"><Icon name="more" size={16} /></button>}>
          {/* C-094: in the Mac app the rows are grouped, with side menus; elsewhere every row, in this order (docs/MAC-MENUS.md). */}
          {(() => {
            const desk = inDesktopApp();
            const row = {
              share: <MenuItem icon={<Icon name="share" size={16} />} onSelect={() => setDialog("share")}>Share…</MenuItem>,
              up: <MenuItem icon={<Icon name="upload" size={16} />} onSelect={newVersion}>Upload a new version</MenuItem>,
              rename: <MenuItem icon={<Icon name="edit" size={16} />} onSelect={() => setDialog("rename")}>{data.number ? "Rename or change short title" : "Rename video"}</MenuItem>,
              move: (libOv?.projects.length ?? 0) > 1 && (
                <MenuSub icon={<Icon name="folder" size={16} />} label="Move to project">
                  {libOv!.projects.slice().sort((a, b) => b.updatedAt - a.updatedAt).map((p) => (
                    <MenuItem key={p._id} checked={data.project?._id === p._id} disabled={data.project?._id === p._id} onSelect={() => void moveTo(p._id, p.name)}>{p.name}</MenuItem>
                  ))}
                </MenuSub>
              ),
              project: data.project && <MenuItem icon={<Icon name="folder" size={16} />} onSelect={() => navigate(`/projects/${data.project!._id}`)}>Open {projectLabel(data.project)}</MenuItem>, // C-201: its crumb used to be the way there
              link: <MenuItem icon={<Icon name="link" size={16} />} onSelect={() => void copyText(`${window.location.origin}/v/${data._id}`, showToast, "Link copied")}>Copy link</MenuItem>,
              deliver: delivered?.canAdd && data.project && data.versions.length > 0 && <MenuItem icon={<Icon name="package" size={16} />} onSelect={() => setDeliver({ number: version?.number ?? null })}>Add to Delivery…</MenuItem>,
              reg: REGISTER_ON && !data.number && <MenuItem icon={<Icon name="list-ordered" size={16} />} onSelect={() => setDialog("register")}>Add to the register…</MenuItem>,
              final: (libSettings.approveFinal || data.final) && data.versions.length > 0 && <MenuItem icon={<Icon name="check-circle" size={16} />} onSelect={() => setDialog("final")}>{data.final ? "Final version…" : "Approve final…"}</MenuItem>,
              name: data.nextFileName && <MenuItem icon={<Icon name="copy" size={16} />} onSelect={() => void copyText(`${data.nextFileName}.mp4`, showToast, "File name copied")}>Copy next render name</MenuItem>,
              tc: <MenuItem icon={<Icon name="clock" size={16} />} onSelect={() => setDialog("starttc")} disabled={!version}>Start timecode…</MenuItem>,
              finder: <MenuItem icon={<Icon name="folder" size={16} />} onSelect={() => void revealInFinder(versionPath, showToast, "this video")}>Reveal in Finder</MenuItem>,
              edl: <MenuItem icon={<Icon name="download" size={16} />} onSelect={downloadEdl} disabled={!notes?.length}>Download Resolve markers</MenuItem>,
              keys: <MenuItem icon={<Icon name="keyboard" size={16} />} onSelect={() => setDialog("keys")} kbd="?">Keyboard shortcuts</MenuItem>,
              dele: <MenuItem icon={<Icon name="trash" size={16} />} danger onSelect={() => void deleteCut()}>Delete video</MenuItem>,
            };
            const downloads = canDownload && (version?.download?.hd ? [
              <MenuItem key="o" icon={<Icon name="download" size={16} />} onSelect={() => void downloadFile("original")} disabled={!!dl}>{desk ? originalLabel(version.download) : <>Download · {originalLabel(version.download)}</>}</MenuItem>,
              <MenuItem key="h" icon={<Icon name="download" size={16} />} onSelect={() => void downloadFile("1080p")} disabled={!!dl}>{desk ? "1080p" : "Download · 1080p"}</MenuItem>,
            ] : <MenuItem icon={<Icon name="download" size={16} />} onSelect={() => void downloadFile()} disabled={!!dl}>Download this version</MenuItem>);
            return desk ? <>
              {row.share}{row.link}{row.up}
              {Array.isArray(downloads) ? <MenuSub icon={<Icon name="download" size={16} />} label="Download">{downloads}</MenuSub> : downloads}
              {row.final}{row.deliver}
              <MenuSep />
              <MenuSub icon={<Icon name="folder" size={16} />} label="Name and place">{row.rename}{row.project}{row.move}{row.reg}</MenuSub>
              <MenuSub icon={<Icon name="clapper" size={16} />} label="For the edit">{row.name}{row.tc}{row.finder}{row.edl}</MenuSub>
              <MenuSep />
              {row.keys}{row.dele}
            </> : <>
              {row.share}{row.up}
              {/* Dec 9 (Heston): the owner downloads from the video's page too, at the same choices a client gets. */}
              {downloads}
              {row.rename}{row.project}{row.move}{row.link}{row.deliver}{row.reg}{row.final}{row.name}{row.tc}{row.finder}
              <MenuSep />
              {row.edl}{row.keys}
              <MenuSep />
              {row.dele}
            </>;
          })()}
        </Menu>
        )}
      </TopBar>
      {ctxMenu}
      {confirmDelNode}
      <input ref={fileRef} type="file" hidden accept="video/*,.mov,.mp4,.m4v,.mxf,.mkv"
        onChange={(e) => { const f = e.target.files?.[0]; if (f && isVideoFile(f)) { void uploadVersion(data._id, f, () => { setPanel("versions"); showToast("Uploading a new version…"); }); } e.target.value = ""; }} />

      <div className="rbody">
        <div className="stagecol">
          {/* On phones, the picture and the play bar stay pinned at the top while the rest scrolls. */}
          <div className="pinned">
          <div className="stagewrap" ref={wrapRef} style={narrow && !fs ? { height: box.h || undefined } : undefined}>
            <div className={`stage${overlay && ov.shown ? " ctl-on" : ""}${overlay && ov.idle && !drawing ? " ctl-idle" : ""}`} {...(overlay ? ov.stage : {})} style={{ width: box.w || undefined, height: box.h || undefined, aspectRatio: box.w ? undefined : `${aspect}` }}>
              <video ref={player.videoRef} playsInline preload="auto" poster={version?.posterUrl ?? undefined} onClick={() => !drawing && player.toggle()} />
              {player.proxyUrl && <video ref={player.proxyRef} className={`proxy${player.proxyOn ? " on" : ""}`} src={player.proxyUrl} muted playsInline preload="auto" onLoadedData={player.onProxyLoaded} onSeeked={player.onProxyLoaded} onLoadedMetadata={player.onProxyMeta} aria-hidden />}
              <AtFrame clock={player.clock}>{(frame) => {
                const elsewhere = shapes.length > 0 && drawFrame !== null && drawFrame !== frame;
                const saved = showDrawings && !noNotes ? savedDrawings.filter((d) => d.frame === frame).flatMap((d) => d.shapes) : [];
                return (
                  <>
                    {saved.length > 0 && <DrawingLayer shapes={saved} onChange={() => {}} active={false} tool={tool} color={color} aspect={aspect} />}
                    <DrawingLayer shapes={elsewhere ? [] : shapes} onChange={onShapes} active={drawing && !elsewhere} tool={tool} color={color} aspect={aspect} width={brush} />
                    {elsewhere && <div className="drawhint"><button className="btn sm" onClick={() => void player.seekToFrame(drawFrame!)}>Your drawing is on {tc(drawFrame!)} · go back</button></div>}
                  </>
                );
              }}</AtFrame>
              {data.watermark && version && ready && <Watermark look={data.watermark} />}
              {controlBox}
              {noticeOn && qNotice && (
                <div className="vquality" role="status">
                  <span>{qNotice.split("⚙").map((part, i) => <span key={i}>{i > 0 && <><Icon name="settings" size={14} className="cog" /><span className="sr-only">settings</span></>}{part}</span>)}</span>
                  <button type="button" className="icon-btn bare sm" onClick={() => setNoticeOn(false)} aria-label="Dismiss"><Icon name="close" size={14} /></button>
                </div>
              )}
              {lastNotice && (
                <div className="vlast" role="status">
                  <Icon name="alert" size={20} />
                  <div className="ph-only"><b>Last round included.</b><span>Changes after this version need a change order.</span></div>
                  <div className="pc-only"><b>This is the last round included in this project.</b><span>Leave your notes as usual. More changes after this version need a change order, which {data.businessName ?? "the studio"} will send you to sign.</span></div>
                  <button type="button" className="icon-btn bare sm" onClick={() => { writeFlag(lastKey); setLastSeen(true); }} aria-label="Dismiss"><Icon name="close" size={16} /></button>
                </div>
              )}
              {!version && (
                <div className="stage-msg"><div style={{ display: "grid", gap: 12, justifyItems: "center" }}>
                  <span>{owner ? "No versions yet." : "Nothing to play yet."}</span>
                  {owner && <button className="btn primary" onClick={newVersion}><Icon name="upload" size={16} />Upload the first version</button>}
                </div></div>
              )}
              {version && !ready && <div className="stage-msg">{st?.busy && <Spinner size={16} />}{version.status === "failed" ? <>{`This version failed: ${version.error ?? "unknown error"}`}{owner && version.dropboxPath && /copy the render/i.test(version.error ?? "") && <button className="btn sm" style={{ marginLeft: 12 }} onClick={() => void retryCopy({ versionId: version._id }).catch(() => undefined)}>Try again</button>}</> : isFile ? `v${version.number} · ${st?.text ?? ""}. It plays here in about a minute.` : `v${version.number} · ${st?.text ?? ""}. It plays here when Bunny is done.`}</div>}
              {player.error && <div className="stage-msg">{player.error}</div>}
            </div>
          </div>
          {narrow && transportBar}
          {narrow && drawing && composerOpen && ready && canComment && drawbar}
          </div>

          {ready && !canComment && narrow && <div className="composer-zone"><div className="composer rect"><div className="rrow ctime">{playButton}<span className="rbold jump" onClick={cycleTime}><AtFrame clock={player.clock}>{(f) => shownTime(f)}</AtFrame></span><span className="right">{speedMenu}{viewMenu}{fsButton}</span></div></div></div>}
          {ready && canComment && viewer.needsName && (
            <div className="composer-zone">
              <GuestName onSave={(n) => viewer.setGuestName?.(n)} />
            </div>
          )}
          {ready && canComment && !viewer.needsName && !composerOpen && (
            <div className="composer-zone">
              <button className="composer-pill" onClick={() => setComposerOpen(true)} aria-expanded={false} title="Open the note box">
                <span className="dot" style={{ background: whole ? "var(--mk-video)" : sel ? "var(--mk-range)" : "var(--mk-frame)" }} />
                New note{text.trim() || shapes.length || voiceDraft ? " · draft" : ""}<Icon name="chevron-up" size={14} />
              </button>
            </div>
          )}
          {ready && canComment && !viewer.needsName && composerOpen && (
            <div className="composer-zone">
              {drawing && !narrow && drawbar}
              <div className="composer rect">
                <div className="rrow">
                  <button className="rtag hidebtn" onClick={() => setComposerOpen(false)} aria-label="Hide the note box" title="Hide the note box"><Icon name="chevron-down" size={14} />Hide</button>
                  <span className="rlabel">
                    <span className="dot" style={{ background: whole ? "var(--mk-video)" : sel ? "var(--mk-range)" : "var(--mk-frame)" }} />
                    New note{whole ? "" : sel ? " · Range" : " · Frame"}
                  </span>
                  <span className="right">
                    {owner && (
                      <button className={`sharedpill${sharedNotes ? " is" : ""}`} onClick={() => { setSharedNotes(!sharedNotes); writePref("wr.shareNotes", sharedNotes ? "0" : "1"); }} aria-pressed={sharedNotes} title={sharedNotes ? "New notes are visible to anyone this video is shared with" : "New notes are private to you"}>
                        {sharedNotes ? <Icon name="eye" size={14} /> : <Icon name="eye-off" size={14} />}{sharedNotes ? "Shared" : "Private"}
                      </button>
                    )}
                    <span className="tsep" aria-hidden />
                    <button className={`icon-btn tool${!whole && !sel ? " on" : ""}`} onClick={() => { setWhole(false); setSel(null); }} aria-label="This frame" title="This frame"><Icon name="crosshair" size={16} /></button>
                    <button className={`icon-btn tool${sel ? " on" : ""}`} onClick={setIn} aria-label="Range: start here (I)" title="Range: start here (I)"><InOutIcon side="in" /></button>
                    <button className={`icon-btn tool${sel ? " on" : ""}`} onClick={setOut} aria-label="Range: end here (O)" title="Range: end here (O)"><InOutIcon side="out" /></button>
                    <button className={`icon-btn tool${whole ? " on" : ""}`} onClick={() => { setWhole(!whole); setSel(null); }} aria-label="Whole video" title="Whole video"><Icon name="video" size={16} /></button>
                    <span className="tsep" aria-hidden />
                    {canRecord() && !DEMO && (
                      <button className={`icon-btn tool${voice.recording ? " on rec" : ""}`} disabled={!!voiceBusy || voice.state === "starting" || voice.state === "stopping" || (!!voiceDraft && !voice.recording)}
                        onClick={() => void (voice.recording ? stopVoice() : startVoice())} aria-label={voice.recording ? "Stop recording" : "Record a voice note"} title={voice.recording ? "Stop recording" : voiceDraft ? "Post or discard this voice note first" : "Record a voice note"}>
                        {voice.recording ? <Icon name="box" size={16} /> : <Icon name="mic" size={16} />}
                      </button>
                    )}
                    <button className={`icon-btn tool${drawing ? " on" : ""}`} onClick={() => { if (!voice.recording) player.pause(); setDrawing(!drawing); }} aria-label="Draw (D)" title="Draw (D)"><Icon name="edit" size={16} /></button>
                  </span>
                </div>
                {narrow ? (
                  <div className="rrow ctime">
                    {playButton}
                    <button className="rbold jump" onClick={cycleTime} title="Tap to switch between timecode, frames and minutes">
                      {sel ? <>{shownTime(sel.a)}<span className="out">→ {shownTime(sel.b)}</span></> : <AtFrame clock={player.clock}>{(f) => shownTime(shapes.length && drawFrame !== null ? drawFrame : f)}</AtFrame>}
                    </button>
                    <span className="rtags">
                      <span className="rtag">{whole ? "Whole video" : sel ? `${sel.b - sel.a + 1} frames` : "1 frame"}</span>
                      {shapes.length > 0 && <span className="rtag">Drawing</span>}
                    </span>
                    <span className="right">{speedMenu}{viewMenu}{fsButton}</span>
                  </div>
                ) : (
                  <div className="rrow">
                    <span className="rbold" title="What this note is on">
                      {whole ? "Whole video" : sel ? <>{tc(sel.a)}<span className="out">→ {tc(sel.b)}</span></> : <AtFrame clock={player.clock}>{(f) => tc(shapes.length && drawFrame !== null ? drawFrame : f)}</AtFrame>}
                    </span>
                    <span className="rtags">
                      {!whole && <span className="rtag">{sel ? `${sel.b - sel.a + 1} frames` : "1 frame"}</span>}
                      {shapes.length > 0 && <span className="rtag">Drawing</span>}
                    </span>
                  </div>
                )}
                {voice.error && <p className="error" style={{ margin: 0, fontSize: 13 }}>{voice.error}</p>}
                {(voice.recording || voice.state === "starting") && (
                  <div className="vrec" role="status">
                    <span className="recdot" />
                    <b>{voice.state === "starting" ? "Starting…" : `Recording ${secondsText(voice.elapsed)}`}</b>
                    <span className="meter"><i style={{ width: `${Math.round(voice.level * 100)}%` }} /></span>
                    <span className="secondary hide-sm">Video muted · play, pause or draw as you talk</span>
                    <button className="btn sm" onClick={() => void stopVoice()} disabled={voice.state !== "recording"}><Icon name="box" size={14} />Stop</button>
                  </div>
                )}
                {voiceBusy && <div className="vrec" role="status"><Spinner size={14} /><b>{voiceBusy}…</b></div>}
                {voiceDraft && !voiceBusy && (
                  <div className="vdraft">
                    <div className="rrow">
                      <span className="rtag"><Icon name="mic" size={14} style={{ marginRight: 4, verticalAlign: -1 }} />Voice · {secondsText(voiceDraft.durationMs)}</span>
                      {voiceDraft.played && <span className="rtag">Played while talking</span>}
                      <span className="right"><button className="icon-btn" onClick={() => void dropVoiceDraft()} aria-label="Discard voice note" title="Discard voice note"><Icon name="close" size={16} /></button></span>
                    </div>
                    <audio src={voiceDraft.audioUrl} controls preload="metadata" />
                    {voiceDraft.pointers.length > 0 && (
                      <div className="pointers">
                        {voiceDraft.pointers.map((p) => (
                          <button key={`${p.i}-${p.f}`} className="pointer" onClick={() => void player.seekToFrame(p.f)} title={`Jump to ${tc(p.f)}`}>
                            {p.still ? <img src={p.still} alt={`Frame when you said “${p.word}”`} /> : <span className="noimg" />}
                            <span className="pl">“{p.word}” · {tc(p.f)}</span>
                          </button>
                        ))}
                      </div>
                    )}
                    <span className="caption" style={{ fontSize: 12 }}>Check the words below, fix anything, then post.</span>
                  </div>
                )}
                <div className="cinput">
                  <textarea ref={textRef} rows={1} value={text} onChange={(e) => setText(e.target.value)} onFocus={() => { player.pause(); setTyping(true); }} onBlur={() => setTyping(false)}
                    placeholder={drawing ? "Add words to your drawing…" : "Leave a note…"} aria-label="Note"
                    onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void post(); } }} />
                  <button className="send" onClick={() => void post()} disabled={posting || voice.recording || !!voiceBusy || (!text.trim() && !shapes.length && !voiceDraft)} aria-label="Add note" title="Add note (Enter)"><Icon name="arrow-up" size={20} /></button>
                </div>
              </div>
            </div>
          )}
        </div>

        {panel && !noNotes && (
          <aside className="side" aria-label="Notes and versions">
            <div className="shead">
              <div className="tabs" role="tablist">
                {!noNotes && <button role="tab" className="tab" aria-selected={panel === "notes"} onClick={() => setPanel("notes")}>Notes <span className="count">{openCount || ""}</span></button>}
                <button role="tab" className="tab" aria-selected={panel === "versions"} onClick={() => setPanel("versions")}>Versions <span className="count">{data.versions.length || ""}</span></button>
                <button role="tab" className="tab" aria-selected={panel === "transcript"} onClick={() => setPanel("transcript")}>Transcript</button>
              </div>
              <span className="right">
                {panel === "notes" ? (
                  <Menu align="end" label="Filter and sort notes" trigger={(p) => <button {...p} className={`icon-btn${filter !== defaultFilter ? " on" : ""}`} aria-label="Filter and sort notes" title="Filter and sort"><Icon name="sliders" size={16} /></button>}>
                    <MenuGroup label="Show" heading="Show" value={filter.status === "all" ? "All" : filter.status === "open" ? "Open" : "Done"}>
                      {(["all", "open", "done"] as const).map((s) => <MenuItem key={s} keepOpen checked={filter.status === s} onSelect={() => setFilter({ ...filter, status: s })}>{s === "all" ? "All notes" : s === "open" ? "Open" : "Done"}</MenuItem>)}
                    </MenuGroup>
                    <MenuSep />
                    <MenuGroup label="Type" heading="Type" value={undefined}>
                      {(["frame", "range", "general"] as const).map((k) => (
                        <MenuItem key={k} keepOpen checked={filter.kinds[k]} icon={<span className="dot" style={{ width: 8, height: 8, borderRadius: "50%", background: kindColor(k) }} />}
                          onSelect={() => setFilter({ ...filter, kinds: { ...filter.kinds, [k]: !filter.kinds[k] } })}>{k === "frame" ? "Frame" : k === "range" ? "Range" : "Whole video"}</MenuItem>
                      ))}
                    </MenuGroup>
                    <MenuSep />
                    <MenuGroup label="Sort" heading="Sort" value={filter.sort === "newest" ? "Newest" : "Timecode"}>
                      <MenuItem keepOpen checked={filter.sort === "timecode"} onSelect={() => setFilter({ ...filter, sort: "timecode" })}>Timecode</MenuItem>
                      <MenuItem keepOpen checked={filter.sort === "newest"} onSelect={() => setFilter({ ...filter, sort: "newest" })}>Newest first</MenuItem>
                    </MenuGroup>
                    {filter !== defaultFilter && <><MenuSep /><MenuItem onSelect={() => setFilter(defaultFilter)}>Reset</MenuItem></>}
                  </Menu>
                ) : panel === "versions" && owner ? (
                  <button className="icon-btn" onClick={newVersion} aria-label="Upload a new version" title="Upload a new version"><Icon name="plus" size={16} /></button>
                ) : null}
              </span>
            </div>
            <div className="sbody">
              {panel === "notes"
                ? <NotesList notes={version ? notes : []} clock={player.clock} tc={tc} fromTc={fromTc} filter={filter} onJump={jump} focusId={focusId} focusTick={focusTick} onCopied={showToast} onSeekFrame={(f) => void player.seekToFrame(f)} />
                : panel === "versions"
                  ? <>
                      {owner && data.nextFileName && (
                        <div className="nextrender">
                          <span className="rlabel">Next render</span>
                          <FileName name={`${data.nextFileName}.mp4`} show={showToast} />
                        </div>
                      )}
                      <VersionsList videoId={data._id} versions={data.versions} current={version?.number ?? null} uploads={uploads} owner={owner} inDelivery={inDelivery} onDeliver={delivered?.canAdd && data.project ? (n) => setDeliver({ number: n }) : undefined} approvals={approvals ?? undefined} open={(n) => navigate(owner ? `/v/${data._id}?version=${n}` : `${viewer.home}/v/${data._id}?version=${n}`)} />
                    </>
                  : version ? <TranscriptList versionId={version._id} clock={player.clock} tc={tc} onSeek={(f) => void player.seekToFrame(f)} /> : null}
            </div>
          </aside>
        )}
      </div>

      {!narrow && transportBar}

      {dialog === "rename" && <RenameVideo videoId={data._id} title={data.title} shortTitle={data.shortTitle} onClose={() => setDialog(null)} />}
      {dialog === "starttc" && version && <StartTcDialog versionId={version._id} startTc={startTc} onClose={() => setDialog(null)} onSaved={() => showToast("Start timecode saved")} />}
      {dialog === "keys" && <ShortcutsDialog onClose={() => setDialog(null)} />}
      {dialog === "share" && <ShareDialog target={{ kind: "video", videoId: data._id }} label={data.title} onClose={() => setDialog(null)} show={showToast} />}
      {dialog === "views" && <ViewsDialog videoId={data._id} title={data.title} onClose={() => setDialog(null)} />}
      {approving && version && (
        <Modal onClose={() => setApproving(false)} label={`Approve v${version.number}`} width={460}>
          <DialogHeader title={`Approve v${version.number} of ${data.title}?`} body={`${viewer.from ?? "The team"} will see that you've approved this version.`} onClose={() => setApproving(false)} />
          <p className="wp-small" style={{ margin: "12px 0 0", color: "var(--text-muted)" }}>Notes you've left stay as they are. You can still leave notes after approving.</p>
          <div className="dfoot">
            <Button variant="ghost" onClick={() => setApproving(false)}>Cancel</Button>
            <Button variant="primary" onClick={async () => { try { await approveIt({ versionId: version._id, ...shareArgs }); setApproving(false); showToast(`Approved v${version.number}`); } catch (e) { showToast(errText(e)); } }}>Approve v{version.number}</Button>
          </div>
        </Modal>
      )}
      {deliver && data.project && <AddToDelivery projectId={data.project._id} title={data.title} versions={data.versions} start={deliver.number} shown={inDelivery} onClose={() => setDeliver(null)} show={showToast} />}
      {dialog === "final" && <ApproveFinal videoId={data._id} title={data.title} onClose={() => setDialog(null)} onDone={(m) => showToast(m)} />}
      {dialog === "register" && <AddToRegister videoId={data._id} title={data.title} onClose={() => setDialog(null)} onDone={(m) => showToast(m)} />}
      {toast}
      {roundGate}
    </div>
  );
}

// A guest on a comment link (C3): asked for a name once, before their first note; remembered on this device.
function GuestName({ onSave }: { onSave: (name: string) => void }) {
  const [name, setName] = useState("");
  const { from } = useViewer();
  return (
    <form className="composer rect guestname" onSubmit={(e) => { e.preventDefault(); if (name.trim()) onSave(name.trim()); }}>
      <div className="rrow"><span className="rlabel">Leave notes</span></div>
      <div className="rbold">What's your name?</div>
      <p className="caption" style={{ margin: 0 }}>It goes on the notes you leave, so {from ?? "the team"} knows who said what. Asked once on this device.</p>
      <div className="cinput">
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" maxLength={60} autoComplete="name" aria-label="Your name" />
        <button className="send" type="submit" disabled={!name.trim()} aria-label="Save name"><Icon name="arrow-up" size={20} /></button>
      </div>
    </form>
  );
}

function AddToRegister({ videoId, title, onClose, onDone }: { videoId: Id<"videos">; title: string; onClose: () => void; onDone: (m: string) => void }) {
  const add = useMutation(api.register.addToRegister);
  const [short, setShort] = useState(shortTitleFrom(title));
  const [num, setNum] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal onClose={onClose} label="Add to the register">
      <form style={{ display: "grid", gap: 18 }} onSubmit={async (e) => {
        e.preventDefault();
        const n = num.trim() ? Number(num.trim()) : undefined;
        if (n !== undefined && !(Number.isInteger(n) && n >= 1 && n <= 99999)) { setError("Numbers run 1 to 99999, or leave it empty for the next one."); return; }
        try { const r = await add({ videoId, shortTitle: short.trim(), number: n }); onClose(); onDone(`Now ${r.number}. Next render: ${r.next}.mp4`); }
        catch (err) { setError(errText(err)); }
      }}>
        <div className="dhead"><h2 className="headline">Add to the register. <span className="rest">It gets a number, and its next renders get register names.</span></h2><button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" size={20} /></button></div>
        <div className="row2">
          <label className="field"><span className="label">Short title (file names)</span><input className="input mono" value={short} onChange={(e) => setShort(e.target.value)} spellCheck={false} autoFocus /></label>
          <label className="field"><span className="label">Number (empty = next)</span><input className="input mono" value={num} onChange={(e) => setNum(e.target.value.replace(/\D/g, "").slice(0, 5))} inputMode="numeric" placeholder="next" /></label>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dfoot"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary" type="submit"><Icon name="list-ordered" size={16} />Add</button></div>
      </form>
    </Modal>
  );
}

function StartTcDialog({ versionId, startTc, onClose, onSaved }: { versionId: Id<"versions">; startTc: string; onClose: () => void; onSaved: () => void }) {
  const save = useMutation(api.library.setStartTimecode);
  const [v, setV] = useState(startTc);
  const ok = isValidTc(v.trim());
  return (
    <Modal onClose={onClose} label="Start timecode">
      <form style={{ display: "grid", gap: 18 }} onSubmit={async (e) => { e.preventDefault(); if (!ok) return; await save({ versionId, startTimecode: v.trim() }); onSaved(); onClose(); }}>
        <div className="dhead">
          <div style={{ display: "grid", gap: 6 }}>
            <span className="eyebrow">This version</span>
            <h2 className="headline">Start timecode. <span className="rest">The timecode of the render's first frame. 01:00:00:00 when you render the whole timeline.</span></h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" size={20} /></button>
        </div>
        <label className="field"><span className="label">Starts at</span><input className="input tnum" value={v} onChange={(e) => setV(e.target.value)} autoFocus placeholder="01:00:00:00" /></label>
        {!ok && <p className="error">Use HH:MM:SS:FF, like 01:00:00:00.</p>}
        <div className="dfoot"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary" type="submit" disabled={!ok}>Save</button></div>
      </form>
    </Modal>
  );
}

const KEYS: [string, string][] = [
  ["Space or K", "Play / pause"], ["← →", "One frame back / forward"], ["⇧ ← →", "One second back / forward"], ["J", "Back one second"], ["L", "Play"],
  ["I / O", "Range start / end at the playhead"], ["X", "Clear the range"], ["⇧ drag the bar", "Mark a range"], ["D", "Draw on the frame"],
  ["Enter", "Write a note (Enter again adds it, ⇧ Enter for a new line)"], ["Home / End", "First / last frame"], ["F", "Full screen"], ["⌘ K", "Search"], ["?", "This list"],
];
function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  return (
    <Modal onClose={onClose} label="Keyboard shortcuts">
      <div className="dhead"><h2 className="headline">Keyboard. <span className="rest">Same feel as Resolve.</span></h2><button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" size={20} /></button></div>
      <div className="panel">
        {KEYS.map(([k, d]) => <div className="prow" key={k} style={{ minHeight: 40, padding: "8px 14px" }}><span className="kbd" style={{ padding: "0 8px" }}>{k}</span><span className="pr" style={{ fontSize: 13 }}>{d}</span></div>)}
      </div>
    </Modal>
  );
}
