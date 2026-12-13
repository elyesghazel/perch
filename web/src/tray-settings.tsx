// Settings, Tray (screen 42, #65). Only in the desktop app: kept in its
// window's storage, so every machine chooses its own.

import { useEffect, useState } from "react";
import { Logo } from "./icons";
import { TRAY_CHANGED } from "./use-tray";
import { type TraySettings, loadTray, saveTray } from "./tray";
import { SettingRow, SettingsGroup, SwitchRow, useSaved } from "./ui";

const options: { key: keyof TraySettings; name: string; note: (env: string) => string }[] = [
  { key: "needs", name: "Needs-you list", note: () => "every waiting approval and question, default" },
  { key: "working", name: "Working count", note: () => "how many agents are running" },
  { key: "usage", name: "Usage rings", note: () => "one ring per provider with its reset time" },
  { key: "latency", name: "Machine latency", note: (env) => `the round trip to ${env}` },
  { key: "schedule", name: "Next scheduled run", note: () => "its name and time" },
  { key: "actions", name: "Quick actions", note: () => "New task, Open Overview, Pause all" },
];

export function TraySection({ env }: { env: string }) {
  const [settings, setSettings] = useState(loadTray);
  const saved = useSaved();
  useEffect(() => {
    saveTray(settings);
    window.dispatchEvent(new CustomEvent(TRAY_CHANGED, { detail: settings }));
  }, [settings]);
  const set = (key: keyof TraySettings, on: boolean) => {
    setSettings((s) => ({ ...s, [key]: on }));
    saved();
  };
  return (
    <div className="tray-set">
      <SettingsGroup title="Icon">
        <SettingRow label="The open ring" help="the amber dot appears only when an agent needs you">
          <span className="tray-icons faint">
            <span className="is-on">
              <Logo />
              something needs you
            </span>
            <span>
              <Logo />
              all quiet
            </span>
          </span>
        </SettingRow>
        <SwitchRow label="Show the needs-you count on the icon" checked={settings.count} onChange={(on) => set("count", on)} />
      </SettingsGroup>
      <SettingsGroup title="Show in the tray menu">
        {options.map((o) => (
          <SwitchRow
            key={o.key}
            label={o.name}
            help={o.note(env)}
            checked={settings[o.key] as boolean}
            onChange={(on) => set(o.key, on)}
          />
        ))}
      </SettingsGroup>
    </div>
  );
}
