// Home: what shows when nothing is open (screens 01-03). One big prompt box
// with the folder and model pickers, then the recent threads. Sending starts
// an agent pane in that folder and opens it. Continuing a thread (19) opens
// it with the agent's handoff brief as an editable draft: text only, and
// sent only when the person presses Send.

import { type ClipboardEvent, type DragEvent, Fragment, type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { StagedList, useStagedFiles } from "./attachments";
import { carriesFiles } from "./files";
import { ComposerMenu, useComposerMenu } from "./composer-menu";
import type { SlashCommand } from "./completions";
import {
  type HomeModeChoice,
  choiceAfterFolder,
  folderChoices,
  homeFilesUsed,
  homeSendAction,
  homeStartError,
  modeForHome,
  shownHomeMode,
  startHomeMode,
} from "./home-send";
import { Icon, Logo } from "./icons";
import { appended, dictationPrefs } from "./dictation";
import { DictationPanel, InstallOffer, MicButton, useDictation, useDictationKeys } from "./dictate";
import { type ProjectView, activity, basename } from "./model";
import { BYPASS, ModePicker, modeLabel } from "./modes";
import { ModelPicker } from "./model-picker";
import { type Account, type ModelChoice, lastAccount, lastChoice, modelName, rememberAccount, rememberChoice } from "./model-choice";
import { type ModelRoute, type RoutePick, autoStart, lastAuto, livePick, pickLine, readPick, rememberAuto } from "./auto-model";
import type { ContinueDraft } from "./continuation";
import type { PaneId } from "./protocol";
import { Avatar, shortPath } from "./sidebar";
import { providerName, visible } from "./agent";
import { recentThreads } from "./home-recent";
import { useThreadTitle } from "./thread-titles";
import { Button, Chip, IconButton, Pressable } from "./ui";
import { type BrowseFn, listedDirs, wanted } from "./folder-browse";
import { FolderBrowser, useFit, useListing } from "./folder-browser";

type HomeProvider = "claude" | "codex" | "acp";

export interface HomeStart {
  provider: HomeProvider;
  /** The account (agent preset) picked (#174); absent: the provider's first. */
  preset?: string;
  /** The mode the chip showed: a pick or the saved default (#137); null
   * keeps the preset's. */
  mode?: string | null;
  /** null with `chat`: No folder, the daemon makes an empty one (#111). */
  cwd: string | null;
  chat?: boolean;
  prompt: string;
  /** A model for the new agent: picked, remembered, or carried over. */
  model?: string | null;
  /** A reasoning effort for it (#77). */
  effort?: string | null;
  /** How Auto model chose `model` (#159). */
  modelRoute?: ModelRoute;
  /** Continue this pane's thread (#57). */
  continueFrom?: PaneId;
  /** Ids of files put up with `PUT /files/new` (#181). */
  attachments?: string[];
}

interface Folder {
  path: string;
  branch: string | null;
  /** No folder (#111): a new empty chat folder on the server. */
  chat?: boolean;
}

const NO_FOLDER: Folder = { path: "", branch: null, chat: true };

interface HomeProps {
  projects: ProjectView[];
  env: string;
  onStart(start: HomeStart): Promise<string | null>;
  onOpen(ws: number, pane: PaneId): void;
  /** Continue a thread from its brief; the parent remounts Home per draft. */
  draft?: ContinueDraft | null;
  onDiscard?(): void;
  /** Pending from Ctrl+N (open the folder list) or Ctrl+Alt+N (No
   * folder); Home acts on it once, also right after mounting, then calls
   * `onPickDone`. */
  pickFolder?: { chat: boolean; path?: string } | null;
  onPickDone?(): void;
  /** The daemon makes No folder chats (feature "chats"); older ones can't. */
  noFolder?: boolean;
  /** The slash commands an agent started here would have (#122); undefined
   * with a daemon that can't list them. */
  commands?(provider: string, cwd: string | null): Promise<SlashCommand[] | null>;
  /** The saved Auto or Bypass default per provider (#137), as the daemon
   * last pushed it: the chip shows it and Send sends it. */
  defaultModes?: Record<string, string | null>;
  /** The provider accounts to start from, with their models (#174). */
  accounts: Account[];
  /** Ask the daemon again for the accounts' models. */
  onRefreshModels?(): void;
  /** The daemon takes files for a new task (#181). */
  attach?: boolean;
  /** List the sub-folders of a folder on the daemon's machine (#75); undefined
   * with a daemon that can't. */
  browse?: BrowseFn;
  /** Only the task box, for the top of the overview (#162): no heading or
   * recent threads, and it takes no focus by itself. */
  compact?: boolean;
  /** Ask the daemon which model a task needs (#159), with the Claude
   * account `preset`; undefined with a daemon that can't. Resolves to the
   * `route_model` reply. */
  routeModel?(text: string, preset: string | null): Promise<unknown>;
}

const homeProvider = (p: string): p is HomeProvider => p === "claude" || p === "codex" || p === "acp";

/** The account a new home composer starts on: a continued thread's
 * provider, else the one last started from, else the first Claude one. */
function firstAccount(accounts: Account[], provider: string | undefined): Account | undefined {
  const usable = accounts.filter((a) => homeProvider(a.provider));
  if (provider) return usable.find((a) => a.provider === provider);
  const last = lastAccount();
  return usable.find((a) => a.preset === last) ?? usable.find((a) => a.provider === "claude") ?? usable[0];
}

/** A model's name on the Claude account `preset` ("Opus 5.5"), else the id
 * capitalised ("Opus"). */
function routedName(accounts: Account[], preset: string | null, id: string): string {
  const account =
    accounts.find((a) => a.provider === "claude" && a.preset === preset) ?? accounts.find((a) => a.provider === "claude");
  const name = modelName(account, id);
  return name === id ? id.charAt(0).toUpperCase() + id.slice(1) : name;
}

/** Folders agents and terminals already run in, most recent workspace first. */
function recentFolders(projects: ProjectView[]): Folder[] {
  const seen = new Map<string, Folder>();
  for (const project of projects) {
    for (const ws of project.workspaces) {
      for (const { pane } of ws.agents) {
        if (pane.cwd && !seen.has(pane.cwd)) seen.set(pane.cwd, { path: pane.cwd, branch: pane.branch });
      }
    }
  }
  return [...seen.values()].slice(0, 8);
}

/** What was typed in a new-task box (the Overview's or New task) and not sent
 * yet. Both boxes share it, and it stays when a box goes away on a view change. */
let unsent = "";

export function Home({ projects, env, onStart, onOpen, draft, onDiscard, pickFolder: keyPick, onPickDone, noFolder = false, commands, defaultModes, accounts, onRefreshModels, attach = false, compact = false, routeModel, browse }: HomeProps) {
  const folders = useMemo(() => recentFolders(projects), [projects]);
  const titleOf = useThreadTitle();
  // The brief goes in as the value of a textarea: text, never markup, with
  // invisible characters shown.
  const [text, setText] = useState(() => (draft ? visible(draft.text) : unsent));
  useEffect(() => {
    if (!draft) unsent = text;
  }, [draft, text]);
  const [folder, setFolder] = useState<Folder | null>(() =>
    draft?.cwd ? { path: draft.cwd, branch: draft.branch } : null,
  );
  const [chosen, setChosen] = useState<{ provider: HomeProvider; preset: string | null } | null>(() =>
    draft ? { provider: draft.provider, preset: null } : null,
  );
  // Until something is picked, the account follows the daemon's list as it
  // arrives.
  const start = firstAccount(accounts, draft?.provider);
  const provider: HomeProvider = chosen?.provider ?? (start && homeProvider(start.provider) ? start.provider : "claude");
  const preset = chosen ? chosen.preset : (start?.preset ?? null);
  // Auto and Bypass are not in a draft's mode: the person picks them again.
  const [modeChoice, setModeChoice] = useState<HomeModeChoice | null>(() =>
    draft?.mode ? { mode: draft.mode, provider: draft.provider, cwd: draft.cwd } : null,
  );
  const chat = !!folder?.chat;
  const cwd = folder && !folder.chat ? folder.path : null;
  const mode = modeForHome(modeChoice, provider, cwd);
  const shownMode = shownHomeMode(mode, provider, !!draft, defaultModes);
  // What Send asks for: the mode on the chip, never one it didn't show.
  const sentMode = startHomeMode(mode, provider, !!draft, defaultModes);
  // The last model and effort per provider (#77); a continued thread keeps
  // its own model.
  const [choices, setChoices] = useState<Record<string, ModelChoice>>(() => ({
    claude: lastChoice("claude"),
    codex: lastChoice("codex"),
    acp: lastChoice("acp"),
  }));
  const choice: ModelChoice =
    draft && provider === draft.provider && draft.model
      ? { model: draft.model, effort: choices[provider].effort }
      : choices[provider];
  const model = choice.model;
  // Auto model (#159): for a new Claude thread. Enter asks for a pick first;
  // the pick holds while the message stays as it was.
  const [autoPicked, setAutoPicked] = useState(lastAuto);
  const [pick, setPick] = useState<RoutePick | null>(null);
  const [override, setOverride] = useState<ModelChoice | null>(null);
  const [routing, setRouting] = useState(false);
  const autoOffered = !!routeModel && !draft;
  const autoOn = autoOffered && autoPicked && provider === "claude";
  const shownPick = autoOn ? livePick(pick, text) : null;
  const shownOverride = shownPick ? override : null;
  const [open, setOpen] = useState<"folder" | "browse" | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Bypass was picked before a folder: the folder list says why it opened.
  const [bypassWaits, setBypassWaits] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const folderPop = useRef<HTMLDivElement>(null);
  useFit(folderPop);
  const [caret, setCaret] = useState(0);
  // `/` lists the commands of the picked provider and folder (#122).
  const slash = useComposerMenu(
    { commands: commands && (() => commands(provider, cwd)), scope: `${provider}:${cwd ?? ""}` },
    text,
    caret,
    (completed, at) => {
      setText(completed);
      setCaret(at);
      requestAnimationFrame(() => {
        box.current?.focus();
        box.current?.setSelectionRange(at, at);
      });
    },
  );

  // A brief can open by itself when it is ready: it takes no focus then, so
  // keys meant for something else don't land in it. On a touch screen the
  // box waits for a tap: focus there means the keyboard (102).
  useEffect(() => {
    if (!draft && !compact && !matchMedia("(pointer: coarse)").matches) box.current?.focus();
  }, [draft, compact]);

  // Dictated text (#63). A brief is only ever sent by pressing Send.
  const [dictated, setDictated] = useState(false);
  const autoSend = useRef(false);
  const dictation = useDictation(true, (spoken) => {
    setText((now) => appended(now, spoken));
    setDictated(true);
    // Nor does a spoken sentence start an agent that acts without asking.
    autoSend.current = dictationPrefs.get().send && !draft && shownMode !== "auto" && shownMode !== BYPASS;
  });
  const dictationKey = useDictationKeys(dictation);
  // Files for the first prompt (#181); a brief goes on its own.
  const canAttach = attach && !draft;
  const staged = useStagedFiles();
  const picker = useRef<HTMLInputElement>(null);
  const [dropping, setDropping] = useState(false);
  // Every file has to be through, or removed: none is dropped silently.
  const filesWaiting = staged.list.some((f) => !f.id);
  const sendAction = homeSendAction(text, cwd, busy || routing || dictation.active || filesWaiting, chat, staged.list.length > 0);
  const hasImages = staged.list.some((f) => f.image || f.thumb);
  const [active, setActive] = useState(0);
  // A full path typed into the folder field lists its folders (#75); the
  // list's own shown/hidden choice is its own, so only the default is asked.
  const listing = useListing(browse, open === "folder" ? wanted(typed, false) : null);
  const folderList = folderChoices(folders, typed, noFolder, listedDirs(listing.have, typed, false));
  // Ctrl+N opens the folder list; Ctrl+Alt+N picks No folder (#111, #122).
  useEffect(() => {
    if (!keyPick) return;
    onPickDone?.();
    if (keyPick.path || (keyPick.chat && noFolder)) {
      pickFolder(keyPick.path ? { path: keyPick.path, branch: null } : NO_FOLDER);
      setOpen(null);
      box.current?.focus();
    } else {
      setTyped("");
      setActive(0);
      setOpen("folder");
    }
  });
  useEffect(() => {
    if (!dictated || !autoSend.current) return;
    autoSend.current = false;
    void send();
  });
  const wasDictating = useRef(false);
  useEffect(() => {
    if (wasDictating.current && !dictation.active && matchMedia("(pointer: fine)").matches) box.current?.focus();
    wasDictating.current = dictation.active;
  }, [dictation.active]);

  async function send() {
    if (sendAction.kind === "disabled") return;
    if (sendAction.kind === "pick-folder") {
      setError(null);
      setOpen("folder");
      return;
    }
    setError(null);
    // Auto model: the first Enter only asks which model; the second starts.
    if (autoOn && !shownPick) {
      setRouting(true);
      const asked = sendAction.prompt;
      const reply = await routeModel!(asked, preset).catch((e: unknown) => ({ ok: false, error: String(e) }));
      setRouting(false);
      setPick(readPick(reply, asked));
      setOverride(null);
      return;
    }
    const auto = shownPick ? autoStart(shownPick, shownOverride, choice.effort) : null;
    setBusy(true);
    const err = await onStart({
      provider,
      preset: preset || undefined,
      mode: sentMode,
      cwd: sendAction.cwd,
      chat: sendAction.cwd === null,
      prompt: sendAction.prompt,
      // ACP agents take their model from their own config (#79).
      model: provider === "acp" ? null : auto ? auto.model : model,
      effort: provider === "acp" ? null : auto ? auto.effort : choice.effort,
      modelRoute: auto?.route,
      continueFrom: draft?.from,
      attachments: staged.list.length ? staged.list.map((f) => f.id!) : undefined,
    });
    setBusy(false);
    if (homeFilesUsed(err ?? null)) staged.clear();
    if (err) setError(homeStartError(err));
    else {
      if (preset) rememberAccount(preset);
      setText("");
      setDictated(false);
      // A picked mode is for one start: the next one asks again.
      setModeChoice(null);
      setPick(null);
      setOverride(null);
    }
  }

  function pickFolder(next: Folder) {
    setError(null);
    setBypassWaits(false);
    setModeChoice((now) => choiceAfterFolder(now, folder?.path ?? null, next.path));
    setFolder(next);
  }

  function choose(c: ReturnType<typeof folderChoices>[number]) {
    pickFolder(c.kind === "chat" ? NO_FOLDER : { path: c.path, branch: c.kind === "recent" ? c.branch : null });
    setTyped("");
    setActive(0);
    setOpen(null);
    box.current?.focus();
  }

  function dragOver(event: DragEvent) {
    if (!canAttach || !carriesFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDropping(true);
  }

  function drop(event: DragEvent) {
    if (!canAttach || !carriesFiles(event.dataTransfer)) return;
    event.preventDefault();
    setDropping(false);
    staged.add(Array.from(event.dataTransfer.files));
  }

  // A pasted screenshot or file becomes an attachment; text pastes as text.
  function paste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const { files } = event.clipboardData;
    if (!canAttach || !files.length || event.clipboardData.getData("text/plain").trim()) return;
    event.preventDefault();
    staged.add(Array.from(files));
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (dictationKey(e) || slash.key(e)) return;
    // In a brief Enter is a new line; only Ctrl/Cmd+Enter or the button sends.
    const sends = draft ? e.ctrlKey || e.metaKey : !e.shiftKey;
    if (e.key === "Enter" && sends && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
    if (e.key === "Escape") setOpen(null);
  }

  const recent = recentThreads(projects);

  const composer = (
    <div
      className={`cmp home-cmp${dropping ? " dropping" : ""}`}
      onDragEnter={dragOver}
      onDragOver={dragOver}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false);
      }}
      onDrop={drop}
    >
      {dictation.active && <DictationPanel dictation={dictation} />}
      {canAttach && <StagedList list={staged.list} onRemove={(key) => staged.remove([key])} />}
      <textarea
        hidden={dictation.active}
        ref={box}
        data-k="composer"
        className="cmp-t"
        value={text}
        rows={draft ? 14 : 4}
        placeholder={draft ? "The brief for the new thread" : "Describe a task for an agent"}
        aria-label={draft ? "Handoff brief for the new thread" : "Task for the new agent"}
        onChange={(e) => {
          setText(e.target.value);
          setCaret(e.target.selectionStart);
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onKeyDown={onKey}
        onPaste={paste}
      />
      {!dictation.active && <ComposerMenu menu={slash} />}
      {dictated && text !== "" && !dictation.active && (
        <p className="dict-note faint">
          <Icon name="mic" />
          dictated, edit before sending
        </p>
      )}
      {autoOn && (routing || shownPick) && (
        <p className={`route-note${shownPick?.fallback && !shownOverride ? " fallback" : ""}`} role="status">
          <Icon name="brain" />
          {shownPick ? (
            <>
              <span className="route-long">{pickLine(shownPick, (id) => routedName(accounts, preset, id), shownOverride)}</span>
              <span className="route-short">{pickLine(shownPick, (id) => routedName(accounts, preset, id), shownOverride, true)}</span>
            </>
          ) : (
            "Auto model is reading the task..."
          )}
        </p>
      )}
      <div className="cmp-b">
        <Chip
          className="cmp-folder"
          aria-expanded={open !== null}
          onClick={() => setOpen(open ? null : "folder")}
          title={chat ? "No folder: a new empty folder for this chat" : folder?.path ?? "Pick a folder for the agent"}
        >
          <Icon name={chat ? "chat" : "folder"} />
          <b>{chat ? "No folder" : folder ? basename(folder.path) : "Pick a folder"}</b>
          {folder?.branch && (
            <span className="mono faint chip-branch">
              <Icon name="branch" />
              {folder.branch}
            </span>
          )}
          <Icon name="chevDown" className="cv" />
        </Chip>
        <ModelPicker
          accounts={accounts.filter((a) => homeProvider(a.provider))}
          preset={preset}
          provider={provider}
          choice={shownOverride ?? choice}
          below
          onOpen={onRefreshModels}
          auto={autoOffered ? { on: autoOn && !shownOverride, picked: shownPick?.model ?? null } : undefined}
          onAuto={(account) => {
            setChosen({ provider: "claude", preset: account.preset || null });
            if (provider !== "claude") setModeChoice(null);
            setAutoPicked(true);
            rememberAuto(true);
            setOverride(null);
          }}
          onPick={async (next, account) => {
            const to = account && homeProvider(account.provider) ? account.provider : provider;
            if (account) {
              setChosen({ provider: to, preset: account.preset || null });
              if (to !== provider) setModeChoice(null);
            }
            // A model picked over a shown Auto pick is for this start only.
            if (shownPick && to === "claude") {
              if (account) setOverride(next);
              else if (shownOverride) setOverride(next);
              else {
                setChoices((now) => ({ ...now, claude: { ...now.claude, effort: next.effort } }));
                rememberChoice("claude", { ...choices.claude, effort: next.effort });
              }
              return null;
            }
            // An effort alone keeps Auto; a model replaces it.
            if (account && autoPicked) {
              setAutoPicked(false);
              rememberAuto(false);
            }
            const kept = !account && autoOn ? { ...choices[to], effort: next.effort } : next;
            setChoices((now) => ({ ...now, [to]: kept }));
            rememberChoice(to, kept);
            return null;
          }}
        />
        <ModePicker
          key={`${provider}:${cwd ?? ""}`}
          provider={provider}
          mode={shownMode}
          variant="chip"
          below
          cwd={cwd}
          onBypassNeedsFolder={() => {
            setBypassWaits(true);
            setOpen("folder");
          }}
          onPick={async (picked) => {
            setModeChoice({ mode: picked, provider, cwd });
            return null;
          }}
        />
        <span className="spacer" />
        {canAttach && (
          <>
            <IconButton
              className="attach"
              aria-label="Attach files"
              title="Attach files or photos (or drop or paste them)"
              onClick={() => picker.current?.click()}
            >
              <Icon name="paperclip" />
            </IconButton>
            {/* No accept filter: a phone offers its photo library and camera with the files. */}
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                staged.add(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
          </>
        )}
        <MicButton dictation={dictation} />
        <Pressable
          className="send"
          aria-label="Send"
          title={
            !folder
              ? "Pick a folder before sending"
              : draft
                ? "Send (Ctrl+Enter)"
                : autoOn && !shownPick
                  ? "Pick the model, then send (Enter)"
                  : "Send (Enter)"
          }
          disabled={sendAction.kind === "disabled"}
          onClick={() => void send()}
        >
          <Icon name="arrowUp" />
        </Pressable>
      </div>
      {canAttach && provider === "acp" && hasImages && (
        <p className="home-file-note faint" role="status">
          An ACP agent gets images as images only if it says it takes them; otherwise it gets their file paths.
        </p>
      )}
      {dropping && (
        <div className="drop-hint" aria-hidden="true">
          Drop to attach
        </div>
      )}
      {open === "folder" && (
        <div ref={folderPop} className="pop home-pop" role="listbox" aria-label="Folders">
          {bypassWaits && (
            <p className="pop-f faint" role="status">
              Bypass holds for one folder: pick it here, then choose Bypass again.
            </p>
          )}
          <form
            className="pop-in"
            onSubmit={(e) => {
              e.preventDefault();
              const pick = folderList[Math.min(active, folderList.length - 1)];
              const path = typed.trim();
              if (!pick) {
                // The daemon resolves relative paths against its own folder
                // and does not expand ~, so only full paths are accepted.
                if (path) setError(`Use a full path on ${env}, starting with /`);
                return;
              }
              choose(pick);
            }}
          >
            <Icon name="search" />
            <input
              value={typed}
              onChange={(e) => {
                setTyped(e.target.value);
                setActive(0);
              }}
              placeholder={`Filter, or a full path on ${env}`}
              aria-label="Folder path"
              aria-activedescendant={folderList.length ? `home-folder-${Math.min(active, folderList.length - 1)}` : undefined}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setOpen(null);
                  box.current?.focus();
                } else if (e.key === "Tab" && !e.shiftKey && folderList[Math.min(active, folderList.length - 1)]?.kind === "dir") {
                  // Tab goes into the folder, like a shell does.
                  e.preventDefault();
                  const pick = folderList[Math.min(active, folderList.length - 1)];
                  if (pick.kind === "dir") {
                    setTyped(`${pick.path}/`);
                    setActive(0);
                  }
                } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  const step = e.key === "ArrowDown" ? 1 : -1;
                  setActive((i) => (folderList.length ? (i + step + folderList.length) % folderList.length : 0));
                }
              }}
              autoFocus
            />
            {browse && (
              <IconButton label="Browse folders" size="small" onClick={() => setOpen("browse")}>
                <Icon name="folder" />
              </IconButton>
            )}
          </form>
          {folderList.map((c, i) => {
            const picked = c.kind === "chat" ? chat : !chat && c.path === folder?.path;
            const first = c.kind === "recent" && (i === 0 || folderList[i - 1].kind !== "recent");
            const firstDir = c.kind === "dir" && (i === 0 || folderList[i - 1].kind !== "dir");
            return (
              <Fragment key={c.kind === "chat" ? "chat" : `${c.kind}:${c.path}`}>
                {first && <div className="pop-h">Recent</div>}
                {firstDir && <div className="pop-h">On {env}</div>}
                <Pressable
                  id={`home-folder-${i}`}
                  role="option"
                  aria-selected={picked}
                  className={`pop-o${i === Math.min(active, folderList.length - 1) ? " active" : ""}`}
                  title={c.kind === "chat" ? undefined : c.path}
                  onPointerMove={() => i !== active && setActive(i)}
                  onClick={() => choose(c)}
                >
                  <Icon name={c.kind === "chat" ? "chat" : "folder"} />
                  <span className="pop-l">
                    {c.kind === "chat" ? "No folder" : c.kind === "path" ? `Use ${basename(c.path)}` : basename(c.path)}
                  </span>
                  <span className={c.kind === "chat" ? "r faint" : "r mono faint"}>
                    {c.kind === "chat" ? "a new empty folder for this chat" : shortPath(c.path)}
                  </span>
                  {picked && <Icon name="check" className="ok" />}
                </Pressable>
              </Fragment>
            );
          })}
          {listing.error && typed.trim().startsWith("/") && (
            <p className="pop-f faint" role="status">
              {listing.error}
            </p>
          )}
        </div>
      )}
      {open === "browse" && browse && (
        <FolderBrowser
          browse={browse}
          env={env}
          start={folder && !folder.chat ? folder.path : null}
          onBack={() => setOpen("folder")}
          onUse={(path) => {
            pickFolder({ path, branch: null });
            setOpen(null);
            box.current?.focus();
          }}
        />
      )}
    </div>
  );
  const problem = (
    <>
      {(error ?? dictation.error) && (
        <p className="home-err" role="status">
          {error ?? visible(dictation.error!)}
          {!error && <InstallOffer dictation={dictation} />}
        </p>
      )}
    </>
  );
  if (compact) {
    return (
      <div className="home-box">
        {composer}
        {problem}
      </div>
    );
  }

  return (
    <div className="home">
      <div className="home-in">
        <span className="home-mark">
          <Logo />
        </span>
        {draft ? (
          <h1 className="home-h">
            Continue in a new thread
            <span>
              Brief from {visible(draft.title)}
              {draft.cwd ? ` in ${basename(draft.cwd)}` : ""}, written by the agent: check it, edit anything, then
              Send. The old thread stays as it is until then.
            </span>
          </h1>
        ) : (
          <h1 className="home-h">
            What should an agent work on?
            <span>It starts in the folder below. You can close the app, it keeps running on {env}.</span>
          </h1>
        )}
        {composer}
        {draft && (
          <div className="home-cont">
            <span>
              From {visible(draft.title)}. Ctrl+Enter or the arrow sends. Folder, model and mode carried over
              {draft.branch ? `; it works on ${draft.branch} in the same folder` : ""}.
            </span>
            {draft.was && (
              <span className="home-was">
                It ran in {modeLabel(draft.provider, draft.was)}: this one starts in {modeLabel(draft.provider, draft.mode)}.
                Pick {modeLabel(draft.provider, draft.was)} again to use it.
              </span>
            )}
            <span className="spacer" />
            <Button variant="quiet" onClick={onDiscard}>
              Discard
            </Button>
          </div>
        )}
        {problem}
        {!draft && recent.length > 0 && (
          <section className="home-rec" aria-label="Recent threads">
            <div className="home-rec-h">
              Recent<span className="spacer" />
              <span className="faint">Ctrl K to search all</span>
            </div>
            {recent.slice(0, 6).map(({ pane, ws, where }) => {
              return (
                <Pressable
                  key={pane.id}
                  className={`ag flat ${activity(pane)}`}
                  onClick={() => onOpen(ws, pane.id)}
                >
                  <Avatar pane={pane} label={providerName(pane.agent!.provider)} />
                  <span className="home-t">{titleOf(pane)}</span>
                  {where && <span className="home-w mono">{where}</span>}
                </Pressable>
              );
            })}
          </section>
        )}
      </div>
    </div>
  );
}
