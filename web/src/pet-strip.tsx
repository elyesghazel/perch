// The thread header's pets (pets): each pet in the thread with its state, and
// "Add pet", which types `@handle` into the composer the way a mention starts.

import { Avatar } from "./rooms";
import { MOOD_LABEL, type Pet, pickerPets, type ThreadPet } from "./pets";
import { Icon } from "./icons";
import { MachinePill, MenuButton, MenuItem, MenuLabel, MenuNote, MenuSeparator } from "./ui";
import { visible } from "./visible";

export function PetStrip({
  pets,
  all,
  onOpen,
  onAdd,
  onManage,
}: {
  /** The pets in this thread. */
  pets: ThreadPet[];
  /** Every pet there is, for "Add pet". */
  all: Pet[];
  onOpen(pane: number): void;
  onAdd(handle: string): void;
  /** Opens the Pets page; absent with a daemon that cannot edit pets. */
  onManage?: () => void;
}) {
  const choices = pickerPets(
    all,
    pets.map((p) => p.pet.handle),
  );
  return (
    <div className="pet-strip" aria-label="Pets in this thread" role="group">
      <span className="pet-chips">
        {pets.map(({ pet, pane, mood }) => (
        <MachinePill
          key={pet.handle}
          className={`pet-chip ${mood}`}
          dot={<Avatar profile={pet} mood={mood} still={false} />}
          name={visible(pet.name)}
          note={MOOD_LABEL[mood]}
          title={`Open @${visible(pet.handle)}`}
          onClick={() => onOpen(pane)}
        />
        ))}
      </span>
      <MenuButton
        label="Add pet"
        chip
        className="pet-add"
        content={
          <>
            <Icon name="plus" />
            {pets.length ? "Add" : "Add pet"}
          </>
        }
      >
        {(close) => (
          <>
            <MenuLabel>Bring a pet into this thread</MenuLabel>
            {choices.map((pet) => (
              <MenuItem
                key={pet.handle}
                icon={<Avatar profile={pet} />}
                note={pet.role ? visible(pet.role) : `@${visible(pet.handle)}`}
                onClick={() => {
                  close();
                  onAdd(pet.handle);
                }}
              >
                {visible(pet.name)}
              </MenuItem>
            ))}
            {!choices.length && <MenuNote>{all.length ? "Every pet is in this thread." : "No pets yet."}</MenuNote>}
            {onManage && (
              <>
                <MenuSeparator />
                <MenuItem
                  icon={<Icon name="users" />}
                  onClick={() => {
                    close();
                    onManage();
                  }}
                >
                  {all.length ? "Manage pets" : "Make a pet"}
                </MenuItem>
              </>
            )}
            <MenuNote>Pets run on Claude or Codex. Type @ on a new line to ask one.</MenuNote>
          </>
        )}
      </MenuButton>
    </div>
  );
}

/** A thread's pets, small, in its row (pets). */
export function ThreadPets({ list, max = 3 }: { list: ThreadPet[]; max?: number }) {
  if (!list.length) return null;
  const names = list.map((p) => `${visible(p.pet.name)} ${MOOD_LABEL[p.mood]}`).join(", ");
  // One waiting on the user is never cut off behind "+n".
  const shown = [...list.filter((p) => p.mood === "need"), ...list.filter((p) => p.mood !== "need")];
  return (
    <span className="thread-pets" role="img" aria-label={`Pets: ${names}`} title={names}>
      {shown.slice(0, max).map((p) => (
        <Avatar key={p.pet.handle} profile={p.pet} mood={p.mood} still={false} />
      ))}
      {list.length > max && <span className="thread-pets-more">+{list.length - max}</span>}
    </span>
  );
}

