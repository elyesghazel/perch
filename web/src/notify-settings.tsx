// Settings, Notifications (#85): turn each kind of ring and the sound on or
// off. Saved in the daemon's config.toml, so phones get the same choice.

import { useEffect, useState } from "react";

import { KIND_OPTIONS, readKinds } from "./notify-kinds";
import type { NotifyKinds, ReplyResult, Request } from "./protocol";

type Ask = (req: Request) => Promise<ReplyResult>;

function reply(result: ReplyResult): { kinds: NotifyKinds } | { error: string } {
  if ("Err" in result) return { error: result.Err };
  const value = result.Ok as { ok?: boolean; error?: string; kinds?: unknown };
  if (value?.ok !== true) return { error: value?.error ?? "perch did not answer" };
  if (!value.kinds) return { error: "Update the daemon to change notification preferences." };
  return { kinds: readKinds(value.kinds) };
}

export function NotifyKindsSettings({ request, live }: { request: Ask; live: boolean }) {
  const [kinds, setKinds] = useState<NotifyKinds | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!live) return;
    let active = true;
    void request({ op: "notify_status" }).then((result) => {
      if (!active) return;
      const got = reply(result);
      setError("error" in got ? got.error : null);
      setKinds("kinds" in got ? got.kinds : null);
    });
    return () => {
      active = false;
    };
  }, [live, request]);
  const set = async (key: keyof NotifyKinds, on: boolean) => {
    const before = kinds;
    setBusy(true);
    // A controlled switch would snap back until the reply arrives.
    setKinds(before && { ...before, [key]: on });
    const got = reply(await request({ op: "notify_kinds", [key]: on }));
    setBusy(false);
    if ("error" in got) {
      setKinds(before);
      setError(got.error);
    } else {
      setError(null);
      setKinds(got.kinds);
    }
  };
  return (
    <div className="set-g notify-kinds">
      {KIND_OPTIONS.map((o) => (
        <label key={o.key} className="set-r set-sw">
          <span>
            {o.name}
            <span className="faint">{o.note}</span>
          </span>
          <input
            type="checkbox"
            className="a-switch"
            aria-label={o.name}
            checked={kinds?.[o.key] ?? true}
            disabled={!live || !kinds || busy}
            onChange={(e) => void set(o.key, e.target.checked)}
          />
        </label>
      ))}
      {error && (
        <p className="remote-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
