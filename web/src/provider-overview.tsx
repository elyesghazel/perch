// Settings, Providers, top part (#248): Claude and Codex as cards with their
// state and one main action, the default agent for new tasks, and the
// in-app sign-in. Nobody should need a terminal for any of it.

import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";

import { Icon, ProviderMark } from "./icons";
import {
  defaultChoices,
  defaultProvider,
  loginOpen,
  type LoginView,
  MAIN_PROVIDERS,
  parseLogin,
  providerName,
  type Summary,
  summarise,
} from "./provider-cards";
import type { ProviderCard as Card, ReplyResult, Request } from "./protocol";
import {
  Button,
  ButtonLink,
  CopyField,
  Dialog,
  Input,
  ProviderCard,
  RowStatus,
  Segmented,
  SettingRow,
  SettingsGroup,
  StatusTag,
} from "./ui";

type Ask = (req: Request) => Promise<ReplyResult>;

const POLL_MS = 1500;
/** "No agent": new tasks start the plain shell preset. */
const TERMINAL = "terminal";

function tone(state: Summary["state"]): "done" | "need" | "pause" | "bad" {
  if (state === "signed-in") return "done";
  if (state === "missing" || state === "signed-out") return "need";
  return "pause";
}

function loginReply(result: ReplyResult): { view: LoginView } | { error: string } {
  if ("Err" in result) return { error: result.Err };
  const body = result.Ok as { ok?: boolean; error?: string };
  const view = parseLogin(body);
  if (view) return { view };
  return { error: body?.error ?? "perch did not answer" };
}

export function ProviderOverview({
  cards,
  request,
  onChanged,
  onManage,
}: {
  cards: Card[];
  request: Ask;
  /** Something changed on this machine: check the providers again. */
  onChanged(): void;
  /** Show the account settings below. */
  onManage(): void;
}) {
  const [signing, setSigning] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const choices = defaultChoices(cards);
  const current = defaultProvider(cards);

  const makeDefault = async (provider: string) => {
    const preset = provider === TERMINAL ? "shell" : choices.find((c) => c.provider === provider)?.preset;
    if (!preset) return;
    const result = await request({ op: "setup_defaults", preset });
    const reply = "Err" in result ? { ok: false, error: result.Err } : (result.Ok as { ok?: boolean; error?: string });
    setError(reply.ok === true ? null : (reply.error ?? "perch did not answer"));
    onChanged();
  };

  return (
    <>
      {MAIN_PROVIDERS.map((provider) => {
        const s = summarise(cards, provider);
        return s ? (
          <ProviderCard
            key={provider}
            mark={<ProviderMark provider={provider} />}
            name={s.name}
            status={<StatusTag tone={tone(s.state)} icon={<Icon name={s.state === "signed-in" ? "doneCircle" : "needCircle"} />}>{s.status}</StatusTag>}
            detail={s.detail}
            action={
              s.action === "install" ? (
                <InstallButton s={s} onChecked={onChanged} />
              ) : (
                <Button variant={s.action === "manage" ? "secondary" : "primary"} onClick={() => (s.action === "sign-in" ? setSigning(s) : onManage())}>
                  {s.actionLabel}
                </Button>
              )
            }
          >
            {s.state === "missing" && <InstallHelp s={s} />}
          </ProviderCard>
        ) : null;
      })}
      <SettingsGroup title="New tasks">
        <SettingRow
          label="Default agent"
          help={
            current
              ? "Where a new task or workspace starts. A plain terminal is a separate choice in the new menu."
              : "New tasks start a plain terminal. Pick an agent to start that instead."
          }
        >
          <Segmented
            label="Default agent"
            value={current ?? TERMINAL}
            options={[...choices.map((c) => ({ value: c.provider, label: c.label })), { value: TERMINAL, label: "Terminal" }]}
            onChange={(p) => void makeDefault(p)}
          />
        </SettingRow>
      </SettingsGroup>
      {error && <RowStatus tone="bad">{error}</RowStatus>}
      {signing && (
        <SignInDialog
          summary={signing}
          request={request}
          onClose={() => {
            setSigning(null);
            onChanged();
          }}
        />
      )}
    </>
  );
}

