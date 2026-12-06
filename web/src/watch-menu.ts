import type { ContextAction } from "./context-menu";
import type { ScheduleMeta, WatcherMeta } from "./protocol";

interface WatchMenuActions {
  edit(): void;
  enable(enabled: boolean): Promise<void>;
  run(): Promise<void>;
  remove(): void;
}

function controls(enabled: boolean, live: boolean, actions: WatchMenuActions): ContextAction[] {
  return [
    { label: enabled ? "Pause" : "Resume", icon: enabled ? "minus" : "refresh",
      disabled: !live, run: () => actions.enable(!enabled) },
    { label: "Edit", icon: "pencil", disabled: !live, run: actions.edit },
    { label: "Delete", icon: "x", danger: true, disabled: !live, run: actions.remove },
  ];
}

export function watcherMenu(watcher: WatcherMeta, live: boolean, actions: WatchMenuActions): ContextAction[] {
  const { source, enabled } = watcher;
  const canPoll = "repo" in source || source.type === "mail" || source.type === "files";
  return [
    { label: "Run now", icon: "bolt", disabled: !live || !enabled || !canPoll, run: actions.run },
    ...controls(enabled, live, actions),
  ];
}

export function scheduleMenu(schedule: ScheduleMeta, live: boolean, actions: WatchMenuActions): ContextAction[] {
  return [
    { label: "Run now", icon: "bolt", disabled: !live, run: actions.run },
    ...controls(schedule.enabled, live, actions),
  ];
}
