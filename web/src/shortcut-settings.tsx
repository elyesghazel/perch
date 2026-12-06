import { type KeyboardEvent, useState } from "react";
import {
  type Action, type Binding, type Host, type KeyOverrides, chordFromEvent, fixedKeysFor, rebind, shortcutLabel,
} from "./keymap";
import { Button, Kbd, SettingRow, SettingsGroup } from "./ui";

export function ShortcutSettings({ bindings, host, mac, overrides, onChange }: {
  bindings: readonly Binding[];
  host: Host;
  mac: boolean;
  overrides: KeyOverrides;
  onChange(next: KeyOverrides): void;
}) {
  const [recording, setRecording] = useState<Action | null>(null);
  const [error, setError] = useState<{ action: Action; message: string } | null>(null);

  function apply(action: Action, chord: ReturnType<typeof chordFromEvent>) {
    const result = rebind(overrides, action, chord);
    if ("error" in result) {
      setError({ action, message: result.error });
      return;
    }
    onChange(result.overrides);
    setError(null);
    setRecording(null);
  }

  function record(event: KeyboardEvent<HTMLButtonElement>, action: Action) {
    if (recording !== action || event.key === "Tab") return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === "Escape") {
      setRecording(null);
      setError(null);
      return;
    }
    if (["Control", "Meta", "Alt", "Shift", "AltGraph"].includes(event.key)) return;
    const chord = chordFromEvent(event.nativeEvent, mac);
    if (chord) apply(action, chord);
    else setError({ action, message: "Press a letter, number, arrow, comma, slash, or backslash with Ctrl, Cmd, or Alt." });
  }

  return (
    <div className="shortcut-settings">
      <div className="shortcut-heading">
        <h3 id="set-shortcuts">Keyboard shortcuts</h3>
        <Button
          disabledReason={!Object.keys(overrides).length && "Nothing is changed"}
          onClick={() => {
            onChange({});
            setError(null);
          }}
        >
          Reset all
        </Button>
      </div>
      <SettingsGroup title="Shortcuts" note="Changes are saved on this client.">
        {bindings.map(({ action, label }) => {
          const listening = recording === action;
          const message = error?.action === action ? error.message : null;
          const description = message ? `shortcut-${action}-error` : undefined;
          const keys = shortcutLabel(action, host, mac, bindings);
          return (
            <div key={action} data-action={action}>
              <SettingRow
                label={label}
                status={message && (
                  <div className="k-status bad" id={description} role="alert">
                    <span className="k-status-dot" aria-hidden="true" />
                    <span>{message}</span>
                  </div>
                )}
              >
                <Button
                  aria-label={listening ? `Recording shortcut for ${label}. Escape cancels.` : `Rebind ${label}: ${keys}`}
                  aria-describedby={description}
                  aria-pressed={listening}
                  data-record-shortcut={listening ? "" : undefined}
                  onKeyDown={(event) => record(event, action)}
                  onBlur={() => {
                    if (listening) setRecording(null);
                  }}
                  onClick={(event) => {
                    event.currentTarget.focus();
                    setError(null);
                    setRecording(listening ? null : action);
                  }}
                >
                  {listening ? "Press keys…" : <Kbd>{keys}</Kbd>}
                </Button>
                {overrides[action] && (
                  <Button
                    variant="quiet"
                    aria-label={`Reset ${label}`}
                    aria-describedby={description}
                    onClick={() => apply(action, null)}
                  >
                    Reset
                  </Button>
                )}
              </SettingRow>
            </div>
          );
        })}
      </SettingsGroup>
      <SettingsGroup title="Fixed shortcuts">
        {fixedKeysFor(host, mac).map(({ label, keys }) => (
          <SettingRow key={label} label={label}>
            <Kbd>{keys}</Kbd>
          </SettingRow>
        ))}
      </SettingsGroup>
    </div>
  );
}
