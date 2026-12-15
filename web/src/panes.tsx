import { contextTarget } from "./context-menu";
import { terminalMenu } from "./context-menus";
import type { ITheme } from "@xterm/xterm";
// The daemon's split tree as nested flex boxes, one xterm.js per leaf, and a
// draggable divider per split that sends the new ratio to the daemon.

import {
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type AgentHost, ChatView, type PermissionActions, visible } from "./agent";
import { type Activity, activity, activityLabel } from "./model";
import { ModePicker, useShowsBypass } from "./modes";
import { ThreadMenu } from "./thread-menu";
import { canPutAside, closeChoices, familyTabs, nextTab } from "./threads";
import { Button, IconButton, Pressable, ProviderAvatar } from "./ui";
import { Icon, ProviderMark } from "./icons";
import type { Account } from "./model-choice";
import { isChatFolder } from "./chats";
import { type PanePreview, PortPreview, PortTab, usePanePreview } from "./port-preview";
import { Avatar } from "./sidebar";
import type { Node, PaneId, PaneMeta, Split, ThreadAction } from "./protocol";
import { SplitButton } from "./split-button";
import { TabClose } from "./tab-close";
import { useThreadTitle } from "./thread-titles";
import { PANE_DRAG, type Side, draggedPane, dragged, sideAt } from "./splits";
import { type Lie, type Room, autoFold, everyLeaf, foldedShown, helpersOf, needs, openWeights, ratioForShare, shownLeaves, shownShare } from "./helper-panes";
import { FoldButton, FoldedStrip, HelpersChip } from "./helper-strip";
import type { PaneFold } from "./use-pane-fold";
import { PaneTerminal, type SizeInfo, type TermEvents, type Terminals } from "./terminal";
import type { TerminalClipboardPrefs } from "./terminal-clipboard";

export interface PaneHost {
  terms: Terminals;
  events: TermEvents;
  live: boolean;
  fontSize: number;
  terminalTheme: ITheme;
  clipboard: TerminalClipboardPrefs;
  subscribe(pane: PaneId): void;
  unsubscribe(pane: PaneId): void;
  agents: AgentHost;
  permissions?: PermissionActions;
  /** A new pane beside or below `pane` (#123). */
  split?: (pane: PaneId, split: Split) => void;
  splitKeys?: string;
  /** Moves an open pane to one side of `target`; absent on older daemons. */
  move?: (pane: PaneId, target: PaneId, side: Side) => void;
  /** Folds panes into strips (#238); absent on a phone. */
  fold?: PaneFold;
}

const NONE: ReadonlySet<PaneId> = new Set();

interface LayoutProps {
  node: Node;
  path: string;
  panes: Map<PaneId, PaneMeta>;
  focused: PaneId | null;
  host: PaneHost;
  onFocus(pane: PaneId): void;
  onRatio(path: string, ratio: number): void;
  /** Panes left out: settled threads not opened again in this window (#238). */
  hidden?: ReadonlySet<PaneId>;
  /** Inside a group of folded panes: each leaf is a strip lying this way. */
  strip?: Lie;
  /** The direction of the split the node sits in, for its collapse button. */
  lie?: Lie;
  /** Every pane the workspace's layout shows (set by `PaneLayout`): a
   * thread's family members among them are not repeated as tabs. */
  open?: ReadonlySet<PaneId>;
}

/** The workspace's layout. It folds panes the user did not fold when the
 * room runs out, so none is squeezed below `PANE_MIN`, and keeps one pane
 * open whatever is folded. */
