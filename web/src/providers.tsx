// Settings, Providers (#76): every agent preset is one provider account.
// Each card says whether its CLI is installed and signed in, with the next
// step, and edits the preset in the daemon's config.toml.

import { type CSSProperties, useCallback, useEffect, useState } from "react";

import { Icon, ProviderMark } from "./icons";
import { COLOR } from "./model-choice";
import { ProviderOverview } from "./provider-overview";
import { SuggestedProviders } from "./provider-install";
import type {
  ProviderCard,
  ProviderChange,
  ReplyResult,
  Request,
} from "./protocol";
import { Button, Disclosure, IconButton, Input, Pressable, ProviderAvatar, RowStatus, Skeleton, Toggle } from "./ui";

/** Colours an account can take in the model picker (#174): distinct from
 * each other in light and dark, none of them a provider's own. */
const COLORS: { color: string; name: string }[] = [
  { color: "#e5484d", name: "red" },
  { color: "#f76b15", name: "orange" },
  { color: "#e2a336", name: "amber" },
  { color: "#46a758", name: "green" },
  { color: "#12a594", name: "teal" },
  { color: "#0090ff", name: "blue" },
  { color: "#8e4ec6", name: "purple" },
  { color: "#d6409f", name: "pink" },
];

type Ask = (req: Request) => Promise<ReplyResult>;

const NAMES: Record<string, string> = { claude: "Claude", codex: "Codex" };

function unwrap<T>(result: ReplyResult): { value: T } | { error: string } {
  if ("Err" in result) return { error: result.Err };
  const value = result.Ok as { ok?: boolean; error?: string };
  if (value?.ok !== true)
    return { error: value?.error ?? "perch did not answer" };
  return { value: result.Ok as T };
}

function words(text: string): string[] {
  return text.split(/[\s,]+/).filter(Boolean);
}

