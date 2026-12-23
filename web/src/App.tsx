import { brokenOf, profilesOf, runningAgents } from "./mentions";
import { prName } from "./pr-links";
import { Dismiss } from "./dismiss";
import { plainText } from "./markdown";
import { watcherMenu, scheduleMenu } from "./watch-menu";
import type { ContextAction } from "./context-menu";
import { threadMenu, workspaceMenu } from "./context-menus";
import { DefaultModes, safeModes } from "./modes";
import { DictationEnv, DictationOffer, DictationShown } from "./dictate";
import { DictationInstall } from "./dictate-install";
import { archivedThreads, subagentFamily, threadChoices } from "./threads";
import { pruneReopened, settledHidden, shownLeaves } from "./helper-panes";
import { usePaneFold } from "./use-pane-fold";
import { ThreadTitles, useTitleOf } from "./thread-titles";
import { searchHitTitle } from "./thread-title";
import { type CSSProperties, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { titleProblem } from "./title-limit";
import { type AgentHost, AgentLogs, PermissionAnswer, QuestionAnswer, showsAllInput, visible } from "./agent";
import { Connection, type Status } from "./connection";
import { ComposerDrafts } from "./composer-drafts";
import { type ContinueDraft, continueDraft } from "./continuation";
import { Ask, type InboxActions } from "./inbox";
import { type OpenRequest, openMessage, openPlace, takeOpenLink } from "./notify-open";
import { parsePlace, placeHash, placeOf, viewsOf } from "./place";
import { ProposalCard } from "./proposals";
import { WatcherApproval, type WatcherListProps, waitingWatcherItems } from "./watchers";
import { SecretCard } from "./secrets";
import { secretsOf } from "./secret-view.ts";
import { LimitsCard, UsageRing, resetTime, useNow, useSharedUsage } from "./usage-view";
import { AccountsCard } from "./accounts-card";
import { usagePeak, usageRows, withEnvironments } from "./usage";
import { desktopNotify } from "./tray";
import { ringOptions } from "./notify-kinds";
import { useTray } from "./use-tray";
import { accountsOf } from "./model-choice";
import { type Dismissal, activity, activityLabel, buildTree, panesWithHelperUsage, dismissal, inboxItems, moreUrgent, workspaceOf } from "./model";
import type { ScheduleActions, ScheduleListProps } from "./schedules";
import { threadChoices as scheduleThreads } from "./schedule-form";
import { type AutomationAsk, Automations, runAutomation } from "./automations";
import { type KnownFolder, readDetail, readSentence } from "./automation-describe.ts";
import { automations as automationList, folderName } from "./automation-list.ts";
import { automationPaletteItems } from "./automation-palette.ts";
import { modelLabel } from "./usage-history";
import { useActivityFeed } from "./activity-feed";
import { type Need, needsYou, windowTitle } from "./needs-you";
import { type DraftRow, type HistoryRow, Palette, type PaletteItem, PauseAll } from "./palette";
import { Settings } from "./settings-dialog";
import { canOpenSettings, isRecordingShortcut } from "./shortcuts";
import { type Action, type Binding, type Hit, detectHost, detectMac, hitFor, keymapFor, matchKey, shortcutLabel, stepThread } from "./keymap";
import { steerQueued } from "./queue";
import { FindBar, KeysOverlay } from "./keys-overlay";
import { ChatMove } from "./chat-move";
import { SetupWizard, type SetupStep, setupDone, setupSeen } from "./setup";
import { shouldSubmitPairLink } from "./pair-code";
import { PairForm, Refused, defaultLabel, takePairCode } from "./pair";
import { SIGNED_OUT, notePaired, renewIfDue, wasPaired } from "./session";
import { PaneLayout, type PaneHost } from "./panes";
import type { Side } from "./splits";
import { parsePorts } from "./ports";
import { resyncPush } from "./push-sync";
import { commandsOf, filesOf } from "./completions";
import { type Key, Phone, type PhoneView, ctrlChar, keyBytes } from "./phone";
import {
  OUTPUT,
  SNAPSHOT,
  type Command,
  type PaneId,
  type PaneMeta,
  type ThreadAction,
  type Split,
  type Presets,
  type ReplyResult,
  type Request,
  type CloseRefusal,
  type ScheduleMeta,
  type ScheduleSpec,
  type SearchHit,
  type AgentEvent,
  type WorkspaceMeta,
  type ProposalMeta,
  type WatcherMeta,
  type SecretRequestMeta,
  type WorktreeInfo,
  type WorktreeSpec,
  inputFrame,
  leaves,
  type ProviderUsage,
} from "./protocol";
import { usePrefs } from "./prefs";
import { DEFAULT_APPEARANCE, readAppearance } from "./appearance";
import { applyCodeStyle, loadCodeStyle } from "./code-style";
import { drawsLight } from "./themes";
import { useHomeCall } from "./home-call";
import { AssistantHome } from "./assistant-home";
import { Overview, OverviewUsage } from "./overview";
import { type StartScreen, homeAssistantOn, loadStart, saveStart, viewItems } from "./start-screen";
import { useDaemonSettings } from "./daemon-settings";
import { Home, type HomeStart } from "./home";
import { type BrowseFn, browseReply } from "./folder-browse";
import { sameModes } from "./home-send";
import { Icon, type IconName, Logo } from "./icons";
import { SearchView } from "./search";
import { type DeskView, Sidebar, type SidebarProps, shortPath } from "./sidebar";
import { SideEdge, useSideSize } from "./side-resize";
import { type WatchSelection, roomRows, when } from "./side-rows";
import { askMention } from "./mention-ask";
import { UsagePage } from "./usage-page";
import { EnvStatus, Machines, useEnvironments } from "./env-view";
import { environmentLabel } from "./environments";
import { type TermEvents, Terminals, termTheme } from "./terminal";
import { CloseWorkspace, NewWorktree } from "./worktree";
import { DiffPanel } from "./diff";
import { ScratchPanel } from "./scratch";
import { PetsPage } from "./pets-page";
import { PetStrip } from "./pet-strip";
import { setPictureSource } from "./pet-sprite";
import { type Pet, petOf, threadPets } from "./pets";
import type { PrInfo } from "./ship";
import { safeUrl } from "./ship-parse";
import { CHAT_FIELD_SELECTOR, FIELD_SELECTOR, keyboardInset, keyboardUp, PHONE_QUERY, viewportVars } from "./viewport";
import { Banner, Button, Chip, Dialog, Field, IconButton, Input, Kbd, LinkButton, RadioCard, ErrorText, toast } from "./ui";

export function App() {
  const [pairLink, setPairLink] = useState(() => {
    const code = takePairCode();
    return code ? {
      code,
      autoSubmit: shouldSubmitPairLink(code, window.__PERCH_DESKTOP__?.pairOnLaunch === true),
    } : null;
  });
  const [name, setName] = useState(defaultLabel);
  const [session, setSession] = useState({ key: 0, overview: false });
  const systemLight = useSystemLight();
  useLayoutEffect(() => {
    if (pairLink) document.documentElement.dataset.colorScheme = systemLight ? "light" : "dark";
  }, [pairLink, systemLight]);
  useVisualViewport();

  useEffect(() => {
    const onHash = () => {
      const next = takePairCode();
      if (next) setPairLink({ code: next, autoSubmit: false });
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  if (pairLink) {
    return (
      <PairForm
        code={pairLink.code}
        autoSubmit={pairLink.autoSubmit}
        onPaired={(label) => {
          if (label) setName(label);
          setPairLink(null);
          setSession(({ key }) => ({ key: key + 1, overview: pairLink.autoSubmit }));
        }}
      />
    );
  }
  return (
    <Session
      key={session.key}
      name={name}
      systemLight={systemLight}
      openOverview={session.overview}
      onRetry={() => setSession(({ key }) => ({ key: key + 1, overview: false }))}
      onPaired={(label) => {
        setName(label);
        setSession(({ key }) => ({ key: key + 1, overview: false }));
      }}
    />
  );
}

const coarse = window.matchMedia("(pointer: coarse)").matches;
const phoneQuery = window.matchMedia(PHONE_QUERY);

/** iOS keeps the layout viewport when the keyboard opens: pin the app to
 * the visual viewport so the composer and key bar sit right above the
 * keyboard (viewport.ts, 102). Runs for the whole app, the pairing form
 * included, so the values never go stale. A thread's composer is the
 * exception (#259): while it has the keyboard, `data-kb-chat` keeps the app
 * at full height and `--kb` lifts only the composer, so the transcript stays
 * readable under it. That holds until the keyboard is down, so closing it
 * moves the composer once instead of reflowing the app twice. */
function useVisualViewport() {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const html = document.documentElement;
    let last = "";
    let width = 0;
    let tallest = 0;
    // The last field to take focus was a thread's composer.
    let chat = false;
    const update = () => {
      if (window.innerWidth !== width) {
        // Turned the phone: a new reference height.
        width = window.innerWidth;
        tallest = 0;
      }
      tallest = Math.max(tallest, window.innerHeight, vv.scale > 1.01 ? 0 : vv.height);
      const vars = viewportVars(vv);
      const kb = keyboardUp(vv, tallest);
      const lifted = kb && chat;
      const inset = lifted ? keyboardInset(vv, tallest) : 0;
      const next = `${vars["--vvh"]} ${vars["--vvt"]} ${kb} ${lifted} ${inset}`;
      if (next === last) return; // scroll fires every frame while panning
      last = next;
      for (const [key, value] of Object.entries(vars)) html.style.setProperty(key, value);
      html.style.setProperty("--kb", `${inset}px`);
      html.toggleAttribute("data-kb", kb);
      html.toggleAttribute("data-kb-chat", lifted);
    };
    const focus = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || !target.matches(FIELD_SELECTOR)) return;
      chat = target.matches(CHAT_FIELD_SELECTOR);
      update();
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    window.addEventListener("orientationchange", update);
    // Closing the keyboard: iOS can leave the page scrolled, which would
    // show a gap under the pinned app. Reset it once no field has focus.
    const blur = () =>
      requestAnimationFrame(() => {
        if (document.activeElement?.matches(FIELD_SELECTOR)) return;
        if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
        update();
      });
    document.addEventListener("focusout", blur);
    document.addEventListener("focusin", focus);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      window.removeEventListener("orientationchange", update);
      document.removeEventListener("focusout", blur);
      document.removeEventListener("focusin", focus);
      html.style.removeProperty("--vvh");
      html.style.removeProperty("--vvt");
      html.style.removeProperty("--kb");
      html.removeAttribute("data-kb");
      html.removeAttribute("data-kb-chat");
    };
  }, []);
}

function useSystemLight() {
  const [systemLight, setSystemLight] = useState(() => matchMedia("(prefers-color-scheme: light)").matches);
  useEffect(() => {
    const query = matchMedia("(prefers-color-scheme: light)");
    const change = () => setSystemLight(query.matches);
    change();
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, []);
  return systemLight;
}

function usePhone(): boolean {
  const [phone, setPhone] = useState(phoneQuery.matches);
  useEffect(() => {
    const change = () => setPhone(phoneQuery.matches);
    phoneQuery.addEventListener("change", change);
    return () => phoneQuery.removeEventListener("change", change);
  }, []);
  return phone;
}

/** Whether this window counts as looking at its pane. A phone that is only
 * watching never takes the PTY size: typing does (docs/v2-daemon.md). */
function windowFocused(): boolean {
  return !coarse && document.visibilityState === "visible" && document.hasFocus();
}

function notificationPermission(): NotificationPermission | "unsupported" {
  // The desktop app notifies natively; there is nothing to ask for.
  if (desktopNotify()) return "granted";
  return "Notification" in window ? Notification.permission : "unsupported";
}


const keyHost = detectHost();
const keyMac = detectMac();

/** App keys run in capture phase, before xterm sees them. The keymap (#111)
 * comes first; zoom and the desktop's tab keys follow. */
function useShortcuts(handlers: {
  bindings: readonly Binding[];
  action(hit: Hit, event: KeyboardEvent): void;
  zoom(steps: number): void;
  zoomReset(): void;
  desktop(event: KeyboardEvent): boolean;
}) {
  const ref = useRef(handlers);
  ref.current = handlers;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isRecordingShortcut(event.target)) return;
      const active = document.activeElement;
      const hit = matchKey(event, {
        host: keyHost,
        mac: keyMac,
        terminal: !!active?.closest(".xterm"),
        field: !!active?.matches("input, textarea, select, [contenteditable]:not([contenteditable=false])"),
        modal: document.querySelector('[aria-modal="true"]') !== null,
      }, ref.current.bindings);
      if (hit) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat || hit.action === "prev-thread" || hit.action === "next-thread") {
          ref.current.action(hit, event);
        }
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.isComposing) return;
      let act: (() => void) | null = null;
      const key = event.key.toLowerCase();
      if (key === "=" || key === "+") act = () => ref.current.zoom(1);
      else if (key === "-" || key === "_") act = () => ref.current.zoom(-1);
      else if (key === "0") act = ref.current.zoomReset;
      if (!act && !ref.current.desktop(event)) return;
      event.preventDefault();
      event.stopPropagation();
      act?.();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}

interface SessionProps {
  name: string;
  openOverview: boolean;
  systemLight: boolean;
  onRetry(): void;
  onPaired(label: string): void;
}

/** Scroll Overview to the card of `pane`, else to Needs you, once it is drawn. */
function scrollToNeeds(pane?: PaneId) {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const card = pane === undefined ? null : document.querySelector(`.home-needs [data-pane="${pane}"]`);
      (card ?? document.querySelector(".home-needs"))?.scrollIntoView({ block: card ? "center" : "start" });
    }),
  );
}

/** "Fix the login redirect · app": a started thread's first line and folder. */
function startedWhat(start: HomeStart): string {
  const line = start.prompt.trim().split("\n")[0];
  const said = line.length > 60 ? `${line.slice(0, 59)}…` : line;
  const folder = start.cwd ? start.cwd.replace(/\/+$/, "").split("/").pop() : null;
  return visible([said, folder].filter(Boolean).join(" · "));
}

/** What a failed thread action says it could not do. */
const THREAD_FAILED: Record<ThreadAction, string> = {
  settle: "Couldn't settle the thread",
  archive: "Couldn't archive the thread",
  restore: "Couldn't restore the thread",
  pin: "Couldn't pin the thread",
  unpin: "Couldn't unpin the thread",
};

