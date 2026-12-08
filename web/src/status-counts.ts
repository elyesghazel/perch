// Status bar counters: every one carries its own label and tooltip, and a
// counter at zero is dimmed the same way as the others.

export type CounterKind = "working" | "needs" | "done";

export interface Counter {
  kind: CounterKind;
  count: number;
  label: string;
  title: string;
  zero: boolean;
}

const LABELS: Record<CounterKind, { label: (n: number) => string; title: (n: number) => string }> = {
  working: {
    label: () => "working",
    title: (n) => `${n} ${n === 1 ? "agent is" : "agents are"} working`,
  },
  needs: {
    label: (n) => (n === 1 ? "needs you" : "need you"),
    title: (n) => `${n} ${n === 1 ? "agent needs" : "agents need"} your input`,
  },
  done: {
    label: () => "done",
    title: (n) => `${n} ${n === 1 ? "agent has" : "agents have"} finished`,
  },
};

/** `approvals`: watcher runs waiting in the inbox, which need you too. */
export function statusCounters(states: readonly string[], approvals = 0): Counter[] {
  return (["working", "needs", "done"] as const).map((kind) => {
    const agents = states.filter((s) => s === kind).length;
    const extra = kind === "needs" ? approvals : 0;
    const count = agents + extra;
    const l = LABELS[kind];
    const title = !extra
      ? l.title(agents)
      : [agents ? l.title(agents) : "", `${extra} watcher ${extra === 1 ? "run waits" : "runs wait"} for approval`]
          .filter(Boolean)
          .join(", ");
    return { kind, count, label: l.label(count), title, zero: count === 0 };
  });
}
