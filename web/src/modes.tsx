// Permission modes (#62, screens 21-23): the picker behind the mode chip in
// the pane header and the composer, the Bypass confirm, and the red badge an
// agent in Bypass carries everywhere it appears.
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { automationNeedsConfirm } from "./automation-mode";
import { Icon, type IconName } from "./icons";
import { threadModeBadge } from "./mode-badge";
import { Button, Chip, Dialog, Pressable, RowStatus, Segmented, Select, SettingRow, SettingsGroup, Tag, useSaved, ErrorText } from "./ui";

export const BYPASS = "bypassPermissions";

interface ModeOption {
  id: string;
  label: string;
  note: string;
  icon: IconName;
  tag?: string;
}

const CLAUDE: ModeOption[] = [
  { id: "default", label: "Ask", note: "Ask before edits and commands", icon: "shield", tag: "default" },
  { id: "acceptEdits", label: "Accept edits", note: "Edits run, commands still ask", icon: "pencil" },
  { id: "plan", label: "Plan", note: "Reads and plans, changes nothing", icon: "listCheck" },
  { id: "auto", label: "Auto", note: "Claude's classifier allows safe tools, asks for risky ones", icon: "bolt" },
];

// Codex's approval policies, by the closest Claude mode. It has no Accept
// edits, and perch never sends its never-ask policy.
const CODEX: ModeOption[] = [
  { id: "untrusted", label: "Ask", note: "Asks before commands it doesn't know are safe", icon: "shield" },
  { id: "read-only", label: "Plan", note: "Read-only sandbox, changes nothing", icon: "listCheck" },
  { id: "default", label: "Auto", note: "Works in the folder, asks to go beyond it", icon: "bolt", tag: "default" },
];

// ACP agents (#78): perch answers their permission requests itself.
const ACP: ModeOption[] = [
  { id: "default", label: "Ask", note: "Asks whenever the agent asks", icon: "shield", tag: "default" },
  { id: "acceptEdits", label: "Accept edits", note: "Edits in the folder run, the rest still asks", icon: "pencil" },
];

const BYPASS_OPTION: ModeOption = {
  id: BYPASS,
  label: "Bypass",
  note: "Runs every tool without asking",
  icon: "alert",
};

/** The modes a provider offers that ask before risky tools; Bypass is apart. */
export function safeModes(provider: string): ModeOption[] {
  return provider === "codex" ? CODEX : provider === "acp" ? ACP : CLAUDE;
}

function offersBypass(provider: string): boolean {
  return provider !== "codex" && provider !== "acp";
}

export function modeLabel(provider: string, mode: string | null | undefined): string {
  if (mode === BYPASS) return "Bypass";
  const found = safeModes(provider).find((m) => m.id === (mode || "default"));
  return found?.label ?? mode ?? "Ask";
}

/** What a mode lets the agent do, in plain words, as the picker says it. */
export function modeNote(provider: string, mode: string | null | undefined): string {
  if (mode === BYPASS) return BYPASS_OPTION.note;
  return safeModes(provider).find((m) => m.id === (mode || "default"))?.note ?? "";
}

/** The next safe mode, as Shift+Tab cycles them. From Bypass: the first. */
export function nextSafeMode(provider: string, mode: string): string {
  const modes = safeModes(provider);
  const at = modes.findIndex((m) => m.id === mode);
  return modes[(at + 1) % modes.length].id;
}

/** The red badge of an agent running in Bypass; nothing otherwise. */
export function BypassBadge({ mode }: { mode: string | null | undefined }) {
  if (mode !== BYPASS) return null;
  return (
    <span className="mode-badge is-bypass" title="Bypass: every tool runs without asking">
      <Icon name="alert" />
      Bypass
    </span>
  );
}

/** The saved default mode per provider (#137), for the thread badges. */
export const DefaultModes = createContext<Record<string, string | null> | undefined>(undefined);

/** A thread's mode badge (#232): none when it runs in the saved default; the
 * red Bypass badge when it is in Bypass and the default isn't; a quiet tag
 * naming its mode when it left a Bypass default. */
export function ThreadModeBadge({ agent }: { agent: { provider: string; permission_mode: string } | null | undefined }) {
  const defaults = useContext(DefaultModes);
  const kind = threadModeBadge(agent?.provider, agent?.permission_mode, defaults);
  if (!agent || !kind) return null;
  if (kind === "bypass") return <BypassBadge mode={agent.permission_mode} />;
  const label = modeLabel(agent.provider, agent.permission_mode);
  return <Tag title={`${label}: this thread is not in the Bypass default`}>{label}</Tag>;
}

