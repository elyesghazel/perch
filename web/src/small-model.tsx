import { useEffect, useId, useState } from "react";
import { type SettingValue, textChange, useDaemonSettings } from "./daemon-settings";
import type { ReplyResult, Request, SmallModelTask } from "./protocol";
import { Button, Input, RowStatus, Select, SettingRow, SettingsGroup, SwitchRow } from "./ui";

type Ask = (req: Request) => Promise<ReplyResult>;

interface SmallModelStatus {
  ok: true;
  enabled: boolean;
  provider: "anthropic" | "openai" | "openrouter" | "compatible";
  model: string;
  thread_titles: boolean;
}

const providerNames: Record<SmallModelStatus["provider"], string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  openrouter: "OpenRouter",
  compatible: "OpenAI-compatible",
};

export function useSmallModel(request: Ask, live = true) {
  const [status, setStatus] = useState<SmallModelStatus | null>(null);
  useEffect(() => {
    let current = true;
    setStatus(null);
    if (live) {
      void request({ op: "small_model_status" }).then((reply) => {
        if (!current || "Err" in reply) return;
        const body = reply.Ok as SmallModelStatus;
        if (body?.ok) setStatus(body);
      });
    }
    return () => { current = false; };
  }, [live, request]);
  return status;
}

export async function generateText(
  request: Ask, task: SmallModelTask, text?: string,
): Promise<{ text: string } | { error: string }> {
  const reply = await request({ op: "small_model_generate", task, text });
  if ("Err" in reply) return { error: reply.Err };
  const body = reply.Ok as { ok?: boolean; text?: string; error?: string } | null;
  if (body?.ok && body.text) return { text: body.text };
  return { error: body?.error ?? "The small model returned no text." };
}

const RESPONDED = "The model responded.";

const PROVIDERS = ["anthropic", "openai", "openrouter", "compatible"] as const;
type Provider = (typeof PROVIDERS)[number];

/** One line of text that saves when it is left or on Enter. */
function TextSetting({ id, value, saved, placeholder, disabled, mono, onChange, onSave }: {
  id: string;
  value: string;
  saved: SettingValue;
  placeholder?: string;
  disabled: boolean;
  mono?: boolean;
  onChange(value: string): void;
  onSave(value: string | null): void;
}) {
  const change = textChange(value, saved);
  return (
    <Input
      id={id}
      className={mono ? "mono" : undefined}
      value={value}
      placeholder={placeholder}
      disabled={disabled}
      spellCheck={false}
      autoComplete="off"
      data-unsaved={change === undefined ? undefined : ""}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
      onBlur={() => {
        // Leaving a field keeps it; switching to another window doesn't.
        if (change !== undefined && document.hasFocus()) onSave(change);
      }}
    />
  );
}

