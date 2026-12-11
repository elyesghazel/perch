// The Usage page (#220, #319): the limits and the accounts on top, then
// tokens per day from the daemon's history, stacked by account, with what
// they would cost at API list prices.

import { type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ProviderMark } from "./icons";
import { desktopUsageHistory } from "./environments";
import { type Choice, type Shared, choices, envNotes, sameChoice, sharedHistory, viewOf, withSlice } from "./usage-envs";
import type { Request, ReplyResult, UsageHistory } from "./protocol";
import {
  type Bar,
  type Counts,
  type Grain,
  OTHER,
  PERIODS,
  type Period,
  accountViews,
  caption,
  chartBars,
  chartRange,
  costLine,
  costText,
  grainFor,
  localDay,
  periodRange,
  scaleTop,
  shortDate,
  tableLines,
  tokens,
  totals,
  utcOffsets,
} from "./usage-history";
import { Pressable, cx } from "./ui";

/** How often the page reads again while a scan runs. */
const POLL_MS = 4000;
/** How often the shell is handed the history again, to hear which environments answer. */
const SHARE_EVERY_MS = 30_000;
/** Offsets are sent from this far back: older records use the first one. */
const OFFSET_YEARS = 6;
const PLOT_H = 128;

type Ask = (req: Request) => Promise<ReplyResult>;

interface Loaded {
  history: UsageHistory | null;
  error: string | null;
  /** A scan runs: started here, or by the daemon's own schedule. */
  scanning: boolean;
}

/** Read the history, ask once for a scan, and read again while one runs. A
 * view-only device is refused the scan and only reads. */
