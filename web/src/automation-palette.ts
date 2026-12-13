// Automations in Ctrl K (the Automations redesign): "Describe an automation"
// is found by whatever word people think of (watcher, every morning, remind,
// cron), then the form by hand, a Run row per automation, each automation
// by name and the page itself.

import { type Automation, folderName } from "./automation-list.ts";
import type { PaletteItem } from "./palette-order.ts";

/** The words "Describe an automation" is found by, never shown. */
export const DESCRIBE_WORDS =
  "describe draft automate automation watch watcher schedule scheduled every daily weekly morning night each remind reminder when whenever if my fail fails failed cron trigger rule timer recurring pr pull request review comment issue label ci build mail file webhook";

export interface AutomationPaletteActions {
  describe(): void;
  byHand(): void;
  open(a: Automation): void;
  run(a: Automation): void;
  view(): void;
}

export function automationPaletteItems(list: readonly Automation[], actions: AutomationPaletteActions, { canCreate = true } = {}): PaletteItem[] {
  const count = `${list.length} ${list.length === 1 ? "automation" : "automations"}`;
  return [
    ...(canCreate
      ? [
          {
            id: "describe-automation",
            icon: "pencil" as const,
            group: "Automations",
            label: "Describe an automation",
            note: "One sentence in, perch drafts it: at a time or on an event",
            keywords: DESCRIBE_WORDS,
            opens: true,
            run: actions.describe,
          },
          {
            id: "new-automation",
            icon: "sliders" as const,
            group: "Automations",
            label: "New automation by hand",
            hint: "pick a trigger: a time, issues, CI, mail, files",
            keywords: "new schedule watcher form cron by hand",
            opens: true,
            run: actions.byHand,
          },
        ]
      : []),
    ...list.filter((a) => a.run).map((a) => ({
      id: `run-${a.key}`,
      icon: "bolt" as const,
      group: "Automations",
      label: `Run ${a.name} now`,
      hint: a.kind === "schedule" ? `at a time · ${a.next === "paused" ? "paused" : `next ${a.next}`}` : "checks for new events now",
      keywords: a.kind === "schedule" ? "schedule run now" : "watcher check now",
      run: () => actions.run(a),
    })),
    ...list.map((a) => ({
      id: `automation-${a.key}`,
      icon: a.icon,
      group: "Your automations",
      label: a.name,
      hint: [folderName(a.cwd), a.counts.waiting ? `${a.counts.waiting} waiting for you` : a.trigger === "time" ? a.next : a.nextLabel === "Checks" ? `checks ${a.next}` : a.next]
        .filter(Boolean)
        .join(" · "),
      keywords: a.kind === "schedule" ? "schedule automation" : "watcher automation",
      opens: true,
      run: () => actions.open(a),
    })),
    {
      id: "automations",
      icon: "bolt" as const,
      group: "View",
      label: "Automations",
      hint: count,
      keywords: "schedules watchers",
      opens: true,
      run: actions.view,
    },
  ];
}