export function SmallModelSettings({ request, live }: { request: Ask; live: boolean }) {
  const { settings, error, busy, save } = useDaemonSettings(request, live);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [model, setModel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [key, setKey] = useState("");
  const ids = { provider: useId(), model: useId(), url: useId(), key: useId() };
  const values = settings?.values ?? {};
  useEffect(() => {
    setModel(typeof values["small_model.model"] === "string" ? values["small_model.model"] : "");
    setBaseUrl(typeof values["small_model.base_url"] === "string" ? values["small_model.base_url"] : "");
    // Only a saved value resets the fields.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values["small_model.model"], values["small_model.base_url"]]);

  const provider = (values["small_model.provider"] ?? "compatible") as Provider;
  const compatible = provider === "compatible";
  const keyState = values["small_model.api_key"];
  const off = !live || !settings || busy;
  const problem = settings?.small_model_problem ?? null;
  const set = (changes: Record<string, SettingValue>) => {
    setResult(null);
    return save(changes);
  };

  async function test() {
    setTesting(true);
    setResult(null);
    const reply = await generateText(request, "test");
    setResult("error" in reply ? reply.error : RESPONDED);
    setTesting(false);
  }

  return (
    <SettingsGroup
      title="Small model"
      note="A fast text model for thread titles and Git suggestions. Only the text it names goes to it."
    >
      <SettingRow
        label="Provider"
        help={keyState === "set" || keyState === "file" ? "where requests go; changing it removes the saved key" : "where requests go"}
        htmlFor={ids.provider}
      >
        <Select
          id={ids.provider}
          value={provider}
          disabled={off}
          onChange={(e) => {
            const next = e.target.value;
            // A hosted provider has its own URL: a custom one would only stop it.
            void set(next === "compatible"
              ? { "small_model.provider": next }
              : { "small_model.provider": next, "small_model.base_url": null });
          }}
        >
          {PROVIDERS.map((p) => <option key={p} value={p}>{providerNames[p]}</option>)}
        </Select>
      </SettingRow>
      <SettingRow label="Model" help="the model id the provider uses" htmlFor={ids.model}>
        <TextSetting
          id={ids.model}
          mono
          value={model}
          saved={values["small_model.model"] ?? null}
          placeholder={provider === "anthropic" ? "claude-haiku-4-5" : "model id"}
          disabled={off}
          onChange={setModel}
          onSave={(next) => void set({ "small_model.model": next })}
        />
      </SettingRow>
      {compatible && (
        <SettingRow
          label="Base URL"
          help={keyState === "set" || keyState === "file"
            ? "HTTPS, or plain HTTP to 127.0.0.1 or [::1]; changing it removes the saved key"
            : "HTTPS, or plain HTTP to 127.0.0.1 or [::1]"}
          htmlFor={ids.url}
        >
          <TextSetting
            id={ids.url}
            mono
            value={baseUrl}
            saved={values["small_model.base_url"] ?? null}
            placeholder="http://127.0.0.1:11434/v1"
            disabled={off}
            onChange={setBaseUrl}
            onSave={(next) => void set({ "small_model.base_url": next })}
          />
        </SettingRow>
      )}
      <SettingRow
        label="API key"
        help={keyState === "set"
          ? "saved on this machine, never shown again"
          : keyState === "file"
            ? "read from a key file named in config.toml"
            : compatible ? "optional for a local server" : "needed for this provider"}
        htmlFor={ids.key}
        status={settings?.keyDropped && (
          <RowStatus tone="info">The saved key was removed because it was for another provider or URL. Paste the key for this one.</RowStatus>
        )}
      >
        <form
          className="prov-var"
          onSubmit={(e) => {
            e.preventDefault();
            if (!key.trim()) return;
            void set({ "small_model.api_key": key.trim() }).then((kept) => {
              if (kept) setKey("");
            });
          }}
        >
          <Input
            id={ids.key}
            type="password"
            autoComplete="off"
            placeholder={keyState === "none" ? "paste a key" : "replace the key"}
            value={key}
            disabled={off}
            onChange={(e) => setKey(e.target.value)}
          />
          <Button type="submit" disabled={off || !key.trim()}>Save</Button>
          {keyState !== "none" && keyState !== undefined && (
            <Button
              variant="quiet"
              disabled={off}
              onClick={() => void set({ "small_model.api_key": null })}
            >
              Remove
            </Button>
          )}
        </form>
      </SettingRow>
      {compatible && (
        <SwitchRow
          label="Plain HTTP to this machine"
          help="for a local server on 127.0.0.1 without a key"
          checked={values["small_model.allow_loopback_http"] === true}
          disabled={off}
          onChange={(on) => void set({ "small_model.allow_loopback_http": on })}
        />
      )}
      <SwitchRow
        label="Thread titles"
        help="name new threads from their first message with this model"
        checked={values["small_model.thread_titles"] === true}
        disabled={off}
        onChange={(on) => void set({ "small_model.thread_titles": on })}
      />
      <SettingRow
        label="Connection"
        help={problem ?? "sends a fixed test message"}
        status={result && <RowStatus tone={result === RESPONDED ? "ok" : "bad"}>{result}</RowStatus>}
      >
        <Button
          loading={testing}
          disabledReason={problem !== null && "Finish the settings above first"}
          disabled={!live || !settings}
          onClick={() => void test()}
        >
          Test
        </Button>
      </SettingRow>
      {error && <RowStatus tone="bad">{error}</RowStatus>}
    </SettingsGroup>
  );
}
