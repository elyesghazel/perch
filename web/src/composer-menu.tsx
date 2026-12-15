// The composer's completion menu: `@` names profiles (#36) and files in the
// agent's folder, `/` as the first word lists the agent's commands (#82).
// Everything in it comes from the daemon, the agent or the agent's folder:
// shown as text, inserted as text.

import { Fragment, useEffect, useRef, useState } from "react";
import {
  commandSuggestions,
  MENU_SIZE,
  pathAt,
  replaceWord,
  type SlashCommand,
  slashAt,
} from "./completions";
import { agentSuggestions, complete, pointAt, type Profile, type Running, suggestions, without } from "./mentions";
import { Icon, ProviderMark } from "./icons";
import { folderName, petRows, type PetRow, sectionStarts, type Section, shortPath, standing, type DotTone } from "./mention-rows";
import { Avatar, type RoomHost } from "./rooms";
import { visible } from "./visible";
import { Pressable, Tag } from "./ui";

export interface ComposerSources {
  /** Profiles to mention (#36); undefined where none can be. */
  room?: RoomHost;
  /** The pane the composer writes to. */
  pane?: number;
  /** The agent's slash commands, or null when the daemon didn't list them. */
  commands?: () => Promise<SlashCommand[] | null>;
  /** What the commands belong to where it can change under the box (the
   * start screen's provider and folder, #122). */
  scope?: string;
  /** Files and folders in the agent's folder that fit a query. */
  files?: (query: string) => Promise<string[] | null>;
  /** The agent's folder: paths in the menu read from it. */
  folder?: string | null;
}

type Item =
  | { kind: "profile"; key: string; profile: Profile; row: PetRow }
  | { kind: "agent"; key: string; agent: Running }
  | { kind: "new-profile"; key: string }
  | { kind: "command"; key: string; command: SlashCommand }
  | { kind: "file"; key: string; path: string };

/** Wait this long after the last key before searching files. */
const FILE_DELAY = 120;

