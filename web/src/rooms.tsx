// Rooms (#36): the mentioned profiles' part of a thread. Names and replies
// are untrusted: text only.

import { ProviderMark } from "./icons";
import { Markdown } from "./md";
import type { BrokenProfile, Profile, Running } from "./mentions";
import { PetSprite } from "./pet-sprite";
import { handoffLine, type PetMood, petMood, petOf } from "./pets";
import { activity, activityLabel } from "./model";
import type { PaneId, PaneMeta } from "./protocol";
import { providerName } from "./provider-hint";
import { visible } from "./visible";
import { LinkButton, MachinePill } from "./ui";

export interface RoomHost {
  profiles(): Promise<Profile[]>;
  /** The profiles, and the files the daemon refuses to load. */
  known(): Promise<{ profiles: Profile[]; broken: BrokenProfile[] }>;
  /** One message to the named profiles of the thread; null, or why not. */
  say(pane: PaneId, handles: string[], text: string): Promise<string | null>;
  /** The open profile sessions of the thread in `pane`. */
  members(pane: PaneId): PaneMeta[];
  /** The other agents open on this daemon, for `@` (#120). */
  agents(pane: PaneId): Running[];
  /** Open the form for a new profile; undefined with a daemon that can't. */
  create?: () => void;
}

/** A pet's bird, or its own picture. */
/** A pet's bird or picture; without a mood it stands still and carries no state badge. */
export function Avatar({ profile, mood, scale = 1, still = true }: { profile: Profile; mood?: PetMood; scale?: 1 | 2 | 3; still?: boolean }) {
  const pet = petOf(profile);
  return (
    <PetSprite
      className="room-pet"
      bird={pet.bird}
      mood={mood ?? "work"}
      plain={!mood}
      scale={scale}
      still={still}
      picture={pet.picture ? { handle: pet.handle, tag: pet.picture } : null}
    />
  );
}

/** One pet handing over to another: who asked whom, and how many turns are left. */
export function RoomHandoff({ id, from, to, left, joined = false }: { id: number; from: Profile | null; to: Profile; left: number; joined?: boolean }) {
  return (
    <div className="room-handoff" data-event={id} role="note">
      {from && <Avatar profile={from} />}
      <span className="room-hand-arrow" aria-hidden="true">→</span>
      <Avatar profile={to} />
      <span className="faint small">{visible(handoffLine(from, to, left, joined))}</span>
    </div>
  );
}

/** The user's message to profiles, as the thread keeps it. */
export function RoomAsk({ id, text, to }: { id: number; text: string; to: Profile[] }) {
  return (
    <div className="room-ask" data-event={id}>
      <div className="msg user">{visible(text)}</div>
      <span className="faint room-to">to {to.map((p) => `@${p.handle}`).join(", ")}</span>
    </div>
  );
}

export function RoomReply({
  id,
  from,
  text,
  failed,
  open,
  note,
}: {
  id: number;
  /** null: the thread's main agent, which has no profile. */
  from: Profile | null;
  text: string;
  failed: boolean;
  /** Absent once the profile's pane is closed. */
  open?: () => void;
  /** A word after the name: "handed over". */
  note?: string;
}) {
  return (
    <div className={`room-reply${failed ? " failed" : ""}`} data-event={id}>
      <div className="room-who">
        {from ? (
          <>
            <Avatar profile={from} scale={2} />
            <span className="strong">{visible(from.name)}</span>
            <span className="faint">@{visible(from.handle)}</span>
            {from.provider && (
              <span className="side-sub-mark" role="img" aria-label={`Runs on ${providerName(from.provider)}`} title={providerName(from.provider)}>
                <ProviderMark provider={from.provider} />
              </span>
            )}
            {from.role && <span className="room-role">{visible(from.role)}</span>}
          </>
        ) : (
          <span className="strong">Main agent</span>
        )}
        {note && <span className="faint">{note}</span>}
        {failed && <span className="faint">turn failed</span>}
        <span className="spacer" />
        {open && (
          <LinkButton onClick={open}>
            Open
          </LinkButton>
        )}
      </div>
      <div className="msg assistant md">
        <Markdown text={visible(text)} />
      </div>
    </div>
  );
}

/** The members at work or waiting for you, under the thread. */
export function RoomStatus({ members, open }: { members: PaneMeta[]; open(pane: PaneId): void }) {
  const active = members.filter((m) => m.agent && (m.agent.busy || m.agent.pending.length > 0));
  if (!active.length) return null;
  return (
    <div className="room-status" role="status">
      {active.map((m) => (
        <MachinePill
          key={m.id}
          className="room-member"
          dot={<Avatar profile={m.agent!.profile!} mood={petMood(m.agent)} still={false} />}
          name={`@${visible(m.agent!.profile!.handle)}`}
          note={activityLabel[activity(m)]}
          onClick={() => open(m.id)}
        />
      ))}
    </div>
  );
}