/** Whether a thread's pane header shows its Bypass chip (#232). */
export function useShowsBypass(agent: { provider: string; permission_mode: string } | null | undefined): boolean {
  return threadModeBadge(agent?.provider, agent?.permission_mode, useContext(DefaultModes)) === "bypass";
}

export interface ModePickerProps {
  provider: string;
  mode: string;
  /** The chip in the pane header ("badge") or in a composer ("chip"). */
  variant: "badge" | "chip";
  disabled?: boolean;
  /** Open the list below the chip instead of above it (a composer at the top). */
  below?: boolean;
  /** The folder the agent works in, named in the Bypass confirm. */
  cwd?: string | null;
  /** Bypass was picked before a folder: the caller asks for one first (#105). */
  onBypassNeedsFolder?(): void;
  /** Apply the pick; Bypass only reaches this after the confirm. Resolves
   * to an error to show, or null. */
  onPick(mode: string, confirmBypass: boolean): Promise<string | null>;
}

/** The mode chip and the list it opens (21); Bypass asks first (22). */
export function ModePicker({ provider, mode, variant, disabled, below, cwd, onBypassNeedsFolder, onPick }: ModePickerProps) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLSpanElement>(null);
  const bypass = mode === BYPASS;

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  async function pick(next: string, confirmed: boolean) {
    setOpen(false);
    if (next === mode) return;
    if (next === BYPASS && !confirmed) {
      if (!cwd && onBypassNeedsFolder) {
        onBypassNeedsFolder();
        return;
      }
      setConfirming(true);
      return;
    }
    setConfirming(false);
    setError(await onPick(next, next === BYPASS));
  }

  const options = safeModes(provider);
  return (
    <span className="mode-pick" ref={box}>
      <Chip
        size={variant === "badge" ? "small" : "medium"}
        tone={bypass ? "bad" : undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        title={`Permission mode: ${modeLabel(provider, mode)}${disabled ? ", not while the agent is stopped" : ""}`}
        onClick={() => setOpen(!open)}
      >
        <Icon name={bypass ? "alert" : "shield"} />
        {modeLabel(provider, mode)}
        <Icon name="chevDown" className="cv" />
      </Chip>
      {open && (
        <div className={`pop mode-pop${variant === "chip" && !below ? " up" : ""}`} role="listbox" aria-label="Permission mode">
          <div className="pop-h">Permission mode</div>
          {options.map((o) => (
            <Pressable
              key={o.id}
              role="option"
              aria-selected={o.id === mode}
              className="pop-o tall"
              onClick={() => void pick(o.id, false)}
            >
              <Icon name={o.icon} />
              <span className="pop-t">
                <span>{o.label}</span>
                <span className="faint">{o.note}</span>
              </span>
              {o.tag && <span className="r faint">{o.tag}</span>}
              {o.id === "auto" && <span className="r faint">Claude only</span>}
              {o.id === mode && <Icon name="check" className="ok" />}
            </Pressable>
          ))}
          {offersBypass(provider) && (
            <>
              <div className="pop-sep" />
              <Pressable
                role="option"
                aria-selected={bypass}
                className="pop-o tall is-danger"
                onClick={() => void pick(BYPASS, false)}
              >
                <Icon name={BYPASS_OPTION.icon} />
                <span className="pop-t">
                  <span>{BYPASS_OPTION.label}</span>
                  <span className="faint">
                    {!cwd && onBypassNeedsFolder ? "Pick a folder first: Bypass holds for one folder" : BYPASS_OPTION.note}
                  </span>
                </span>
                {bypass && <Icon name="check" className="ok" />}
              </Pressable>
            </>
          )}
          <div className="pop-sep" />
          <div className="pop-f faint">
            <kbd>Shift</kbd>
            <kbd>Tab</kbd> cycles {options.map((o) => o.label).join(", ")}.
            {offersBypass(provider) && " Bypass only from here."}
          </div>
        </div>
      )}
      {confirming && (
        <BypassConfirm
          provider={provider}
          cwd={cwd ?? null}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void pick(BYPASS, true)}
        />
      )}
      {error && (
        <ErrorText as="span" className="mode-err" role="alert">
          {error}
        </ErrorText>
      )}
    </span>
  );
}

/** Turning Bypass on asks every time (22): what it does, where, how to leave.
 * `saved`: for the default of every new thread (#137), asked once there. */
