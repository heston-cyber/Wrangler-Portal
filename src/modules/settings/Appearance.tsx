// Settings › Appearance (Phase 9, Heston Dec 5): Light, Dark or System. System follows the Mac's or phone's own setting.
// The choice is kept on this device (src/lib/theme.ts), so a phone and a computer can differ.
import { SetHead } from "./Frame";
import { Segmented } from "../../ui/wp";
import { useTheme, type ThemePref } from "../../lib/theme";

export function AppearanceSection() {
  const { pref, theme, setPref } = useTheme();
  return (
    <>
      <SetHead title="Appearance." sub="Light or dark, or follow this device." />
      <div className="panel pay-card">
        <span className="wp-eyebrow">Look</span>
        <div className="prow">
          <span className="pl">Theme</span>
          <span className="pr">
            <Segmented<ThemePref> label="Theme" value={pref} onChange={setPref}
              items={[{ key: "light", label: "Light" }, { key: "dark", label: "Dark" }, { key: "system", label: "System" }]} />
          </span>
        </div>
        <p className="wp-small secondary">{pref === "system" ? `System follows this device's setting. It is ${theme} now.` : `Always ${pref} on this device.`} The choice is kept on this device only.</p>
      </div>
    </>
  );
}
