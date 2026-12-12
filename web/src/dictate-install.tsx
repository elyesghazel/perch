// Install the dictation engine and a Whisper model on the server (#72), from
// the composer's offer, Settings and the setup wizard. The daemon's plan
// (URLs, sizes, pinned hashes, folders) is shown first; confirming sends its
// hash back. Progress is asked for while the install runs.

import { useCallback, useEffect, useRef, useState } from "react";
import { visible } from "./agent";
import { type ModelSize, SIZES, dictationPrefs, dictationServer } from "./dictation";
import {
  type DictationPlan,
  type DictationSetup,
  engineText,
  missing,
  percent,
  progressText,
  size,
  working,
} from "./dictation-install";
import { usePrefsDictation } from "./dictate";
import type { ReplyResult, Request } from "./protocol";
import { Button, RowStatus, Select, Skeleton, ProgressBar, toast, type ToastHandle } from "./ui";

type Ask = (req: Request) => Promise<ReplyResult>;

const POLL_MS = 700;

function unwrap<T>(result: ReplyResult): { value: T } | { error: string } {
  if ("Err" in result) return { error: result.Err };
  const value = result.Ok as { ok?: boolean; error?: string };
  if (value?.ok !== true) return { error: value?.error ?? "perch did not answer" };
  return { value: result.Ok as T };
}

/** Follows an install the server runs, in a toast that outlives Settings:
 * work in progress, then ready or what went wrong. */
async function follow(request: Ask, handle: ToastHandle) {
  for (;;) {
    await new Promise((done) => window.setTimeout(done, POLL_MS * 2));
    const reply = unwrap<DictationSetup>(await request({ op: "dictation_setup" }));
    if ("error" in reply) return handle.fail("Couldn't follow the install", reply.error);
    const job = reply.value.job;
    if (job && working(job)) continue;
    if (job?.state === "failed") return handle.fail("Couldn't install dictation", job.error);
    if (job?.state === "cancelled") return handle.dismiss();
    return handle.ok("Dictation ready", { body: "The mic works now." });
  }
}

