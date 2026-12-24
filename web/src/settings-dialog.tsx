// Settings (#109): sections on the left with a search over every row; each
// section is rows with a label and a line of help on the left and the control
// on the right. Changes save on their own and say so. On a phone the sections
// are a list and each opens as its own page.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { nativeContextMenu, setNativeContextMenu } from "./context-menu";
import type { Appearance } from "./appearance";
import { AppearanceSettings } from "./appearance-settings";
import { CodeStyleSettings } from "./code-style-settings";
import { AGENT_GROUPS, DaemonGroups, DICTATION_FIELDS, GENERAL_GROUPS, NOTIFY_FIELDS } from "./daemon-sections";
import { DictationSettings } from "./dictate-settings";
import { Icon } from "./icons";
import type { Binding, Host } from "./keymap";
import { McpSettings } from "./mcp-settings";
import { DefaultModeSettings } from "./modes";
import { MemorySettings } from "./memory";
import { NotifyKindsSettings } from "./notify-settings";
import { type PrefsApi, ZOOM_MAX, ZOOM_MIN } from "./prefs";
import type { NotifyStatus, ReplyResult, Request } from "./protocol";
import { ProvidersSettings } from "./providers";
import { RemoteSettings } from "./remote";
import { isSave, savesSetting } from "./settings-saves";
import { shownRows } from "./settings-search";
import { pushState, type PushState, resyncPush } from "./push-sync";
import { pushSupported, subscribePush, type SetupStep } from "./setup";
import { ShortcutSettings } from "./shortcut-settings";
import { SmallModelSettings } from "./small-model";
import { desktopTray } from "./tray";
import { TraySection } from "./tray-settings";
import { type StartScreenSettings, StartSettings } from "./start-settings";
import { Button, Dialog, EmptyState, ErrorText, IconButton, Input, Pressable, SavedContext, Segmented, SettingRow, SettingsGroup, SideAction, SwitchRow, Toggle, toast, ERROR_MS } from "./ui";
import { unwrap } from "./reply";

interface SettingsProps {
  prefs: PrefsApi;
  appearance: Appearance;
  appearanceSupported: boolean;
  keyHost: Host;
  keyMac: boolean;
  bindings: readonly Binding[];
  request(req: Request): Promise<ReplyResult>;
  live: boolean;
  env: string;
  notifications: NotificationPermission | "unsupported";
  onNotifications(): void;
  /** Opened at this section. */
  section?: string | null;
  /** The start screen and the Home assistant switch, in General. */
  startScreen: StartScreenSettings;
  openMemorySource(agent: string, event: number): void;
  memorySourceTitle(agent: string): string | undefined;
  /** Open the setup wizard (#35), at a step. */
  onSetup(step?: SetupStep): void;
  /** Sign one provider account in, in a terminal pane (#76). */
  onSignIn(preset: string): Promise<string | null>;
  /** The saved default mode per provider (#137); undefined on an older daemon. */
  defaultModes?: Record<string, string | null>;
  /** Save new Claude threads' default mode; resolves to an error, or null. */
  onDefaultMode(mode: string | null, confirmBypass: boolean): Promise<string | null>;
  onClose(): void;
}

const sections = [
  { id: "appearance", name: "Appearance", icon: "sliders", desc: "How perch looks on this device: theme, fonts, code style, density and zoom." },
  { id: "general", name: "General", icon: "frame", desc: "Panes, schedules, worktrees and the server on this machine." },
  { id: "providers", name: "Accounts", icon: "users",
    desc: "The agent accounts perch can start. Signing in happens in a terminal with the CLI's own login, so perch never sees the token. A colour tells two accounts of one provider apart in the model picker, the sidebar and Usage." },
  { id: "agents", name: "Agents", icon: "brain", desc: "What agents may do to perch, how threads behave, usage limits and idle detection." },
  { id: "mcp", name: "MCP and skills", icon: "link", desc: "Tools and skills your agents get. A server reaches the Claude and Codex agents you share it with the next time each starts, in every folder or only the ones you list." },
  { id: "dictation", name: "Dictation", icon: "mic", desc: "Speech to text on this machine, for the composer." },
  { id: "memory", name: "Memory", icon: "book", desc: "What agents remember across threads, and where each memory came from." },
  { id: "remote", name: "Remote access", icon: "globe", desc: "Reach this perch from other devices, over your network or a tunnel." },
  { id: "devices", name: "Devices", icon: "phone", desc: "Paired devices and pairing a new one." },
  { id: "notifications", name: "Notifications", icon: "inbox", desc: "What tells you an agent needs you or is done, and where it arrives." },
  { id: "tray", name: "Tray", icon: "monitor", desc: "The tray icon of the desktop app." },
  { id: "shortcuts", name: "Shortcuts", icon: "keyboard", desc: "Keyboard shortcuts; press a shortcut to change it." },
] as const;

