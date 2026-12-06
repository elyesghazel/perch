// Settings, Dictation (#63, screen 41): where speech becomes text, the model,
// the language, the hotkey and whether the text is sent by itself. Kept per
// browser. The engine itself is only ever set in the server's config.toml.

import { useId, useState } from "react";
import { visible } from "./agent";
import { usePrefsDictation, useDictationStatus } from "./dictate";
import { DictationInstall } from "./dictate-install";
import { type DictationPrefs, LANGUAGES, type ModelSize, dictationPrefs, pickModel } from "./dictation";
import type { ReplyResult, Request } from "./protocol";
import { Button, Kbd, RadioCard, RowStatus, Segmented, Select, SettingRow, SettingsGroup, SwitchRow, useSaved } from "./ui";

const sizes: Record<ModelSize, string> = {
  tiny: "tiny, 78 MB, fastest",
  base: "base, 148 MB, faster",
  small: "small, 488 MB, fast",
  medium: "medium, 1.5 GB, slow",
  "large-v3": "large-v3, 3.1 GB, slowest",
};

export function DictationSettings({
  env,
  live,
  request,
}: {
  env: string;
  live: boolean;
  request(req: Request): Promise<ReplyResult>;
}) {
  const prefs = usePrefsDictation();
  const status = useDictationStatus(live);
  const whisper = !status || status.engine === "Whisper";
  const model = status ? pickModel(status, prefs.model) : prefs.model;
  const modelId = useId();
  const [asked, setAsked] = useState(0);
  const saved = useSaved();
  const keep = (change: Partial<DictationPrefs>) => {
    dictationPrefs.set(change);
    saved();
  };

  return (
    <div className="dict-set">
      {status === null ? (
        <RowStatus tone="info">This device may not dictate: it needs full access to {env}.</RowStatus>
      ) : (
        <>
          <SettingsGroup title="Engine">
            <div className="set-opts" role="radiogroup" aria-label="Engine" data-row="">
              <RadioCard name="dictation-engine" title="On the perch server" checked={!!status?.available}>
                Audio goes to your perch server ({env}) and is transcribed there by{" "}
                {whisper ? "Whisper" : visible(status!.engine)}. If perch runs on this computer, it never leaves it.
              </RadioCard>
              <RadioCard name="dictation-engine" title="On this device" checked={false} disabled>
                Whisper inside the browser or desktop app is not available yet.
              </RadioCard>
              <RadioCard name="dictation-engine" title="A cloud engine you choose" checked={false} disabled>
                Not available yet.
              </RadioCard>
            </div>
            {status?.reason && (
              <RowStatus
                action={status.installable && (
                  <Button size="small" disabled={!live} onClick={() => setAsked((n) => n + 1)}>Install</Button>
                )}
              >
                {visible(status.reason)}
              </RowStatus>
            )}
            {status && whisper && (
              <SettingRow label="Model size" help="bigger is more accurate and slower" htmlFor={modelId}>
                <Select id={modelId} value={model} onChange={(e) => keep({ model: e.target.value as ModelSize })}>
                  {status.models.map((m) => (
                    <option key={m.id} value={m.id} disabled={!m.installed}>
                      {sizes[m.id]}
                      {m.installed ? "" : " (not on the server)"}
                    </option>
                  ))}
                </Select>
              </SettingRow>
            )}
          </SettingsGroup>
          <SettingsGroup title={`Engine and models on ${env}`}>
            <DictationInstall request={request} live={live} manage asked={asked} />
          </SettingsGroup>
          <SettingsGroup title="Speaking">
            <SettingRow label="Spoken language" help="auto detects per recording">
              <Segmented
                label="Spoken language"
                value={prefs.language}
                options={LANGUAGES.map((l) => ({ value: l, label: l === "auto" ? "Auto" : l }))}
                onChange={(language) => keep({ language })}
              />
            </SettingRow>
            <SettingRow label="Dictate" help="in a message box: hold to talk, tap to toggle">
              <span className="set-keys">
                <Kbd>Ctrl</Kbd>
                <Kbd>Space</Kbd>
              </span>
            </SettingRow>
            <SwitchRow
              label="Send after dictation"
              help="off: the text lands in the box for you to edit"
              checked={prefs.send}
              onChange={(send) => keep({ send })}
            />
          </SettingsGroup>
          <p className="muted small">
            perch sends audio only to your perch server, and deletes the recording after transcription.
            {!whisper && " What the engine set in its config.toml does with it is up to that engine."}
          </p>
        </>
      )}
    </div>
  );
}
