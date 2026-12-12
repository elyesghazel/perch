import { deviceLabel } from "./device-label";
import { cleanCode, CODE_LENGTH } from "./pair-code";
import { Logo } from "./icons";
import { type FormEvent, Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { Machines, useEnvironments } from "./env-view";
import { Pressable, Input, ErrorText } from "./ui";

/** The one-time code from a `perch pair` QR link (`/#pair=CODE`). It is taken
 * out of the address bar at once, so it never stays in history. */
export function takePairCode(): string | null {
  const match = /^#pair=([A-Za-z0-9-]{1,64})$/.exec(location.hash);
  if (!match) return null;
  history.replaceState(null, "", location.pathname + location.search);
  return match[1];
}

export function defaultLabel(): string {
  return deviceLabel(navigator.userAgent, window.__PERCH_DESKTOP__?.environments === true);
}

/** One real input under eight boxes, so paste and phone keyboards just work. */
function CodeBoxes({ value, onChange }: { value: string; onChange(next: string): void }) {
  const [focused, setFocused] = useState(false);
  const cursor = Math.min(value.length, CODE_LENGTH - 1);
  return (
    <div className="code-boxes">
      {Array.from({ length: CODE_LENGTH }, (_, i) => (
        <Fragment key={i}>
          {i === CODE_LENGTH / 2 && <i aria-hidden="true">-</i>}
          <span aria-hidden="true" className={focused && i === cursor ? "cur" : undefined}>
            {value[i]}
          </span>
        </Fragment>
      ))}
      <Input bare
        aria-label="Pairing code"
        value={value}
        autoFocus={!value}
        autoComplete="off"
        autoCapitalize="characters"
        autoCorrect="off"
        spellCheck={false}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(event) => onChange(cleanCode(event.target.value))}
        onPaste={(event) => {
          event.preventDefault();
          onChange(cleanCode(event.clipboardData.getData("text")));
        }}
      />
    </div>
  );
}

/** In the desktop app, the other environments: a way back from one this app
 * isn't paired with or can't reach (#227). Nothing in a browser. */
function Elsewhere() {
  const envs = useEnvironments();
  const others = envs.list.filter((env) => !env.current);
  if (!others.length) return null;
  return (
    <section className="card-envs" aria-label="Other environments">
      <p className="faint">Or go back to</p>
      <Machines envs={{ ...envs, list: others }} live={false} />
    </section>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <main className="card">
      <p className="card-brand">
        <Logo />
        <b>perch</b>
        <span className="faint">{location.host}</span>
      </p>
      {children}
      <Elsewhere />
    </main>
  );
}

export function PairForm({ code: linked = "", autoSubmit = false, notice, onPaired }: {
  code?: string;
  autoSubmit?: boolean;
  /** Why a device that was paired sees this form again (#180). */
  notice?: string;
  onPaired(label: string): void;
}) {
  const [code, setCode] = useState(() => cleanCode(linked));
  const [label, setLabel] = useState(defaultLabel);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const complete = code.length === CODE_LENGTH;
  const form = useRef<HTMLFormElement>(null);
  const started = useRef(false);

  useEffect(() => {
    if (!autoSubmit || started.current || !form.current) return;
    started.current = true;
    form.current.requestSubmit();
  }, [autoSubmit]);

  // Another link opened while this one is on screen.
  useEffect(() => {
    if (linked) setCode(cleanCode(linked));
  }, [linked]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!complete || busy || !label.trim()) return;
    setBusy(true);
    setError(null);
    try {
      // Same origin: the daemon answers with an HttpOnly cookie and keeps the
      // token out of the body.
      const response = await fetch("/pair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, label: label.trim() }),
        credentials: "same-origin",
        cache: "no-store",
      });
      if (response.ok) {
        onPaired(label.trim());
        return;
      }
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      setError(body?.error ?? `pairing failed (${response.status})`);
    } catch {
      setError("perch is not reachable.");
    }
    setBusy(false);
  }

  return (
    <Shell>
      <h1>{notice ? "Pair this device again" : "Pair this device"}</h1>
      {notice && (
        <ErrorText role="status">
          {notice}
        </ErrorText>
      )}
      <p className="muted">
        On the server run <code>perch pair --label NAME</code> and type the code it shows, or scan
        its QR code with the phone.
      </p>
      <form ref={form} onSubmit={submit}>
        <CodeBoxes
          value={code}
          onChange={(next) => {
            setCode(next);
            setError(null);
          }}
        />
        <label htmlFor="label">Name this device</label>
        <Input bare
          id="label"
          value={label}
          maxLength={64}
          autoComplete="off"
          onChange={(event) => setLabel(event.target.value)}
        />
        <Pressable type="submit" disabled={busy || !complete || !label.trim()}>
          {busy ? "Pairing…" : "Pair"}
        </Pressable>
      </form>
      {error && (
        <ErrorText role="alert">
          {error}
        </ErrorText>
      )}
      <p className="faint card-foot">
        Codes last 5 minutes. Revoke devices later in Settings or with <code>perch devices revoke</code>.
      </p>
    </Shell>
  );
}

/** The daemon refused the connection for something pairing can't fix. */
export function Refused({ reason, onRetry }: { reason: string; onRetry(): void }) {
  return (
    <Shell>
      <h1>Not connected</h1>
      <p>{reason}</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onRetry();
        }}
      >
        <Pressable type="submit">Try again</Pressable>
      </form>
    </Shell>
  );
}
