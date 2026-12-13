// Settings, General: the start screen of this device and the Home assistant
// switch (start-screen.ts). Home's wake-ups stay under Agents.

import type { StartScreen } from "./start-screen";
import { RadioCard, RowStatus, SettingsGroup, SwitchRow, useSaved } from "./ui";

export interface StartScreenSettings {
  start: StartScreen;
  onStart(start: StartScreen): void;
  /** The Home switch; null on a daemon without Home. */
  home: {
    on: boolean;
    /** A Home thread exists on this daemon. */
    thread: boolean;
    error: string | null;
    busy: boolean;
    /** Save `agents.home`; true when it was kept. */
    set(on: boolean): Promise<boolean>;
  } | null;
  callKeys: string;
}

export function StartSettings({ start, onStart, home, callKeys }: StartScreenSettings) {
  const saved = useSaved();
  const homeOn = !!home?.on;
  const shown = start === "home" && homeOn ? "home" : "overview";
  const pick = (next: StartScreen) => {
    onStart(next);
    saved();
  };
  return (
    <>
      <SettingsGroup title="Start screen" note="What perch opens on, on this device.">
        <div className="set-opts start-opts" role="radiogroup" aria-label="Start screen" data-row="">
          <RadioCard name="start-screen" title="Overview" checked={shown === "overview"} onSelect={() => pick("overview")}>
            What needs you, what runs and what finished across every thread, with a box that starts a new task.
          </RadioCard>
          <RadioCard name="start-screen" title="Home assistant" checked={shown === "home"} disabled={!homeOn}
            onSelect={() => pick("home")}>
            A briefing and one box that talks to the Home thread.{homeOn ? "" : " Turn Home on below to pick this."}
          </RadioCard>
        </div>
      </SettingsGroup>
      {home && (
        <SettingsGroup title="Home assistant">
          <SwitchRow
            label="Home assistant"
            help={`A Claude thread that can read every thread, answer requests and start tasks. Off for new installs. When it is on, Home is a pinned row at the top of Threads, and calls work with ${callKeys}.`}
            checked={home.on}
            disabled={home.busy}
            onChange={(on) => void home.set(on).then((kept) => kept && saved())}
          />
          {!home.on && home.thread && (
            <RowStatus tone="info">Your Home thread is kept. Turn Home on again to see it.</RowStatus>
          )}
          {home.error && <RowStatus tone="bad">{home.error}</RowStatus>}
        </SettingsGroup>
      )}
    </>
  );
}
