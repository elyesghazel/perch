import { useEffect, useState } from "react";
import type { ReplyResult, Request, SmallModelTask } from "./protocol";
import { Button, RowStatus, SettingRow, SettingsGroup } from "./ui";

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

export function SmallModelSettings({ request, live }: { request: Ask; live: boolean }) {
  const status = useSmallModel(request, live);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  async function test() {
    setTesting(true);
    setResult(null);
    const reply = await generateText(request, "test");
    setResult("error" in reply ? reply.error : RESPONDED);
    setTesting(false);
  }

  return (
    <SettingsGroup title="Small model">
      <SettingRow
        label={status?.enabled ? `${providerNames[status.provider]} · ${status.model}` : "Titles and Git suggestions"}
        help={status?.enabled
          ? `${status.thread_titles ? "Sends new threads’ first prompts for titles." : "Automatic thread titles are off."} Git suggestions send the selected summary.`
          : <>Configure <code>[small_model]</code> in the daemon’s <code>config.toml</code>.</>}
        status={result && <RowStatus tone={result === RESPONDED ? "ok" : "bad"}>{result}</RowStatus>}
      >
        <Button
          loading={testing}
          disabledReason={!status?.enabled && "No small model is configured"}
          disabled={!live}
          onClick={() => void test()}
        >
          Test
        </Button>
      </SettingRow>
    </SettingsGroup>
  );
}