/** Install: perch shows the exact command and copies it; it does not run an
 * installer, which differs by platform and edits the user's shell setup.
 * Pressing again, after running it, checks the machine. */
function InstallButton({ s, onChecked }: { s: Summary; onChecked(): void }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="primary"
      onClick={() => {
        if (copied || !s.installCommand) return onChecked();
        void Promise.resolve()
          .then(() => navigator.clipboard.writeText(s.installCommand!))
          .then(() => setCopied(true))
          .catch(() => setCopied(true));
      }}
    >
      {copied ? "Check again" : "Install"}
    </Button>
  );
}

function InstallHelp({ s }: { s: Summary }): ReactNode {
  if (!s.installCommand)
    return <p className="muted small">Install {s.name} on this machine, then check again.</p>;
  return (
    <>
      <p className="muted small">
        Run this in a terminal on this machine, then press Check again. perch does not run installers for you.
      </p>
      <CopyField label={`${s.name} install command`} value={s.installCommand} />
    </>
  );
}

function SignInDialog({ summary, request, onClose }: { summary: Summary; request: Ask; onClose(): void }) {
  const [view, setView] = useState<LoginView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pasted, setPasted] = useState("");
  const [sending, setSending] = useState(false);
  const alive = useRef(true);
  const step = useCallback(
    async (action: "start" | "poll" | "input" | "cancel", code?: string) => {
      const reply = loginReply(await request({ op: "provider_login", preset: summary.preset, action, code }));
      if (!alive.current) return null;
      if ("error" in reply) {
        setError(reply.error);
        return null;
      }
      setError(null);
      setView(reply.view);
      return reply.view;
    },
    [request, summary.preset],
  );
  useEffect(() => {
    alive.current = true;
    void step("start");
    return () => {
      alive.current = false;
    };
  }, [step]);
  useEffect(() => {
    if (!loginOpen(view)) return;
    const timer = window.setTimeout(() => void step("poll"), POLL_MS);
    return () => window.clearTimeout(timer);
  }, [view, step]);
  const done = view?.state === "done";
  const close = () => {
    if (loginOpen(view)) void request({ op: "provider_login", preset: summary.preset, action: "cancel" });
    onClose();
  };
  return (
    <Dialog label={`Sign in to ${summary.name}`} title={`Sign in to ${providerName(summary.provider)}`} size="small" onClose={close}>
      <div className="prov-login">
        {done && <RowStatus tone="ok">Signed in.</RowStatus>}
        {!done && view?.url && (
          <>
            <p className="muted small">
              Open this page{view.code ? " and enter the code" : ""}. It works on any device, such as your phone.
            </p>
            <CopyField label="sign-in page" value={view.url} />
            {view.code && <CopyField label="device code" value={view.code} large />}
            <div>
              <ButtonLink variant="primary" href={view.url} target="_blank" rel="noopener noreferrer">
                Open page
              </ButtonLink>
            </div>
            {view.paste && (
              <form
                className="prov-var"
                onSubmit={(e) => {
                  e.preventDefault();
                  const code = pasted.trim();
                  if (!code) return;
                  setSending(true);
                  void step("input", code).then(() => {
                    setSending(false);
                    setPasted("");
                  });
                }}
              >
                <Input
                  aria-label="Code from the page"
                  placeholder="Paste the code the page shows"
                  autoComplete="off"
                  spellCheck={false}
                  value={pasted}
                  onChange={(e) => setPasted(e.target.value)}
                />
                <Button type="submit" disabled={sending || !pasted.trim()}>
                  Continue
                </Button>
              </form>
            )}
            <p className="faint small">Waiting for you to finish. This closes itself when you are signed in.</p>
          </>
        )}
        {!done && !view?.url && !error && view?.state !== "failed" && <p className="muted small">Starting...</p>}
        {(error || view?.state === "failed") && <RowStatus tone="bad">{error ?? view?.error ?? "Sign-in did not finish."}</RowStatus>}
        <div className="prov-login-end">
          {(view?.state === "failed" || error) && <Button onClick={() => void step("start")}>Try again</Button>}
          <Button variant={done ? "primary" : "secondary"} onClick={close}>
            {done ? "Done" : "Cancel"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
