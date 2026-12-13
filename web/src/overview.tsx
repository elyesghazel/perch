// Overview, the start screen on every device: a box that starts a new task,
// the next automation, then Needs you, Running and Done across every thread
// (brief.tsx), with the accounts' limits beside them on a wide screen. A
// phone shows the lists alone: New task, Automations and Usage are its own.

import type { ReactNode } from "react";
import { type BriefProps, useBrief } from "./brief";
import { Icon, ProviderMark } from "./icons";
import { type Account, brandName } from "./model-choice";
import { type UsageRow, ago } from "./usage";
import { UsageLimits, hasLimits, usageLabel } from "./usage-view";
import { Button, Card, CardHead } from "./ui";

/** The next automation run, or how many automations there are. */
export interface NextAutomation {
  /** The next scheduled run: its name and short time; null with none. */
  next: { name: string; at: string } | null;
  /** Enabled automations; null before the daemon said. */
  count: number | null;
}

export function Overview({ composer, automations, onAutomations, usage, phone, ...brief }: BriefProps & {
  /** The New task box; none on a phone. */
  composer?: ReactNode;
  automations?: NextAutomation;
  onAutomations(): void;
  /** The limits card; none without usage or on a phone. */
  usage?: ReactNode;
  phone?: boolean;
}) {
  const { needsList, nowList, finishedList } = useBrief(brief);
  return (
    <div className={`ov${phone ? " is-phone" : ""}`}>
      <div className={`ov-in${usage ? "" : " is-single"}`}>
        <div className="ov-main">
          {composer}
          {automations && <AutomationLine {...automations} onOpen={onAutomations} />}
          <div className="ov-lists">
            {needsList}
            {nowList}
            {finishedList}
          </div>
        </div>
        {usage && <aside className="ov-side" aria-label="Usage">{usage}</aside>}
      </div>
    </div>
  );
}

function AutomationLine({ next, count, onOpen }: NextAutomation & { onOpen(): void }) {
  const text = next ? (
    <>
      <b>{next.name}</b> runs at {next.at}
    </>
  ) : count ? (
    `${count} ${count === 1 ? "automation" : "automations"}, none scheduled`
  ) : (
    "No automations yet"
  );
  return (
    <p className="ov-next">
      <Icon name="bolt" />
      <span className="ov-next-t">{text}</span>
      <span className="spacer" />
      <Button variant="quiet" size="small" onClick={onOpen}>
        Automations
        <Icon name="chevRight" />
      </Button>
    </p>
  );
}

/** The 5 hour and week bars of every account, small, with a way to the
 * Usage page. `now` is Unix seconds. */
export function OverviewUsage({ rows, accounts, now, onOpen }: {
  rows: UsageRow[];
  accounts: Account[];
  now: number;
  onOpen(): void;
}) {
  const read = Math.max(0, ...rows.map((r) => r.updatedAt));
  return (
    <Card className="ov-usage" aria-label="Usage">
      <CardHead title="Usage" aside={read > 0 ? `Read ${ago(now, read)}` : undefined} />
      {rows.length === 0 && <p className="ov-u-none">No Claude or Codex account is set up yet.</p>}
      {rows.map((row) => {
        const label = usageLabel(row, accounts);
        return (
          <div className="ov-u-acct" key={row.remote ? `group:${row.group}` : `:${row.account ?? row.provider}`}>
            <div className="ov-u-h">
              <ProviderMark provider={row.provider} />
              <b>{brandName(row.provider)}</b>
              {label && <span className="ov-u-l">{label}</span>}
            </div>
            {hasLimits(row) ? <UsageLimits row={row} now={now} /> : <p className="ov-u-none">No current report</p>}
          </div>
        );
      })}
      <Button variant="quiet" size="small" className="ov-u-more" onClick={onOpen}>
        Open usage
        <Icon name="chevRight" />
      </Button>
    </Card>
  );
}
