// Ctrl+K: one list of everything you can do or jump to, filtered as you type.

import { Fragment, type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { agents } from "./usage";
import { Icon, Logo, ProviderMark } from "./icons";
import { Avatar } from "./sidebar";
import { Button, Dialog, Input, EmptyState } from "./ui";
import { type HistoryRow, type PaletteItem, historyItem, ordered } from "./palette-order";

export type { HistoryRow, PaletteItem } from "./palette-order";


/** `>` narrows the list to commands, `@` to agents and terminals. */
function scoped(items: PaletteItem[], query: string): PaletteItem[] {
  const prefix = query.trimStart()[0];
  const wanted =
    prefix === ">" ? items.filter((i) => !i.pane) : prefix === "@" ? items.filter((i) => i.pane) : items;
  const rest = prefix === ">" || prefix === "@" ? query.trimStart().slice(1) : query;
  const words = rest.toLowerCase().split(/\s+/).filter(Boolean);
  return wanted.filter((item) => matches(item, words));
}

/** Every word of the query appears in the label or the hint. */
function matches(item: PaletteItem, words: string[]): boolean {
  const text = `${item.group} ${item.label} ${item.hint ?? ""}`.toLowerCase();
  return words.every((w) => text.includes(w));
}

/** Asks before interrupting every running turn (the tray's "Pause all"). */
export function PauseAll({ busy, live, onPause, onClose }: {
  busy: number[];
  live: boolean;
  onPause(panes: number[]): void;
  onClose(): void;
}) {
  return (
    <Dialog label="Pause all agents" title="Pause all agents?" size="small" onClose={onClose}>
      <div className="dialog-stack" onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <p className="muted">
          {busy.length === 0
            ? "No agent is working right now."
            : `Interrupts the running turn of ${agents(busy.length)}. Work in progress stops where it is.`}
        </p>
        <div className="dialog-actions">
          <Button variant="quiet" autoFocus onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!live || busy.length === 0}
            onClick={() => {
              onPause(busy);
              onClose();
            }}
          >
            Pause all
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

export function Palette({ items, history, onClose }: { items: PaletteItem[]; history?: HistoryRow; onClose(): void }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const restore = useRef(true);

  const shown = useMemo(() => {
    const found = ordered(scoped(items, query));
    return history ? [...found, historyItem(query, history)] : found;
  }, [items, history, query]);
  const active = Math.min(index, Math.max(0, shown.length - 1));

  useEffect(() => input.current?.focus(), []);
  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function run(item: PaletteItem | undefined) {
    if (!item) return;
    restore.current = !item.opens;
    onClose();
    item.run();
  }

  function onKey(event: KeyboardEvent) {
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setIndex((active + 1) % Math.max(1, shown.length));
        break;
      case "ArrowUp":
        event.preventDefault();
        setIndex((active - 1 + shown.length) % Math.max(1, shown.length));
        break;
      case "Enter":
        event.preventDefault();
        run(shown[active]);
        break;
      case "Escape":
        event.preventDefault();
        onClose();
        break;
    }
  }

  return (
    <Dialog label="Command palette" onClose={onClose} className="palette" restore={restore}>
      <div className="pal-in">
        <Icon name="search" />
        <Input bare
          ref={input}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setIndex(0);
          }}
          onKeyDown={onKey}
          placeholder="Search threads, history and commands"
          aria-label="Search threads, history and commands"
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={shown.length ? `palette-${shown[active].id}` : undefined}
          autoComplete="off"
          spellCheck={false}
        />
        <kbd>Esc</kbd>
      </div>
      <ul id="palette-list" ref={list} role="listbox" aria-label="Results">
        {shown.map((item, i) => (
          <Fragment key={item.id}>
            {item.id === "search" && history ? (
              i > 0 && <li role="presentation" className="pal-sep" />
            ) : (i === 0 || shown[i - 1].group !== item.group) && (
              <li role="presentation" className="pal-g">
                {item.group}
              </li>
            )}
            <li
              id={`palette-${item.id}`}
              role="option"
              aria-selected={i === active}
              data-index={i}
              className={i === active ? "active" : undefined}
              onPointerMove={() => i !== active && setIndex(i)}
              onClick={() => run(item)}
            >
              <span className="lead" aria-hidden="true">
                {item.pane ? (
                  <Avatar pane={item.pane} />
                ) : item.icon === "claude" || item.icon === "codex" ? (
                  <ProviderMark provider={item.icon} />
                ) : item.icon === "logo" ? (
                  <Logo />
                ) : (
                  item.icon && <Icon name={item.icon} />
                )}
              </span>
              <span className="label">{item.label}</span>
              {item.hint && <span className="hint muted">{item.hint}</span>}
              {item.keys && <kbd className="pal-keys">{item.keys}</kbd>}
            </li>
          </Fragment>
        ))}
        {!shown.length && <li className="none"><EmptyState compact title="Nothing matches." /></li>}
      </ul>
      <div className="pal-foot" aria-hidden="true">
        <kbd>↑</kbd>
        <kbd>↓</kbd>
        <span>move</span>
        <kbd>Enter</kbd>
        <span>run</span>
        <kbd>&gt;</kbd>
        <span>commands only</span>
        <kbd>@</kbd>
        <span>threads only</span>
      </div>
    </Dialog>
  );
}
