// Overview, the start screen on every device: a box that starts a new task,
// then Needs you, Running and Done across every thread (brief.tsx), with the
// accounts' limits beside them on a wide screen. A phone shows the lists
// alone: New task, Automations and Usage are its own.

import type { ReactNode } from "react";
import { type BriefProps, useBrief } from "./brief";
import { ProviderMark } from "./icons";
import { type Account, brandName } from "./model-choice";
import { type UsageRow, ago, overviewUsage } from "./usage";
import { UsageLimits, usageLabel } from "./usage-view";
import { Card, CardHead, Tag } from "./ui";

export function Overview({ composer, usage, phone, ...brief }: BriefProps & {
  /** The New task box; none on a phone. */
  composer?: ReactNode;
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

/** The 5 hour and week bars of every account, small: one row per login,
 * named by the environment that read it when that isn't this one. The
 * sidebar's Usage row opens the page. `now` is Unix seconds. */
export function OverviewUsage({ rows, accounts, now }: {
  rows: UsageRow[];
  accounts: Account[];
  now: number;
}) {
  const read = Math.max(0, ...rows.map((r) => r.updatedAt));
  const { shown, quiet } = overviewUsage(rows);
  return (
    <Card className="ov-usage" aria-label="Usage">
      <CardHead title="Usage" aside={read > 0 ? `Read ${ago(now, read)}` : undefined} />
      {rows.length === 0 && <p className="ov-u-none">No Claude or Codex account is set up yet.</p>}
      {shown.map((row) => {
        const label = usageLabel(row, accounts);
        return (
          <div className="ov-u-acct" key={row.remote ? `group:${row.group}` : `:${row.account ?? row.provider}`}>
            <div className="ov-u-h">
              <ProviderMark provider={row.provider} />
              <b>{brandName(row.provider)}</b>
              {label && <span className="ov-u-l">{label}</span>}
              {row.from && <Tag title={`Read on ${row.from}${row.offline ? ", now offline" : ""}`}>{row.from}</Tag>}
            </div>
            <UsageLimits row={row} now={now} reported />
          </div>
        );
      })}
      {quiet && <p className="ov-u-none ov-u-quiet">{quiet}</p>}
    </Card>
  );
}