/** The state of the menu for the composer's text and caret. */
export function useComposerMenu(
  sources: ComposerSources,
  text: string,
  caret: number,
  apply: (text: string, caret: number) => void,
) {
  const slash = sources.commands ? slashAt(text, caret) : null;
  const at = sources.room || sources.files ? pathAt(text, caret) : null;
  const word = slash ?? at;
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [commands, setCommands] = useState<SlashCommand[]>([]);
  const [files, setFiles] = useState<{ query: string; paths: string[] }>({ query: "", paths: [] });
  const [picked, setPicked] = useState(0);
  const [closed, setClosed] = useState<string | null>(null);
  const sourcesRef = useRef(sources);
  sourcesRef.current = sources;
  const slashOpen = slash !== null;
  const atOpen = at !== null;
  // Read again each time a word is started, so new profiles and commands
  // (a plugin installed meanwhile) show up.
  const scope = sources.scope;
  useEffect(() => setCommands([]), [scope]);
  useEffect(() => {
    if (!slashOpen) return;
    let current = true;
    void sourcesRef.current.commands?.().then((list) => current && setCommands(list ?? []));
    return () => {
      current = false;
    };
  }, [slashOpen, scope]);
  useEffect(() => {
    if (!atOpen) return;
    let current = true;
    void sourcesRef.current.room?.profiles().then((list) => current && setProfiles(list));
    return () => {
      current = false;
    };
  }, [atOpen]);
  const fileQuery = at?.query ?? null;
  useEffect(() => {
    if (fileQuery === null || !sourcesRef.current.files) return;
    let current = true;
    const timer = setTimeout(() => {
      void sourcesRef.current.files?.(fileQuery).then((paths) => {
        if (current) setFiles({ query: fileQuery, paths: paths ?? [] });
      });
    }, FILE_DELAY);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [fileQuery]);
  useEffect(() => {
    if (!word) setClosed(null);
  }, [word]);
  useEffect(() => setPicked(0), [word?.query]);

  let items: Item[] = [];
  const closedHere = word && closed === `${slash ? "/" : "@"}${word.start}`;
  if (slash && !closedHere) {
    items = commandSuggestions(commands, slash.query).map((command) => ({
      kind: "command",
      key: `/${command.name}`,
      command,
    }));
    // A command typed out in full leaves Enter to send it.
    if (items.length === 1 && commands.some((c) => c.name === slash.query)) items = [];
  } else if (at && !closedHere) {
    const named = /^[a-z0-9-]*$/.test(at.query) ? suggestions(profiles, at.query) : [];
    const members = sources.room && sources.pane !== undefined ? sources.room.members(sources.pane) : [];
    const people: Item[] = petRows(named, members, Date.now()).map((row) => ({
      kind: "profile",
      key: `@${row.profile.handle}`,
      profile: row.profile,
      row,
    }));
    // Paths answer an older query until the new answer is in: keep them only
    // while they still fit.
    const q = at.query.toLowerCase();
    const paths = files.paths.filter((p) => files.query === at.query || p.toLowerCase().includes(q));
    const found: Item[] = paths.map((path) => ({ kind: "file", key: `#${path}`, path }));
    const running = sources.room && sources.pane !== undefined ? sources.room.agents(sources.pane) : [];
    const agents: Item[] = agentSuggestions(running, q).map((agent) => ({
      kind: "agent",
      key: `pane ${agent.pane}`,
      agent,
    }));
    // Room for "New profile" below: after a bare `@`, or under other matches,
    // never alone under a word, so Enter on an unknown name still sends.
    const create = sources.room?.create ? 1 : 0;
    items = [...people, ...agents, ...found].slice(0, MENU_SIZE - create);
    const exact =
      items.length === 1 &&
      ((items[0]!.kind === "profile" && items[0]!.profile.handle === at.query) ||
        (items[0]!.kind === "file" && items[0]!.path === at.query));
    if (exact) items = [];
    else if (create && (items.length > 0 || at.query === "")) items.push({ kind: "new-profile", key: "new-profile" });
  }
  const index = Math.min(picked, Math.max(0, items.length - 1));

  function accept(item: Item) {
    if (!word) return;
    if (item.kind === "new-profile") {
      const done = without(text, word.start, caret);
      apply(done.text, done.caret);
      sources.room?.create?.();
      return;
    }
    const done =
      item.kind === "profile"
        ? complete(text, word.start, caret, item.profile.handle)
        : item.kind === "agent"
          ? pointAt(text, word.start, caret, item.agent.pane)
        : item.kind === "command"
          ? replaceWord(text, word.start, caret, `/${item.command.name}`)
          : replaceWord(text, word.start, caret, `@${item.path}`);
    apply(done.text, done.caret);
  }
  /** True when the menu took the key. */
  function key(event: React.KeyboardEvent): boolean {
    if (!items.length || event.nativeEvent.isComposing) return false;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      setPicked((index + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length);
    } else if ((event.key === "Enter" && !event.shiftKey) || (event.key === "Tab" && !event.shiftKey)) {
      accept(items[index]!);
    } else if (event.key === "Escape") {
      setClosed(`${slash ? "/" : "@"}${word!.start}`);
    } else {
      return false;
    }
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
  return { items, index, accept, key, label: slash ? "Commands" : "Mentions", folder: folderName(sources.folder) };
}

const SECTION_TITLE: Record<Section, string> = { pets: "Pets", threads: "Threads", files: "Files" };

function sectionOf(item: Item): Section | null {
  return item.kind === "profile" ? "pets" : item.kind === "agent" ? "threads" : item.kind === "file" ? "files" : null;
}

/** A small state dot in the corner of what it marks. */
function Dot({ tone }: { tone: DotTone }) {
  return <i className={`menu-dot ${tone}`} aria-hidden="true" />;
}

function PetLine({ row }: { row: PetRow }) {
  const { profile } = row;
  return (
    <>
      <span className="menu-lead">
        <Avatar profile={profile} />
        {row.inThread && <Dot tone={row.standing.tone} />}
      </span>
      <span className="menu-main">
        <span className="menu-first">
          <span className="strong">{visible(profile.name)}</span>
          <span className="faint">@{profile.handle}</span>
        </span>
        <span className="menu-sub faint">
          {[profile.role && visible(profile.role), row.when, row.last && `last: \u201c${visible(row.last)}\u201d`]
            .filter(Boolean)
            .join(" \u00b7 ")}
        </span>
      </span>
      {row.model && (
        <span className="menu-tag">
          <Tag icon={row.provider && row.provider !== "claude" ? <ProviderMark provider={row.provider} /> : undefined}>
            {visible(row.model)}
          </Tag>
        </span>
      )}
    </>
  );
}

function ThreadLine({ agent }: { agent: Running }) {
  const state = standing(agent.mood ?? "sleep", agent.finishedMs);
  return (
    <>
      <span className="menu-lead">
        <Icon name="term" />
        <Dot tone={state.tone} />
      </span>
      <span className="menu-main">
        <span className="menu-first">
          <span className="strong">{visible(agent.title)}</span>
          <span className="faint">pane {agent.pane}</span>
        </span>
        <span className="menu-sub faint">{[state.word, agent.model && visible(agent.model)].filter(Boolean).join(" \u00b7 ")}</span>
      </span>
    </>
  );
}

function FileLine({ path }: { path: string }) {
  const { name, dir } = shortPath(path);
  return (
    <span className="menu-path" title={visible(path)}>
      <span className="menu-file">{visible(name)}</span>
      {dir && <span className="faint menu-dir">{visible(dir)}</span>}
    </span>
  );
}

export function ComposerMenu({ menu }: { menu: ReturnType<typeof useComposerMenu> }) {
  if (!menu.items.length) return null;
  const mention = menu.label === "Mentions";
  const starts = new Map(sectionStarts(menu.items.map(sectionOf)).map((s) => [s.at, s.section]));
  const create = menu.items.find((i) => i.kind === "new-profile");
  return (
    <ul className={`mention-menu${mention ? " is-sections" : ""}`} role="listbox" aria-label={menu.label}>
      {menu.items.map((item, i) => {
        if (item.kind === "new-profile") return null;
        const section = starts.get(i);
        return (
          <Fragment key={item.key}>
            {mention && section && (
              <li role="presentation" className="menu-head">
                <span>{SECTION_TITLE[section]}</span>
                {section === "pets" && <span className="faint">in this thread</span>}
                {section === "files" && menu.folder && <span className="faint menu-folder">{visible(menu.folder)}</span>}
              </li>
            )}
            <li role="option" aria-selected={i === menu.index}>
              <Pressable
                tabIndex={-1}
                // The box keeps its focus.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => menu.accept(item)}
              >
                {item.kind === "profile" && <PetLine row={item.row} />}
                {item.kind === "agent" && <ThreadLine agent={item.agent} />}
                {item.kind === "command" && (
                  <>
                    <span className="strong menu-name">/{item.command.name}</span>
                    <span className="faint">{visible(item.command.description || item.command.hint)}</span>
                  </>
                )}
                {item.kind === "file" && <FileLine path={item.path} />}
              </Pressable>
            </li>
          </Fragment>
        );
      })}
      {mention &&
        (create ? (
          <li
            role="option"
            aria-selected={menu.items.indexOf(create) === menu.index}
            className="menu-foot"
          >
            <span className="faint menu-keys">{"\u2191\u2193 choose \u00b7 \u21b5 insert"}</span>
            <Pressable tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => menu.accept(create)}>
              <Icon name="plus" />
              <span>New pet</span>
            </Pressable>
          </li>
        ) : (
          <li role="presentation" className="menu-foot">
            <span className="faint menu-keys">{"\u2191\u2193 choose \u00b7 \u21b5 insert"}</span>
          </li>
        ))}
    </ul>
  );
}