export function DictationInstall({
  request,
  live,
  manage = false,
  asked = 0,
}: {
  request: Ask;
  live: boolean;
  /** Also list the models, to use or remove them. */
  manage?: boolean;
  /** Counts up when something else on the page asks for the install plan. */
  asked?: number;
}) {
  const prefs = usePrefsDictation();
  const [setup, setSetup] = useState<DictationSetup | null>(null);
  const [model, setModel] = useState<ModelSize>(prefs.model);
  const [plan, setPlan] = useState<DictationPlan | null>(null);
  const [removing, setRemoving] = useState<ModelSize | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seen = useRef<number | null>(null);

  const take = useCallback((next: DictationSetup) => {
    // Something was installed or removed: composers ask what works now.
    if (seen.current !== null && seen.current !== next.changes) dictationServer.changed();
    seen.current = next.changes;
    setSetup(next);
  }, []);
  const send = useCallback(
    async (req: Request) => {
      const reply = unwrap<DictationSetup>(await request(req));
      if ("error" in reply) setError(reply.error);
      else {
        setError(null);
        take(reply.value);
      }
      return !("error" in reply);
    },
    [request, take],
  );

  useEffect(() => {
    if (live) void send({ op: "dictation_setup" });
  }, [live, send]);
  const running = working(setup?.job ?? null);
  useEffect(() => {
    if (!live || !running) return;
    const timer = window.setTimeout(() => void send({ op: "dictation_setup" }), POLL_MS);
    return () => window.clearTimeout(timer);
  }, [live, running, setup, send]);

  const reviewing = useRef<() => void>(() => {});
  useEffect(() => {
    if (asked) reviewing.current();
  }, [asked]);

  if (!setup) {
    return error ? <RowStatus tone="bad">{visible(error)}</RowStatus> : <Skeleton lines={2} label="Asking the server" />;
  }

  const job = setup.job;
  const review = async () => {
    setBusy(true);
    const reply = unwrap<DictationPlan>(await request({ op: "dictation_install", model }));
    setBusy(false);
    if ("error" in reply) setError(reply.error);
    else {
      setError(null);
      setPlan(reply.value);
    }
  };
  reviewing.current = () => {
    if (live && !busy && !running) void review();
  };
  const confirm = async () => {
    if (!plan) return;
    setBusy(true);
    const wanted = plan.plan.model;
    const handle = toast.progress("Installing dictation…", `${size(plan.plan.bytes)} to download. You can keep working.`);
    if (await send({ op: "dictation_install", model: wanted, confirm: plan.confirm })) {
      dictationPrefs.set({ model: wanted });
      void follow(request, handle);
    } else handle.dismiss();
    setPlan(null);
    setBusy(false);
  };
  const remove = async (id: ModelSize) => {
    setRemoving(null);
    await send({ op: "dictation_remove", model: id });
  };
  const bytes = (id: ModelSize) => setup.models.find((m) => m.id === id)?.bytes;
  const have = setup.models.filter((m) => m.installed);

  return (
    <div className="dict-install" data-row="">
      <p className="muted small">Engine: {engineText(setup)}.</p>
      {manage && setup.needs_model && have.length > 0 && (
        <ul className="dict-models" aria-label="Models on the server">
          {have.map((m) => (
            <li key={m.id}>
              <span>
                <b>{m.id}</b>
                {m.bytes ? <span className="faint"> {size(m.bytes)}</span> : null}
              </span>
              <span className="spacer" />
              {prefs.model === m.id ? (
                <span className="faint">In use</span>
              ) : (
                <Button variant="quiet" onClick={() => dictationPrefs.set({ model: m.id })}>
                  Use
                </Button>
              )}
              {!m.removable ? (
                <span className="faint" title="perch did not download this file: remove it on the server">
                  added by hand
                </span>
              ) : removing === m.id ? (
                <>
                  <Button variant="quiet" onClick={() => setRemoving(null)}>
                    Keep
                  </Button>
                  <Button disabled={!live} onClick={() => void remove(m.id)}>
                    Delete {m.id}
                  </Button>
                </>
              ) : (
                <Button variant="quiet" disabled={!live || running} onClick={() => setRemoving(m.id)}>
                  Delete
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {job && running ? (
        <div className="dict-progress">
          <p className="small" role="status">
            {progressText(job)}
          </p>
          <ProgressBar max={100} value={job.state === "checking" ? 0 : percent(job)} indeterminate={job.state === "checking"} label="Install progress" />
          <div className="dict-act">
            <Button variant="quiet" disabled={!live} onClick={() => void send({ op: "dictation_cancel" })}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <>
          {job?.state === "done" && <p className="small">Installed. The mic works now.</p>}
          {job?.state === "cancelled" && <p className="small muted">Install cancelled; nothing was kept.</p>}
          {job?.state === "failed" && (
            <RowStatus tone="bad">Install failed: {visible(job.error ?? "unknown reason")}</RowStatus>
          )}
          {setup.enabled && setup.needs_model && (setup.engine.source !== "none" || setup.engine.installable) && (
            <div className="dict-act">
              <label className="set-sub">
                Model
                <Select
                  value={model}
                  onChange={(e) => {
                    setModel(e.target.value as ModelSize);
                    setPlan(null);
                  }}
                >
                  {SIZES.map((id) => (
                    <option key={id} value={id}>
                      {id}
                      {bytes(id) ? `, ${size(bytes(id)!)}` : ""}
                      {setup.models.some((m) => m.id === id && m.installed) ? " (on the server)" : ""}
                    </option>
                  ))}
                </Select>
              </label>
              {!plan && missing(setup, model) && (
                <Button disabled={!live || busy} onClick={() => void review()}>
                  Install…
                </Button>
              )}
            </div>
          )}
          {setup.enabled && !setup.needs_model && missing(setup, model) && !plan && (
            <div className="dict-act">
              <Button disabled={!live || busy} onClick={() => void review()}>
                Install…
              </Button>
            </div>
          )}
          {!setup.enabled && <p className="muted small">Dictation is turned off on this machine: turn it on above, then restart perch.</p>}
        </>
      )}
      {plan && !running && (
        <div className="prov-plan" aria-label="Install plan">
          <p className="small">
            perch downloads {size(plan.plan.bytes)} to the server and keeps a file only if its size and SHA-256 match:
          </p>
          <ul className="dict-plan">
            {plan.plan.items.map((item) => (
              <li key={item.what}>
                <b>
                  {visible(item.name)}, {size(item.bytes)}
                </b>
                <code>{visible(item.url)}</code>
                <span className="faint">
                  SHA-256 <code>{item.sha256}</code>
                </span>
                <span className="faint">
                  to <code>{visible(item.to)}</code>
                </span>
              </li>
            ))}
          </ul>
          {plan.plan.notes.map((note) => (
            <p key={note} className="small muted">
              {visible(note)}
            </p>
          ))}
          <div className="dict-act">
            <Button variant="quiet" disabled={busy} onClick={() => setPlan(null)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!live || busy} onClick={() => void confirm()}>
              Download and install
            </Button>
          </div>
        </div>
      )}
      {error && (
        <RowStatus tone="bad">{visible(error)}</RowStatus>
      )}
    </div>
  );
}
