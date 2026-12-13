import { useEffect, useId, useRef, useState } from "react";
import {
  APPEARANCE_MAX_BYTES, FONT_MAX, FONT_MIN,
  exportAppearance, importAppearance,
  type Appearance, type AppearanceEdit, type ColorMode,
} from "./appearance";
import type { ReplyResult, Request } from "./protocol";
import { darkOnly, THEMES, themeInfo, variantsLabel } from "./themes";
import { Button, RowStatus, Select, SettingRow, SettingsGroup, Textarea, Input, ThemeCard, ThemeGrid } from "./ui";

const sizes = Array.from({ length: FONT_MAX - FONT_MIN + 1 }, (_, index) => FONT_MIN + index);

function FontSize({ label, value, disabled, update }: {
  label: string;
  value: number | null;
  disabled: boolean;
  update(value: number | null): void;
}) {
  const id = useId();
  return (
    <SettingRow label={label} htmlFor={id}>
      <Select id={id} value={value ?? ""} disabled={disabled}
        onChange={(event) => update(event.target.value ? Number(event.target.value) : null)}>
        <option value="">Default</option>
        {sizes.map((size) => <option key={size} value={size}>{size} px</option>)}
      </Select>
    </SettingRow>
  );
}

export function AppearanceSettings({ appearance, supported, live, request }: {
  appearance: Appearance;
  supported: boolean;
  live: boolean;
  request(req: Request): Promise<ReplyResult>;
}) {
  const modeId = useId();
  const themeName = useId();
  const input = useRef<HTMLInputElement>(null);
  const exportBox = useRef<HTMLTextAreaElement>(null);
  const [message, setMessage] = useState("");
  const [exportText, setExportText] = useState<string | null>(null);
  useEffect(() => {
    exportBox.current?.focus();
    exportBox.current?.select();
  }, [exportText]);
  const disabled = !live || !supported;

  async function save(edit: AppearanceEdit) {
    setMessage("");
    const result = await request({ op: "appearance_set", edit });
    const data = "Ok" in result ? result.Ok as { ok?: boolean; error?: string } | null : null;
    if (!data?.ok) {
      setMessage("Err" in result ? result.Err : data?.error ?? "Could not save appearance.");
    } else if (edit.field === "import") {
      setMessage("Appearance imported.");
    }
  }

  async function readFile(file: File) {
    if (file.size > APPEARANCE_MAX_BYTES) {
      setMessage("The appearance file is too large.");
      return;
    }
    const next = await file.text().then(importAppearance, () => null);
    if (!next) {
      setMessage("Choose a valid perch appearance JSON file.");
      return;
    }
    await save({ field: "import", value: next });
  }

  function download() {
    const text = exportAppearance(appearance);
    // The desktop shell disables file downloads from its webview.
    if (window.__PERCH_DESKTOP__?.environments) {
      setExportText(text);
      exportBox.current?.focus();
      exportBox.current?.select();
      return;
    }
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "perch-appearance.json";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <SettingsGroup
      title="Look"
      note={supported ? "Shared by clients connected to this environment." : undefined}
    >
      {!supported && <RowStatus tone="info">Update this environment to change shared appearance.</RowStatus>}
      <SettingRow label="Color mode" help={darkOnly(appearance.theme) && appearance.mode !== "dark"
        ? `${themeInfo(appearance.theme).name} has no light variant, so it stays dark`
        : "light, dark, or what the device uses"} htmlFor={modeId}>
        <Select id={modeId} value={appearance.mode} disabled={disabled}
          onChange={(event) => void save({ field: "mode", value: event.target.value as ColorMode })}>
          <option value="system">System</option>
          <option value="light">Light</option>
          <option value="dark">Dark</option>
        </Select>
      </SettingRow>
      <SettingRow label="Theme" help="for the app, terminals and, if code follows it, code blocks" below={
        <ThemeGrid label="Theme">
          {THEMES.map((t) => (
            <ThemeCard key={t.id} name={themeName} theme={t.id} title={t.name}
              schemes={t.light === null ? ["dark"] : ["dark", "light"]}
              hint={t.id === "high_contrast" ? "Stronger text and lines" : variantsLabel(t.id)}
              checked={appearance.theme === t.id} disabled={disabled}
              onSelect={() => void save({ field: "theme", value: t.id })} />
          ))}
        </ThemeGrid>
      } />
      <FontSize label="Chat font size" value={appearance.chat_size} disabled={disabled}
        update={(value) => void save({ field: "chat_size", value })} />
      <FontSize label="Terminal font size" value={appearance.terminal_size} disabled={disabled}
        update={(value) => void save({ field: "terminal_size", value })} />
      <SettingRow label="Appearance file" help="take these choices to another environment">
        <Button disabled={disabled} onClick={() => input.current?.click()}>Import JSON</Button>
        <Button onClick={download}>Export JSON</Button>
        <Input bare ref={input} type="file" accept=".json,application/json" hidden
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void readFile(file);
          }} />
      </SettingRow>
      {exportText !== null && (
        <label className="appearance-export small" data-row="">
          Copy the appearance JSON to save it as a file.
          <Textarea ref={exportBox} aria-label="Exported appearance JSON" value={exportText} readOnly rows={8} />
        </label>
      )}
      {message && <RowStatus tone={message === "Appearance imported." ? "ok" : "bad"}>{message}</RowStatus>}
    </SettingsGroup>
  );
}
