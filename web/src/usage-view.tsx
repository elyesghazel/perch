// The limits pill in the top bar and its popover (screens 05 and 05b, #65).
// Its rings stand alone: the Usage tab is the token history (#220).

import { useEffect, useRef, useState } from "react";
import { providerName } from "./agent";
import { desktopUsage } from "./environments";
import { Icon, ProviderMark } from "./icons";
import { type Account, brandName, presetLabel } from "./model-choice";
import type { ReplyResult } from "./protocol";
import {
  RINGS,
  type SharedUsage,
  type UsageRow,
  ago,
  agents,
  confirmText,
  providerShare,
  ringShare,
  rowName,
  runsOut,
  shareRows,
  sharedUsage,
  unmatched,
  usageTone,
  windowPassed,
} from "./usage";
import type { UsageWindow } from "./protocol";
import { Button, MeterGroup, MeterRow, Pressable, Tag } from "./ui";

const SHARE_EVERY_MS = 30_000;

/** In the desktop app: hands the shell this environment's accounts whenever
 * they change, and keeps what the other environments reported (#135). Null in
 * a browser, under an older app, and until `ready`. */
export function useSharedUsage(rows: UsageRow[], ready: boolean): SharedUsage | null {
  const share = useRef(desktopUsage());
  const [shared, setShared] = useState<SharedUsage | null>(null);
  const mine = JSON.stringify(shareRows(rows));
  useEffect(() => {
    const send = share.current;
    if (!send || !ready) return;
    let stop = false;
    let timer = 0;
    const ask = async () => {
      let next: SharedUsage | null = null;
      try {
        next = sharedUsage(await send(JSON.parse(mine)));
      } catch {
        // An older app, or this window is being replaced: asked again only
        // when this environment's accounts change.
      }
      if (stop) return;
      setShared(next);
      if (next) timer = window.setTimeout(() => void ask(), SHARE_EVERY_MS);
    };
    void ask();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [mine, ready]);
  return shared;
}

/** "16:00" today, "Mon 18:00" on another day. */
export function resetTime(seconds: number): string {
  const at = new Date(seconds * 1000);
  const today = at.toDateString() === new Date().toDateString();
  return at.toLocaleString([], { weekday: today ? undefined : "short", hour: "2-digit", minute: "2-digit" });
}

/** The time now in Unix seconds, ticking, so passed resets drop out. */
export function useNow(): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 20_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function Arc({ r, share }: { r: number; share: number | null }) {
  const length = 2 * Math.PI * r;
  return (
    <>
      <circle className="g-t" cx="10" cy="10" r={r} />
      {share !== null && share > 0 && (
        <circle
          className="g-v"
          cx="10"
          cy="10"
          r={r}
          strokeDasharray={`${(length * Math.min(100, share)) / 100} ${length}`}
          transform="rotate(-90 10 10)"
        />
      )}
    </>
  );
}

/** The limits as two rings, Claude outside and Codex inside: the pill's
 * picture, now on the sidebar's Usage row (#316). */
export function UsageRing({ rows }: { rows: UsageRow[] }) {
  const [outer, inner] = RINGS.map((p) => providerShare(rows, p));
  return (
    <svg className={`g2${rows.some((r) => r.atLimit) ? " is-hot" : ""}`} viewBox="0 0 20 20" aria-hidden="true">
      <Arc r={8} share={outer} />
      <Arc r={4} share={inner} />
    </svg>
  );
}

/** One limit as a bar: how much is used, how much of the window has passed
 * (the mark), when it resets, and when it runs out at this rate if that is
 * before the reset. */
function Limit({ label, name, window, readAt, now }: {
  label: string;
  name: string;
  window: UsageWindow | null;
  readAt: number;
  now: number;
}) {
  if (!window) return <MeterRow label={label} value={null} end="" valueText={`${name}: no current report`} />;
  const tone = usageTone(window.used);
  const passed = windowPassed(window, now);
  const pace = passed === null ? null : Math.round(passed * 100);
  const out = runsOut(window, readAt, now);
  const reset = window.resets_at && window.resets_at > now ? resetTime(window.resets_at) : "";
  const text = [
    `${window.used}% used`,
    pace === null ? "" : `${pace}% of the window passed`,
    reset ? `resets ${reset}` : "",
    out ? `runs out about ${resetTime(out)}` : "",
  ].filter(Boolean).join(", ");
  return (
    <MeterRow
      label={label}
      value={window.used}
      tone={tone}
      mark={pace}
      valueText={`${name}: ${text}`}
      end={reset}
      detail={out ? { text: `Runs out about ${resetTime(out)}`, tone: tone ?? "warn" } : undefined}
    />
  );
}

/** Whether an account has a limit to show as a bar. */
export function hasLimits(row: UsageRow): boolean {
  return !!(row.fiveHour || row.weekly || (row.atLimit && row.paused.length));
}

/** An account's limits, 5 hours and week, as bars (the Usage popup and the
 * Overview's card). Nothing when neither window was reported. */
export function UsageLimits({ row, now }: { row: UsageRow; now: number }) {
  // Agents parked at the limit: the 5-hour window is full, whatever it said.
  const parked = row.atLimit && row.paused.length > 0;
  const five: UsageWindow | null = parked
    ? { kind: "five_hour", used: 100, resets_at: row.fiveHour?.resets_at }
    : row.fiveHour;
  if (!hasLimits(row)) return null;
  return (
    <MeterGroup className="u-lim">
      <Limit label="5 h" name="5-hour window" window={five} readAt={row.updatedAt} now={now} />
      <Limit label="Week" name="Weekly limit" window={row.weekly} readAt={row.updatedAt} now={now} />
    </MeterGroup>
  );
}

/** What tells an account from the provider's others, as the Overview's card
 * and the popup show it next to the provider's name ("Work"). */
export function usageLabel(row: UsageRow, accounts: Account[]): string {
  const account = accounts.find((a) => a.provider === row.provider && a.preset === row.label);
  return account ? presetLabel(account.provider, account.preset) : presetLabel(row.provider, row.suffix);
}

/** The environments an account was seen in, the one that read it marked. */
export function EnvTags({ row }: { row: UsageRow }) {
  return (
    <>
      {row.envs.map((env) => (
        <Tag key={env} title={row.from === env || (!row.from && env === row.envs[0]) ? "The numbers shown were read here" : "Signed in here too"}>
          {env}
        </Tag>
      ))}
    </>
  );
}

function Row({ row, label, now, onUse }: { row: UsageRow; label: string; now: number; onUse(): void }) {
  const pending = row.attempt?.state === "pending";
  return (
    <div className={`u-p${row.atLimit ? " is-full" : ""}`}>
      <b className="u-ph">
        <ProviderMark provider={row.provider} />
        {brandName(row.provider)}
        {label && <span className="u-acct">{label}</span>}
        <EnvTags row={row} />
      </b>
      <UsageLimits row={row} now={now} />
      <div className="u-pt">
        {row.atLimit && (
          <span className="u-amb">At the limit{row.resumesAt ? `, resumes ${resetTime(row.resumesAt)}` : ""}</span>
        )}
        {!hasLimits(row) && <span>{row.note && row.updatedAt === 0 ? row.note : "No current report"}</span>}
        {row.paused.length > 0 && <span>{agents(row.paused.length)} paused</span>}
        {row.updatedAt > 0 && (
          <span className="faint">
            Read {ago(now, row.updatedAt)}
            {row.from ? ` by ${row.from}${row.offline ? ", now offline" : ""}` : ""}
          </span>
        )}
        {row.from && row.updatedAt === 0 && row.offline && <span className="faint">{row.from} is offline</span>}
        {row.note && row.updatedAt > 0 && <span className="u-amb">{row.note}</span>}
      </div>
      {(row.resets > 0 || row.attempt) && (
        <div className="u-free">
          <div className="u-free-t">
            {row.resets > 0 && <b>{row.resets === 1 ? "1 free reset" : `${row.resets} free resets`}</b>}
            <span role="status">{row.attempt?.message ?? "Resets the limit now, paused agents resume."}</span>
          </div>
          {row.resets > 0 && (
            <Button variant="primary" disabled={pending} onClick={onUse}>
              Use 1 of {row.resets}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

export interface UsageProps {
  rows: UsageRow[];
  /** The agent presets, to name the accounts as the Overview does. */
  accounts: Account[];
  /** Unix seconds, for the age of a reading. */
  now: number;
  live: boolean;
  /** Closed, open, or open with the confirm for an account. */
  open: boolean | { confirm: string };
  onOpen(open: boolean | { confirm: string }): void;
  onReset(provider: string, account: string, expect: number): Promise<ReplyResult>;
}

export function Usage({ rows, accounts, now, live, open, onOpen, onReset }: UsageProps) {
  const box = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const asked = typeof open === "object" ? open.confirm : null;
  const confirm = rows.find((r) => !r.remote && r.account !== null && r.account === asked && r.resets > 0) ?? null;
  const confirmName = confirm ? rowName(confirm, providerName(confirm.provider)) : "";
  const text = confirm ? confirmText(confirm, providerName(confirm.provider)) : null;
  // The count the confirm was first shown with: a change means reading it
  // again. Until it is captured nothing can be sent.
  const [seen, setSeen] = useState<number | null>(null);
  const shown = confirm !== null;
  useEffect(() => setSeen(confirm ? confirm.resets : null), [asked, shown]);

  const isOpen = open !== false;
  useEffect(() => {
    if (!isOpen) {
      setError(null);
      return;
    }
    const outside = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) onOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [isOpen, onOpen]);

  const [outer, inner] = RINGS.map((p) => providerShare(rows, p));
  const hot = rows.some((r) => r.atLimit);
  const summary = rows
    .map((r) => `${rowName(r, providerName(r.provider))} ${ringShare(r) === null ? "no report" : `${ringShare(r)}%`}`)
    .join(", ");

  const use = async () => {
    if (!confirm?.account || seen === null) return;
    setError(null);
    onOpen(true);
    const result = await onReset(confirm.provider, confirm.account, seen);
    if ("Err" in result) setError(result.Err);
  };

  return (
    <div className="usage" ref={box}>
      <Pressable
        className={`u-pill${hot ? " is-hot" : ""}${isOpen ? " is-open" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-label="Limits"
        title={summary ? `Limits: ${summary}` : "Limits"}
        onClick={() => onOpen(!isOpen)}
      >
        <svg className="g2" viewBox="0 0 20 20" aria-hidden="true">
          <Arc r={8} share={outer} />
          <Arc r={4} share={inner} />
        </svg>
      </Pressable>
      {isOpen && (
        <div className="u-pop" role="dialog" aria-label="Usage">
          <div className="u-pop-h">
            <span>Usage</span>
            <span className="faint">5-hour windows and weekly caps</span>
          </div>
          {rows.length === 0 && (
            <p className="u-pop-f">No Claude or Codex account is set up. Add one in Settings, Accounts.</p>
          )}
          {rows.map((row) => (
            <Row
              key={row.remote ? `group:${row.group}` : `:${row.account ?? row.provider}`}
              row={row}
              label={usageLabel(row, accounts)}
              now={now}
              onUse={() => row.account && onOpen({ confirm: row.account })}
            />
          ))}
          {error && (
            <p className="u-pop-f u-err" role="alert">
              {error}
            </p>
          )}
          {confirm && text && (
            <div className="u-conf" role="alertdialog" aria-label={`Use a free ${confirmName} reset?`}>
              <div className="u-conf-h">
                <ProviderMark provider={confirm.provider} />
                Use a free {confirmName} reset?
              </div>
              <p>{text.what}</p>
              <p className="faint">{text.account}</p>
              <p className="faint">{text.left}</p>
              {seen !== null && confirm.resets !== seen && (
                <p className="u-amb">The number of resets changed. Close this and look again.</p>
              )}
              <div className="u-conf-b">
                <Button variant="quiet" autoFocus onClick={() => onOpen(true)}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  disabled={!live || confirm.resets !== seen}
                  onClick={() => void use()}
                >
                  <Icon name="refresh" />
                  Use reset
                </Button>
              </div>
            </div>
          )}
          {rows.length > 0 && (
            <div className="u-pop-f">
              The mark on a bar is how far into the window you are.
              {rows.some((r) => r.resets > 0 || r.attempt) &&
                " Free resets show where a provider lets perch use them; Claude Code offers its own only in its terminal."}
              {unmatched(rows) && " Logins perch can't recognise, such as API keys, show once per machine."}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