export function BypassConfirm({
  provider,
  cwd,
  saved = false,
  onCancel,
  onConfirm,
}: {
  provider: string;
  cwd: string | null;
  saved?: boolean;
  onCancel(): void;
  onConfirm(): void;
}) {
  const name = provider === "codex" ? "Codex" : provider;
  if (saved) {
    return (
      <Dialog label="Make Bypass the default" size="small" onClose={onCancel}>
        <div
          className="dlg-warn"
          onKeyDown={(e) => {
            if (e.key === "Escape") onCancel();
          }}
        >
          <span className="dlg-warn-ic">
            <Icon name="alert" />
          </span>
          <h2>Start every new {name === "claude" ? "Claude" : name} thread in Bypass?</h2>
          <p className="muted">
            Each new thread will run every tool without asking: shell commands, file writes and deletes, network, git
            push. Nothing reaches Home until it stops. You won&apos;t be asked again per thread.
          </p>
          <ul>
            <li>Threads you start on this environment, in any folder, and they keep it after a restart</li>
            <li>Never schedules, watchers, continued threads or agents an agent starts</li>
            <li>The mode chip in each thread&apos;s composer says Bypass; the sidebar marks only threads that differ</li>
            <li>Change it back here any time, or per thread from the mode chip</li>
          </ul>
          <div className="dialog-actions">
            <Button autoFocus onClick={onCancel}>
              Cancel
            </Button>
            <span className="spacer" />
            <Button variant="danger" onClick={onConfirm}>
              Make Bypass the default
            </Button>
          </div>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog label="Turn on Bypass" size="small" onClose={onCancel}>
      <div
        className="dlg-warn"
        onKeyDown={(e) => {
          if (e.key === "Escape") onCancel();
        }}
      >
        <span className="dlg-warn-ic">
          <Icon name="alert" />
        </span>
        <h2>Turn on Bypass for {name}?</h2>
        <p className="muted">
          {name} will run every tool without asking: shell commands, file writes and deletes, network, git push. Nothing
          reaches Home until it stops.
        </p>
        <ul>
          <li>
            Only this thread{cwd ? <>, in <span className="mono">{cwd}</span></> : null}
          </li>
          <li>A red bypass badge stays on the pane and in the sidebar</li>
          <li>Switch back any time from the badge, or Shift+Tab</li>
        </ul>
        <div className="dialog-actions">
          <Button autoFocus onClick={onCancel}>
            Cancel
          </Button>
          <span className="spacer" />
          <Button variant="danger" onClick={onConfirm}>
            Turn on Bypass
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** The saved default mode of new Claude threads (#137): Ask keeps each
 * preset's own mode; Auto and Bypass are saved on the environment, Bypass
 * after its confirm. `current` undefined: the daemon has no such setting. */
export function DefaultModeSettings({
  current,
  live,
  onSave,
}: {
  current: string | null | undefined;
  live: boolean;
  /** Resolves to an error to show, or null. */
  onSave(mode: string | null, confirmBypass: boolean): Promise<string | null>;
}) {
  const saved = useSaved();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (current === undefined) return null;
  const value = current ?? "preset";
  async function apply(mode: string | null, confirmBypass: boolean) {
    setConfirming(false);
    const failed = await onSave(mode, confirmBypass);
    setError(failed);
    if (!failed) saved();
  }
  return (
    <SettingsGroup title="New threads">
      <SettingRow
        label={
          <>
            Default permission mode <BypassBadge mode={current} />
          </>
        }
        help={
          current === BYPASS
            ? "every new Claude thread runs every tool without asking"
            : "for new Claude threads you start; Ask keeps each preset's mode"
        }
      >
        <Segmented
          label="Default permission mode"
          value={value}
          disabled={!live}
          options={[
            { value: "preset", label: "Ask" },
            { value: "auto", label: "Auto" },
            { value: BYPASS, label: "Bypass" },
          ]}
          onChange={(next) => {
            if (next === value) return;
            if (next === BYPASS) setConfirming(true);
            else void apply(next === "preset" ? null : next, false);
          }}
        />
      </SettingRow>
      {error && <RowStatus tone="bad">{error}</RowStatus>}
      {confirming && (
        <BypassConfirm
          provider="claude"
          cwd={null}
          saved
          onCancel={() => setConfirming(false)}
          onConfirm={() => void apply(BYPASS, true)}
        />
      )}
    </SettingsGroup>
  );
}

/** A schedule's or watcher's mode (#183): absent is Ask, the preset's own. */
export type AutomationKind = "schedule" | "watcher";

/** The red badge of a schedule or watcher a person let run in Auto or Bypass;
 * with `ask`, a plain "Ask" tag otherwise (the Automations list). */
export function AutomationBadge({ mode, ask }: { mode: string | null | undefined; ask?: boolean }) {
  if (mode !== "auto" && mode !== BYPASS) {
    return ask ? <Tag title="Asks as its preset does">Ask</Tag> : null;
  }
  const bypass = mode === BYPASS;
  return (
    <Tag
      tone={bypass ? "bad" : "bad-soft"}
      icon={<Icon name={bypass ? "shield" : "alert"} />}
      title={`Runs unattended in ${bypass ? "Bypass" : "Auto"}: ${bypass ? "every tool runs without asking" : "Claude's classifier decides what asks"}`}
    >
      {bypass ? "Bypass" : "Auto"}
    </Tag>
  );
}

/** The "Runs in" control on a schedule or watcher card. Auto and Bypass are
 * offered for Claude presets only; picking one may ask first. */
export function AutomationMode({
  kind,
  provider,
  mode,
  dropped,
  outside,
  starts,
  disabled,
  onSet,
}: {
  kind: AutomationKind;
  /** The provider of the automation's preset, when known. */
  provider: string | undefined;
  mode: string | null | undefined;
  /** An edit put it back to Ask. */
  dropped?: boolean;
  /** Its events carry text from other people. */
  outside: boolean;
  /** Who or what can start a run of it (`whoStarts`), for a watcher. */
  starts?: string;
  disabled?: boolean;
  onSet(mode: string | null, confirm: boolean): Promise<string | null>;
}) {
  const [asking, setAsking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const claude = provider === "claude";
  if (!claude && !mode) return null;
  async function apply(next: string | null, confirm: boolean) {
    setAsking(null);
    setError(null);
    setError(await onSet(next, confirm));
  }
  return (
    <div className="auto-mode">
      <label className="auto-mode-pick">
        <span className="faint">Runs in</span>
        <Select
          value={mode ?? "ask"}
          disabled={disabled}
          aria-label={`Permission mode of this ${kind}`}
          onChange={(e) => {
            const next = e.target.value === "ask" ? null : e.target.value;
            if (next && automationNeedsConfirm(next, outside)) setAsking(next);
            else void apply(next, false);
          }}
        >
          <option value="ask">Ask (preset's mode)</option>
          <option value="auto">Auto</option>
          <option value={BYPASS}>Bypass</option>
        </Select>
      </label>
      {dropped && !mode && (
        <p className="auto-mode-note faint">
          A change to it, or to its preset, MCP servers or skills, put this back to Ask. Pick Auto or Bypass again to
          confirm it for the new version.
        </p>
      )}
      {error && <ErrorText>{error}</ErrorText>}
      {asking && (
        <AutomationConfirm
          kind={kind}
          mode={asking}
          outside={outside}
          starts={starts}
          onCancel={() => setAsking(null)}
          onConfirm={() => void apply(asking, true)}
        />
      )}
    </div>
  );
}

/** Asks before an automation runs unattended in Bypass, or in either mode
 * when outside text feeds it: says plainly who can then steer the agent. */
export function AutomationConfirm({
  kind,
  mode,
  outside,
  starts,
  onCancel,
  onConfirm,
}: {
  kind: AutomationKind;
  mode: string;
  outside: boolean;
  starts?: string;
  onCancel(): void;
  onConfirm(): void;
}) {
  const label = mode === BYPASS ? "Bypass" : "Auto";
  // On the body, not in the card: the watcher list is a size container that
  // would clip the dialog and paint over it on a phone.
  return createPortal(
    <Dialog label={`Run this ${kind} in ${label}`} size="small" onClose={onCancel}>
      <div
        className="dlg-warn"
        onKeyDown={(e) => {
          if (e.key === "Escape") onCancel();
        }}
      >
        <span className="dlg-warn-ic">
          <Icon name="alert" />
        </span>
        <h2>
          Run this {kind} in {label}, unattended?
        </h2>
        {outside && (
          <p>
            <strong>
              Its events carry text other people wrote (issues, comments, mail, webhook bodies). That text becomes part
              of the prompt and can steer an agent that {mode === BYPASS ? "never asks" : "doesn't ask for most tools"}.
            </strong>
          </p>
        )}
        <p className="muted">
          {mode === BYPASS
            ? "Every run will use every tool without asking: shell commands, file writes and deletes, network, git push."
            : "Claude's classifier lets the tools it thinks are safe run without asking; risky ones still wait on Home."}{" "}
          Nobody watches a run while it works.
        </p>
        {starts && (
          <p>
            <strong>Who can start a run:</strong> {starts}
          </p>
        )}
        <ul>
          <li>Only this {kind}; its runs carry the red badge</li>
          <li>Changing its prompt or trigger, or its preset, MCP servers or skills, puts it back to Ask</li>
        </ul>
        <div className="dialog-actions">
          <Button autoFocus onClick={onCancel}>
            Cancel
          </Button>
          <span className="spacer" />
          <Button variant="danger" onClick={onConfirm}>
            Run in {label}
          </Button>
        </div>
      </div>
    </Dialog>,
    document.body,
  );
}
