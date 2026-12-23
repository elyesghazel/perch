import { useEffect, useId, useState } from "react";
import {
  CODE_SIZE_MAX, CODE_SIZE_MIN, CODE_THEMES,
  type CodeStyle, type CodeTheme, loadCodeStyle, saveCodeStyle,
} from "./code-style";
import { highlight } from "./highlight";
import { Select, SettingRow, SettingsGroup, SwitchRow } from "./ui";

const SAMPLE = `// Pick the next free port.
async function freePort(from: number): Promise<number> {
  const taken = new Set(await listPorts({ host: "127.0.0.1", timeoutMs: 500 }));
  for (let port = from; port < 65536; port++) if (!taken.has(port)) return port;
  throw new Error("no free port");
}`;

const sizes = Array.from({ length: CODE_SIZE_MAX - CODE_SIZE_MIN + 1 }, (_, i) => CODE_SIZE_MIN + i);

export function CodeStyleSettings() {
  const [style, setStyle] = useState(loadCodeStyle);
  const themeId = useId();
  const sizeId = useId();
  useEffect(() => {
    const sync = () => setStyle(loadCodeStyle());
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  const update = (change: Partial<CodeStyle>) => {
    const next = { ...style, ...change };
    setStyle(next);
    saveCodeStyle(next);
  };

  return (
    <SettingsGroup title="Code" note="How code in chat looks. Kept in this browser.">
      <SettingRow label="Highlighting" help="colours for code blocks, in light and dark" htmlFor={themeId}>
        <Select id={themeId} value={style.theme}
          onChange={(event) => update({ theme: event.target.value as CodeTheme })}>
          {CODE_THEMES.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </Select>
      </SettingRow>
      <SwitchRow label="Wrap long lines" help="instead of scrolling sideways"
        checked={style.wrap} onChange={(wrap) => update({ wrap })} />
      <SettingRow label="Code font size" htmlFor={sizeId}>
        <Select id={sizeId} value={style.size ?? ""}
          onChange={(event) => update({ size: event.target.value ? Number(event.target.value) : null })}>
          <option value="">Default</option>
          {sizes.map((size) => <option key={size} value={size}>{size} px</option>)}
        </Select>
      </SettingRow>
      <div className="md code-preview" aria-label="Preview">
        <div className="md-code">
          <div className="md-head"><span className="md-lang">ts</span></div>
          <pre>
            <code>{highlight("ts", SAMPLE).map((t, j) => (t.k ? <span key={j} className={`hl-${t.k}`}>{t.v}</span> : t.v))}</code>
          </pre>
        </div>
      </div>
    </SettingsGroup>
  );
}
