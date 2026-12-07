// Thread titles for every view that names a thread (#150), with the first
// prompt as the fallback where this page has loaded it (`thread-title.ts`).

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { AgentLogs } from "./agent";
import type { PaneId, PaneMeta, Presets } from "./protocol";
import { firstPrompt, hasOwnTitle, threadTitle } from "./thread-title";
import { visible } from "./visible";

type TitleOf = (pane: PaneMeta) => string;

/** Without a provider: the daemon's title as it is. */
export const ThreadTitles = createContext<TitleOf>((pane) => visible(pane.title));

export function useThreadTitle(): TitleOf {
  return useContext(ThreadTitles);
}

const sameMap = (a: ReadonlyMap<PaneId, string>, b: ReadonlyMap<PaneId, string>) =>
  a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);

/** The provider's value: reads the first prompts of untitled threads from
 * `logs` as they load, and re-renders only when one of them changes. */
export function useTitleOf(logs: AgentLogs, panes: Map<PaneId, PaneMeta>, presets: Presets | null): TitleOf {
  const names = useMemo(() => new Set((presets?.presets ?? []).map((p) => p.name)), [presets]);
  const [prompts, setPrompts] = useState<ReadonlyMap<PaneId, string>>(() => new Map());
  useEffect(() => {
    const read = () => {
      const next = new Map<PaneId, string>();
      for (const pane of panes.values()) {
        if (hasOwnTitle(pane, names)) continue;
        const prompt = firstPrompt(logs.get(pane.id)?.events);
        if (prompt) next.set(pane.id, prompt);
      }
      setPrompts((old) => (sameMap(old, next) ? old : next));
    };
    read();
    const stop = logs.subscribe(read);
    return () => void stop();
  }, [logs, panes, names]);
  return useCallback((pane: PaneMeta) => visible(threadTitle(pane, prompts.get(pane.id), names)), [prompts, names]);
}