type SectionId = (typeof sections)[number]["id"];

/** "Settings saved", for a moment after anything was kept: one toast, shown
 * again on every save. */
const savedToast = () => void toast.ok("Settings saved", { id: "settings-saved" });
const STAY_TOAST = "settings-stay";

/** Shows the open section, or while searching every row that matches. */
function applyView(root: HTMLElement, open: SectionId, query: string): number {
  let found = 0;
  for (const section of root.querySelectorAll<HTMLElement>("[data-sec]")) {
    const ids = section.dataset.sec!.split(" ");
    const rows = [...section.querySelectorAll<HTMLElement>("[data-row]")].filter(
      (row) => !row.parentElement?.closest("[data-row]"),
    );
    if (!query.trim()) {
      rows.forEach((row) => (row.hidden = false));
      section.querySelectorAll<HTMLElement>("[data-group]").forEach((g) => (g.hidden = false));
      section.hidden = !ids.includes(open);
      section.dataset.view = open;
      continue;
    }
    delete section.dataset.view;
    const shown = shownRows(
      section.dataset.title ?? "",
      rows.map((row) => ({
        text: row.textContent ?? "",
        group: row.closest<HTMLElement>("[data-group]")?.dataset.group ?? "",
        status: row.classList.contains("k-status"),
      })),
      query,
    );
    rows.forEach((row, i) => (row.hidden = !shown[i]));
    for (const group of section.querySelectorAll<HTMLElement>("[data-group]")) {
      group.hidden = !group.querySelector("[data-row]:not([hidden])");
    }
    section.hidden = !shown.includes(true);
    if (!section.hidden) found += 1;
  }
  return found;
}

/** Web Push on this device, as it is, and ntfy behind the same setup step. */
function PushRow({ request, live, permission, onSetup }: {
  request: SettingsProps["request"];
  live: boolean;
  permission: SettingsProps["notifications"];
  onSetup(): void;
}) {
  const [seen, setSeen] = useState<{ state: PushState; status: NotifyStatus } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const look = useCallback(async () => {
    // Hands an existing subscription over again, as every connect does, so a
    // daemon that lost this device is either repaired or shown as such.
    const resync = await resyncPush(request).catch(() => "refused" as const);
    const reply = unwrap<NotifyStatus>(await request({ op: "notify_status" }));
    if ("error" in reply) return setError(reply.error);
    const state = pushState(pushSupported(), permission, resync, reply.value.push.subscriptions);
    setSeen({ state, status: reply.value });
  }, [request, permission]);
  useEffect(() => {
    if (live) void look();
  }, [live, look]);
  const turnOn = async (key: string) => {
    setBusy(true);
    setError(await subscribePush(request, key).catch((e: unknown) => (e instanceof Error ? e.message : String(e))));
    await look();
    setBusy(false);
  };
  const state = live ? seen?.state : undefined;
  const help = {
    on: "on for this device: reaches it while perch is closed",
    "open-only": "Only while perch is open: this device has no push subscription",
    off: "off on this device",
    blocked: "blocked by the browser: allow notifications in its site settings",
    unsupported: "not available here: needs HTTPS or localhost, and on iPhone the Home Screen app",
  };
  const count = seen?.status.push.subscriptions;
  return (
    <SettingRow
      label="Web Push and ntfy"
      help={state ? `${help[state]} · ${count} subscribed${seen?.status.ntfy.url ? " · ntfy set" : ""}` : "reach a phone while perch is closed"}
      status={error && <ErrorText role="alert">{error}</ErrorText>}
    >
      {state === "off" && <Button onClick={onSetup}>Set up</Button>}
      {state === "open-only" && seen && (
        <Button disabled={busy} onClick={() => void turnOn(seen.status.push.key)}>Turn on</Button>
      )}
      {state && state !== "off" && (
        <>
          {state === "on" && <span className="muted">on</span>}
          <Button variant="quiet" onClick={onSetup}>ntfy and test</Button>
        </>
      )}
    </SettingRow>
  );
}

