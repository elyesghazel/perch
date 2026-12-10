// The folded helper panes of this browser (#238), kept in localStorage.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FOLD_KEY, foldKey, readFoldPrefs, setFolded, unfoldNeeding, writeFoldPrefs } from "./helper-panes.ts";
import { type Activity, activity } from "./model.ts";
import type { PaneId, PaneMeta } from "./protocol.ts";

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export interface HelperFold {
  /** Folded helper panes, by pane id. */
  folded: ReadonlySet<PaneId>;
  fold(panes: PaneMeta[], on: boolean): void;
  autoExpand: boolean;
  setAutoExpand(on: boolean): void;
}

/** The folded helpers of this browser, saved in localStorage. */
export function useHelperFold(panes: Map<PaneId, PaneMeta>, store: Storage | null = storage()): HelperFold {
  const [prefs] = useState(() => readFoldPrefs(store?.getItem(FOLD_KEY) ?? null));
  const [keys, setKeys] = useState<ReadonlySet<string>>(() => new Set(prefs.folded));
  const [autoExpand, setAutoExpand] = useState(prefs.autoExpand);
  useEffect(() => {
    try {
      store?.setItem(FOLD_KEY, writeFoldPrefs(keys, autoExpand));
    } catch {
      // Not saved; still applied for this page.
    }
  }, [keys, autoExpand, store]);

  // A helper that starts to need you comes out of its strip.
  const before = useRef<Map<PaneId, Activity>>(new Map());
  useEffect(() => {
    if (autoExpand) setKeys((k) => unfoldNeeding(k, before.current, panes.values()));
    before.current = new Map([...panes.values()].map((p) => [p.id, activity(p)]));
  }, [panes, autoExpand]);

  const folded = useMemo(() => {
    const out = new Set<PaneId>();
    for (const p of panes.values()) {
      const key = foldKey(p);
      if (key && keys.has(key)) out.add(p.id);
    }
    return out;
  }, [panes, keys]);
  const fold = useCallback((list: PaneMeta[], on: boolean) => {
    setKeys((k) => setFolded(k, list.map(foldKey).filter((key): key is string => key !== null), on));
  }, []);
  return { folded, fold, autoExpand, setAutoExpand };
}
