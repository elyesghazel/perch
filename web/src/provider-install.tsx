// Suggest and install providers (#79). The daemon looks for local model
// runtimes (Ollama, LM Studio) and offers vetted packages pinned to one
// version and SHA-256. Install shows the daemon's exact plan first; the
// confirm sends the plan's hash back, so only what was shown runs.

import { useCallback, useEffect, useState } from "react";

import type {
  InstallPlan,
  ProviderPackage,
  ProviderSuggest,
  ReplyResult,
  Request,
} from "./protocol";
import { Button, Input, RowStatus, Select, Skeleton, toast } from "./ui";

type Ask = (req: Request) => Promise<ReplyResult>;

function unwrap<T>(result: ReplyResult): { value: T } | { error: string } {
  if ("Err" in result) return { error: result.Err };
  const value = result.Ok as { ok?: boolean; error?: string };
  if (value?.ok !== true)
    return { error: value?.error ?? "perch did not answer" };
  return { value: result.Ok as T };
}

/** One argument as a shell would need it quoted, for showing only. */
function quote(arg: string): string {
  return /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, "'\\''")}'`;
}

export function SuggestedProviders({
  request,
  live,
  onInstalled,
}: {
  request: Ask;
  live: boolean;
  onInstalled?(): void;
}) {
  const [found, setFound] = useState<ProviderSuggest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const look = useCallback(async () => {
    const reply = unwrap<ProviderSuggest>(
      await request({ op: "provider_suggest" }),
    );
    if ("error" in reply) setError(reply.error);
    else {
      setError(null);
      setFound(reply.value);
    }
  }, [request]);
  useEffect(() => {
    if (live) void look();
  }, [live, look]);

  return (
    <div className="prov-suggest">
      <h4>Suggested</h4>
      {!found && (
        error ? <RowStatus tone="bad">{error}</RowStatus> : <Skeleton lines={2} label="Looking for local models" />
      )}
      {found && (
        <p className="muted small">
          {found.runtimes.length
            ? `Found ${found.runtimes
                .map(
                  (r) =>
                    `${r.name} (${r.models.length} model${r.models.length === 1 ? "" : "s"})`,
                )
                .join(", ")} on this machine.`
            : "No local model runtime found (Ollama on :11434, LM Studio on :1234)."}
        </p>
      )}
      {found?.packages.map((pkg) => (
        <Package
          key={pkg.package}
          pkg={pkg}
          runtimes={found.runtimes}
          request={request}
          onDone={() => {
            void look();
            onInstalled?.();
          }}
        />
      ))}
      {found && !found.packages.length && (
        <p className="muted small">No vetted package for this platform.</p>
      )}
    </div>
  );
}