function useHistory(request: Ask, live: boolean, supported: boolean, sessions: boolean): Loaded {
  const [loaded, setLoaded] = useState<Loaded>({ history: null, error: null, scanning: false });
  const asked = useRef(false);
  useEffect(() => {
    if (!live || !supported) return;
    let gone = false;
    let timer = 0;
    const read = async () => {
      const now = Date.now();
      const from = now - OFFSET_YEARS * 365 * 86_400_000;
      const reply = await request({ op: "usage_history", offsets: utcOffsets(from, now + 2 * 86_400_000), ...(sessions ? { sessions: true } : {}) });
      if (gone) return false;
      const value = "Err" in reply ? null : (reply.Ok as UsageHistory | { ok: false; error?: string });
      if (!value || !value.ok) {
        const error = "Err" in reply ? reply.Err : (value as { error?: string } | null)?.error ?? "no answer";
        setLoaded((l) => ({ ...l, error, scanning: false }));
        return false;
      }
      setLoaded({ history: value, error: null, scanning: value.scan.running });
      return value.scan.running;
    };
    const poll = async (again: boolean) => {
      if (gone || !again) return;
      timer = window.setTimeout(async () => poll(await read()), POLL_MS);
    };
    void (async () => {
      let running = await read();
      if (!asked.current && !gone) {
        const scan = await request({ op: "usage_scan" });
        const ok = !("Err" in scan) && (scan.Ok as { ok?: boolean; running?: boolean } | null)?.ok === true;
        // Refused (a view-only device, a pane): reading is all it does.
        if (!ok) asked.current = true;
        else if ((scan.Ok as { running?: boolean }).running) {
          running = true;
          if (!gone) setLoaded((l) => ({ ...l, scanning: true }));
        }
      }
      void poll(running);
    })();
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [request, live, supported, sessions]);
  return loaded;
}

/** The plot's width in px, following resizes. */
function useWidth() {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [box, width] as const;
}

export interface UsagePageProps {
  request: Ask;
  live: boolean;
  /** The daemon keeps a history (feature `usage_history`). */
  supported: boolean;
  /** Limits and Accounts, above the history (#319). */
  top?: ReactNode;
}

/** In the desktop app: hands the shell this environment's history and keeps
 * what it makes of every environment's (#226). Null in a browser, under an
 * older app, and until the first answer. */
function useSharedHistory(history: UsageHistory | null): Shared | null {
  const share = useRef(desktopUsageHistory());
  const [shared, setShared] = useState<Shared | null>(null);
  // The history changes with every poll of a scan: it is handed over when its
  // size or its scan changes, and every so often to hear who answers.
  const key = history ? `${history.rows.length} ${history.sessions?.length ?? 0} ${history.since_ms} ${history.scan.finished_ms}` : "";
  const latest = useRef(history);
  latest.current = history;
  useEffect(() => {
    const send = share.current;
    if (!send || !latest.current) return;
    let stop = false;
    let timer = 0;
    const ask = async () => {
      const h = latest.current;
      if (!h) return;
      let next: Shared | null = null;
      try {
        next = sharedHistory(
          await send({ rows: h.rows, accounts: h.accounts, sessions: h.sessions ?? [], sessions_known: h.sessions_known === true, since: h.since }),
        );
      } catch {
        // An older app, or this window is being replaced: asked again at the
        // next change of the history.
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
  }, [key]);
  return shared;
}

const clock = (unixSeconds: number) =>
  unixSeconds > 0 ? new Date(unixSeconds * 1000).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "an unknown time";

export function UsagePage({ request, live, supported, top }: UsagePageProps) {
  const desktop = useRef(desktopUsageHistory() !== null);
  const { history: own, error, scanning } = useHistory(request, live, supported, desktop.current);
  const shared = useSharedHistory(own);
  const [picked, setPicked] = useState<Choice | null>(null);
  const options = choices(shared);
  // Until another is picked, this environment alone, as without the app.
  const here = shared?.envs.find((e) => e.here);
  const choice: Choice | null = picked ?? (here ? { env: here.name } : null);
  const ownOnly = !shared || options.length === 0 || (choice !== null && "env" in choice && choice.env === here?.name);
  const history = own && shared && choice && !ownOnly ? withSlice(own, viewOf(shared, choice)) : own;
  const notes = shared && choice && options.length > 0 ? envNotes(shared, choice, clock) : [];
  const [period, setPeriod] = useState<Period>("30d");
  const [chosen, setChosen] = useState<string | null>(null);
  const [hover, setHover] = useState<number | null>(null);

  const head = (
    <header className="uh-head">
      <h1>Usage</h1>
      {scanning && history?.since && <span className="uh-note" role="status">Reading new log lines</span>}
      <nav className="uh-periods" aria-label="Period">
        {PERIODS.map((p) => (
          <Pressable
            key={p.id}
            className="uh-period"
            aria-pressed={period === p.id}
            onClick={() => {
              setPeriod(p.id);
              setHover(null);
            }}
          >
            {p.label}
          </Pressable>
        ))}
      </nav>
    </header>
  );
  const envs = options.length > 0 && choice && (
    <>
      <nav className="uh-envs" aria-label="Environment">
        {options.map((o) => (
          <Pressable
            key={"all" in o ? "all:" : `env:${o.env}`}
            className="uh-period"
            aria-pressed={sameChoice(o, choice)}
            onClick={() => {
              setPicked(o);
              setHover(null);
            }}
          >
            {"all" in o ? "All environments" : o.env}
          </Pressable>
        ))}
      </nav>
      {notes.map((n) => (
        <p key={n} className="uh-envnote" role="status">
          {n}
        </p>
      ))}
    </>
  );

  let quiet: string | null = null;
  if (!supported) quiet = "This perch daemon keeps no usage history. Update it to see one.";
  else if (error) quiet = `The usage history could not be read: ${error}`;
  else if (!history) quiet = live ? "Reading the usage history" : "Not connected";
  else if (!history.since) quiet = scanning ? "Reading the Claude Code and Codex logs" : "No token use recorded yet.";

  return (
    <div className="uh-page">
      <div className="uh">
        {head}
        {top && <div className="uh-top">{top}</div>}
        <h2 className="uh-sub">Tokens per day</h2>
        {envs}
        {quiet || !history ? (
          <p className="uh-quiet" role="status">
            {quiet}
          </p>
        ) : (
          <Body
            history={history}
            period={period}
            chosen={chosen}
            onChoose={(id) => {
              setChosen(id);
              setHover(null);
            }}
            hover={hover}
            onHover={setHover}
          />
        )}
      </div>
    </div>
  );
}

interface BodyProps {
  history: UsageHistory;
  period: Period;
  chosen: string | null;
  onChoose(id: string | null): void;
  hover: number | null;
  onHover(index: number | null): void;
}

function Body({ history, period, chosen, onChoose, hover, onHover }: BodyProps) {
  const today = localDay(Date.now());
  const accounts = useMemo(() => accountViews(history), [history]);
  const range = periodRange(period, today, history.since);
  const chart = chartRange(range);
  const lines = useMemo(() => tableLines(history.rows, accounts, range), [history, accounts, range.from, range.to]);
  // A filter on an account without tokens in this period shows everything.
  const filter = lines.some((l) => l.account.id === chosen) ? chosen : null;
  const [plot, width] = useWidth();
  const grain = grainFor(chart, width || 600);
  const bars = useMemo(
    () => chartBars(history.rows, accounts, chart, range, grain, filter),
    [history, accounts, chart.from, chart.to, range.from, range.to, grain, filter],
  );
  const shown = hover !== null && hover < bars.length ? bars[hover] : null;
  const sum: Counts = shown ? shown.counts : totals(history.rows, range, filter);
  const legend = useMemo(() => {
    const seen = new Set<string>();
    const out: { shade: string; name: string }[] = [];
    for (const a of accounts) {
      if (!bars.some((b) => b.parts.some((p) => p.shade === a.shade))) continue;
      if (seen.has(a.shade)) continue;
      seen.add(a.shade);
      out.push({ shade: a.shade, name: a.shade === OTHER ? "Other" : a.suffix ? `${a.name} ${a.suffix}` : a.name });
    }
    return out;
  }, [accounts, bars]);

  return (
    <>
      {legend.length > 0 && (
        <div className="uh-legend">
          {legend.map((l) => (
            <span key={l.shade} title={l.name}>
              <i className="uh-sw" style={{ background: `var(--chart-${l.shade})` }} />
              {l.name}
            </span>
          ))}
        </div>
      )}
      <div className="uh-fig" aria-live="polite">
        <b>{tokens(sum.tokens)}</b>
        <span>tokens {caption(period, history.since, today, shown, grain)}</span>
        <p>{costLine(sum)}</p>
      </div>
      <Chart
        box={plot}
        width={width}
        bars={bars}
        grain={grain}
        today={today}
        hover={hover}
        onHover={onHover}
      />
      <table className="uh-table">
        <thead>
          <tr>
            <th aria-label="Account and model" />
            <th className="uh-w">Input</th>
            <th className="uh-w">Output</th>
            <th className="uh-w">Cache</th>
            <th>Tokens</th>
            <th>Cost</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => {
            const off = filter !== null && filter !== line.account.id;
            const a = line.account;
            const toggle = () => onChoose(filter === a.id ? null : a.id);
            return [
              <tr key={a.id} className={cx("uh-acc", off && "off")} onClick={toggle}>
                <td>
                  <Pressable
                    className="uh-name"
                    aria-pressed={filter === a.id}
                    title={filter === a.id ? "Show all accounts" : "Show only this account"}
                    onClick={(event) => {
                      event.stopPropagation();
                      toggle();
                    }}
                  >
                    <i className="uh-sw" style={{ background: `var(--chart-${a.shade})` }} />
                    <ProviderMark provider={a.provider} />
                    <span className="uh-brand">{a.name}</span>
                    {a.suffix && <small title={a.suffix}>{a.suffix}</small>}
                  </Pressable>
                </td>
                <Cells c={line.counts} />
              </tr>,
              ...line.models.map((m) => (
                <tr key={`${a.id} ${m.name}`} className={cx("uh-model", off && "off")}>
                  <td title={m.name}>{m.name}</td>
                  <Cells c={m.counts} />
                </tr>
              )),
            ];
          })}
        </tbody>
      </table>
      <footer className="uh-foot">
        Counted since {shortDate(history.since!, today)}. API list prices, your plans cover the real bill.
      </footer>
    </>
  );
}

function Cells({ c }: { c: Counts }) {
  const cost = costText(c);
  return (
    <>
      <td className="uh-w">{tokens(c.input)}</td>
      <td className="uh-w">{tokens(c.output)}</td>
      <td className="uh-w">{tokens(c.cache)}</td>
      <td>{tokens(c.tokens)}</td>
      <td className={cost === "no price" ? "uh-none" : undefined} title={c.unpriced > 0 && cost !== "no price" ? `${tokens(c.unpriced)} tokens have no price` : undefined}>
        {cost}
      </td>
    </>
  );
}

interface ChartProps {
  box: RefObject<HTMLDivElement | null>;
  width: number;
  bars: Bar[];
  grain: Grain;
  today: string;
  hover: number | null;
  onHover(index: number | null): void;
}

function Chart({ box, width, bars, grain, today, hover, onHover }: ChartProps) {
  const max = Math.max(0, ...bars.map((b) => b.counts.tokens));
  const { step, top } = scaleTop(max);
  const slot = bars.length ? width / bars.length : 0;
  const bw = Math.max(2, Math.min(slot - 3, 22));
  const at = useCallback(
    (event: PointerEvent) => {
      const left = box.current?.getBoundingClientRect().left ?? 0;
      return Math.max(0, Math.min(bars.length - 1, Math.floor((event.clientX - left) / (slot || 1))));
    },
    [box, bars.length, slot],
  );
  const keys = (event: KeyboardEvent) => {
    const last = bars.length - 1;
    if (event.key === "ArrowLeft") onHover(hover === null ? last : Math.max(0, hover - 1));
    else if (event.key === "ArrowRight") onHover(hover === null ? last : Math.min(last, hover + 1));
    else if (event.key === "Escape") onHover(null);
    else return;
    event.preventDefault();
  };
  const label = (bar: Bar) => {
    if (grain === "day" && bar.from === today) return "Today";
    if (grain === "month") return shortDate(`${bar.from.slice(0, 7)}-01`, today).replace(/^1 /, "");
    return shortDate(bar.from, today);
  };
  const ticks = [...new Set(bars.length ? [0, Math.floor(bars.length / 2), bars.length - 1] : [])].map((i) => bars[i]);

  return (
    <>
      <div
        ref={box}
        className="uh-plot"
        tabIndex={0}
        role="img"
        aria-label={`Tokens per ${grain}; the table below lists the numbers. Arrow keys step through the ${grain}s.`}
        onPointerMove={(e) => e.pointerType === "mouse" && onHover(at(e))}
        onPointerDown={(e) => {
          const i = at(e);
          onHover(e.pointerType !== "mouse" && hover === i ? null : i);
        }}
        onPointerLeave={(e) => e.pointerType === "mouse" && onHover(null)}
        onKeyDown={keys}
        onBlur={() => onHover(null)}
      >
        <div className="uh-grid" style={{ top: 0 }}>
          <em>{tokens(top)}</em>
        </div>
        <div className="uh-grid" style={{ top: PLOT_H / 2 }}>
          <em>{tokens(step)}</em>
        </div>
        <div className="uh-grid" style={{ top: PLOT_H }} />
        {width > 0 && (
          <svg width={width} height={PLOT_H} aria-hidden="true">
            {bars.map((bar, k) => {
              const x = k * slot + (slot - bw) / 2;
              let y = PLOT_H;
              const opacity = hover !== null ? (k === hover ? 1 : 0.3) : bar.inPeriod ? 1 : 0.25;
              return (
                <g key={bar.from} opacity={opacity}>
                  {bar.parts.map((part, j) => {
                    const full = (part.tokens / top) * PLOT_H;
                    const last = j === bar.parts.length - 1;
                    const h = Math.max(full - (last ? 0 : 2), 1);
                    const r = last ? Math.min(2, h, bw / 2) : 0;
                    const d = `M${x} ${y}v${-(h - r)}q0 ${-r} ${r} ${-r}h${bw - 2 * r}q${r} 0 ${r} ${r}v${h - r}z`;
                    y -= full;
                    return <path key={part.shade} d={d} fill={`var(--chart-${part.shade})`} />;
                  })}
                </g>
              );
            })}
          </svg>
        )}
      </div>
      <div className="uh-axis" aria-hidden="true">
        {ticks.map((bar, i) => (
          <span key={`${i} ${bar.from}`}>{label(bar)}</span>
        ))}
      </div>
    </>
  );
}
