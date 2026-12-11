// Home's "Activity today" fold (#315): the rings and state changes this
// window saw today, folded under Finished.

import { type FeedEvent, type FeedKind, feedLabel, todayEvents } from "./activity-feed";
import { Icon, type IconName } from "./icons";
import type { PaneId, PaneMeta } from "./protocol";
import { useThreadTitle } from "./thread-titles";
import { Disclosure, FeedRow, StatusTag, type StatusTone } from "./ui";

export const FEED_LOOK: Record<FeedKind, { tone: StatusTone; icon: IconName }> = {
  finished: { tone: "done", icon: "doneCircle" },
  needs: { tone: "need", icon: "needCircle" },
  command: { tone: "need", icon: "needCircle" },
  edit: { tone: "need", icon: "needCircle" },
  question: { tone: "need", icon: "needCircle" },
  permission: { tone: "need", icon: "needCircle" },
  failed: { tone: "bad", icon: "failCircle" },
  parked: { tone: "pause", icon: "pauseCircle" },
};

const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export function ActivityToday({ feed, panes, now, open }: {
  feed: readonly FeedEvent[];
  /** The threads Home knows: an event of a pane that is gone is left out. */
  panes: ReadonlyMap<PaneId, PaneMeta>;
  now: number;
  open(pane: PaneId): void;
}) {
  const titleOf = useThreadTitle();
  const events = todayEvents(feed, now).filter((e) => panes.has(e.pane));
  return (
    <div className="home-activity">
      <Disclosure title="Activity today" summary={events.length === 1 ? "1 event" : `${events.length} events`}>
        {events.length === 0 && <p className="home-empty">Nothing yet. Finished threads and requests show here.</p>}
        {events.map((event) => {
          const look = FEED_LOOK[event.kind];
          return (
            <FeedRow
              key={event.key}
              icon={<StatusTag tone={look.tone} icon={<Icon name={look.icon} />} />}
              title={feedLabel[event.kind]}
              time={time(event.at)}
              detail={titleOf(panes.get(event.pane)!)}
              onClick={() => open(event.pane)}
            />
          );
        })}
      </Disclosure>
    </div>
  );
}