function Session({ name, openOverview, systemLight, onRetry, onPaired }: SessionProps) {
  const phone = usePhone();
  const prefs = usePrefs();
  const [appearance, setAppearance] = useState(DEFAULT_APPEARANCE);
  // A dark-only theme (Nord) stays dark whatever the mode asks for.
  const light = drawsLight(appearance.theme, appearance.mode === "system" ? systemLight : appearance.mode === "light");
  const terminalTheme = useMemo(() => termTheme(light, appearance.theme), [light, appearance.theme]);
  useLayoutEffect(() => {
    document.documentElement.dataset.colorScheme = light ? "light" : "dark";
  }, [light]);
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = appearance.theme;
    // Code blocks set to "Match app theme" follow it.
    applyCodeStyle(loadCodeStyle(), root);
    if (appearance.chat_size === null) root.style.removeProperty("--chat-font-size");
    else root.style.setProperty("--chat-font-size", `calc(${appearance.chat_size}px * var(--zoom))`);
    return () => {
      delete root.dataset.theme;
      applyCodeStyle(loadCodeStyle(), root);
      root.style.removeProperty("--chat-font-size");
    };
  }, [appearance]);
  const bindings = useMemo(() => keymapFor(prefs.shortcuts), [prefs.shortcuts]);
  // The place in the address bar (place.ts): a reload opens it again.
  const [startPlace] = useState(() => (openOverview ? null : parsePlace(location.hash)));
  // The start screen (start-screen.ts): Overview, or the Home assistant's
  // screen when picked here; Home falls back to Overview while it is off.
  const [start, setStart] = useState<StartScreen>(loadStart);
  const [phoneView, setPhoneView] = useState<PhoneView>(() => {
    if (openOverview) return "overview";
    const view = startPlace ? viewsOf(startPlace).phone : start;
    return view === "term" ? "agents" : view;
  });
  const [deskView, setDeskView] = useState<DeskView>(() => (openOverview ? "overview" : startPlace ? viewsOf(startPlace).desk : start));
  // A thread from the address bar, opened once the daemon's state is in.
  const restorePane = useRef<PaneId | null>(startPlace?.pane ?? null);
  // How the next place change goes into the history: a new entry, or in
  // place of the current one (the first place, after Back, a focus click).
  const placeMode = useRef<"push" | "replace">("replace");
  const placePhone = useRef<boolean | null>(null);
  const [schedules, setSchedules] = useState<ScheduleMeta[] | null>(null);
  // Ctrl K asked the Automations page to draft one (or open the form).
  const [automationAsk, setAutomationAsk] = useState<AutomationAsk | null>(null);
  // The watcher or schedule whose detail is open; null: all of them.
  const [watching, setWatching] = useState<WatchSelection | null>(null);
  const [clients, setClients] = useState<number | null>(null);
  const [watchers, setWatchers] = useState<WatcherMeta[] | null>(null);
  const [proposals, setProposals] = useState<ProposalMeta[] | null>(null);
  const [secrets, setSecrets] = useState<SecretRequestMeta[] | null>(null);
  // What Search handed to the History page, and how often (#320).
  const [historyAsk, setHistoryAsk] = useState({ text: "", n: 0 });
  const [dialog, setDialog] = useState<
    "palette" | "settings" | "setup" | "worktree" | "close-ws" | "pause-all" | "dictation" | "shortcuts" | null
  >(null);
  const [setupAt, setSetupAt] = useState<SetupStep>("Accounts");
  const [presetsRev, setPresetsRev] = useState(0);
  // The saved default permission mode per provider (#137), as the daemon
  // last pushed it in `state`: every chip shows it, every Send sends it.
  const [defaultModes, setDefaultModes] = useState<Record<string, string>>({});
  // The workspace the close dialog is for, fixed when it opens.
  const [closingWs, setClosingWs] = useState<number | null>(null);
  const [repoTrusted, setRepoTrusted] = useState<boolean | null>(null);
  const [features, setFeatures] = useState<string[]>([]);
  const [chatsDir, setChatsDir] = useState<string | null>(null);
  // The chat pane whose folder is being turned into a workspace (#111).
  const [movingChat, setMovingChat] = useState<PaneId | null>(null);
  const [presets, setPresets] = useState<Presets | null>(null);
  // Provider accounts and their models for the model pickers (#174); asked
  // for again whenever a picker opens.
  const accounts = useMemo(() => accountsOf(presets), [presets]);
  const refreshModels = useCallback(() => setPresetsRev((n) => n + 1), []);
  const [pendingOpen, setPendingOpen] = useState<PaneId | null>(null);
  const expectSpawn = useRef(false);
  // Bumped by an explicit pick (palette, Home): focus that pane.
  const [picked, setPicked] = useState(0);
  const pickedPane = useRef<PaneId | null>(null);
  const [dismissed, setDismissed] = useState<Map<PaneId, Dismissal>>(new Map());
  const [ctrl, setCtrl] = useState(false);
  // The section Settings opens at (the tray's "Tray settings").
  const [settingsAt, setSettingsAt] = useState<string | null>(null);
  // Every pet there is (pets), for the threads' "Add pet"; and whether the
  // Pets page opens on making a new one.
  const [pets, setPets] = useState<Pet[]>([]);
  const [petsNew, setPetsNew] = useState(0);
  const ctrlRef = useRef(false);
  ctrlRef.current = ctrl;
  const [status, setStatus] = useState<Status>({ kind: "connecting" });
  // The daemon's first state arrived on this connection.
  const [stateIn, setStateIn] = useState(false);
  const [env, setEnv] = useState("");
  const [usage, setUsage] = useState<ProviderUsage[]>([]);
  // The account whose free reset waits for a yes on the Usage page (#319).
  const [resetAsk, setResetAsk] = useState<string | null>(null);
  const [files, setFiles] = useState(false);
  const [workspaces, setWorkspaces] = useState<WorkspaceMeta[]>([]);
  const [panes, setPanes] = useState<Map<PaneId, PaneMeta>>(new Map());
  const [wsId, setWsId] = useState<number | null>(null);
  const [focusByWs, setFocusByWs] = useState<Map<number, PaneId>>(new Map());
  const [permission, setPermission] = useState(notificationPermission);
  // The daemon's own standing warning: it stays as long as the daemon says so.
  const [warning, setWarning] = useState<string | null>(null);
  // The home view's draft for continuing a thread (#57), and the panes whose
  // brief this window asked for: their draft opens once the brief is ready.
  const [draft, setDraft] = useState<ContinueDraft | null>(null);
  const askedBrief = useRef(new Set<PaneId>());

  const conn = useRef<Connection | null>(null);
  const layoutBox = useRef<HTMLDivElement>(null);
  const terms = useMemo(() => new Terminals(), []);
  const agentLogs = useMemo(() => new AgentLogs(), []);
  const composerDrafts = useMemo(() => new ComposerDrafts(), []);
  const nextId = useRef(1);
  const pending = useRef(new Map<number, (result: ReplyResult) => void>());

  const workspace = workspaces.find((w) => w.id === wsId);
  const [diffOpen, setDiffOpen] = useState(false);
  const [scratchOpen, setScratchOpen] = useState(false);
  // Keymap state (#111): sidebar hidden, find bar, closed thread views, and a
  // bump that tells Home to open its folder list (chat: No folder picked).
  const side = useSideSize();
  const [findOpen, setFindOpen] = useState(false);
  const [closed, setClosed] = useState<PaneId[]>([]);
  const [contextDialog, setContextDialog] = useState<
    | { kind: "rename" | "mode" | "pr"; pane: PaneMeta }
    | { kind: "confirm"; title: string; message: string; run(): Promise<void>; danger?: boolean }
    | null
  >(null);
  const daemonInstance = useRef<string | null>(null);
  const [contextTitle, setContextTitle] = useState("");
  const [contextError, setContextError] = useState("");
  const [contextBusy, setContextBusy] = useState(false);
  const [watchEdit, setWatchEdit] = useState<WatchSelection | null>(null);
  const [homeKey, setHomeKey] = useState<{ chat: boolean; path?: string } | null>(null);
  const mainBox = useRef<HTMLElement>(null);
  /** Pull requests seen per workspace, for the sidebar badge (#83). */
  const [prs, setPrs] = useState<Record<number, PrInfo>>({});
  const notePr = useCallback((ws: number, pr: PrInfo | null) => {
    setPrs((all) => {
      if (!pr) {
        if (!(ws in all)) return all;
        const { [ws]: _, ...rest } = all;
        return rest;
      }
      return { ...all, [ws]: pr };
    });
  }, []);
  // A settled thread's pane closes in every window (#238) until it is
  // opened again from Settled here; prompting it unsettles it, which opens
  // it everywhere again.
  const [reopened, setReopened] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => setReopened((r) => pruneReopened(r, panes.values())), [panes]);
  const hiddenPanes = useMemo(() => settledHidden(panes.values(), reopened), [panes, reopened]);
  const paneFold = usePaneFold(panes);
  const unfold = paneFold.fold;
  const shownIds = workspace ? shownLeaves(workspace.root, hiddenPanes) : [];
  // A folded pane is never the focused pane: it would take the keys, and a
  // ring there would count as seen.
  const openIds = phone ? shownIds : shownIds.filter((id) => !paneFold.folded.has(id));
  const focused =
    workspace && panes.size
      ? (() => {
          const ids = openIds;
          const mine = focusByWs.get(workspace.id);
          if (mine !== undefined && ids.includes(mine)) return mine;
          return ids.includes(workspace.focus) ? workspace.focus : (ids[0] ?? null);
        })()
      : null;

  // The thread a phone is showing, for what has to leave with it.
  const phoneThread = useRef<PaneId | null>(null);
  phoneThread.current = phone && phoneView === "term" ? focused : null;
  const view = useRef({ workspace, focused, phone });
  view.current = { workspace, focused, phone };

  const command = useCallback((cmd: Command): Promise<ReplyResult> => {
    const id = nextId.current++;
    return new Promise((resolve) => {
      if (!conn.current?.live) {
        resolve({ Err: "not connected" });
        return;
      }
      pending.current.set(id, resolve);
      conn.current.send({ t: "cmd", id, ...cmd });
    });
  }, []);

  const request = useCallback((req: Request): Promise<ReplyResult> => {
    const id = nextId.current++;
    return new Promise((resolve) => {
      if (!conn.current?.live) {
        resolve({ Err: "not connected" });
        return;
      }
      pending.current.set(id, resolve);
      conn.current.send({ t: "request", id, req });
    });
  }, []);

  // Each connection hands an existing Web Push subscription over again, so
  // one the daemon dropped comes back without a trip to Settings (#85).
  const connected = status.kind === "live";
  useEffect(() => {
    if (connected) void resyncPush(request).catch(() => undefined);
  }, [connected, request]);

  // Set below, once openPane exists.
  const openPaneRef = useRef<(pane: PaneId) => void>(() => {});
  const scheduleActions: ScheduleActions = useMemo(() => {
    // Requests answer `{ok, error}` inside `Ok`.
    const outcome = (result: ReplyResult): string | null => {
      if ("Err" in result) return result.Err;
      const value = result.Ok as { ok?: boolean; error?: string } | null;
      return value?.ok ? null : (value?.error ?? "failed");
    };
    // Done: say so. A failure goes back to the caller, which shows it.
    const said = (error: string | null, title: string, body?: string) => {
      if (!error) toast.ok(title, { body: body && visible(body) });
      return error;
    };
    return {
      save: async (schedule) =>
        said(outcome(await request({ op: "schedule_save", schedule })), schedule.id === undefined ? "Schedule created" : "Schedule saved", schedule.name),
      remove: async (id, rev) => said(outcome(await request({ op: "schedule_delete", id, rev })), "Schedule deleted"),
      load: async (id) => {
        const result = await request({ op: "schedule_get", id });
        const error = outcome(result);
        if (error || !("Ok" in result)) return error ?? "failed";
        const schedule = (result.Ok as { schedule?: ScheduleSpec }).schedule;
        return schedule ?? "failed";
      },
      enable: async (id, enabled, rev) =>
        said(outcome(await request({ op: "schedule_enable", id, enabled, rev })), enabled ? "Schedule turned on" : "Schedule paused"),
      setMode: async (id, rev, mode, confirm) => {
        const result = await command({ op: "automation_mode", kind: "schedule", automation: id, rev, mode, confirm: confirm || undefined });
        return "Err" in result ? result.Err : null;
      },
      runNow: async (id, rev) => {
        const result = await request({ op: "schedule_run", id, rev });
        const error = outcome(result);
        if (error || !("Ok" in result)) return error;
        const run = (result.Ok as { run?: { status?: string; reason?: string; pane?: PaneId } }).run;
        if (run?.status === "skipped" || run?.status === "failed") return run.reason ?? run.status;
        const pane = run?.pane;
        toast.ok("Run started", {
          actions: pane === undefined ? undefined : [{ label: "Open", run: () => openPaneRef.current(pane) }],
        });
        return null;
      },
      open: (pane) => openPaneRef.current(pane),
    };
  }, [request, command]);

  // One report per layout change: every visible pane of the workspace.
  const sendResize = useCallback(() => {
    const { workspace } = view.current;
    const connection = conn.current;
    if (!workspace || !connection?.live) return;
    const ids = new Set(leaves(workspace.root));
    const sizes = terms
      .all()
      .filter((t) => ids.has(t.pane))
      .map((t) => ({ t, dims: t.proposed() }))
      .filter((s) => s.dims !== null);
    if (!sizes.length) return;
    const { t, dims } = sizes[0];
    const box = layoutBox.current?.getBoundingClientRect();
    const cellW = t.host.clientWidth / dims!.cols;
    const cellH = t.host.clientHeight / dims!.rows;
    const area =
      box && cellW > 0 && cellH > 0
        ? { width: Math.round(box.width / cellW), height: Math.round(box.height / cellH) }
        : { width: dims!.cols, height: dims!.rows };
    connection.send({
      t: "resize_report",
      ws: workspace.id,
      area,
      panes: sizes.map((s) => ({ id: s.t.pane, rows: s.dims!.rows, cols: s.dims!.cols })),
    });
  }, [terms]);

  const sendFocus = useCallback(() => {
    const pane = view.current.focused;
    if (pane === null) return;
    conn.current?.send({ t: "focus", pane, window_focused: windowFocused() });
  }, []);

  const events: TermEvents = useMemo(
    () => ({
      input: (id, data) => {
        // A sticky Ctrl from the phone key bar applies to the next typed key.
        if (ctrlRef.current && typeof data === "string") {
          const control = ctrlChar(data);
          setCtrl(false);
          ctrlRef.current = false;
          if (control) data = control;
        }
        conn.current?.sendBinary(inputFrame(id, data));
      },
      resync: (id) => conn.current?.send({ t: "subscribe", panes: [{ id }] }),
    }),
    [],
  );

  // The connection lives as long as this session.
  useEffect(() => {
    let timer: number | undefined;
    terms.onLayout = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(sendResize, 80);
    };
    const connection = new Connection(name, {
      status(status) {
        setStatus(status);
        if (status.kind === "live") {
          notePaired();
          void renewIfDue();
        }
        if (status.kind !== "live") {
          for (const resolve of pending.current.values()) resolve({ Err: "disconnected" });
          pending.current.clear();
        }
      },
      message(message) {
        switch (message.t) {
          case "welcome":
            if (daemonInstance.current !== (message.instance ?? null)) {
              daemonInstance.current = message.instance ?? null;
              setContextDialog(null);
            }
            terms.setMe(message.client_id);
            setEnv(message.env);
            setFiles(message.features?.includes("files") === true);
            setFeatures(message.features ?? []);
            setChatsDir(message.chats_dir ?? null);
            setWarning(message.warning ?? null);
            // Older daemons don't know the message; they would drop us.
            if (message.features?.includes("schedules")) conn.current?.send({ t: "schedule_subscribe" });
            else setSchedules(null);
            if (message.features?.includes("watchers")) conn.current?.send({ t: "watcher_subscribe" });
            else {
              setWatchers(null);
              setProposals(null);
              setSecrets(null);
            }
            break;
          case "schedules":
            setSchedules(message.schedules);
            break;
          case "watchers":
            setWatchers(message.watchers);
            break;
          case "proposals":
            setProposals(message.proposals);
            break;
          case "secrets":
            setSecrets(message.secrets);
            break;
          case "state":
            setStateIn(true);
            setWorkspaces(message.workspaces);
            setPanes(panesWithHelperUsage(message.panes));
            setUsage(message.usage ?? []);
            setClients(message.clients ?? null);
            {
              const next = message.default_modes ?? {};
              setDefaultModes((current) => (sameModes(current, next) ? current : next));
            }
            {
              const next = readAppearance(message.appearance) ?? DEFAULT_APPEARANCE;
              setAppearance((current) =>
                current.mode === next.mode && current.theme === next.theme &&
                current.chat_size === next.chat_size && current.terminal_size === next.terminal_size
                  ? current : next,
              );
            }
            break;
          case "snapshot_begin":
            terms
              .get(message.pane)
              ?.snapshotBegin(message.epoch, message.offset, message.rows, message.cols);
            break;
          case "size":
            terms.get(message.pane)?.size(message.epoch, message.rows, message.cols, message.owner);
            break;
          case "ring":
            notify(message.pane, message.title, message.message, message.sound);
            break;
          case "agent_events":
            agentLogs.apply(message.pane, message.agent, message.reset, message.events);
            break;
          case "agent_refused":
            // Each pane says why, and subscribes again when it may.
            for (const pane of message.panes) agentLogs.refused(pane, message.message);
            break;
          case "spawned":
            // The workspace this window just asked for: show it.
            if (message.activate && expectSpawn.current) {
              expectSpawn.current = false;
              setPendingOpen(message.pane);
            }
            break;
          case "reply": {
            const resolve = pending.current.get(message.id);
            pending.current.delete(message.id);
            resolve?.(message.result);
            if (!resolve && "Err" in message.result) toast.fail("Something didn't work", message.result.Err);
            break;
          }
          case "error":
            toast.fail("The server ran into a problem", message.message);
            break;
        }
      },
      frame(frame) {
        if (frame.kind === OUTPUT) terms.get(frame.pane)?.frame(frame, false);
        else if (frame.kind === SNAPSHOT) terms.get(frame.pane)?.frame(frame, true);
      },
    });
    conn.current = connection;
    connection.open();

    function notify(id: PaneId, title: string, body: string, sound?: boolean) {
      const looking = id === view.current.focused && document.visibilityState === "visible";
      if (looking && document.hasFocus()) return;
      const native = desktopNotify();
      if (native) {
        // Refused when too many arrive at once; the tray count still has them.
        native({ pane: id, title: title || "perch", body, silent: sound === false }).catch(() => {});
        return;
      }
      if (notificationPermission() !== "granted") return;
      try {
        const n = new Notification(title || "perch", ringOptions(id, body, sound));
        n.onclick = () => {
          window.focus();
          n.close();
          window.dispatchEvent(new CustomEvent("perch-open", { detail: id }));
        };
      } catch {
        // Some mobile browsers only notify through a service worker.
      }
    }

    const onFocus = () => {
      sendFocus();
      // A phone keeps the app open for weeks: top the pairing up on return.
      if (document.visibilityState === "visible" && connection.live) void renewIfDue();
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      window.clearTimeout(timer);
      terms.onLayout = () => {};
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
      connection.close();
      conn.current = null;
      for (const resolve of pending.current.values()) resolve({ Err: "disconnected" });
      pending.current.clear();
    };
  }, [name, terms, agentLogs, sendResize, sendFocus]);

  const openPane = useCallback(
    (pane: PaneId) => {
      const ws = workspaceOf(workspaces, pane);
      if (!ws) return;
      const meta = panes.get(pane);
      const settled = meta?.agent;
      if (settled?.settled) setReopened((r) => (r.has(settled.id) ? r : new Set(r).add(settled.id)));
      // Opening a folded pane from the sidebar unfolds it.
      if (meta) unfold([meta], false);
      setWsId(ws.id);
      setFocusByWs((m) => new Map(m).set(ws.id, pane));
      setPhoneView("term");
      setDeskView("panes");
      pickedPane.current = pane;
      setPicked((n) => n + 1);
      // An explicit pick on a phone counts as having seen the ring.
      if (coarse && panes.get(pane)?.ring) conn.current?.send({ t: "ack_ring", pane, dismiss: true });
    },
    [workspaces, panes, unfold],
  );
  openPaneRef.current = openPane;

  // A search result: open its pane at the event.
  const jump = useCallback(
    (hit: SearchHit) => {
      if (hit.pane === null) return;
      const meta = panes.get(hit.pane);
      if (meta?.agent?.id === hit.agent) agentLogs.jump(hit.pane, hit.agent, hit.event);
      // An archived thread is in no workspace: bring it back first.
      if (meta?.agent?.id === hit.agent && meta.agent.archived) {
        void command({ op: "agent_thread", pane: hit.pane, agent: hit.agent, action: "restore" }).then((r) => {
          if ("Err" in r) toast.fail("Couldn't open the archived thread", r.Err);
          else setPendingOpen(meta.id);
        });
      } else openPane(hit.pane);
    },
    [panes, agentLogs, openPane, command],
  );

  useEffect(() => {
    const open = (event: Event) => openPane((event as CustomEvent<PaneId>).detail);
    window.addEventListener("perch-open", open);
    return () => window.removeEventListener("perch-open", open);
  }, [openPane]);

  useEffect(() => {
    if (pendingOpen === null || !workspaceOf(workspaces, pendingOpen)) return;
    setPendingOpen(null);
    openPane(pendingOpen);
  }, [pendingOpen, workspaces, openPane]);

  // After the render that shows the picked pane, so it wins over a dialog
  // handing focus back. Phones don't, the keyboard would pop up.
  useEffect(() => {
    if (!picked || coarse) return;
    const frame = requestAnimationFrame(() => {
      const pane = pickedPane.current;
      if (pane !== null) terms.get(pane)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [picked, terms]);

  // The close dialog belongs to one workspace: when that one goes, so does it.
  useEffect(() => {
    if (dialog === "close-ws" && !workspaces.some((w) => w.id === closingWs)) setDialog(null);
  }, [dialog, workspaces, closingWs]);

  // Keep a valid workspace selected, else the first.
  useEffect(() => {
    if (wsId !== null && workspaces.some((w) => w.id === wsId)) return;
    const next = workspaces[0]?.id ?? null;
    if (next !== wsId) setWsId(next);
  }, [workspaces, wsId]);

  const live = status.kind === "live";

  // Presets for the palette; an older daemon doesn't know the request.
  useEffect(() => {
    if (!live) return;
    let stop = false;
    request({ op: "presets" }).then((result) => {
      if (stop) return;
      const body = "Ok" in result ? (result.Ok as Partial<Presets> & { ok?: boolean }) : null;
      setPresets(body?.ok && Array.isArray(body.presets) ? (body as Presets) : null);
    });
    return () => {
      stop = true;
    };
  }, [live, request, presetsRev]);

  // Codex's models come from a read the daemon starts when the presets are
  // asked for (#248): ask again a few times while an installed Codex has none.
  const waitingModels = !!presets?.presets.some(
    (p) => p.agent === "codex" && p.installed !== false && p.catalog?.source !== "reported",
  );
  const modelTries = useRef(0);
  useEffect(() => {
    if (!live || !waitingModels || modelTries.current >= 4) return;
    const timer = window.setTimeout(() => {
      modelTries.current += 1;
      setPresetsRev((n) => n + 1);
    }, 3000);
    return () => window.clearTimeout(timer);
  }, [live, waitingModels, presets]);

  // First run (#35): open the setup wizard once per environment (#227),
  // only on a client that may change remote access, i.e. on this machine.
  useEffect(() => {
    if (!live) return;
    // A browser set up before the daemon kept this tells it (#227).
    if (setupDone()) {
      void request({ op: "setup_seen", mark: true });
      return;
    }
    let stop = false;
    void (async () => {
      if (await setupSeen(request)) return;
      const result = await request({ op: "remote_status" });
      const body = "Ok" in result ? (result.Ok as { can_control?: boolean }) : null;
      if (!stop && body?.can_control && !setupDone()) setDialog((d) => d ?? "setup");
    })();
    return () => {
      stop = true;
    };
  }, [live, request]);

  // Tell the daemon which pane this window looks at, and re-report sizes
  // when the workspace or the focus changes.
  useEffect(() => {
    if (!live || focused === null) return;
    sendFocus();
    terms.onLayout();
  }, [live, focused, wsId, phone, sendFocus, terms]);

  // A ring on the pane you are looking at is seen.
  const focusedRing = focused !== null ? panes.get(focused)?.ring?.kind : undefined;
  useEffect(() => {
    if (live && focused !== null && focusedRing && windowFocused()) {
      conn.current?.send({ t: "ack_ring", pane: focused });
    }
  }, [live, focused, focusedRing]);

  const projects = useMemo(() => buildTree(workspaces, panes, chatsDir), [workspaces, panes, chatsDir]);
  const titleOf = useTitleOf(agentLogs, panes, presets);
  const presetNames = useMemo(() => new Set((presets?.presets ?? []).map((p) => p.name)), [presets]);
  const items = useMemo(() => inboxItems(projects, dismissed), [projects, dismissed]);
  // Rings and state changes for Home's "Activity today" fold, kept while the
  // other views are open.
  const feed = useActivityFeed(panes, activity);

  // A tapped notification (#179): the link perch was started with, or a
  // message from the service worker to this window. Handled once the
  // daemon's state is in, so the pane can be found.
  const [toOpen, setToOpen] = useState<OpenRequest | null>(takeOpenLink);
  useEffect(() => {
    if (status.kind !== "live") setStateIn(false);
  }, [status.kind]);
  useEffect(() => {
    const worker = typeof navigator === "undefined" ? undefined : navigator.serviceWorker;
    if (!worker) return;
    const onMessage = (event: MessageEvent) => {
      const request = openMessage(event.data);
      if (request) setToOpen(request);
    };
    worker.addEventListener("message", onMessage);
    // addEventListener alone may leave the worker's messages queued.
    worker.startMessages?.();
    return () => worker.removeEventListener("message", onMessage);
  }, []);
  useEffect(() => {
    const onHash = () => {
      const request = takeOpenLink();
      if (request) setToOpen(request);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    if (!toOpen || status.kind !== "live" || !stateIn) return;
    setToOpen(null);
    const place = openPlace(toOpen, {
      env,
      open: (pane) => workspaceOf(workspaces, pane) !== undefined,
      waiting: (pane) => items.some((item) => item.pane.id === pane),
    });
    if (place.to === "thread") {
      openPane(place.pane);
      return;
    }
    if (place.to === "needs") showNeeds(place.pane);
    else {
      showNeeds();
      toast.info(place.note);
    }
  }, [toOpen, status.kind, stateIn, env, workspaces, items, openPane]);

  // Keep the address bar on the place shown (place.ts). Waits for the state
  // and for a thread from the address bar, so neither is overwritten early.
  useEffect(() => {
    const switched = placePhone.current !== null && placePhone.current !== phone;
    placePhone.current = phone;
    if (!stateIn || restorePane.current !== null) return;
    const mode = placeMode.current;
    placeMode.current = "push";
    const next = placeHash(placeOf(phone, phoneView, deskView, focused));
    if (next === location.hash) return;
    // An entry that names no thread yet (the state just came in) is no step.
    const shown = parsePlace(location.hash);
    const vague = !shown || (shown.view === "thread" && shown.pane === undefined);
    if (mode === "replace" || switched || vague) history.replaceState(history.state, "", next);
    else history.pushState(null, "", next);
  }, [stateIn, phone, phoneView, deskView, focused]);

  // An old `#/inbox` link: Overview, at Needs you, once there is something to show.
  const startNeeds = useRef(startPlace?.needs === true);
  useEffect(() => {
    if (!startNeeds.current || !stateIn) return;
    startNeeds.current = false;
    scrollToNeeds();
  }, [stateIn]);

  useEffect(() => {
    const pane = restorePane.current;
    if (pane === null || status.kind !== "live" || !stateIn) return;
    restorePane.current = null;
    placeMode.current = "replace";
    // A tapped notification wins over the place of the reload.
    if (toOpen) return;
    if (workspaceOf(workspaces, pane)) openPane(pane);
    else setDeskView("panes");
  }, [status.kind, stateIn, toOpen, workspaces, openPane]);

  // Back and Forward: show the place the entry names.
  useEffect(() => {
    const onPop = () => {
      const place = parsePlace(location.hash);
      if (!place) return;
      placeMode.current = "replace";
      if (place.view === "thread" && place.pane !== undefined && workspaceOf(workspaces, place.pane)) {
        openPane(place.pane);
        return;
      }
      const views = viewsOf(place);
      setDeskView(views.desk);
      setPhoneView(views.phone === "term" ? "agents" : views.phone);
      if (place.needs) scrollToNeeds();
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [workspaces, openPane]);

  const panesRef = useRef(panes);
  panesRef.current = panes;
  const inboxActions: InboxActions = useMemo(
    () => ({
      request,
      // Through the control request, not as typed input: answering from the
      // inbox doesn't make this device the pane's size owner.
      keys: (pane, bytes) =>
        void request(
          bytes === "\r"
            ? { op: "send", pane, text: "", enter: true }
            : { op: "send", pane, text: bytes, enter: false },
        ),
      dismiss: (pane) => {
        const meta = panesRef.current.get(pane);
        if (meta) setDismissed((m) => new Map(m).set(pane, dismissal(meta)));
        conn.current?.send({ t: "ack_ring", pane, dismiss: true });
      },
      open: (pane) => window.dispatchEvent(new CustomEvent("perch-open", { detail: pane })),
      answer: (pane) => (pending, decision, suggestion, message, fullView) =>
        command({
          op: "agent_answer",
          pane,
          request_id: pending.request_id,
          tool_use_id: pending.tool_use_id ?? undefined,
          decision,
          suggestion,
          message,
          full_view: fullView || undefined,
        }),
      answerQuestion: (pane, agent) => (pending, selections, other) =>
        command({
          op: "agent_question_answer",
          pane,
          agent,
          request_id: pending.request_id,
          event: pending.event,
          selections,
          other,
        }),
      handoff: (pane, provider) => command({ op: "agent_handoff", pane, provider }),
      resume: (pane) => command({ op: "agent_resume", pane }),
    }),
    [request, command],
  );
  const approvals = useMemo(() => waitingWatcherItems(watchers), [watchers]);
  const agentPreset = (presets?.presets ?? []).find((p) => p.agent)?.name ?? "";
  // Everything Overview lists under Needs you; its length is the one count (#318).
  const needs = useMemo(
    () => needsYou({ agents: [...panes.values()].filter((p) => p.agent), items, secrets, proposals, approvals }),
    [panes, items, secrets, proposals, approvals],
  );
  const inboxCount = needs.length;
  // The Home assistant (start-screen.ts): `agents.home` when set, else on
  // only where a Home thread already exists. Read before the settings are.
  const canHome = features.includes("home_assistant");
  const homeSettings = useDaemonSettings(request, live && canHome);
  const homePane = useMemo(
    () => [...panes.values()].find((p) => p.agent?.home && !p.agent.archived)?.id ?? null,
    [panes],
  );
  const assistant = canHome && homeAssistantOn(homeSettings.settings?.values["agents.home"], homePane !== null);
  const homeKnown = stateIn && (!canHome || homeSettings.settings !== null || homeSettings.error !== null);
  const canCall = assistant && features.includes("home_call");
  // With Home off, its place is Overview (an old link, the start screen).
  useEffect(() => {
    if (!homeKnown || assistant) return;
    if (deskView === "home") setDeskView("overview");
    if (phoneView === "home") setPhoneView("overview");
  }, [homeKnown, assistant, deskView, phoneView]);
  // The card for each request Overview lists that is not an agent's permission:
  // the cards the Inbox had (#314).
  const needCard = (need: Need): ReactNode => {
    switch (need.kind) {
      case "secret":
        return (
          <SecretCard
            request={need.secret}
            thread={(need.secret.pane !== undefined ? panes.get(need.secret.pane)?.title : undefined) || "A thread"}
            live={live}
            send={request}
            open={inboxActions.open}
          />
        );
      case "proposal":
        return (
          <ProposalCard
            proposal={need.proposal}
            thread={(need.proposal.pane !== undefined ? panes.get(need.proposal.pane)?.title : undefined) || "A thread"}
            preset={agentPreset}
            live={live}
            request={request}
            open={inboxActions.open}
          />
        );
      case "watcher":
        return <WatcherApproval {...need.ask} live={live} request={request} open={inboxActions.open} />;
      case "thread":
      case "terminal":
        return <Ask item={need.item} live={live} actions={inboxActions} accounts={accounts} />;
      default:
        return null;
    }
  };

  const now = useNow();
  const ownRows = useMemo(() => usageRows(usage, [...panes.values()], now), [usage, panes, now]);
  // In the desktop app, with the other environments' accounts (#135).
  const sharedUsage = useSharedUsage(ownRows, features.includes("usage"));
  const rows = useMemo(
    () => withEnvironments(ownRows, sharedUsage, now, environmentLabel),
    [ownRows, sharedUsage, now],
  );
  // Opening the Usage page, or Overview with its Usage card, asks the daemon
  // to read the accounts that have no running agent; it answers with the next
  // state, and limits how often.
  const usageShown = phone ? phoneView === "usage" : deskView === "usage";
  const usageRead = usageShown || (!phone && deskView === "overview");
  const canReadUsage = features.includes("usage_refresh");
  const refreshUsage = useCallback(() => void command({ op: "usage_refresh" }), [command]);
  useEffect(() => {
    if (usageRead && canReadUsage) refreshUsage();
  }, [usageRead, canReadUsage, refreshUsage]);
  // A confirm left behind on the page must not block keys elsewhere.
  useEffect(() => {
    if (!usageShown) setResetAsk(null);
  }, [usageShown]);
  // The Usage page (#220, #319): limits and accounts on top, then the token
  // history; a daemon without the history gets one line there.
  const usagePage = (
    <UsagePage
      request={request}
      live={live}
      supported={features.includes("usage_history")}
      top={
        <>
          {features.includes("usage") && (
            <LimitsCard
              rows={rows}
              accounts={accounts}
              now={now}
              live={live}
              confirm={resetAsk}
              onConfirm={setResetAsk}
              onReset={(provider, account, expect) => command({ op: "usage_reset", provider, account, expect })}
              onRefresh={canReadUsage ? refreshUsage : undefined}
            />
          )}
          <AccountsCard
            accounts={accounts}
            panes={[...panes.values()]}
            compact={phone}
            onManage={() => {
              setSettingsAt("providers");
              setDialog("settings");
            }}
          />
        </>
      }
    />
  );

  const canPets = features.includes("rooms");
  const reloadPets = useCallback(async () => {
    const result = await request({ op: "profiles" });
    if ("Ok" in result) setPets(profilesOf(result.Ok).map(petOf));
  }, [request]);
  useEffect(() => {
    if (live && canPets) void reloadPets();
  }, [live, canPets, reloadPets]);
  useEffect(() => {
    setPictureSource(async (handle) => {
      const result = await request({ op: "profile_picture", handle });
      const reply = "Ok" in result ? (result.Ok as { ok?: boolean; mime?: string; data?: string } | null) : null;
      return reply?.ok && reply.mime?.startsWith("image/") && reply.data ? `data:${reply.mime};base64,${reply.data}` : null;
    });
  }, [request]);
  /** The threads each pet is in now, by handle. */
  const petThreads = (handle: string) =>
    [...panes.values()].flatMap((p) => {
      if (p.agent?.profile?.handle !== handle || p.parent == null) return [];
      const thread = panes.get(p.parent);
      return thread ? [{ pane: thread.id, title: titleOf(thread), mood: threadPets([p], p.parent)[0]?.mood ?? ("sleep" as const) }] : [];
    });
  const petsPage = (
    <PetsPage
      key={petsNew}
      request={request}
      live={live}
      accounts={accounts}
      supported={features.includes("profile_edit")}
      createNow={petsNew > 0}
      threadsOf={petThreads}
      openThread={(pane) => openPane(pane)}
      changed={() => void reloadPets()}
    />
  );
  const atWork = canPets
    ? new Set([...panes.values()].filter((p) => p.agent?.profile && p.agent.running && (p.agent.busy || p.agent.pending.length)).map((p) => p.agent!.profile!.handle)).size
    : 0;

  useEffect(() => {
    document.title = windowTitle(inboxCount);
  }, [inboxCount]);

  /** Open the home view with pane's ready brief; nothing is sent from here. */
  const continueIn = useCallback(
    (pane: PaneId) => {
      const meta = panesRef.current.get(pane);
      const next = meta ? continueDraft(meta) : null;
      if (!next) {
        toast.info("The handoff brief isn't ready yet");
        return;
      }
      setDraft(next);
      setDeskView("newtask");
      setPhoneView("newtask");
    },
    [],
  );

  // A brief this window asked for opens as a draft once it is ready (without
  // focus, and never over another draft); one that failed or was cancelled
  // is forgotten.
  const draftFrom = draft?.from;
  useEffect(() => {
    for (const pane of [...askedBrief.current]) {
      const brief = panes.get(pane)?.agent?.brief;
      if (brief?.state === "ready") {
        askedBrief.current.delete(pane);
        if (draftFrom === undefined || draftFrom === pane) continueIn(pane);
        else toast.info("A handoff brief is ready", { actions: [{ label: "Open", primary: true, run: () => continueIn(pane) }] });
      } else if (!brief) askedBrief.current.delete(pane);
    }
  }, [panes, continueIn, draftFrom]);

  /** Settle, archive, restore or pin a thread (#32). A restored thread from
   * the archive opens once it is back in a workspace. */
  const thread = useCallback(
    async (meta: PaneMeta, action: ThreadAction) => {
      if (!meta.agent) return;
      const opens = action === "restore" && meta.agent.archived;
      const agent = meta.agent.id;
      // Archived away from under the reader: an empty screen would be left.
      const leaving = action === "archive" && phoneThread.current === meta.id;
      const result = await command({ op: "agent_thread", pane: meta.id, agent, action });
      if ("Err" in result) return void toast.fail(THREAD_FAILED[action], result.Err);
      if (opens) setPendingOpen(meta.id);
      if (leaving) setPhoneView("overview");
      if (action !== "settle" && action !== "archive") return;
      // Restore takes a thread out of the archive and out of settled alike.
      const undo = () =>
        void command({ op: "agent_thread", pane: meta.id, agent, action: "restore" }).then((back) => {
          if ("Err" in back) toast.fail("Couldn't bring the thread back", back.Err);
        });
      toast.ok(action === "archive" ? "Thread archived" : "Thread settled", { body: titleOf(meta), undo });
    },
    [command, titleOf],
  );
  const threads = features.includes("threads") ? thread : undefined;
  const archived = useMemo(() => archivedThreads(panes.values()), [panes]);
  const restore = useCallback((meta: PaneMeta) => void thread(meta, "restore"), [thread]);

  // The desktop app's environments; the name it gives this one wins over the
  // daemon's own.
  const envs = useEnvironments();
  const shownEnv = envs.list.find((e) => e.current)?.name;
  const machine = shownEnv ? environmentLabel(shownEnv) : env;

  const agentReaders = useRef(new Map<number, number>());
  const agents: AgentHost = useMemo(
    () => ({
      accounts,
      refreshModels,
      logs: agentLogs,
      drafts: composerDrafts,
      live,
      files,
      toolSteps: prefs.toolSteps,
      subscribe: (id) => {
        agentReaders.current.set(id, (agentReaders.current.get(id) ?? 0) + 1);
        conn.current?.send({ t: "agent_subscribe", panes: [{ id, ...agentLogs.cursor(id) }] });
      },
      unsubscribe: (id) => {
        const readers = (agentReaders.current.get(id) ?? 1) - 1;
        if (readers) agentReaders.current.set(id, readers);
        else {
          agentReaders.current.delete(id);
          conn.current?.send({ t: "agent_unsubscribe", panes: [id] });
        }
      },
      prompt: (pane, text) => command({ op: "agent_prompt", pane, text }),
      interrupt: (pane) => command({ op: "agent_interrupt", pane }),
      queue: (pane, action) => command({ op: "agent_queue", pane, ...action }),
      memory: (action) => request({ op: "memory", ...action }),
      trust: (pane) => command({ op: "trust_folder", pane }),
      handoff: (pane, provider, preset) => command({ op: "agent_handoff", pane, provider, ...(preset ? { preset } : {}) }),
      resume: (pane) => command({ op: "agent_resume", pane }),
      setMode: async (pane, mode, confirmBypass) => {
        const result = await command({ op: "agent_set_mode", pane, mode, confirm_bypass: confirmBypass || undefined });
        return "Err" in result ? result.Err : null;
      },
      prWatch: async (pane, pr, action, confirm, mode, events) => {
        const result = await command({ op: "pr_watch", pane, pr, action, confirm: confirm || undefined, mode, events });
        return "Err" in result ? result.Err : null;
      },
      setModel: async (pane, choice) => {
        const result = await command({ op: "agent_set_model", pane, model: choice.model, effort: choice.effort });
        return "Err" in result ? result.Err : null;
      },
      brief: async (pane) => {
        const result = await command({ op: "agent_brief", pane });
        if (!("Err" in result)) askedBrief.current.add(pane);
        return result;
      },
      continueIn,
      paneOf: (agent) => [...panesRef.current.values()].find((p) => p.agent?.id === agent)?.id ?? null,
      // A linked thread may be archived: restoring it opens it.
      openPane: (pane) => {
        const meta = panesRef.current.get(pane);
        if (meta?.agent?.archived) restore(meta);
        else openPane(pane);
      },
      thread: threads,
      fork: features.includes("thread_forks") ? async (pane, agent, event, replacement) => {
        const result = await command({ op: "agent_fork", pane, agent, event, replacement });
        if ("Ok" in result && typeof result.Ok === "number") setPendingOpen(result.Ok);
        return result;
      } : undefined,
      side: features.includes("thread_forks")
        ? {
            open: async (pane, agent, question) => {
              const result = await command({ op: "agent_side", pane, agent, question });
              if ("Ok" in result && typeof result.Ok === "number") setPendingOpen(result.Ok);
              return result;
            },
            keep: (pane, agent) => command({ op: "agent_side_keep", pane, agent }),
            close: async (pane) => {
              const instance = daemonInstance.current;
              if (!instance) return "perch is not ready.";
              const agent = panesRef.current.get(pane)?.agent?.id ?? null;
              const result = await command({ op: "pane_context_close", pane, instance, agent });
              return "Err" in result ? result.Err : null;
            },
          }
        : undefined,
      chatMove: features.includes("chats") && chatsDir ? (meta) => setMovingChat(meta.id) : undefined,
      chatsDir,
      secrets: features.includes("secrets") ? { of: (agent) => secretsOf(secrets, agent), send: request } : undefined,
      room: features.includes("rooms")
        ? {
            profiles: async () => {
              const result = await request({ op: "profiles" });
              return "Ok" in result ? profilesOf(result.Ok) : [];
            },
            known: async () => {
              const result = await request({ op: "profiles" });
              return "Ok" in result ? { profiles: profilesOf(result.Ok), broken: brokenOf(result.Ok) } : { profiles: [], broken: [] };
            },
            say: async (thread, handles, text) => {
              const result = await request({ op: "room_say", thread, handles, text });
              if ("Err" in result) return result.Err;
              const reply = result.Ok as { ok?: boolean; error?: string } | null;
              return reply?.ok ? null : (reply?.error ?? "not sent");
            },
            members: (thread) => [...panesRef.current.values()].filter((p) => p.parent === thread && p.agent?.profile),
            agents: (thread) => runningAgents(panesRef.current.values(), thread),
            create: features.includes("profile_edit") ? () => newProfile() : undefined,
          }
        : undefined,
      ports: async (pane) => {
        const result = await request({ op: "pane_ports", pane });
        return "Ok" in result ? parsePorts(result.Ok) : null;
      },
      commands: features.includes("composer")
        ? async (pane) => {
            const result = await request({ op: "agent_commands", pane });
            return "Ok" in result ? commandsOf(result.Ok) : null;
          }
        : undefined,
      findFiles: features.includes("composer")
        ? async (pane, query) => {
            const result = await request({ op: "agent_files", pane, query });
            return "Ok" in result ? filesOf(result.Ok) : null;
          }
        : undefined,
      machine,
    }),
    [agentLogs, composerDrafts, live, files, prefs.toolSteps, command, request, continueIn, openPane, threads, restore, features, machine, accounts, refreshModels, secrets],
  );

  const host: PaneHost = useMemo(
    () => ({
      terms,
      events,
      live,
      fontSize: Math.round((appearance.terminal_size ?? (phone ? 12 : 13)) * prefs.zoom),
      terminalTheme,
      clipboard: { smartCtrlC: prefs.smartCtrlC, copyOnSelect: prefs.copyOnSelect },
      subscribe: (id) => conn.current?.send({ t: "subscribe", panes: [{ id }] }),
      unsubscribe: (id) => conn.current?.send({ t: "unsubscribe", panes: [id] }),
      agents,
      permissions: {
        render: (meta: PaneMeta, event: number, shown?: AgentEvent) => {
          const pending = meta.agent?.pending.find((p) => p.event === event);
          if (meta.agent && pending?.questions?.length) {
            return <QuestionAnswer key={pending.event} pending={pending} live={live} answer={inboxActions.answerQuestion(meta.id, meta.agent.id)} />;
          }
          return pending ? (
            // The chat card shows the whole input from the event.
            <PermissionAnswer pending={pending} live={live} answer={inboxActions.answer(meta.id)} fullView={showsAllInput(shown)} />
          ) : null;
        },
      },
    }),
    [terms, events, live, phone, prefs.zoom, prefs.smartCtrlC, prefs.copyOnSelect, agents, inboxActions, appearance.terminal_size, terminalTheme],
  );

  function focusPane(pane: PaneId) {
    if (wsId === null) return;
    // Clicking into a pane of a split is no step for Back.
    if (pane !== focused) placeMode.current = "replace";
    setFocusByWs((m) => (m.get(wsId) === pane ? m : new Map(m).set(wsId, pane)));
  }

  async function setRatio(path: string, ratio: number) {
    if (!workspace) return;
    const result = await command({ op: "set_ratio", ws: workspace.id, path, ratio });
    if ("Err" in result) toast.fail("Couldn't resize the split", result.Err);
  }

  function pressKey(key: Key) {
    const term = focused !== null ? terms.get(focused) : undefined;
    if (!term) return;
    const bytes = keyBytes(key, ctrl, (dir, withCtrl) => term.arrow(dir, withCtrl));
    setCtrl(false);
    conn.current?.sendBinary(inputFrame(term.pane, bytes));
  }

  /** The size a new workspace gets: the layout box in cells. */
  function newArea() {
    const box = layoutBox.current?.getBoundingClientRect();
    const term = terms.all().find((t) => t.host.clientWidth > 0);
    const dims = term?.proposed();
    const fontSize = host.fontSize;
    const cellW = term && dims ? term.host.clientWidth / dims.cols : fontSize * 0.6;
    const cellH = term && dims ? term.host.clientHeight / dims.rows : fontSize * 1.2;
    if (!box || box.width === 0) return { width: 100, height: 30 };
    return {
      width: Math.max(20, Math.floor(box.width / cellW)),
      height: Math.max(10, Math.floor(box.height / cellH)),
    };
  }

  async function newWorkspace(preset: string, cwd?: string) {
    expectSpawn.current = true;
    const result = await command({ op: "new_workspace", preset, cwd_from: focused, cwd, area: newArea() });
    if ("Err" in result) {
      expectSpawn.current = false;
      toast.fail("Couldn't open the workspace", result.Err);
    }
  }

  /** A workspace in a new worktree of the focused pane's repository. */
  async function newWorktree(preset: string, spec: WorktreeSpec): Promise<string | null> {
    expectSpawn.current = true;
    const result = await command({ op: "new_workspace", preset, cwd_from: focused, area: newArea(), worktree: spec });
    if ("Err" in result) {
      expectSpawn.current = false;
      return result.Err;
    }
    return null;
  }

  /** Close workspace `ws` (the dialog's, not whichever is selected now). */
  async function closeWorkspace(ws: number, remove: boolean, force: boolean): Promise<CloseRefusal | null> {
    const result = await command({ op: "close_workspace", ws, remove_worktree: remove, force });
    if ("Err" in result) return { error: result.Err, workLoss: false };
    // A work-loss refusal is an Ok reply with a flag, so it can be forced.
    const body = result.Ok as { ok?: boolean; error?: string; refusal?: string } | null;
    if (body && body.ok === false) {
      return { error: body.error ?? "refused", workLoss: body.refusal === "work_loss" };
    }
    return null;
  }

  function openNewWorktree() {
    setRepoTrusted(null);
    setDialog("worktree");
    if (focused === null) return;
    void request({ op: "worktree_info", pane: focused }).then((result) => {
      const body = "Ok" in result ? (result.Ok as WorktreeInfo) : null;
      setRepoTrusted(body?.ok ? !!body.trusted : null);
    });
  }

  async function newAgent(provider: "claude" | "codex") {
    expectSpawn.current = true;
    const result = await command({ op: "new_agent", provider, cwd_from: focused, area: newArea() });
    if ("Err" in result) {
      expectSpawn.current = false;
      toast.fail("Couldn't start the thread", result.Err);
    }
  }

  /** Home's Send: an agent pane in the chosen folder with the first prompt,
   * or the thread continued from a brief (#57). */
  async function startFromHome(start: HomeStart): Promise<string | null> {
    expectSpawn.current = true;
    const result = await command({
      op: "new_agent",
      provider: start.provider,
      preset: start.preset,
      cwd: start.cwd ?? undefined,
      // No folder (#111): the daemon makes an empty chat folder.
      chat: start.chat ? {} : undefined,
      cwd_from: null,
      prompt: start.prompt,
      area: newArea(),
      permission_mode: start.mode ?? undefined,
      confirm_bypass: start.mode === "bypassPermissions" || undefined,
      model: start.model ?? undefined,
      effort: start.effort ?? undefined,
      model_route: start.modelRoute,
      continue_from: start.continueFrom,
      attachments: start.attachments,
    });
    if ("Err" in result) {
      expectSpawn.current = false;
      return result.Err;
    }
    if (start.continueFrom !== undefined) setDraft(null);
    toast.ok("Thread started", { body: startedWhat(start) });
    setDeskView("panes");
    if (phone) setPhoneView("term");
    return null;
  }

  function show(next: DeskView) {
    setDeskView(next);
    if (phone) setPhoneView(next === "panes" ? "term" : next);
  }

  /** Overview, scrolled to Needs you, or to the card of `pane` when it has
   * one: where the Inbox's links, key and notifications land (#314). */
  function showNeeds(pane?: PaneId) {
    show("overview");
    scrollToNeeds(pane);
  }

  /** The watchers view: one item's detail, or all of them. */
  function showWatchers(selection: WatchSelection | null) {
    setWatching(selection);
    show("watchers");
  }

  const canEditProfiles = features.includes("profile_edit");

  function newProfile() {
    setPetsNew((n) => n + 1);
    show("pets");
  }

  /** A room starts with a mention in a thread: the focused one, if it is one. */
  async function newRoom() {
    // With no profile yet, the way into a room is to make one (#120).
    const result = await request({ op: "profiles" });
    if ("Err" in result) return void toast.fail("Couldn't start a room", result.Err);
    if (!profilesOf(result.Ok).length) {
      if (canEditProfiles) newProfile();
      else toast.info("No agent profiles yet", { body: "Add one in Settings to bring it into a room." });
      return;
    }
    const meta = focused === null ? undefined : panesRef.current.get(focused);
    const thread = meta?.agent && !meta.agent.profile && !meta.agent.settled ? meta : undefined;
    if (!thread) {
      show("newtask");
      toast.info("A room starts in a thread", { body: "Open or start one, then pick New room again, or type @name on a new line." });
      return;
    }
    openPane(thread.id);
    askMention(thread.id);
  }

  function askToCloseWorkspace() {
    if (!workspace) return;
    setClosingWs(workspace.id);
    setDialog("close-ws");
  }

  /** The sidebar's agent threads in order, for Alt+Up / Alt+Down. */
  function threadOrder(): PaneId[] {
    return projects.flatMap((p) => p.workspaces.flatMap((w) => w.agents.map((a) => a.pane.id)));
  }

  /** Clicks a control of the visible view marked with `data-k`. */
  function keyTarget(name: string): HTMLElement | null {
    const all = [...document.querySelectorAll<HTMLElement>(`[data-k="${name}"]`)];
    return all.find((el) => el.offsetParent !== null && !el.closest("[hidden]")) ?? null;
  }

  function closeView() {
    const onThread = phone ? phoneView === "term" : deskView === "panes";
    if (onThread) {
      if (focused !== null) setClosed((list) => [...list.filter((id) => id !== focused), focused].slice(-20));
      show("overview");
    } else if (deskView !== "overview") show("panes");
  }

  function reopenView() {
    const alive = closed.filter((id) => panesRef.current.has(id));
    const last = alive[alive.length - 1];
    setClosed(alive.slice(0, -1));
    if (last !== undefined) openPane(last);
  }

  async function splitHere(pane = focused, split: Split = "Horizontal") {
    if (pane === null || !live) return;
    const area = newArea();
    const below = split === "Vertical";
    expectSpawn.current = true;
    const result = await command({
      op: "split",
      pane,
      preset: defaultPreset,
      split,
      rows: below ? Math.max(10, Math.floor(area.height / 2)) : area.height,
      cols: below ? area.width : Math.max(20, Math.floor(area.width / 2)),
    });
    if ("Err" in result) {
      expectSpawn.current = false;
      toast.fail("Couldn't split the pane", result.Err);
    }
  }

  /** Close every pane in the chat's folder, move it, start a thread there. */
  async function moveChat(meta: PaneMeta, dest: string): Promise<string | null> {
    const from = meta.cwd;
    if (!from) return "This chat has no folder";
    // Check first: a refused move must not stop the chat's agent.
    const checked = await request({ op: "chat_to_workspace", path: from, dest, check: true });
    if ("Err" in checked) return checked.Err;
    const ok = checked.Ok as { ok?: boolean; error?: string };
    if (!ok.ok) return ok.error ?? "The chat can't move there";
    const inside = (cwd: string | null) => !!cwd && (cwd === from || cwd.startsWith(`${from}/`));
    for (const pane of [...panesRef.current.values()].filter((p) => inside(p.cwd))) {
      const closed = await command({ op: "close", pane: pane.id });
      if ("Err" in closed) return closed.Err;
    }
    const moved = await request({ op: "chat_to_workspace", path: from, dest });
    if ("Err" in moved) return moved.Err;
    const reply = moved.Ok as { ok?: boolean; path?: string; error?: string };
    if (!reply.ok || !reply.path) return reply.error ?? "The chat was not moved";
    setMovingChat(null);
    const provider = meta.agent?.provider === "codex" ? "codex" : "claude";
    expectSpawn.current = true;
    const started = await command({ op: "new_agent", provider, cwd: reply.path, cwd_from: null, area: newArea() });
    if ("Err" in started) {
      expectSpawn.current = false;
      toast.fail("Moved the chat, but no thread started there", started.Err);
    } else toast.ok("Chat moved", { body: <code>{visible(reply.path)}</code> });
    return null;
  }

  /** Puts an open pane on one side of another, from the sidebar (#123). */
  async function movePane(pane: PaneId, target: PaneId, side: Side) {
    const result = await command({ op: "move_pane", pane, target, side });
    if ("Err" in result) toast.fail("Couldn't move the pane", result.Err);
    else focusPane(pane);
  }
  const canMove = features.includes("move_pane");

  function runKey(hit: Hit, fromPalette = false) {
    const blocked = movingChat !== null || (!fromPalette && (dialog !== null || resetAsk !== null));
    switch (hit.action) {
      case "palette":
        if (movingChat !== null) return;
        if (dialog === null || dialog === "palette") setDialog((d) => (d === "palette" ? null : "palette"));
        return;
      case "settings": {
        const usageConfirm = resetAsk !== null;
        const otherModal = document.querySelector('[aria-modal="true"]:not(.palette)') !== null;
        if (!canOpenSettings({ dialog, usageConfirm, otherModal })) return;
        setResetAsk(null);
        setSettingsAt(null);
        setDialog("settings");
        return;
      }
      case "shortcuts":
        if (movingChat !== null) return;
        if (dialog === "shortcuts") setDialog(null);
        else if (fromPalette || dialog === null || dialog === "palette") setDialog("shortcuts");
        return;
    }
    if (blocked) return;
    switch (hit.action) {
      case "steer-queued": {
        const onThread = phone ? phoneView === "term" : deskView === "panes";
        const meta = onThread && focused !== null ? panesRef.current.get(focused) : undefined;
        const steer = steerQueued(meta?.agent);
        if ("notice" in steer) return void toast.info(steer.notice);
        if (!live) return void toast.info("Not connected", { body: "The message stays queued and goes out once perch is back." });
        void command({ op: "agent_queue", pane: meta!.id, action: "send", item: steer.item }).then((result) => {
          if ("Err" in result) toast.fail("Couldn't send the queued message", result.Err);
        });
        return;
      }
      case "new-task":
      case "new-chat":
        // Leaving a thread this way can be undone with reopen, like close.
        if ((phone ? phoneView === "term" : deskView === "panes") && focused !== null) {
          setClosed((list) => [...list.filter((id) => id !== focused), focused].slice(-20));
        }
        show("newtask");
        setHomeKey({ chat: hit.action === "new-chat" });
        return;
      case "toggle-sidebar":
        side.toggle();
        return;
      case "overview":
        show("overview");
        return;
      case "call-home":
        if (canCall) callHome();
        return;
      case "inbox":
        showNeeds();
        return;
      case "search":
        show("search");
        return;
      case "next-needs-you": {
        const next = stepThread(items.map((i) => i.pane.id), focused, 1);
        if (next !== null) openPane(next);
        else toast.info("No agent needs you right now");
        return;
      }
      case "prev-thread":
      case "next-thread": {
        const next = stepThread(threadOrder(), focused, hit.action === "next-thread" ? 1 : -1);
        if (next !== null) openPane(next);
        return;
      }
      case "workspace": {
        const ws = workspaces[(hit.index ?? 1) - 1];
        if (!ws) return;
        setWsId(ws.id);
        show("panes");
        return;
      }
      case "focus-composer":
        keyTarget("composer")?.focus();
        return;
      case "model-picker":
        keyTarget("model")?.click();
        return;
      case "diff":
        if (canDiff) {
          show("panes");
          setScratchOpen(false);
          setDiffOpen(true);
        }
        return;
      case "find":
        setFindOpen(true);
        return;
      case "split":
        void splitHere();
        return;
      case "close":
        if (findOpen) setFindOpen(false);
        else closeView();
        return;
      case "reopen":
        reopenView();
        return;
    }
  }

  useShortcuts({
    bindings,
    desktop: (event) => {
      if (!window.__PERCH_DESKTOP__?.environments || !event.ctrlKey || event.metaKey ||
          event.getModifierState("AltGraph") || event.isComposing) return false;
      const key = event.key.toLowerCase();
      if (key !== "tab" && (event.shiftKey || key !== "t")) return false;
      // The terminal keeps Ctrl+T (#111); Ctrl+Tab is never a terminal key.
      if (key === "t" && document.activeElement?.closest(".xterm")) return false;
      if (event.repeat || dialog || resetAsk !== null || !live || document.querySelector('[aria-modal="true"]')) {
        return true;
      }
      if (key === "t") show("newtask");
      else if (workspaces.length) {
        const direction = event.shiftKey ? -1 : 1;
        const index = workspaces.findIndex((ws) => ws.id === wsId);
        const next = index < 0
          ? (event.shiftKey ? workspaces.length - 1 : 0)
          : (index + direction + workspaces.length) % workspaces.length;
        setWsId(workspaces[next].id);
        show("panes");
      }
      return true;
    },
    action: (hit) => runKey(hit),
    zoom: prefs.zoomBy,
    zoomReset: prefs.zoomReset,
  });

  async function enableNotifications() {
    try {
      setPermission(await Notification.requestPermission());
    } catch {
      setPermission(notificationPermission());
    }
  }


  useTray({
    env: machine,
    live,
    items,
    panes,
    rows,
    schedules,
    request,
    time: resetTime,
    run: (action) => {
      switch (action.kind) {
        case "open":
          if (panes.has(action.pane)) openPane(action.pane);
          break;
        case "inbox":
          showNeeds();
          break;
        case "new-task":
          show("newtask");
          break;
        case "pause-all":
          // A misclick in a menu must not cost every running turn.
          setDialog("pause-all");
          break;
        case "reset":
          // The confirm on the Usage page: the tray never spends one itself.
          show("usage");
          setResetAsk(action.account);
          break;
        case "settings":
          setSettingsAt("tray");
          setDialog("settings");
          break;
      }
    },
  });

  // The selected git workspace's PR and checks, every two minutes (#83).
  const prWs = features.includes("diff") && status.kind === "live" && workspace ? workspace.id : null;
  useEffect(() => {
    if (prWs === null) return;
    let gone = false;
    const poll = async () => {
      const r = await request({ op: "workspace_pr", ws: prWs });
      if (gone || "Err" in r) return;
      const a = r.Ok as { ok?: boolean; pr?: PrInfo | null };
      if (a.ok) notePr(prWs, a.pr && safeUrl(a.pr.url) ? a.pr : null);
    };
    void poll();
    const t = window.setInterval(() => void poll(), 120_000);
    return () => {
      gone = true;
      window.clearInterval(t);
    };
  }, [prWs, request, notePr]);

  // The Home assistant's screen, while Home is on; Overview stands in for it
  // otherwise, and for an empty thread view.
  const desktopHome = deskView === "home" && assistant;
  const desktopOverview = deskView === "overview" || (deskView === "home" && !assistant) ||
    (deskView === "panes" && (!workspace || shownIds.length === 0) && live);
  const call = useHomeCall(agents, inboxActions, (pane, agent) => command({ op: "agent_thread", pane, agent, action: "archive" }), panes, (phone ? phoneView === "home" : desktopHome) && !dialog, phone, () => {
    setDialog(null);
    show("home");
  });
  /** The pinned Home row: the Home thread, or Home's screen before it has one. */
  function openHome() {
    if (homePane !== null && panesRef.current.has(homePane)) openPane(homePane);
    else show("home");
  }
  /** Call Home from its row, its header or the key; the call opens on Home's screen. */
  function callHome() {
    show("home");
    call.start();
  }

  if (status.kind === "unpaired") {
    return <PairForm onPaired={onPaired} notice={status.notice ?? (wasPaired() ? SIGNED_OUT : undefined)} />;
  }
  if (status.kind === "failed") return <Refused reason={status.reason} onRetry={onRetry} />;

  const current = focused !== null ? panes.get(focused) : undefined;
  // The thread's pets (pets): in its header, with "Add pet".
  const currentPets = canPets && current?.agent && !current.agent.profile && !current.agent.home ? threadPets(panes.values(), current.id) : null;
  const petStrip = current && currentPets ? (
    <PetStrip
      pets={currentPets}
      all={pets}
      onOpen={openPane}
      onAdd={(handle) => askMention(current.id, Date.now(), handle)}
      onManage={features.includes("profile_edit") ? () => (pets.length ? show("pets") : newProfile()) : undefined}
    />
  ) : undefined;
  /** The diff panel (#41) is for git workspaces. */
  const canDiff = features.includes("diff") && !!workspace && !!(workspace.worktree || current?.project);
  /** The Scratch tab (#113) is for agent threads, on daemons that have it. */
  const canScratch = features.includes("scratch") && !!current?.agent;
  const toggleDiff = () => { setScratchOpen(false); setDiffOpen(!diffOpen); };
  const toggleScratch = () => { setDiffOpen(false); setScratchOpen(!scratchOpen); };
  const wsLabel = projects.flatMap((p) => p.workspaces).find((w) => w.ws.id === wsId)?.label;

  /** Slash commands on the start screen (#122). */
  const homeCommands = features.includes("folder_commands")
    ? async (provider: string, cwd: string | null) => {
        const result = await request({ op: "folder_commands", provider, cwd });
        return "Ok" in result ? commandsOf(result.Ok) : null;
      }
    : undefined;
  /** The folder browser and path autocomplete on the start screen (#75). */
  const browseFolders: BrowseFn | undefined = features.includes("browse_folders")
    ? async (path, prefix, hidden) => {
        return browseReply(await request({ op: "browse_folders", path, prefix, hidden }));
      }
    : undefined;
  /** Auto model in the new-task box (#159). */
  const routeModel = features.includes("auto_model")
    ? async (text: string, preset: string | null) => {
        const result = await request({ op: "route_model", text, preset: preset ?? undefined });
        return "Ok" in result ? result.Ok : { ok: false, error: result.Err };
      }
    : undefined;
  const defaultPreset = presets?.default ?? "shell";
  const kb = (action: Action) => shortcutLabel(action, keyHost, keyMac, bindings);
  /** Keymap commands the palette has no other entry for (#111). */
  const keyItems: PaletteItem[] = [
    { id: "key-new-task", icon: "plus", group: "New", label: "New task", hint: "pick a folder or No folder", keys: kb("new-task"), opens: true, run: () => runKey(hitFor("new-task"), true) },
    { id: "key-new-chat", icon: "chat", group: "New", label: "New chat with no folder", keys: kb("new-chat"), opens: true, run: () => runKey(hitFor("new-chat"), true) },
    { id: "key-steer", icon: "arrowUp", group: "Workspace", label: "Send the queued message now", hint: "steers the running turn", keys: kb("steer-queued"), run: () => runKey(hitFor("steer-queued"), true) },
    { id: "key-next-needs", icon: "inbox", group: "View", label: "Next agent that needs you", keys: kb("next-needs-you"), opens: true, run: () => runKey(hitFor("next-needs-you"), true) },
    { id: "key-prev-thread", icon: "arrowUp", group: "View", label: "Previous thread", keys: kb("prev-thread"), opens: true, run: () => runKey(hitFor("prev-thread"), true) },
    { id: "key-next-thread", icon: "chevDown", group: "View", label: "Next thread", keys: kb("next-thread"), opens: true, run: () => runKey(hitFor("next-thread"), true) },
    { id: "key-sidebar", icon: "split", group: "View", label: side.hidden ? "Show sidebar" : "Hide sidebar", keys: kb("toggle-sidebar"), run: () => runKey(hitFor("toggle-sidebar"), true) },
    { id: "key-composer", icon: "chat", group: "View", label: "Focus the composer", keys: kb("focus-composer"), opens: true, run: () => runKey(hitFor("focus-composer"), true) },
    { id: "key-model", icon: "sliders", group: "Workspace", label: "Model and effort", keys: kb("model-picker"), opens: true, run: () => runKey(hitFor("model-picker"), true) },
    { id: "key-find", icon: "eye", group: "View", label: "Find in the thread", keys: kb("find"), opens: true, run: () => runKey(hitFor("find"), true) },
    { id: "key-split", icon: "split", group: "Workspace", label: "Split: new pane next to this one", hint: defaultPreset, keys: kb("split"), opens: true, run: () => runKey(hitFor("split"), true) },
    { id: "key-split-down", icon: "splitDown", group: "Workspace", label: "Split down: new pane below this one", hint: defaultPreset, opens: true, run: () => { show("panes"); void splitHere(focused, "Vertical"); } },
    { id: "key-close", icon: "x", group: "View", label: "Close the view", hint: "the agent keeps running", keys: kb("close"), opens: true, run: () => runKey(hitFor("close"), true) },
    { id: "key-reopen", icon: "refresh", group: "View", label: "Reopen the last closed view", keys: kb("reopen"), opens: true, run: () => runKey(hitFor("reopen"), true) },
    { id: "key-shortcuts", icon: "keyboard", group: "Settings", label: "Keyboard shortcuts", keys: kb("shortcuts"), opens: true, run: () => runKey(hitFor("shortcuts"), true) },
    ...workspaces.slice(0, 9).map((ws, i) => ({
      id: `key-ws-${ws.id}`,
      icon: "folder" as const,
      group: "Workspaces",
      label: `Go to ${visible(projects.flatMap((p) => p.workspaces).find((w) => w.ws.id === ws.id)?.label ?? `workspace ${i + 1}`)}`,
      keys: kb("workspace").replace("1..9", String(i + 1)),
      opens: true,
      run: () => runKey(hitFor("workspace", i + 1), true),
    })),
  ];
  const paletteItems: PaletteItem[] = [
    {
      id: "new", icon: "plus" as const,
      group: "New",
      label: "New workspace",
      hint: defaultPreset,
      opens: true,
      run: () => void newWorkspace(defaultPreset),
    },
    {
      id: "new-agent", icon: "claude" as const,
      group: "New",
      label: "New Claude agent",
      hint: "chat with tool approvals",
      opens: true,
      run: () => void newAgent("claude"),
    },
    {
      id: "new-codex-agent", icon: "codex" as const,
      group: "New",
      label: "New Codex agent",
      hint: "codex app-server, chat with approvals",
      opens: true,
      run: () => void newAgent("codex"),
    },
    ...(canDiff
      ? [
          {
            id: "diff", icon: "branch" as const,
            group: "Workspace",
            label: diffOpen ? "Close diff" : "Open diff",
            hint: "changes, stage or revert hunks, comment",
            keys: kb("diff"),
            run: () => {
              show("panes");
              toggleDiff();
            },
          },
        ]
      : []),
    ...(canScratch
      ? [
          {
            id: "scratch", icon: "folder" as const,
            group: "Workspace",
            label: scratchOpen ? "Close scratch" : "Open scratch",
            hint: "temporary files of this thread",
            run: () => {
              show("panes");
              toggleScratch();
            },
          },
        ]
      : []),
    ...(features.includes("worktrees") && current?.project
      ? [
          {
            id: "new-worktree", icon: "branch" as const,
            group: "New",
            label: "New worktree workspace",
            hint: `branch of ${current.project.split("/").pop()}`,
            opens: true,
            run: openNewWorktree,
          },
        ]
      : []),
    ...(current?.agent && threads
      ? threadChoices(current.agent)
          .filter((c) => !c.disabled)
          .map((c) => ({
            id: `thread-${c.action}`,
            icon: (c.action === "archive" ? "archive" : c.action === "pin" || c.action === "unpin" ? "pin" : "check") as IconName,
            group: "Agent",
            label: c.label,
            hint: c.note,
            run: () => void threads(current, c.action),
          }))
      : []),
    ...(current?.agent && !current.agent.limit && !current.agent.settled
      ? [
          current.agent.brief?.state === "ready"
            ? {
                id: "continue", icon: "arrowUp" as const,
                group: "Agent",
                label: "Continue in new thread",
                hint: "open the handoff brief as a draft",
                opens: true,
                run: () => continueIn(current.id),
              }
            : {
                id: "continue", icon: "arrowUp" as const,
                group: "Agent",
                label: "Continue in new thread",
                hint: current.agent.brief ? "the handoff brief is on its way" : "asks the agent for a handoff brief first",
                run: () => {
                  if (!current.agent?.brief) void agents.brief(current.id).then((r) => "Err" in r && toast.fail("Couldn't ask for a handoff brief", r.Err));
                },
              },
        ]
      : []),
    ...(workspace
      ? [
          {
            id: "close-ws", icon: "x" as const,
            group: "Workspace",
            label: workspace.worktree ? "Close workspace and worktree" : "Close workspace",
            hint: workspace.worktree ? `keep or remove ${workspace.worktree.branch}` : wsLabel,
            opens: true,
            run: askToCloseWorkspace,
          },
        ]
      : []),
    ...(presets?.presets ?? [])
      .filter((p) => p.name !== defaultPreset)
      .map((p) => ({
        id: `preset-${p.name}`, icon: "term" as const,
        group: "New",
        label: `New workspace with ${p.name}`,
        hint: p.command.join(" ") || "shell",
        opens: true,
        run: () => void newWorkspace(p.name),
      })),
    // The Home thread is no thread in a list: its one entry is Home, while on (#322).
    ...projects.flatMap((project) =>
      project.workspaces.flatMap((w) =>
        w.agents.filter(({ pane }) => !pane.agent?.home).map(({ pane }) => ({
          id: `pane-${pane.id}`,
          group: "Threads",
          pane,
          label: titleOf(pane),
          hint: `${visible(w.label)} · ${activityLabel[activity(pane)]}`,
          opens: true,
          run: () => openPane(pane.id),
        })),
      ),
    ),
    ...viewItems({ needs: inboxCount, assistant, keys: kb("overview"), overview: () => show("overview"), home: openHome }),
    ...automationPaletteItems(automationList(schedules, watchers), {
      describe: () => askAutomation("describe"),
      byHand: () => askAutomation("hand"),
      run: (a) => runAutomation(a, automationProps.schedules, automationProps.watchers),
      open: (a) => showWatchers({ kind: a.kind, id: a.id }),
      view: () => showWatchers(null),
    }, { canCreate: live && schedules !== null }),
    ...(features.includes("rooms")
      ? [{ id: "new-room", icon: "users" as const, group: "New", label: "New room", hint: "bring a profile into a thread", opens: true, run: () => void newRoom() }]
      : []),
    { id: "settings", icon: "sliders" as const, group: "Settings", label: "Settings", keys: kb("settings"), opens: true, run: () => setDialog("settings") },
    { id: "memory", icon: "book" as const, group: "Settings", label: "Memory", opens: true, run: () => {
      setSettingsAt("memory");
      setDialog("settings");
    } },
    {
      id: "setup", icon: "sliders" as const,
      group: "Settings",
      label: "Set up perch",
      hint: "accounts, remote, notifications",
      opens: true,
      run: () => {
        setSetupAt("Accounts");
        setDialog("setup");
      },
    },
    {
      id: "remote-setup", icon: "globe" as const,
      group: "Settings",
      label: "Set up remote access",
      hint: "pair a phone",
      opens: true,
      run: () => {
        setSetupAt("Remote access");
        setDialog("setup");
      },
    },
    {
      id: "density", icon: "sliders" as const,
      group: "Settings",
      label: prefs.density === "compact" ? "Comfortable rows" : "Compact rows",
      run: () => prefs.setDensity(prefs.density === "compact" ? "comfortable" : "compact"),
    },
    { id: "zoom-in", icon: "plus" as const, group: "Settings", label: "Zoom in", hint: "Ctrl+=", run: () => prefs.zoomBy(1) },
    { id: "zoom-out", icon: "minus" as const, group: "Settings", label: "Zoom out", hint: "Ctrl+-", run: () => prefs.zoomBy(-1) },
    { id: "zoom-reset", icon: "frame" as const, group: "Settings", label: "Reset zoom", hint: "Ctrl+0", run: prefs.zoomReset },
    ...keyItems,
  ];

  /** Search's last row: the History page with the query filled in (#320). */
  const historyRow: HistoryRow = {
    keys: kb("search"),
    run: (text) => {
      setHistoryAsk((ask) => ({ text, n: ask.n + 1 }));
      show("search");
    },
  };

  /** Ctrl K's first row for a sentence that reads like a rule. */
  const draftRow: DraftRow = {
    read: (text) => {
      const reading = readSentence(text, { folders: knownFolders });
      return reading.rule ? readDetail(reading) : null;
    },
    run: (text) => askAutomation("describe", text),
  };
  function askAutomation(kind: AutomationAsk["kind"], text?: string) {
    setAutomationAsk((ask) => ({ kind, text, n: (ask?.n ?? 0) + 1 }));
    showWatchers(null);
  }

  const dialogs = (
    <>
      {dialog === "palette" && <Palette items={paletteItems} history={historyRow} draft={draftRow} onClose={() => setDialog(null)} />}
      {dialog === "shortcuts" && (
        <KeysOverlay
          host={keyHost}
          mac={keyMac}
          bindings={bindings}
          onEdit={() => {
            setSettingsAt("shortcuts");
            setDialog("settings");
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {movingChat !== null && chatsDir && (() => {
        const meta = panes.get(movingChat);
        if (!meta?.cwd) return null;
        return (
          <ChatMove
            cwd={meta.cwd}
            chatsDir={chatsDir}
            live={live}
            onClose={() => setMovingChat(null)}
            onMove={(dest) => moveChat(meta, dest)}
          />
        );
      })()}
      {dialog === "worktree" && current?.project && (
        <NewWorktree
          repo={current.project}
          presets={presets?.presets ?? []}
          defaultPreset={defaultPreset}
          trusted={repoTrusted}
          request={request}
          onCreate={newWorktree}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "close-ws" && closingWs !== null && (() => {
        const ws = workspaces.find((w) => w.id === closingWs);
        if (!ws) return null;
        const label = projects.flatMap((p) => p.workspaces).find((w) => w.ws.id === ws.id)?.label;
        return (
          <CloseWorkspace
            key={ws.id}
            ws={ws}
            label={label ?? "workspace"}
            onCloseWorkspace={(remove, force) => closeWorkspace(ws.id, remove, force)}
            onClose={() => setDialog(null)}
          />
        );
      })()}
      {dialog === "pause-all" && (
        <PauseAll
          busy={[...panes.values()].filter((p) => p.agent?.busy).map((p) => p.id)}
          live={live}
          onPause={(ids) => {
            for (const pane of ids) void command({ op: "agent_interrupt", pane });
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "dictation" && (
        <Dialog label="Install dictation" title={`Install dictation on ${env}`} onClose={() => setDialog(null)}>
          <div className="dialog-stack" onKeyDown={(e) => e.key === "Escape" && setDialog(null)}>
            <DictationInstall request={request} live={live} />
            <div className="dialog-actions">
              <Button variant="quiet" autoFocus onClick={() => setDialog(null)}>
                Close
              </Button>
            </div>
          </div>
        </Dialog>
      )}
      {dialog === "setup" && (
        <SetupWizard
          request={request}
          live={live}
          env={env}
          presets={presets}
          start={setupAt}
          onSignIn={async (target) => {
            expectSpawn.current = true;
            const result = await command({ op: "setup_sign_in", target, area: newArea() });
            if ("Err" in result) {
              expectSpawn.current = false;
              return result.Err;
            }
            setSetupAt(target === "tailscale" ? "Remote access" : "Accounts");
            setDialog(null);
            toast.info("Finish signing in in the new terminal", { body: "Then open Set up perch again from Ctrl+K." });
            return null;
          }}
          onDefaults={() => setPresetsRev((n) => n + 1)}
          onStep={setSetupAt}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "settings" && (
        <Settings
          prefs={prefs}
          appearance={appearance}
          appearanceSupported={features.includes("appearance")}
          keyHost={keyHost}
          keyMac={keyMac}
          bindings={bindings}
          request={request}
          live={live}
          env={env}
          notifications={permission}
          onNotifications={enableNotifications}
          section={settingsAt}
          startScreen={{
            start,
            onStart: (next) => {
              setStart(next);
              saveStart(next);
            },
            home: canHome ? {
              on: assistant,
              thread: homePane !== null,
              error: homeSettings.error,
              busy: homeSettings.busy,
              set: (on) => homeSettings.save({ "agents.home": on }),
            } : null,
            callKeys: kb("call-home"),
          }}
          onSignIn={async (target) => {
            expectSpawn.current = true;
            const result = await command({ op: "setup_sign_in", target, area: newArea() });
            if ("Err" in result) {
              expectSpawn.current = false;
              return result.Err;
            }
            setSettingsAt("providers");
            setDialog(null);
            toast.info("Finish signing in in the new terminal", { body: "Then check again in Settings, Accounts." });
            return null;
          }}
          onSetup={(step) => {
            setSettingsAt(null);
            setSetupAt(step ?? "Accounts");
            setDialog("setup");
          }}
          defaultModes={defaultModes}
          onDefaultMode={async (mode, confirmBypass) => {
            const result = await command({
              op: "agent_default_mode",
              provider: "claude",
              mode,
              confirm_bypass: confirmBypass || undefined,
            });
            // The daemon pushes the new default to every client in `state`.
            return "Err" in result ? result.Err : null;
          }}
          memorySourceTitle={(agent) => [...panes.values()].find((p) => p.agent?.id === agent)?.title}
          openMemorySource={(agent, event) => {
            const meta = [...panes.values()].find((p) => p.agent?.id === agent);
            if (!meta) return;
            agentLogs.jump(meta.id, agent, event);
            setDialog(null);
            setSettingsAt(null);
            if (meta.agent?.archived) restore(meta);
            else openPane(meta.id);
          }}
          onClose={() => {
            setSettingsAt(null);
            setDialog(null);
          }}
        />
      )}
    </>
  );
  const contextCommands = features.includes("context_commands");
  function contextLabel(dialog: NonNullable<typeof contextDialog>): string {
    if (dialog.kind === "confirm") return dialog.title;
    return { mode: "Change mode", pr: "Watch a pull request", rename: "Rename thread" }[dialog.kind];
  }

  async function contextCommand(op: Command) {
    const result = await command(op);
    if ("Err" in result) throw new Error(result.Err);
    return result.Ok;
  }

  function showContext(next: NonNullable<typeof contextDialog>) {
    setContextError("");
    setContextDialog(next);
  }

  async function applyContext(run: () => Promise<void>) {
    setContextBusy(true);
    setContextError("");
    try {
      await run();
      setContextDialog(null);
    } catch (error) {
      setContextError(error instanceof Error ? error.message : "The action failed.");
    } finally {
      setContextBusy(false);
    }
  }

  function threadContext(meta: PaneMeta): ContextAction[] {
    const agent = meta.agent;
    const source = workspaceOf(workspaces, meta.id);
    const target = focused !== null && focused !== meta.id ? workspaceOf(workspaces, focused) : null;
    const instance = daemonInstance.current;
    return threadMenu({
      meta, live, commands: contextCommands, threads: !!threads, canMove: !!canMove, instance,
      canSplit: !!(!phone && target && (source?.id === target.id || (!source?.worktree && !target.worktree))),
      open: () => openPane(meta.id),
      split: () => { if (focused !== null) return movePane(meta.id, focused, "Right"); },
      rename: () => {
        setContextTitle(visible(meta.title));
        showContext({ kind: "rename", pane: meta });
      },
      choose: (action) => thread(meta, action),
      mode: () => showContext({ kind: "mode", pane: meta }),
      watchPr: () => { setContextTitle(""); showContext({ kind: "pr", pane: meta }); },
      copyReply: () => request({ op: "agent_reply", pane: meta.id, agent: agent!.id }).then((result) => {
        if ("Err" in result) throw new Error(result.Err);
        const body = result.Ok as { reply?: string; error?: string } | null;
        if (typeof body?.reply !== "string") throw new Error(body?.error ?? "The reply is unavailable.");
        return visible(body.reply);
      }),
      fork: async () => {
        const pane = await contextCommand({ op: "agent_fork_latest", pane: meta.id, agent: agent!.id });
        if (typeof pane === "number") setPendingOpen(pane);
      },
      restore: () => restore(meta),
      close: () => {
        if (!instance || instance !== daemonInstance.current) return;
        showContext({
          kind: "confirm", title: "Close thread", message: `Close ${visible(meta.title)}?`, danger: true,
          run: async () => {
            await contextCommand({ op: "pane_context_close", pane: meta.id, instance, agent: agent?.id ?? null });
          },
        });
      },
    });
  }

  function workspaceContext(ws: WorkspaceMeta): ContextAction[] {
    const meta = panes.get(ws.focus);
    const instance = daemonInstance.current;
    return workspaceMenu({
      ws, folder: meta?.cwd, live, diff: features.includes("diff"), hasChanges: !!(ws.worktree || meta?.project),
      commands: contextCommands, instance,
      newAgent: (folder) => {
        setDraft(null);
        show("newtask");
        setHomeKey({ chat: false, path: folder });
      },
      newTerminal: (folder) => newWorkspace("shell", folder),
      openDiff: () => { openPane(ws.focus); setScratchOpen(false); setDiffOpen(true); },
      trust: async (trusted) => {
        const title = trusted ? "Trust folder" : "Untrust folder";
        if (!instance || instance !== daemonInstance.current) return;
        const result = await request({ op: "pane_folder_trust_info", pane: ws.focus });
        if (instance !== daemonInstance.current) return;
        if ("Err" in result) throw new Error(result.Err);
        const data = result.Ok as { folder?: string; identity?: string; error?: string } | null;
        if (typeof data?.folder !== "string" || typeof data.identity !== "string") {
          throw new Error(data?.error ?? "The folder could not be verified.");
        }
        const { folder, identity } = data;
        const displayed = JSON.stringify(folder)
          .replace(/[\s\p{Cc}\p{Cf}]/gu, (ch) => `\\u{${ch.codePointAt(0)!.toString(16)}}`);
        showContext({
          kind: "confirm", title,
          message: trusted ? `Allow project settings to load in ${displayed}?` : `Block project settings for future starts in ${displayed}?`,
          run: async () => {
            await contextCommand({ op: "pane_folder_trust", pane: ws.focus, folder, identity, instance, trusted });
          },
        });
      },
      close: () => {
        setClosingWs(ws.id);
        setDialog("close-ws");
      },
    });
  }

  const contextOverlay = contextDialog && (
    <Dialog
      size="small"
      label={contextLabel(contextDialog)}
      title={contextLabel(contextDialog)}
      onClose={() => { if (!contextBusy) setContextDialog(null); }}
    >
      <div className="dialog-stack" onKeyDown={(event) => {
        if (event.key === "Escape" && !contextBusy) setContextDialog(null);
      }}>
      {contextDialog.kind === "rename" && (
        <form className="dialog-stack" onSubmit={(event) => {
          event.preventDefault();
          const pane = contextDialog.pane;
          void applyContext(async () => {
            await contextCommand({ op: "agent_rename", pane: pane.id, agent: pane.agent!.id, title: contextTitle });
          });
        }}>
          <Field label="Thread title" hint={titleProblem(contextTitle) || undefined}>
            <Input autoFocus required value={contextTitle} aria-invalid={titleProblem(contextTitle) ? true : undefined}
              onChange={(event) => setContextTitle(event.target.value)} />
          </Field>
          <div className="dialog-actions">
            <Button variant="quiet" disabled={contextBusy} onClick={() => setContextDialog(null)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={!live || contextBusy || !contextTitle.trim() || !!titleProblem(contextTitle)}>Rename</Button>
          </div>
        </form>
      )}
      {contextDialog.kind === "pr" && (
        <form className="dialog-stack" onSubmit={(event) => {
          event.preventDefault();
          const pane = contextDialog.pane;
          const pr = prName(contextTitle);
          if (!pr) return;
          void applyContext(async () => {
            await contextCommand({ op: "pr_watch", pane: pane.id, pr, action: "link" });
          });
        }}>
          <p className="muted">Reviews, comments and CI results from people who can push to the repository, and the merge, continue this thread. Bots and its own comments never do.</p>
          <Field label="Pull request URL or owner/repo#number">
            <Input autoFocus required maxLength={300} value={contextTitle} placeholder="https://github.com/owner/repo/pull/12"
              onChange={(event) => setContextTitle(event.target.value)} />
          </Field>
          <div className="dialog-actions">
            <Button variant="quiet" disabled={contextBusy} onClick={() => setContextDialog(null)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={!live || contextBusy || !prName(contextTitle)}>Watch</Button>
          </div>
        </form>
      )}
      {contextDialog.kind === "mode" && (() => {
        const pane = contextDialog.pane;
        const agent = pane.agent!;
        return <>
          <div className="dialog-choices" role="radiogroup" aria-label="Permission mode">
            {safeModes(agent.provider).map((mode) => (
              <RadioCard key={mode.id} name="context-mode" title={mode.label} checked={(agent.permission_mode || "default") === mode.id}
                disabled={!live || contextBusy}
                onSelect={() => void applyContext(async () => {
                  await contextCommand({ op: "agent_set_mode", pane: pane.id, agent: agent.id, mode: mode.id });
                })}>{mode.note}</RadioCard>
            ))}
          </div>
          <div className="dialog-actions">
            <Button variant="quiet" autoFocus disabled={contextBusy} onClick={() => setContextDialog(null)}>Cancel</Button>
          </div>
        </>;
      })()}
      {contextDialog.kind === "confirm" && <>
        <p className="muted">{contextDialog.message}</p>
        <div className="dialog-actions">
          <Button variant="quiet" autoFocus disabled={contextBusy} onClick={() => setContextDialog(null)}>Cancel</Button>
          <Button variant={contextDialog.danger ? "danger" : "primary"} disabled={!live || contextBusy}
            onClick={() => void applyContext(contextDialog.run)}>{contextDialog.title}</Button>
        </div>
      </>}
      {contextError && <ErrorText role="alert">{visible(contextError)}</ErrorText>}
      </div>
    </Dialog>
  );

  function watchContext(selection: WatchSelection, edit?: () => void, disabled = false): ContextAction[] {
    const { id, kind } = selection;
    const available = live && !disabled;
    const chooseEdit = edit ?? (() => {
      showWatchers(selection);
      setWatchEdit(selection);
    });
    const confirmDelete = (name: string, remove: () => Promise<void>) => showContext({
      kind: "confirm", title: `Delete ${kind}`, message: `Delete ${visible(name)}?`, run: remove, danger: true,
    });
    const check = (error: string | null) => { if (error) throw new Error(error); };
    if (kind === "schedule") {
      const row = schedules?.find((item) => item.id === id);
      if (!row) return [];
      return scheduleMenu(row, available, {
        edit: chooseEdit,
        run: async () => check(await scheduleActions.runNow(id, row.rev)),
        enable: async (enabled) => check(await scheduleActions.enable(id, enabled, row.rev ?? 0)),
        remove: () => confirmDelete(row.name, async () => check(await scheduleActions.remove(id, row.rev))),
      });
    }
    const row = watchers?.find((item) => item.id === id);
    if (!row) return [];
    async function perform(op: Request) {
      const result = await request(op);
      if ("Err" in result) throw new Error(result.Err);
      const outcome = result.Ok as { ok?: boolean; error?: string } | null;
      if (!outcome?.ok) throw new Error(outcome?.error ?? "The watcher action failed.");
      if (op.op === "watcher_delete") toast.ok("Watcher deleted", { body: visible(row!.name) });
      else if (op.op === "watcher_enable") toast.ok(op.enabled ? "Watcher turned on" : "Watcher paused", { body: visible(row!.name) });
      else if (op.op === "watcher_poll") toast.ok("Checking now", { body: visible(row!.name) });
    }
    return watcherMenu(row, available, {
      edit: chooseEdit,
      run: () => perform({ op: "watcher_poll", id, rev: row.rev }),
      enable: (enabled) => perform({ op: "watcher_enable", id, rev: row.rev, enabled }),
      remove: () => confirmDelete(row.name, () => perform({ op: "watcher_delete", id, rev: row.rev })),
    });
  }

  const newTaskProps = {
    projects,
    env,
    onStart: startFromHome,
    noFolder: features.includes("chats"),
    commands: homeCommands,
    browse: browseFolders,
    routeModel,
    defaultModes,
    accounts,
    onRefreshModels: refreshModels,
    attach: files && features.includes("new_task_files"),
  };
  const overview = (
    <Overview projects={projects} needs={needs} needCard={needCard} actions={inboxActions} live={live} phone={phone}
      composer={phone ? undefined : <Home key="overview" embedded {...newTaskProps} />}
      usage={!phone && features.includes("usage")
        ? <OverviewUsage rows={rows} accounts={accounts} now={now} />
        : undefined} />
  );
  const assistantHome = <AssistantHome projects={projects} needs={needs} needCard={needCard} call={features.includes("home_call") ? call : undefined} feed={feed} actions={inboxActions} live={live}
    automations={schedules && watchers ? schedules.filter(s => s.enabled).length + watchers.filter(w => w.enabled).length : null}
    supported={features.includes("home_assistant")} onNewTask={() => show("newtask")} />;
  // A detail whose watcher or schedule is gone falls back to the list.
  const detail = watching &&
    (watching.kind === "watcher" ? watchers : schedules)?.some((item) => item.id === watching.id)
    ? watching : null;
  // Both stay mounted across details, so open forms and a new secret stay.
  const presetProviders: Record<string, string> = Object.fromEntries(
    (presets?.presets ?? []).flatMap((p) => (p.agent ? [[p.name, p.agent]] : [])),
  );
  const presetColors: Record<string, string | null | undefined> = Object.fromEntries(
    (presets?.presets ?? []).map((p) => [p.name, p.color]),
  );
  // Each preset's model by name, for an automation row's "harbor · Sonnet 5.5".
  const presetModels: Record<string, string> = Object.fromEntries(
    (presets?.presets ?? []).flatMap((p) => (p.model ? [[p.name, p.catalog?.models.find((m) => m.id === p.model)?.name ?? modelLabel(p.model)]] : [])),
  );
  const automationProps: { schedules: ScheduleListProps; watchers: WatcherListProps | null } = {
    schedules: {
      schedules,
      presets: (presets?.presets ?? []).filter((p) => p.agent).map((p) => p.name),
      modes: Object.fromEntries((presets?.presets ?? []).map((p) => [p.name, p.permission_mode ?? null])),
      providers: presetProviders,
      colors: presetColors,
      models: presetModels,
      threads: scheduleThreads(panes.values(), (schedules ?? []).flatMap((s) => (s.thread ? [s.thread] : []))),
      live,
      actions: scheduleActions,
      create: false,
      onCreated: () => {},
      editId: watchEdit?.kind === "schedule" ? watchEdit.id : null,
      onEditDone: () => setWatchEdit(null),
      context: (id, edit) => watchContext({ kind: "schedule", id }, edit),
      only: detail ? (detail.kind === "schedule" ? detail.id : null) : undefined,
    },
    watchers: watchers && {
      watchers,
      presets: (presets?.presets ?? [])
        .filter((p) => p.agent && !["bypass", "bypassPermissions", "danger-full-access"].includes(p.permission_mode ?? ""))
        .map((p) => p.name),
      providers: presetProviders,
      colors: presetColors,
      models: presetModels,
      setMode: async (id, rev, mode, confirm) => {
        const result = await command({ op: "automation_mode", kind: "watcher", automation: id, rev, mode, confirm: confirm || undefined });
        return "Err" in result ? result.Err : null;
      },
      live,
      request,
      repoLookup: features.includes("repo_lookup"),
      open: inboxActions.open,
      only: detail ? (detail.kind === "watcher" ? detail.id : null) : undefined,
      editId: watchEdit?.kind === "watcher" ? watchEdit.id : null,
      onEditDone: () => setWatchEdit(null),
      context: (id, edit, disabled) => watchContext({ kind: "watcher", id }, edit, disabled),
    },
  };
  // Folders perch knows: open threads' and automations' working folders.
  const knownFolders: KnownFolder[] = [...new Set([
    ...[...panes.values()].flatMap((p) => (p.cwd ? [p.cwd] : [])),
    ...(schedules ?? []).map((s) => s.cwd),
    ...(watchers ?? []).map((w) => w.action.cwd),
  ].filter(Boolean))].map((path) => ({ name: folderName(path), path }));
  const watchersView = (
    <>
      {detail && (
        <div className="watch-back">
          <Button variant="quiet" onClick={() => setWatching(null)}>
            <Icon name="back" />
            All automations
          </Button>
          {detail.kind === "watcher" && approvals.some((a) => a.watcher.id === detail.id) && (
            <Button onClick={() => showNeeds()}>
              Answer on Overview
            </Button>
          )}
        </div>
      )}
      <Automations
        detail={!!detail}
        schedules={automationProps.schedules}
        watchers={automationProps.watchers}
        ask={automationAsk}
        onAsked={() => setAutomationAsk(null)}
        folders={knownFolders}
      />
    </>
  );
  const diffPanel = (ws: number) => (
    <DiffPanel ws={ws} live={live} request={request} onClose={() => setDiffOpen(false)} onPr={notePr} />
  );
  const scratchPanel = (pane: number) => (
    <ScratchPanel key={pane} pane={pane} panes={panes} live={live} request={request} titleOf={titleOf}
      onClose={() => setScratchOpen(false)} />
  );
  const hitTitle = (hit: SearchHit) => {
    const meta = hit.pane !== null ? panes.get(hit.pane) : undefined;
    return searchHitTitle(hit, meta?.agent?.id === hit.agent ? meta : undefined, titleOf, presetNames);
  };
  // Remounted with what Search's last row carried in (#320).
  const search = <SearchView key={historyAsk.n} initial={historyAsk.text} projects={projects} live={live} request={request} onJump={jump} titleOf={hitTitle} />;

  const banners = (
    <>
      {status.kind !== "live" && (
        <Banner tone={status.kind === "connecting" ? undefined : "bad"} busy={status.kind === "connecting" || status.kind === "offline"}>
          {status.kind === "connecting" ? "Connecting…" : status.reason}
        </Banner>
      )}
      {warning && <div className="banner error" role="alert">{visible(warning)}</div>}
    </>
  );
  const notify = permission === "default" && (
    <LinkButton quiet onClick={enableNotifications}>
      Enable notifications
    </LinkButton>
  );
  // The next scheduled run, for the sidebar's Automations row (#316).
  const nextRun = (schedules ?? [])
    .flatMap((schedule) => (schedule.enabled && schedule.next_run !== undefined ? [schedule.next_run] : []))
    .sort((a, b) => a - b)[0];
  const sidebar: SidebarProps = {
    threadContext,
    workspaceContext,
    dragThreads: !phone && canMove && status.kind === "live",
    env: machine,
    machines: envs.list.length ? <Machines envs={envs} live={status.kind === "live"} /> : undefined,
    live: status.kind === "live",
    projects,
    accounts,
    view: deskView,
    focused,
    onWorkspace: (id) => {
      setWsId(id);
      show("panes");
    },
    onPane: (_, pane) => openPane(pane),
    archived,
    onRestore: restore,
    needs: inboxCount,
    home: assistant ? {
      open: deskView === "home" || (deskView === "panes" && homePane !== null && focused === homePane),
      onOpen: openHome,
      onCall: canCall ? callHome : undefined,
      callKeys: kb("call-home"),
    } : undefined,
    onView: (view) => (view === "watchers" ? showWatchers(null) : show(view)),
    onNewTask: () => show("newtask"),
    nextRun: nextRun !== undefined ? when(nextRun, now * 1000) : undefined,
    usage: features.includes("usage") ? (
      <>
        <UsageRing rows={rows} />
        {usagePeak(rows) !== null && `${usagePeak(rows)}%`}
      </>
    ) : undefined,
    rooms: features.includes("rooms") ? roomRows(projects, activity, moreUrgent) : null,
    pets: canPets ? (atWork ? `${atWork} at work` : "") : undefined,
    onNewRoom: () => void newRoom(),
    keys: { newTask: kb("new-task") },
    onSettings: () => setDialog("settings"),
    clients: status.kind === "live" ? clients : null,
    footer: notify,
    prs,
  };

  const openDictation = () => setDialog("dictation");

  const paneHost: PaneHost = {
    ...host,
    split: (pane, split) => void splitHere(pane, split),
    splitKeys: kb("split"),
    move: canMove ? (pane, target, side) => void movePane(pane, target, side) : undefined,
    fold: phone ? undefined : paneFold,
  };

  if (phone) {
    return (
      <ThreadTitles.Provider value={titleOf}>
      <DefaultModes.Provider value={defaultModes}>
      <DictationEnv.Provider value={env}>
        <DictationOffer.Provider value={openDictation}>
        <Phone
          view={phoneView}
          onView={setPhoneView}
          env={machine}
          // The tabs change the phone's view on their own, so no row in the
          // sidebar counts as already open.
          sidebar={
            <Sidebar {...sidebar} view="panes" onView={(view) => (view === "watchers" ? showWatchers(null) : show(view))}
              footer={<>{notify}{status.kind !== "live" && <StatusLine status={status} />}</>} />
          }
          inboxCount={inboxCount}
          wsId={wsId}
          focused={focused}
          current={current}
          family={current?.agent ? subagentFamily(current, panes.values()) : undefined}
          parent={current?.parent != null ? panes.get(current.parent) : undefined}
          wsLabel={wsLabel}
          host={host}
          ctrl={ctrl}
          onCtrl={setCtrl}
          onKey={pressKey}
          onOpen={openPane}
          overview={overview}
          home={assistantHome}
          call={call.panel || call.pill}
          newTask={
            <Home
              key={draft?.from ?? "new"}
              projects={projects}
              env={env}
              draft={draft}
              onDiscard={() => setDraft(null)}
              onStart={startFromHome}
              pickFolder={homeKey}
              onPickDone={() => setHomeKey(null)}
              noFolder={features.includes("chats")}
              commands={homeCommands}
            browse={browseFolders}
              routeModel={routeModel}
              defaultModes={defaultModes}
              accounts={accounts}
              onRefreshModels={refreshModels}
              attach={files && features.includes("new_task_files")}
            />
          }
          watchers={watchersView}
          usagePage={usagePage}
          petsPage={canPets ? petsPage : undefined}
          petStrip={petStrip}
          search={search}
          scratch={canScratch ? { open: scratchOpen, onToggle: toggleScratch } : undefined}
          diff={canDiff && diffOpen && workspace
            ? diffPanel(workspace.id)
            : canScratch && scratchOpen && current ? scratchPanel(current.id) : undefined}
          onPalette={() => setDialog("palette")}
          onSettings={() => setDialog("settings")}
          banners={banners}
          dialogs={<>{dialogs}{contextOverlay}</>}
        />
        </DictationOffer.Provider>
      </DictationEnv.Provider>
      </DefaultModes.Provider>
      </ThreadTitles.Provider>
    );
  }

  const project = projects.find((p) => p.workspaces.some((w) => w.ws.id === wsId));

  return (
    <ThreadTitles.Provider value={titleOf}>
    <DefaultModes.Provider value={defaultModes}>
    <DictationEnv.Provider value={env}>
      <DictationOffer.Provider value={openDictation}>
      <div className="app">
        <header
          className="topbar"
          onClickCapture={() => {
            // Settings is a page under the bar: a press up here leaves it
            // and still does what it pressed (a tab switches in one step).
            if (dialog === "settings") {
              setSettingsAt(null);
              setDialog(null);
            }
          }}
        >
          <div className="top-left">
            <IconButton
              aria-label={side.hidden ? "Show sidebar" : "Hide sidebar"}
              title={`${side.hidden ? "Show" : "Hide"} sidebar (${kb("toggle-sidebar")})`}
              aria-expanded={!side.hidden}
              onClick={side.toggle}
            >
              <Icon name="panelLeft" />
            </IconButton>
            <span className="mark" title={deskView === "panes" && project ? `${machine} / ${project.label}` : machine}>
              <Logo />
              perch
            </span>
            {call.pill}
          </div>
          {/* The one way into Search (#316); the places are in the sidebar. */}
          <Chip className="top-search" onClick={() => setDialog("palette")} title="Search threads, history and commands">
            <Icon name="search" />
            <span className="top-search-l">Search threads, history and commands</span>
            <Kbd>{kb("palette")}</Kbd>
          </Chip>
          <div className="top-right" />
        </header>
        <div className={side.hidden ? "body side-hidden" : "body"} style={{ "--side-w": `${side.width}rem` } as CSSProperties}>
          <Sidebar
            {...sidebar}
            onWorkspace={(id) => {
              setWsId(id);
              setDeskView("panes");
            }}
            onView={(view) => (view === "watchers" ? showWatchers(null) : setDeskView(view))}
          />
          {!side.hidden && <SideEdge width={side.width} onWidth={side.setWidth} />}

          <section className="main" ref={mainBox}>
            {findOpen && <FindBar root={() => mainBox.current} onClose={() => setFindOpen(false)} />}
            {deskView === "panes" && current && (
              <div className="wsbar">
                {current.agent?.home ? (
                  <>
                    <span className="wsbar-i wsbar-home">
                      <Logo />
                      <span className="strong">Home</span>
                    </span>
                    <span className="wsbar-i faint">Home assistant</span>
                  </>
                ) : (
                  <span className="wsbar-i">
                    <Icon name={current.agent ? "chat" : "term"} />
                    <span className="strong">{titleOf(current)}</span>
                  </span>
                )}
                {current.branch && (
                  <span className="wsbar-i">
                    <Icon name="branch" />
                    <span className="mono">{current.branch}</span>
                  </span>
                )}
                {workspace?.worktree && (
                  <span className="wsbar-i faint" title={`worktree ${workspace.worktree.path} of ${workspace.worktree.repo}`}>
                    worktree
                  </span>
                )}
                {current.cwd && (
                  <span className="wsbar-i mono faint path" title={current.cwd}>
                    {shortPath(current.cwd)}
                  </span>
                )}
                {(canDiff || canScratch || petStrip || (canCall && current.agent?.home)) && <span className="spacer" />}
                {petStrip}
                {canCall && current.agent?.home && (
                  <Button size="small" className="wsbar-call" title="Call Home" onClick={callHome}>
                    <Icon name="waveform" />
                    {call.active ? "On call" : "Call"}
                    <Kbd>{kb("call-home")}</Kbd>
                  </Button>
                )}
                {canScratch && (
                  <Button size="small" aria-pressed={scratchOpen} onClick={toggleScratch}>
                    {scratchOpen ? "Close scratch" : "Scratch"}
                  </Button>
                )}
                {canDiff && (
                  <Button size="small" aria-pressed={diffOpen} onClick={toggleDiff}>
                    {diffOpen ? "Close diff" : "Open diff"}
                  </Button>
                )}
              </div>
            )}
            {banners}
            {deskView === "panes" && current?.ring && (
              <div className={`banner ring dismissable ${current.ring.kind}`}>
                <span>
                  {current.ring.kind === "attention" ? "Needs you" : "Done"}
                  {current.ring.message ? `: ${ringText(current)}` : ""}
                </span>
                {/* A waiting question stays up until it is answered, on every device. */}
                {!current.agent?.pending.length && (
                  <Dismiss onClick={() => conn.current?.send({ t: "ack_ring", pane: current.id, dismiss: true })} />
                )}
              </div>
            )}
            {deskView === "watchers" && watchersView}
            {deskView === "search" && search}
            {deskView === "usage" && usagePage}
            {deskView === "pets" && petsPage}
            <div className="layout" ref={layoutBox} hidden={deskView !== "panes" || !workspace || shownIds.length === 0}>
              <DictationShown.Provider value={deskView === "panes"}>
                {workspace && shownIds.length > 0 && (
                  <PaneLayout
                    node={workspace.root}
                    path=""
                    panes={panes}
                    focused={focused}
                    host={paneHost}
                    onFocus={focusPane}
                    onRatio={setRatio}
                    hidden={hiddenPanes}
                  />
                )}
              </DictationShown.Provider>
              {canDiff && diffOpen && workspace && diffPanel(workspace.id)}
              {canScratch && scratchOpen && current && scratchPanel(current.id)}
            </div>
            {desktopOverview && overview}
            {desktopHome && (call.panel ? <div className="home-call-layout">{assistantHome}{call.panel}</div> : assistantHome)}
            {deskView === "newtask" && (
              <Home
                key={draft?.from ?? "new"}
                projects={projects}
                env={env}
                draft={draft}
                onDiscard={() => setDraft(null)}
                onStart={startFromHome}
                pickFolder={homeKey}
                onPickDone={() => setHomeKey(null)}
                noFolder={features.includes("chats")}
                commands={homeCommands}
                browse={browseFolders}
              routeModel={routeModel}
                defaultModes={defaultModes}
                accounts={accounts}
                onRefreshModels={refreshModels}
                attach={files && features.includes("new_task_files")}
              />
            )}
          </section>
        </div>
        <footer className="statusbar">
          {/* The sidebar names the environment and switches it; while it is
              hidden, the status bar does. */}
          {side.hidden && (envs.list.length ? (
            <EnvStatus envs={envs} live={status.kind === "live"} />
          ) : (
            <span className="st-env">
              <span className={`sd ${status.kind === "live" ? "done" : status.kind === "connecting" ? "working" : "needs"}`} />
              {env}
            </span>
          ))}
          {status.kind !== "live" && <StatusLine status={status} />}
          <span className="spacer" />
          {status.kind === "live" && <StatusLine status={status} />}
        </footer>
        {dialogs}
        {contextOverlay}
      </div>
      </DictationOffer.Provider>
    </DictationEnv.Provider>
    </DefaultModes.Provider>
    </ThreadTitles.Provider>
  );
}

export function StatusLine({ status }: { status: Status }) {
  switch (status.kind) {
    case "live":
      return <span className="status live">connected</span>;
    case "connecting":
      return <span className="status">connecting…</span>;
    case "offline":
    case "unpaired":
    case "failed":
      return <span className="status off">{status.reason}</span>;
  }
}

/** A ring's message as the banner's plain text: an agent's prose loses its
 * Markdown marks, a terminal's waiting prompt stays exactly as written. */
function ringText(pane: Pick<PaneMeta, "agent" | "ring" | "state">): string {
  const said = pane.ring?.message ?? "";
  const asking = !pane.agent && (pane.ring?.kind === "attention" || pane.state === "needs_input");
  return visible(asking ? said : plainText(said));
}