function Package({
  pkg,
  runtimes,
  request,
  onDone,
}: {
  pkg: ProviderPackage;
  runtimes: ProviderSuggest["runtimes"];
  request: Ask;
  onDone(): void;
}) {
  const [runtime, setRuntime] = useState(pkg.runtime ?? "");
  const [model, setModel] = useState(pkg.model ?? "");
  const [baseUrl, setBaseUrl] = useState("");
  const [plan, setPlan] = useState<{
    plan: InstallPlan;
    confirm: string;
  } | null>(null);
  const [busy, setBusy] = useState<"plan" | "install" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const models = runtimes.find((r) => r.id === runtime)?.models ?? [];
  const ask = () => ({
    op: "provider_install" as const,
    package: pkg.package,
    ...(runtime ? { runtime, model } : {}),
    ...(runtime === "openai" ? { base_url: baseUrl } : {}),
  });
  const review = async () => {
    setBusy("plan");
    setDone(null);
    const reply = unwrap<{ plan: InstallPlan; confirm: string }>(
      await request(ask()),
    );
    setBusy(null);
    if ("error" in reply) setError(reply.error);
    else {
      setError(null);
      setPlan(reply.value);
    }
  };
  const install = async () => {
    if (!plan) return;
    setBusy("install");
    const handle = toast.progress(`Installing ${pkg.name}…`, "You can keep working.");
    const reply = unwrap<{ preset: string; version: string; sha256: string }>(
      await request({ ...ask(), confirm: plan.confirm }),
    );
    setBusy(null);
    if ("error" in reply) {
      handle.fail(`Couldn't install ${pkg.name}`, reply.error);
      return;
    }
    handle.ok(`${pkg.name} installed`, { body: `Version ${reply.value.version}, as ${reply.value.preset}.` });
    setError(null);
    setPlan(null);
    setDone(
      `Installed ${pkg.name} ${reply.value.version} as ${reply.value.preset}. SHA-256 ${reply.value.sha256}.`,
    );
    onDone();
  };
  const id = `prov-pkg-${pkg.package}`;
  return (
    <section className="prov-card" aria-labelledby={id} data-row="">
      <div className="prov-head">
        <span className="prov-title">
          <b id={id}>{pkg.name}</b>
          <span className="faint">
            {[pkg.version, pkg.installed ? "installed" : null, "free"]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </span>
        {pkg.suggested && <span className="prov-state ok">Suggested</span>}
      </div>
      <p className="muted small">{pkg.reason}</p>
      <div className="prov-form">
        <label>
          Model source
          <Select
            value={runtime}
            onChange={(e) => {
              setRuntime(e.target.value);
              setModel(
                runtimes.find((r) => r.id === e.target.value)?.models[0] ?? "",
              );
              setPlan(null);
            }}
          >
            <option value="">Set up later in the agent</option>
            {runtimes.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
            <option value="openai">OpenAI-compatible URL</option>
          </Select>
        </label>
        {runtime === "openai" && (
          <label>
            Base URL
            <Input
              value={baseUrl}
              placeholder="http://127.0.0.1:8080/v1"
              onChange={(e) => {
                setBaseUrl(e.target.value);
                setPlan(null);
              }}
            />
          </label>
        )}
        {runtime && (
          <label>
            Model
            {models.length ? (
              <Select
                value={model}
                onChange={(e) => {
                  setModel(e.target.value);
                  setPlan(null);
                }}
              >
                {models.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </Select>
            ) : (
              <Input
                value={model}
                onChange={(e) => {
                  setModel(e.target.value);
                  setPlan(null);
                }}
              />
            )}
          </label>
        )}
      </div>
      {plan && (
        <div className="prov-plan" aria-label="Install plan">
          <p className="small">
            perch will run exactly these commands, check the SHA-256 before
            unpacking, and keep {pkg.name} in <code>{plan.plan.folder}</code>.
            Nothing downloaded runs before you start an agent with it.
          </p>
          <pre>
            {plan.plan.commands.map((c) => c.map(quote).join(" ")).join("\n")}
          </pre>
          <p className="small">
            Preset <b>{plan.plan.preset}</b> runs{" "}
            <code>{plan.plan.preset_command.map(quote).join(" ")}</code>
            {plan.plan.agent_config && (
              <>
                {" "}
                with <code>{plan.plan.agent_config[0]}</code>:
              </>
            )}
          </p>
          {plan.plan.agent_config && (
            <pre>{JSON.stringify(plan.plan.agent_config[1], null, 2)}</pre>
          )}
          {plan.plan.notes.map((note) => (
            <p key={note} className="small muted">
              {note}
            </p>
          ))}
        </div>
      )}
      {error && (
        <RowStatus tone="bad">{error}</RowStatus>
      )}
      {done && <RowStatus tone="ok">{done}</RowStatus>}
      <div className="prov-add">
        {plan ? (
          <>
            <Button
              variant="quiet"
              disabled={busy !== null}
              onClick={() => setPlan(null)}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={busy !== null}
              onClick={() => void install()}
            >
              {busy === "install" ? "Installing…" : "Confirm and install"}
            </Button>
          </>
        ) : (
          <Button
           
            disabled={busy !== null || (runtime !== "" && !model)}
            onClick={() => void review()}
          >
            {busy === "plan"
              ? "Preparing…"
              : pkg.installed
                ? "Set up again…"
                : "Install…"}
          </Button>
        )}
      </div>
    </section>
  );
}
