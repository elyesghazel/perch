import { useEffect, useId, useRef, useState } from "react";
import {
  APPEARANCE_MAX_BYTES, FONT_MAX, FONT_MIN,
  exportAppearance, importAppearance,
  type Appearance, type AppearanceEdit, type ColorMode, type ColorTheme,
} from "./appearance";
import type { ReplyResult, Request } from "./protocol";

const sizes = Array.from({ length: FONT_MAX - FONT_MIN + 1 }, (_, index) => FONT_MIN + index);

function FontSize({ label, value, disabled, update }: {
  label: string;
  value: number | null;
  disabled: boolean;
  update(value: number | null): void;
}) {
  const id = useId();
  return (
    <div className="setting">
      <label htmlFor={id}>{label}</label>
      <select id={id} className="button" value={value ?? ""} disabled={disabled}
        onChange={(event) => update(event.target.value ? Number(event.target.value) : null)}>
        <option value="">Default</option>
        {sizes.map((size) => <option key={size} value={size}>{size} px</option>)}
      </select>
    </div>
  );
}

export function AppearanceSettings({ appearance, supported, live, request }: {
  appearance: Appearance;
  supported: boolean;
  live: boolean;
  request(req: Request): Promise<ReplyResult>;
}) {
  const modeId = useId();
  const themeId = useId();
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
    <>
      {supported ? (
        <p className="small">Shared by clients connected to this environment.</p>
      ) : (
        <p className="small">Update this environment to change shared appearance.</p>
      )}
      <div className="setting">
        <label htmlFor={modeId}>Color mode</label>
        <select id={modeId} className="button" value={appearance.mode} disabled={disabled}
          onChange={(event) => void save({ field: "mode", value: event.target.value as ColorMode })}>
          <option value="system">System</option>
          <option value="light">Light</option>
          <option value="dark">Dark</option>
        </select>
      </div>
      <div className="setting">
        <label htmlFor={themeId}>Theme</label>
        <select id={themeId} className="button" value={appearance.theme} disabled={disabled}
          onChange={(event) => void save({ field: "theme", value: event.target.value as ColorTheme })}>
          <option value="perch">Perch</option>
          <option value="high_contrast">High contrast</option>
        </select>
      </div>
      <FontSize label="Chat font size" value={appearance.chat_size} disabled={disabled}
        update={(value) => void save({ field: "chat_size", value })} />
      <FontSize label="Terminal font size" value={appearance.terminal_size} disabled={disabled}
        update={(value) => void save({ field: "terminal_size", value })} />
      <div className="setting">
        <span>Appearance file</span>
        <div className="segmented">
          <button type="button" className="button" disabled={disabled} onClick={() => input.current?.click()}>
            Import JSON
          </button>
          <button type="button" className="button" onClick={download}>Export JSON</button>
        </div>
        <input ref={input} type="file" accept=".json,application/json" hidden
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void readFile(file);
          }} />
      </div>
      {exportText !== null && (
        <label className="appearance-export small">
          Copy the appearance JSON to save it as a file.
          <textarea ref={exportBox} aria-label="Exported appearance JSON" value={exportText} readOnly rows={8} />
        </label>
      )}
      {message && <p className="small" role="status">{message}</p>}
    </>
  );
}