export function ProvidersSettings({
  request,
  live,
  onSignIn,
}: {
  request: Ask;
  live: boolean;
  /** Open a terminal pane with the CLI's own sign-in for this preset. */
  onSignIn(preset: string): Promise<string | null>;
}) {
  const [cards, setCards] = useState<ProviderCard[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [more, setMore] = useState(false);
  const check = useCallback(async () => {
    setChecking(true);
    const reply = unwrap<{ providers: ProviderCard[] }>(
      await request({ op: "providers" }),
    );
    setChecking(false);
    if ("error" in reply) setError(reply.error);
    else {
      setError(null);
      setCards(reply.value.providers);
    }
  }, [request]);
  useEffect(() => {
    if (live) void check();
  }, [live, check]);

  const save = async (preset: string, change: ProviderChange) => {
    const reply = unwrap(
      await request({ op: "provider_set", preset, ...change }),
    );
    if ("error" in reply) return reply.error;
    await check();
    return null;
  };
  const addAccount = async (from: string, name: string) => {
    const reply = unwrap(
      await request({ op: "provider_account_add", from, name }),
    );
    if ("error" in reply) return reply.error;
    await check();
    return null;
  };
  const firsts = new Map<string, string>();
  for (const c of cards ?? [])
    if (!firsts.has(c.provider)) firsts.set(c.provider, c.preset);

  return (
    <div className="prov">
      <div className="prov-head-row">
        <h4 className="k-group-t">Agents</h4>
        <Button variant="quiet" size="small" disabled={checking || !live} onClick={() => void check()}>
          {checking ? "Checking..." : "Check again"}
        </Button>
      </div>
      {!cards && (error ? <RowStatus tone="bad">{error}</RowStatus> : <Skeleton label="Checking this machine" />)}
      {cards && <ProviderOverview cards={cards} request={request} onChanged={() => void check()} onManage={() => setMore(true)} />}
      {cards && (
        <Disclosure title="Accounts and advanced" defaultOpen={more} key={String(more)}>
          <div className="prov">
            {cards.map((card) => (
              <Card key={card.preset} card={card} onSave={save} onSignIn={onSignIn} />
            ))}
            {[...firsts].map(([provider, preset]) => (
              <AddAccount key={provider} provider={provider} from={preset} onAdd={addAccount} />
            ))}
            {error && <RowStatus tone="bad">{error}</RowStatus>}
            <SuggestedProviders request={request} live={live} onInstalled={() => void check()} />
          </div>
        </Disclosure>
      )}
    </div>
  );
}

function status(card: ProviderCard): {
  text: string;
  next: string | null;
  tone: "ok" | "need" | "off";
} {
  const name = NAMES[card.provider] ?? card.provider;
  if (!card.enabled) return { text: "Off", next: null, tone: "off" };
  if (card.installed === false)
    return {
      text: "CLI unavailable",
      next: card.error ?? `Install ${name} on this machine, or set the path to its CLI below.`,
      tone: "need",
    };
  if (card.signed_in === false)
    return {
      text: "Sign in",
      next: `Sign in opens a terminal with ${name}'s own login.`,
      tone: "need",
    };
  if (card.signed_in)
    return {
      text: card.plan ? `Signed in · ${card.plan}` : "Signed in",
      next: null,
      tone: "ok",
    };
  return { text: card.error ?? "Unknown", next: null, tone: "off" };
}

function Card({
  card,
  onSave,
  onSignIn,
}: {
  card: ProviderCard;
  onSave(preset: string, change: ProviderChange): Promise<string | null>;
  onSignIn(preset: string): Promise<string | null>;
}) {
  const [program, setProgram] = useState(card.program ?? "");
  const [args, setArgs] = useState(card.args.join(" "));
  const [model, setModel] = useState(card.model ?? "");
  const [models, setModels] = useState(card.models.join(", "));
  const [envName, setEnvName] = useState("");
  const [envValue, setEnvValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One effect per field: saving one must not undo what is typed in the next.
  const savedProgram = card.program ?? "";
  const savedArgs = card.args.join(" ");
  const savedModel = card.model ?? "";
  const savedModels = card.models.join(", ");
  useEffect(() => setProgram(savedProgram), [savedProgram]);
  useEffect(() => setArgs(savedArgs), [savedArgs]);
  useEffect(() => setModel(savedModel), [savedModel]);
  useEffect(() => setModels(savedModels), [savedModels]);
  const run = async (work: () => Promise<string | null>) => {
    setBusy(true);
    const failed = await work();
    setBusy(false);
    setError(failed);
    return failed;
  };
  const s = status(card);
  const id = `prov-${card.preset}`;
  const color = typeof card.color === "string" && COLOR.test(card.color) ? card.color.toLowerCase() : null;
  return (
    <section className="prov-card prov-acct" aria-labelledby={id} data-row="">
      <div className="prov-head">
        <ProviderAvatar mark={<ProviderMark provider={card.provider} />} color={color} size="large" />
        <span className="prov-title">
          <b id={id}>{card.preset}</b>
          <span className="faint">
            {[
              NAMES[card.provider] ?? card.provider,
              card.version,
              card.default ? "default" : null,
              card.own_account ? "own account" : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </span>
        {s.text === "Sign in" ? (
          <Button
           
            disabled={busy}
            onClick={() => void run(() => onSignIn(card.preset))}
          >
            Sign in
          </Button>
        ) : (
          <span className={`prov-state ${s.tone}`}>{s.text}</span>
        )}
        <label className="prov-toggle" title={card.enabled ? "Enabled" : "Off"}>
          <Toggle
            aria-label={`${card.preset} enabled`}
            checked={card.enabled}
            disabled={busy}
            onChange={(e) =>
              void run(() => onSave(card.preset, { enabled: e.target.checked }))
            }
          />
        </label>
      </div>
      <div className="prov-body">
      {s.next && <p className="muted small prov-help">{s.next}</p>}
      <div className="prov-colors" role="group" aria-label={`Colour of ${card.preset} in the model picker`}>
        <span className="prov-label">Colour</span>
        <Pressable
          className="swatch none"
          aria-pressed={color === null}
          aria-label="No colour"
          title="No colour"
          disabled={busy}
          onClick={() => void run(() => onSave(card.preset, { color: "" }))}
        />
        {COLORS.map((c) => (
          <Pressable
            key={c.color}
            className="swatch"
            style={{ "--sw": c.color } as CSSProperties}
            aria-pressed={color === c.color}
            aria-label={c.name}
            title={c.name}
            disabled={busy}
            onClick={() => void run(() => onSave(card.preset, { color: c.color }))}
          />
        ))}
      </div>
      <details className="prov-more">
        <summary>Details</summary>
        <form
          className="prov-form"
          onSubmit={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || !(e.target instanceof HTMLInputElement)) return;
            e.preventDefault();
            e.target.blur();
          }}
          onBlur={() => {
            // Leaving a field keeps it, switching to another window doesn't;
            // only what changed is sent.
            if (!document.hasFocus()) return;
            const change: ProviderChange = {};
            if (program.trim() !== savedProgram) change.program = program.trim();
            if (words(args).join(" ") !== words(savedArgs).join(" ")) change.args = words(args);
            if (model.trim() !== savedModel) change.model = model.trim();
            if (words(models).join(" ") !== words(savedModels).join(" ")) change.models = words(models);
            if (Object.keys(change).length) void run(() => onSave(card.preset, change));
          }}
        >
          <label>
            <span>CLI path</span>
            <Input
              className="mono"
              value={program}
              onChange={(e) => setProgram(e.target.value)}
              spellCheck={false}
            />
          </label>
          <label>
            <span>Extra arguments</span>
            <Input
              className="mono"
              value={args}
              onChange={(e) => setArgs(e.target.value)}
              spellCheck={false}
            />
          </label>
          <label>
            <span>Default model</span>
            <Input
              value={model}
              placeholder="the CLI's default"
              onChange={(e) => setModel(e.target.value)}
              spellCheck={false}
            />
          </label>
          <label>
            <span>Custom model ids</span>
            <Input
              value={models}
              placeholder="comma separated"
              onChange={(e) => setModels(e.target.value)}
              spellCheck={false}
            />
          </label>
        </form>
        <div
          className="prov-env"
          role="group"
          aria-label={`Environment of ${card.preset}`}
        >
          <span className="set-t">Environment</span>
          {card.env.length === 0 && (
            <span className="faint small">No variables set.</span>
          )}
          {card.env.map((name) => (
            <div key={name} className="prov-var">
              <span className="mono">{name}</span>
              <span className="faint small">value hidden</span>
              <IconButton
               
                aria-label={`Remove ${name}`}
                disabled={busy}
                onClick={() =>
                  void run(() => onSave(card.preset, { env_remove: [name] }))
                }
              >
                <Icon name="x" />
              </IconButton>
            </div>
          ))}
          <form
            className="prov-var"
            onSubmit={(e) => {
              e.preventDefault();
              const name = envName.trim();
              if (!name) return;
              void run(() =>
                onSave(card.preset, { env_set: { [name]: envValue } }),
              ).then((failed) => {
                if (!failed) {
                  setEnvName("");
                  setEnvValue("");
                }
              });
            }}
          >
            <Input
              className="mono"
              aria-label="Variable name"
              placeholder="NAME"
              value={envName}
              onChange={(e) => setEnvName(e.target.value.toUpperCase())}
              spellCheck={false}
            />
            <Input
              type="password"
              aria-label="Value"
              placeholder="value"
              autoComplete="off"
              value={envValue}
              onChange={(e) => setEnvValue(e.target.value)}
            />
            <Button
              type="submit"
             
              disabled={busy || !envName.trim()}
            >
              Set
            </Button>
          </form>
        </div>
      </details>
      {error && (
        <RowStatus tone="bad">{error}</RowStatus>
      )}
      </div>
    </section>
  );
}

function AddAccount({
  provider,
  from,
  onAdd,
}: {
  provider: string;
  from: string;
  onAdd(from: string, name: string): Promise<string | null>;
}) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const label = NAMES[provider] ?? provider;
  return (
    <form
      className="prov-add"
      data-row=""
      onSubmit={(e) => {
        e.preventDefault();
        const account = name.trim();
        if (!account) return;
        void onAdd(from, account).then((failed) => {
          setError(failed);
          if (!failed) setName("");
        });
      }}
    >
      <span>Add another {label} account</span>
      <Input
        aria-label={`New ${label} account name`}
        placeholder="e.g. work"
        value={name}
        onChange={(e) => setName(e.target.value.toLowerCase())}
        spellCheck={false}
      />
      <Button type="submit" disabled={!name.trim()}>
        Add
      </Button>
      {error && (
        <RowStatus tone="bad">{error}</RowStatus>
      )}
    </form>
  );
}