export function Settings({
  prefs, appearance, appearanceSupported, keyHost, keyMac, bindings, request, live, env, notifications, onNotifications,
  section, startScreen, openMemorySource, memorySourceTitle, onSetup, onSignIn, defaultModes, onDefaultMode, onClose,
}: SettingsProps) {
  const [inspect, setInspect] = useState(nativeContextMenu);
  const known = sections.find((s) => s.id === section)?.id ?? null;
  // null: no section picked, which on a phone is the list of sections.
  const [picked, setPicked] = useState<SectionId | null>(known);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState(1);
  const open = picked ?? "appearance";
  const main = useRef<HTMLDivElement>(null);
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    current.current?.focus();
  }, []);
  useEffect(() => {
    if (known) setPicked(known);
  }, [known]);

  const view = useRef({ open, query });
  view.current = { open, query };
  const apply = useCallback(() => {
    if (main.current) setFound(applyView(main.current, view.current.open, view.current.query));
  }, []);
  useLayoutEffect(apply);
  // Sections load their rows after they are asked for.
  useEffect(() => {
    const watch = new MutationObserver(apply);
    watch.observe(main.current!, { childList: true, subtree: true, characterData: true });
    return () => watch.disconnect();
  }, [apply]);
  useLayoutEffect(() => {
    main.current?.scrollTo(0, 0);
  }, [open, query]);

  const [stay, setStay] = useState<{ title: string; body: string } | null>(null);
  const asked = useRef(false);
  // Saves on their way: whether each was kept. Closing waits for them.
  const saving = useRef(new Set<Promise<boolean>>());
  const ask = useCallback(
    async (req: Request) => {
      const sent = request(req);
      if (isSave(req)) {
        const kept = sent.then((reply) => savesSetting(req, reply), () => false);
        saving.current.add(kept);
        void kept.then(() => window.setTimeout(() => saving.current.delete(kept)));
      }
      const reply = await sent;
      if (savesSetting(req, reply)) {
        savedToast();
        // What kept the dialog open is no longer what happened last.
        setStay(null);
        asked.current = false;
      }
      return reply;
    },
    [request],
  );

  // Closing keeps the field being edited. It stays open if that fails, or if
  // something waits for Apply; closing again leaves it behind.
  const leave = async () => {
    // The field being edited saves as it is left, on every try.
    (document.activeElement as HTMLElement | null)?.blur?.();
    if (asked.current) return onClose();
    asked.current = true;
    const kept = await Promise.all(saving.current);
    const why = kept.includes(false)
      ? { title: "Not saved", body: "A setting couldn't be kept. Close again to leave anyway." }
      : main.current?.querySelector("[data-unsaved]")
        ? { title: "A change waits for Apply", body: "Press Apply to keep it, or close again to discard it." }
        : null;
    if (!why) return onClose();
    setStay(why);
  };
  useEffect(() => {
    if (!stay) return;
    toast.error(stay.title, { id: STAY_TOAST, body: stay.body });
    const timer = window.setTimeout(() => {
      setStay(null);
      asked.current = false;
    }, ERROR_MS);
    return () => {
      window.clearTimeout(timer);
      toast.dismiss(STAY_TOAST);
    };
  }, [stay]);

  // On the document: a field that saves on leaving can disable what was
  // focused, and Esc must still close.
  const close = useRef(leave);
  close.current = leave;
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const at = event.target as Element;
      if (at === document.body || at.closest(".app-settings")) void close.current();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, []);
  const local = useMemo<PrefsApi>(() => {
    const then = <A extends unknown[]>(f: (...args: A) => void) => (...args: A) => {
      f(...args);
      savedToast();
    };
    return {
      ...prefs,
      setDensity: then(prefs.setDensity),
      setSmartCtrlC: then(prefs.setSmartCtrlC),
      setCopyOnSelect: then(prefs.setCopyOnSelect),
      setToolSteps: then(prefs.setToolSteps),
      zoomBy: then(prefs.zoomBy),
      zoomReset: then(prefs.zoomReset),
      setShortcuts: then(prefs.setShortcuts),
    };
  }, [prefs]);

  const shown = sections.filter((s) => s.id !== "tray" || desktopTray());
  const title = (id: SectionId) => sections.find((s) => s.id === id)!.name;
  const desc = (id: SectionId) => <p className="set-desc">{sections.find((s) => s.id === id)!.desc}</p>;
  const head = (id: SectionId) => (
    <>
      <h3 id={`set-${id}`}>{title(id)}</h3>
      {desc(id)}
    </>
  );

  return (
    <Dialog label="Settings" onClose={() => void leave()} className="settings app-settings">
      <div
        data-open={picked ?? ""}
        data-searching={query.trim() ? "" : undefined}
      >
        <div className="set-head">
          <IconButton className="set-back" label="All sections" onClick={() => setPicked(null)}>
            <Icon name="chevLeft" />
          </IconButton>
          <h2>
            <span className="set-title-all">Settings</span>
            <span className="set-title-one">{title(open)}</span>
          </h2>
          <IconButton label="Close settings" onClick={() => void leave()}>
            <Icon name="x" />
          </IconButton>
        </div>
        <div className="set-body">
          <div className="set-side">
            <SideAction className="set-leave" icon={<Icon name="chevLeft" />} label="Back to app" keys="Esc" onClick={() => void leave()} />
            <Input
              type="search"
              className="set-search"
              aria-label="Search settings"
              placeholder="Search settings"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && query) {
                  e.preventDefault();
                  setQuery("");
                }
              }}
            />
            {/* One scroll for the list and Run setup: a short window never puts
                one over the other (#227). */}
            <div className="set-scroll">
              <nav className="set-nav" aria-label="Settings sections">
                {shown.map((s) => (
                  <Pressable
                    key={s.id}
                    ref={s.id === open ? current : undefined}
                    aria-current={!query && s.id === open ? "page" : undefined}
                    onClick={() => {
                      setQuery("");
                      setPicked(s.id);
                    }}
                  >
                    <Icon name={s.icon} />
                    <span>{s.name}</span>
                    <Icon name="chevRight" className="set-go" />
                  </Pressable>
                ))}
              </nav>
              <Button variant="quiet" className="set-setup" onClick={() => onSetup()} title="Accounts, remote access, pairing, memory, defaults and notifications in one go">
                Run setup
              </Button>
            </div>
          </div>
          <SavedContext.Provider value={savedToast}>
            <div className="set-main" ref={main}>
              <section data-sec="appearance" data-title="Appearance">
                {head("appearance")}
                <AppearanceSettings appearance={appearance} supported={appearanceSupported} live={live} request={ask} />
                <CodeStyleSettings />
                <SettingsGroup title="This client">
                  {import.meta.env.DEV && (
                    <SettingRow label="Browser developer menu" help="show Inspect on right-click">
                      <Toggle aria-label="Browser developer menu" checked={inspect}
                        onChange={(event) => {
                          const enabled = event.currentTarget.checked;
                          setNativeContextMenu(enabled);
                          setInspect(enabled);
                        }} />
                    </SettingRow>
                  )}
                  <SettingRow label="Density" help="how tight rows and lists are">
                    <Segmented
                      label="Density"
                      value={local.density}
                      options={[
                        { value: "comfortable", label: "Comfortable" },
                        { value: "compact", label: "Compact" },
                      ]}
                      onChange={local.setDensity}
                    />
                  </SettingRow>
                  <SettingRow label="Show tool steps" help="default for finished turns">
                    <Segmented
                      label="Show tool steps"
                      value={local.toolSteps}
                      options={[
                        { value: "folded", label: "Folded" },
                        { value: "expanded", label: "Expanded" },
                      ]}
                      onChange={local.setToolSteps}
                    />
                  </SettingRow>
                  <SettingRow label="Zoom" help="scales the whole app">
                    <div className="segmented" role="group" aria-label="Zoom">
                      <Button aria-label="Zoom out" disabled={local.zoom <= ZOOM_MIN} onClick={() => local.zoomBy(-1)}>
                        −
                      </Button>
                      <Button aria-label="Reset zoom" onClick={local.zoomReset}>
                        {Math.round(local.zoom * 100)}%
                      </Button>
                      <Button aria-label="Zoom in" disabled={local.zoom >= ZOOM_MAX} onClick={() => local.zoomBy(1)}>
                        +
                      </Button>
                    </div>
                  </SettingRow>
                </SettingsGroup>
              </section>
              <section data-sec="general" data-title="General">
                {head("general")}
                <StartSettings {...startScreen} />
                <SettingsGroup title="Terminal clipboard" note="Applies to this client.">
                  <SwitchRow label="Smart Ctrl+C" help="Copy selected text and clear the selection. With no selection, Ctrl+C interrupts."
                    checked={local.smartCtrlC} onChange={local.setSmartCtrlC} />
                  <SwitchRow label="Copy on select" help="Copy text as soon as you finish selecting it."
                    checked={local.copyOnSelect} onChange={local.setCopyOnSelect} />
                </SettingsGroup>
                <DaemonGroups request={ask} live={live} groups={GENERAL_GROUPS} />
              </section>
              <section data-sec="providers" data-title="Accounts">
                {head("providers")}
                <ProvidersSettings request={ask} live={live} onSignIn={onSignIn} />
                <DefaultModeSettings
                  current={defaultModes ? (defaultModes.claude ?? null) : undefined}
                  live={live}
                  onSave={onDefaultMode}
                />
                <SmallModelSettings request={ask} live={live} />
              </section>
              <section data-sec="agents" data-title="Agents">
                {head("agents")}
                <DaemonGroups request={ask} live={live} groups={AGENT_GROUPS} />
              </section>
              <section data-sec="mcp" data-title="MCP servers and skills">
                {head("mcp")}
                <McpSettings request={ask} live={live} />
              </section>
              <section data-sec="dictation" data-title="Dictation">
                {head("dictation")}
                <DaemonGroups request={ask} live={live} groups={[{ title: "On this machine", fields: DICTATION_FIELDS }]} />
                <DictationSettings env={env} live={live} request={ask} />
              </section>
              <section data-sec="memory" data-title="Memory">
                {head("memory")}
                <MemorySettings request={ask} live={live} sourceTitle={memorySourceTitle} openSource={openMemorySource} />
              </section>
              <section data-sec="remote devices" data-title="Remote access and devices">
                <h3 id="set-remote">{open === "devices" && !query ? "Devices" : "Remote access"}</h3>
                {desc(open === "devices" && !query ? "devices" : "remote")}
                <RemoteSettings request={ask} live={live} env={env} />
              </section>
              <section data-sec="notifications" data-title="Notifications">
                {head("notifications")}
                <NotifyKindsSettings request={ask} live={live} />
                <DaemonGroups request={ask} live={live} groups={[{ title: "Command", fields: NOTIFY_FIELDS }]} />
                <SettingsGroup title="Where they arrive">
                  <PushRow request={request} live={live} permission={notifications} onSetup={() => onSetup("Notifications")} />
                  <SettingRow
                    label="Browser notifications"
                    help={
                      notifications === "denied"
                        ? "blocked: allow them in the browser's site settings"
                        : "while perch is open in this browser"
                    }
                  >
                    {notifications === "default" ? (
                      <Button onClick={onNotifications}>Enable</Button>
                    ) : (
                      <span className="muted">
                        {notifications === "granted" ? "on" : notifications === "denied" ? "blocked" : "not supported"}
                      </span>
                    )}
                  </SettingRow>
                </SettingsGroup>
              </section>
              {desktopTray() && (
                <section data-sec="tray" data-title="Tray">
                  {head("tray")}
                  <TraySection env={env} />
                </section>
              )}
              <section data-sec="shortcuts" data-title="Keyboard shortcuts">
                <ShortcutSettings
                  bindings={bindings}
                  host={keyHost}
                  mac={keyMac}
                  overrides={local.shortcuts}
                  onChange={local.setShortcuts}
                />
              </section>
              {query.trim() && found === 0 && (
                <EmptyState title="No setting matches">Try a shorter word.</EmptyState>
              )}
            </div>
          </SavedContext.Provider>
        </div>
      </div>
    </Dialog>
  );
}