export function PaneLayout(props: LayoutProps) {
  const box = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<Room | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const rect = el.getBoundingClientRect();
      const next = { w: rect.width / rem, h: rect.height / rem };
      setRoom((old) => (old && Math.abs(old.w - next.w) < 0.05 && Math.abs(old.h - next.h) < 0.05 ? old : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const { node, panes, focused, onFocus, host } = props;
  const hidden = props.hidden ?? NONE;
  const base = host.fold;
  const fold = useMemo((): PaneFold | undefined => {
    if (!base) return undefined;
    const mine = foldedShown(node, hidden, base.folded, focused);
    // Folded for room only while there is none (a hidden layout measures 0).
    const auto = room && room.w > 0 && room.h > 0 ? autoFold(node, room, hidden, mine, panes, focused) : new Set<PaneId>();
    const folded = auto.size ? new Set([...mine, ...auto]) : mine;
    const open = shownLeaves(node, hidden).filter((p) => !folded.has(p)).length;
    return {
      ...base,
      folded,
      canFold: (pane) => !folded.has(pane) && open > 1,
      // A strip folded for room opens by taking the focus: another pane
      // folds in its place.
      fold: (list, on) => {
        base.fold(list, on);
        if (!on && list.length === 1 && auto.has(list[0].id)) onFocus(list[0].id);
      },
    };
  }, [base, node, hidden, focused, room, panes, onFocus]);
  const shared = useMemo(() => (fold ? { ...host, fold } : host), [host, fold]);
  const open = useMemo(() => new Set(shownLeaves(node, hidden)), [node, hidden]);
  return (
    <div className="pane-fit" ref={box}>
      <Layout {...props} host={shared} open={open} />
    </div>
  );
}

export function Layout(props: LayoutProps) {
  const { node, path } = props;
  if ("Leaf" in node) {
    const meta = props.panes.get(node.Leaf);
    const fold = props.host.fold;
    if (props.strip && meta && fold) return <FoldedStrip meta={meta} flat={props.strip === "flat"} fold={fold} />;
    return (
      <PaneBox
        key={node.Leaf}
        pane={node.Leaf}
        meta={meta}
        threads={meta ? familyTabs(meta, props.panes.values(), props.open) : undefined}
        focused={props.focused === node.Leaf}
        host={props.host}
        onFocus={props.onFocus}
        helpers={fold && meta?.agent ? helpersOf(node.Leaf, props.panes.values()) : undefined}
        lie={props.lie}
      />
    );
  }
  return <SplitBox {...props} node={node} path={path} />;
}

function SplitBox(props: LayoutProps & { node: Extract<Node, { Split: unknown }> }) {
  const { split, ratio, a, b } = props.node.Split;
  const box = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const shown = drag ?? ratio;
  const row = split === "Horizontal";
  const lie: Lie = row ? "upright" : "flat";

  // The daemon's answer replaces the local ratio.
  useEffect(() => setDrag(null), [ratio]);

  // A side whose panes are all closed gives its room to the other. The tree
  // keeps its shape, so the other side's panes stay mounted and every split
  // keeps its path for the ratios.
  const hidden = props.hidden ?? NONE;
  const folded = props.host.fold?.folded ?? NONE;
  const gone = (n: Node) => everyLeaf(n, (p) => hidden.has(p));
  const strip = (n: Node) => props.host.fold !== undefined && everyLeaf(n, (p) => hidden.has(p) || folded.has(p));
  const [goneA, goneB] = [gone(a), gone(b)];
  // Inside a folded group every side is a strip; otherwise a folded side is
  // a strip of its own width and the other takes the rest.
  const [foldA, foldB] = props.strip ? [true, true] : [strip(a), strip(b)];
  const free = !goneA && !goneB && !foldA && !foldB;
  const along = !props.strip || props.strip === lie;
  const part = (isGone: boolean, isFold: boolean) =>
    isGone ? "split-part is-gone" : free ? "split-part" : isFold && along ? "split-part is-strip" : "split-part is-shared";
  const stripOf = (isFold: boolean) => props.strip ?? (isFold ? lie : undefined);
  // With panes folded or closed on a side, the ratio is shared out by the
  // panes still open; a drag maps back to the ratio the daemon keeps.
  const weights = openWeights(a, b, hidden, folded);
  const share = shownShare(shown, weights);
  // No side gets squeezed below what its panes need (`PaneLayout` folds
  // panes when the room runs out, so the sides always fit).
  const room = (n: Node, isGone: boolean, isFold: boolean): CSSProperties | undefined => {
    if (isGone || props.strip || props.host.fold === undefined) return undefined;
    const need = needs(n, hidden, folded, lie, stripOf(isFold));
    return { minWidth: `${need.w}rem`, minHeight: `${need.h}rem` };
  };
  const style = (n: Node, isGone: boolean, isFold: boolean, grow: number): CSSProperties | undefined => {
    const min = room(n, isGone, isFold);
    return free ? { ...min, flexGrow: grow } : min;
  };

  function ratioAt(event: ReactPointerEvent) {
    const rect = box.current!.getBoundingClientRect();
    const at = row ? (event.clientX - rect.left) / rect.width : (event.clientY - rect.top) / rect.height;
    return Math.min(0.9, Math.max(0.1, ratioForShare(at, weights)));
  }

  function down(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag(ratioAt(event));
  }

  function move(event: ReactPointerEvent<HTMLDivElement>) {
    if (drag === null || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    setDrag(ratioAt(event));
  }

  function up(event: ReactPointerEvent<HTMLDivElement>) {
    if (drag === null) return;
    event.currentTarget.releasePointerCapture(event.pointerId);
    const next = ratioAt(event);
    setDrag(next);
    if (Math.abs(next - ratio) > 0.002) props.onRatio(props.path, next);
    else setDrag(null);
  }

  function key(event: ReactKeyboardEvent) {
    const step = event.shiftKey ? 0.1 : 0.02;
    const less = row ? "ArrowLeft" : "ArrowUp";
    const more = row ? "ArrowRight" : "ArrowDown";
    if (event.key !== less && event.key !== more) return;
    event.preventDefault();
    const next = Math.min(0.9, Math.max(0.1, shown + (event.key === more ? step : -step)));
    setDrag(next);
    props.onRatio(props.path, next);
  }

  return (
    <div ref={box} className={`split ${row ? "split-h" : "split-v"}${props.strip ? " split-folded" : ""}${drag !== null ? " dragging" : ""}`}>
      <div className={part(goneA, foldA)} style={style(a, goneA, foldA, share)}>
        {!goneA && <Layout {...props} node={a} path={props.path + "a"} strip={stripOf(foldA)} lie={lie} />}
      </div>
      {free && (
        <div
          className="divider"
          role="separator"
          aria-orientation={row ? "vertical" : "horizontal"}
          aria-valuenow={Math.round(shown * 100)}
          aria-valuemin={10}
          aria-valuemax={90}
          aria-label="Resize split"
          tabIndex={0}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={() => setDrag(null)}
          onKeyDown={key}
        />
      )}
      <div className={part(goneB, foldB)} style={style(b, goneB, foldB, 1 - share)}>
        {!goneB && <Layout {...props} node={b} path={props.path + "b"} strip={stripOf(foldB)} lie={lie} />}
      </div>
    </div>
  );
}

interface PaneBoxProps {
  pane: PaneId;
  meta: PaneMeta | undefined;
  focused: boolean;
  host: PaneHost;
  onFocus(pane: PaneId): void;
  /** Hide the per-pane title strip (the phone shows one pane with its own header). */
  bare?: boolean;
  /** The pane's thread family not open beside it, itself included
   * (`familyTabs`): its head shows each as a tab. */
  threads?: PaneMeta[];
  /** The preview state, when a parent shows its controls (the phone header
   * and sheet): the pane then does not poll for ports itself. */
  preview?: PanePreview;
  /** The helper panes this thread started: its head offers to fold them. */
  helpers?: PaneMeta[];
  /** The split it sits in, if any: the pane can fold that way. */
  lie?: Lie;
}

/** One tab per thread of the pane's family (`familyTabs`): the pane's own,
 * then a press opens another the way the sidebar does. Titles are text
 * only. With `onClose`, each tab has an × that asks whether to settle or
 * archive the thread (#149). */
function ThreadTabs({ pane, state, threads, open, live, onAction, accounts }: {
  pane: PaneId;
  state: Activity;
  threads: PaneMeta[];
  open(pane: PaneId): void;
  live: boolean;
  /** For the account's colour on each tab's mark. */
  accounts?: Account[];
  /** Settles or archives a thread; no × without it. */
  onAction?: (meta: PaneMeta, action: ThreadAction) => void;
}) {
  const [closing, setClosing] = useState<PaneMeta | null>(null);
  const titleOf = useThreadTitle();
  const cancel = useCallback(() => setClosing(null), []);
  function pick(meta: PaneMeta, action: ThreadAction) {
    setClosing(null);
    // Closing the tab on show moves to its neighbour first.
    const next = meta.id === pane ? nextTab(threads, meta.id) : null;
    onAction?.(meta, action);
    if (next !== null) open(next);
  }
  return (
    <nav className="pane-tabs" aria-label="This thread and its helpers">
      {threads.map((t) => {
        const on = t.id === pane;
        const title = titleOf(t);
        const close = onAction && t.agent && closeChoices(t.agent).length > 0 && (
          <IconButton size="small" className="pane-tab-x" label={`Close ${title}`}
            disabled={!live} onClick={() => setClosing(t)}>
            <Icon name="x" />
          </IconButton>
        );
        const s = on ? state : activity(t);
        const mark = <TabMark meta={t} accounts={accounts} />;
        const need = s === "needs" && <i className="pane-tab-need" aria-hidden="true" />;
        return (
          <span key={t.id} className={`pane-tab${on ? " is-on" : ""}${close ? " has-x" : ""}`}>
            {on ? (
              <span className="pane-tab-main" aria-current="page">
                {mark}
                <span className="title">{title}</span>
                {t.agent?.model && <span className="faint pane-model">{visible(t.agent.model_name ?? t.agent.model)}</span>}
                {need}
                <span className="sr">, {activityLabel[s]}</span>
              </span>
            ) : (
              <Pressable className="pane-tab-main" title={`Open ${title}`} onClick={() => open(t.id)}>
                {mark}
                <span className="title">{title}</span>
                {t.agent?.model && <span className="faint pane-model">{visible(t.agent.model_name ?? t.agent.model)}</span>}
                {need}
                <span className="sr">, {activityLabel[s]}</span>
              </Pressable>
            )}
            {close}
          </span>
        );
      })}
      {closing && (
        <TabClose meta={closing} live={live} onPick={(action) => pick(closing, action)} onCancel={cancel} />
      )}
    </nav>
  );
}

/** A thread tab's mark: the provider's, with the account's colour; a
 * terminal's icon otherwise. */
export function TabMark({ meta, accounts }: { meta: PaneMeta; accounts?: Account[] }) {
  const agent = meta.agent;
  if (!agent) return <Avatar pane={meta} />;
  const color = accounts?.find((a) => a.preset === agent.preset && a.provider === agent.provider)?.color ?? null;
  return <ProviderAvatar bare mark={<ProviderMark provider={agent.provider} />} color={color} />;
}

/** The "..." menu of an agent thread: settle, archive, pin, and a split
 * where more than one pane shows. Nothing for a terminal. */
export function PaneThreadMenu({ meta, host, onSplit, onCollapse, preview, scratch, size }: {
  meta: PaneMeta;
  host: PaneHost;
  onSplit?: (split: Split) => void;
  onCollapse?: () => void;
  preview?: { label: string; open: boolean; onToggle(): void };
  /** The Scratch tab entry on a phone (#113). */
  scratch?: { open: boolean; onToggle(): void };
  size?: "small" | "medium";
}) {
  const agents = host.agents;
  if (!meta.agent || !agents.thread) return null;
  return (
    <ThreadMenu meta={meta} live={agents.live} onAction={agents.thread} onSplit={onSplit} onCollapse={onCollapse} preview={preview} scratch={scratch} size={size}
      onChatMove={agents.chatMove && isChatFolder(meta.cwd, agents.chatsDir) ? agents.chatMove : undefined} />
  );
}

export function PaneBox({ pane, meta, focused, host, onFocus, bare, threads, helpers, lie, preview: given }: PaneBoxProps) {
  const state: Activity = meta ? activity(meta) : "idle";
  const showsBypass = useShowsBypass(meta?.agent);
  const box = useRef<HTMLDivElement>(null);
  // Ports the pane's processes listen on, offered as a preview tab (#47).
  const own = usePanePreview(pane, host.agents.ports, host.agents.live && !given, box);
  const { ports, open: previewPort, toggle: togglePreview, show: setPreviewPort, close: closePreview } = given ?? own;
  const portTab = ports && !bare && <PortTab ports={ports.ports} open={previewPort} onToggle={togglePreview} />;
  // Where a dragged thread would land (#123).
  const [drop, setDrop] = useState<Side | null>(null);
  const takes = (event: ReactDragEvent) =>
    !bare && !!host.move && host.agents.live && dragged.pane !== null && dragged.pane !== pane && event.dataTransfer.types.includes(PANE_DRAG);
  function sideOf(event: ReactDragEvent): Side {
    const rect = box.current!.getBoundingClientRect();
    return sideAt(event.clientX - rect.left, event.clientY - rect.top, rect.width, rect.height);
  }
  function dragOver(event: ReactDragEvent) {
    if (!takes(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    setDrop(sideOf(event));
  }
  function dragLeave(event: ReactDragEvent) {
    if (!box.current?.contains(event.relatedTarget as globalThis.Node | null)) setDrop(null);
  }
  function dropped(event: ReactDragEvent) {
    setDrop(null);
    if (!takes(event)) return;
    event.preventDefault();
    event.stopPropagation();
    const from = draggedPane(event.dataTransfer.getData(PANE_DRAG));
    if (from === dragged.pane) host.move!(from!, pane, sideOf(event));
  }
  const split = host.split && ((dir: Split) => host.split!(pane, dir));
  const agent = meta?.agent;
  // As on the done card: only while nothing goes on in the thread.
  const settle = meta && agent && host.agents.thread && !agent.settled && canPutAside(agent) && (
    <Button size="small" className="pane-settle" disabled={!host.agents.live} title="Done for now: folds under Settled"
      onClick={() => host.agents.thread?.(meta, "settle")}>
      <Icon name="moon" />
      Settle
    </Button>
  );
  const fold = host.fold;
  const collapse = fold && meta && lie && fold.canFold?.(pane) !== false ? () => fold.fold([meta], true) : undefined;
  const menu = meta && <PaneThreadMenu meta={meta} host={host} onSplit={split || undefined} onCollapse={collapse} />;
  const helperChip = fold && helpers && helpers.length > 0 && <HelpersChip helpers={helpers} fold={fold} />;
  const foldButton = fold && meta && lie && <FoldButton meta={meta} fold={fold} />;
  return (
    <div
      className={`pane-box${focused ? " focused" : ""}`}
      data-pane={pane}
      ref={box}
      onDragEnterCapture={dragOver}
      onDragOverCapture={dragOver}
      onDragLeave={dragLeave}
      onDropCapture={dropped}
    >
      {drop && <div className={`drop-zone drop-${drop.toLowerCase()}`} aria-hidden="true" />}
      {!bare && (
        <div className={`pane-head ${state}`} onMouseDown={() => onFocus(pane)}>
          {agent ? (
            <ThreadTabs pane={pane} state={state} threads={threads?.length ? threads : [meta!]} open={host.agents.openPane}
              live={host.agents.live} onAction={host.agents.thread} accounts={host.agents.accounts} />
          ) : (
            <span className="pane-tab">
              <Icon name="term" />
              <span className="title">{meta?.title ?? `pane ${pane}`}</span>
              {meta?.fg && meta.fg !== meta.title && <span className="faint mono">{meta.fg}</span>}
            </span>
          )}
          {portTab}
          <span className="spacer" />
          {/* An agent's mode is on its composer (04); a terminal says its state. */}
          {agent ? (
            showsBypass && (
              <ModePicker
                provider={agent.provider}
                mode={agent.permission_mode}
                variant="badge"
                disabled={!host.agents.live}
                cwd={meta!.cwd}
                onPick={(mode, confirm) => host.agents.setMode(pane, mode, confirm)}
              />
            )
          ) : (
            <span className="state">
              <span className="sd" aria-hidden="true" />
              {activityLabel[state]}
            </span>
          )}
          {settle}
          {helperChip}
          {split && <SplitButton live={host.agents.live} keys={host.splitKeys} onSplit={split} />}
          {foldButton}
          {menu}
        </div>
      )}
      <div className="pane-surface">
        <div className="pane-main">
          {meta?.agent ? (
            <div className="chat-box" onMouseDown={() => onFocus(pane)} onFocus={() => onFocus(pane)}>
              <ChatView key={meta.agent.id} meta={meta} host={host.agents} permissions={host.permissions} />
            </div>
          ) : (
            <TermView pane={pane} host={host} focused={focused} onFocus={onFocus} footer={!bare} />
          )}
        </div>
        {ports?.base && previewPort !== null && (
          <PortPreview
            base={ports.base}
            ports={ports.ports}
            port={previewPort}
            machine={host.agents.machine ?? ""}
            onPort={setPreviewPort}
            onClose={closePreview}
          />
        )}
      </div>
    </div>
  );
}

function TermView({
  pane,
  host,
  focused,
  onFocus,
  footer,
}: {
  pane: PaneId;
  host: PaneHost;
  focused: boolean;
  onFocus(pane: PaneId): void;
  /** Show the size line under the terminal. */
  footer: boolean;
}) {
  const [info, setInfo] = useState<SizeInfo | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const term = useRef<PaneTerminal | null>(null);
  const hostRef = useRef(host);
  hostRef.current = host;
  const onFocusRef = useRef(onFocus);
  onFocusRef.current = onFocus;

  useEffect(() => {
    const { terms, events, fontSize, terminalTheme } = hostRef.current;
    const t = new PaneTerminal(box.current!, pane, events, fontSize, terminalTheme, () => hostRef.current);
    term.current = t;
    t.onInfo = setInfo;
    terms.add(t);
    const observer = new ResizeObserver(() => terms.onLayout());
    observer.observe(box.current!);
    const focusIn = () => onFocusRef.current(pane);
    const el = box.current!;
    el.addEventListener("focusin", focusIn);
    return () => {
      observer.disconnect();
      el.removeEventListener("focusin", focusIn);
      terms.remove(t);
      term.current = null;
    };
  }, [pane]);

  // Snapshot, then live output; again after every reconnect.
  const live = host.live;
  useEffect(() => {
    if (!live) return;
    const h = hostRef.current;
    term.current?.reset();
    h.subscribe(pane);
    return () => h.unsubscribe(pane);
  }, [live, pane]);

  useEffect(() => {
    term.current?.setFontSize(host.fontSize);
    host.terms.onLayout();
  }, [host.fontSize, host.terms]);

  useEffect(() => {
    if (term.current) term.current.term.options.theme = host.terminalTheme;
  }, [host.terminalTheme]);

  useEffect(() => {
    if (focused && document.activeElement?.closest(".term") !== box.current) {
      if (!window.matchMedia("(pointer: coarse)").matches) term.current?.focus();
    }
  }, [focused]);

  return (
    <>
      <div className="term" ref={(element) => {
        box.current = element;
        return contextTarget(() => {
          const terminal = term.current;
          return terminal ? terminalMenu({
            hasSelection: terminal.term.hasSelection(), live: hostRef.current.live,
            copy: () => terminal.copySelection(), paste: () => terminal.pasteClipboard(),
            selectAll: () => terminal.selectAll(), clear: () => terminal.term.clearSelection(),
          }) : [];
        })(element);
      }} />
      {footer && (
        <div className="term-foot">
          {info && <span>{`${info.cols}x${info.rows}`}</span>}
          {info && info.owner !== undefined && <span className="term-owner">{ownerLabel(info)}</span>}
        </div>
      )}
    </>
  );
}

function ownerLabel({ owner, me }: SizeInfo): string {
  if (owner === null) return "size owner: none";
  return `size owner: ${owner === me ? "this window" : "another client"}`;
}
