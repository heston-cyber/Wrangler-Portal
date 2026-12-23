// The portal's icons (Figma "02 · Components › Icons", red wireframe icons: 1.5 px strokes on a 24 px grid,
// square anchor points, a soft glow). The files in assets/icons are the Figma exports with the red turned into
// currentColor, so an icon takes the business accent; see docs/ICONS.md for how they are refreshed from Figma.
const files = import.meta.glob("../assets/icons/*.svg", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const SVG: Record<string, string> = {};
for (const [path, raw] of Object.entries(files)) SVG[path.slice(path.lastIndexOf("/") + 1, -4)] = raw;

export type IconName =
  | "activity" | "alert" | "arrow-down" | "arrow-left" | "arrow-right" | "arrow-up-right" | "arrow-up" | "bell" | "calendar"
  | "check-circle" | "check" | "chevron-down" | "chevron-right" | "clock" | "close" | "document" | "download" | "edit" | "external"
  | "eye" | "folder" | "globe" | "home" | "inbox" | "info" | "invoice" | "lock" | "mail" | "map-pin" | "menu" | "minus"
  | "more" | "note" | "pause" | "phone" | "play" | "plus" | "quote" | "register" | "review" | "search" | "send"
  | "settings" | "sign-out" | "sign" | "stage" | "upload" | "user" | "users" | "video"
  // D176 (Nov 15): the side menu's submenu icons, stand-ins drawn in the repo (scripts/icons/make-submenu.py) (redrawn by the design chat, Q122); calendar-plus is for "Add follow-up"
  | "booking" | "briefcase" | "calendar-plus" | "shot-list" | "briefing" | "building" | "call-sheet" | "camera" | "case" | "chart" | "clapper" | "clipboard" | "contract" | "flag"
  | "funnel" | "layers" | "overview" | "package" | "presentation" | "questionnaire" | "repeat" | "scissors" | "star" | "template" | "wallet"
  // Nov 16 (How everything connects): the new menu's Work and Creative planning, and Attach/Move
  | "work" | "creative" | "attach"
  // Dec 16 (icon pass): the portal uses only this set. 13 canvas icons imported from Figma, the rest drawn in the same style (scripts/icons/make-set2.py)
  | "align-center" | "align-justify" | "align-left" | "align-right" | "archive" | "arrow-down-to-line" | "arrow-up-to-line" | "ban" | "bold" | "bookmark-plus"
  | "bot" | "box" | "brush" | "canvas" | "chevron-left" | "chevron-up" | "circle" | "clear-format" | "cloud-sun" | "copy"
  | "crosshair" | "dashed-box" | "duplicate" | "eraser" | "eye-off" | "folder-plus" | "frame" | "fullscreen" | "fullscreen-exit" | "grip"
  | "group" | "help" | "image" | "import" | "indent" | "italic" | "key" | "keyboard" | "laptop" | "link"
  | "list" | "list-ordered" | "loader" | "location" | "lock-open" | "mic" | "outdent" | "paint-bucket" | "palette" | "pan"
  | "panel-right" | "paste" | "power" | "redo" | "refresh" | "reply" | "rows" | "select" | "shapes" | "share"
  | "sliders" | "strikethrough" | "swatch" | "table" | "text" | "trash" | "underline" | "undo" | "ungroup" | "user-plus"
  | "user-x" | "volume" | "volume-off" | "range-in" | "range-out"
  // Dec 23 (Messages): drawn the set's way in the repo (scripts/icons/make-messages.py) until they are in Figma
  | "smile" | "pin";

export const ICON_NAMES = Object.keys(SVG).sort() as IconName[];

/** The only icon sizes (Heston, Dec 16): 14 inline in small text and tags, 16 in buttons, rows and menus, 20 in bars and icon buttons (the phone tab bar too), 24 for page and empty-state marks. */
export type IconSize = 14 | 16 | 20 | 24;

/** One icon. size is one of the four IconSizes (default 24); label makes it announced, otherwise it's decorative. */
export function Icon({ name, size = 24, label, className, plain, style }: {
  name: IconName; size?: IconSize; label?: string; className?: string; plain?: boolean; style?: React.CSSProperties;
}) {
  return (
    <span
      className={`wp-icon${plain ? " plain" : ""}${className ? " " + className : ""}`}
      style={{ width: size, height: size, ...style }}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      dangerouslySetInnerHTML={{ __html: SVG[name] ?? "" }}
    />
  );
}
