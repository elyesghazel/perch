// Pets (pets): the profiles a thread can bring in, drawn as birds. Cards
// list them with what they may do and where they are now; a pet is made from
// a bird's template, a blank form or one sentence, and edited in its own
// view. The daemon writes each pet to a private file and checks every field.

import { useCallback, useEffect, useRef, useState } from "react";

import { BIRD_KINDS, type BirdKind, type PetMood } from "./birds";
import { Dismiss } from "./dismiss";
import { Icon, ProviderMark } from "./icons";
import { profilesOf } from "./mentions";
import { PetSprite } from "./pet-sprite";
import {
  BIRD_ROLES,
  birdOf,
  mayLabel,
  mayOf,
  type May,
  type Pet,
  petFromSentence,
  petOf,
  READ_ONLY_TOOLS,
  templateForm,
} from "./pets";
import { ModelPicker } from "./model-picker";
import type { Account } from "./model-choice";
import { petAccounts, petModelChoice, petPick, emptyForm, fieldsFrom, fieldsOf, formOf, HANDLE, handleFrom, type ProfileFields, type ProfileForm, toolList } from "./profiles";
import { providerName } from "./provider-hint";
import type { ReplyResult, Request } from "./protocol";
import { Button, Card, Chip, EmptyState, ErrorText, Field, Input, Loading, RowButton, Segmented, Textarea } from "./ui";
import { visible } from "./visible";

type Ask = (req: Request) => Promise<ReplyResult>;

function failure(result: ReplyResult): string | null {
  if ("Err" in result) return result.Err;
  const value = result.Ok as { ok?: boolean; error?: string };
  return value?.ok === true ? null : (value?.error ?? "perch did not answer");
}

/** A pet with its file's fields, as a card shows it. */
interface Listed {
  pet: Pet;
  fields: ProfileFields | null;
}

/** A thread a pet is in now. */
export interface PetThread {
  pane: number;
  title: string;
  mood: PetMood;
}

type Open = { create: true; form: ProfileForm } | { create: false; form: ProfileForm; rev: string; pet: Pet };

export interface PetsPageProps {
  request: Ask;
  live: boolean;
  /** The accounts the daemon offers; a pet's model list is its provider's. */
  accounts?: Account[];
  supported: boolean;
  /** Opened to make a pet (the composer's "New pet", an empty "Add pet"). */
  createNow: boolean;
  threadsOf(handle: string): PetThread[];
  openThread(pane: number): void;
  /** After a pet was made, changed or deleted. */
  changed(): void;
}

export function PetsPage({ request, live, accounts = [], supported, createNow, threadsOf, openThread, changed }: PetsPageProps) {
  const [pets, setPets] = useState<Listed[] | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [making, setMaking] = useState(createNow);
  const [error, setError] = useState<string | null>(null);
  const asked = useRef(request);
  asked.current = request;

  const readPet = useCallback(async (handle: string): Promise<{ fields: ProfileFields; rev: string } | { error: string }> => {
    const result = await asked.current({ op: "profile_get", handle });
    const failed = failure(result);
    const reply = failed ? null : (result as { Ok: { rev?: string } }).Ok;
    const fields = fieldsFrom(reply);
    if (!fields || typeof reply?.rev !== "string") return { error: failed ?? "perch did not return this pet" };
    return { fields, rev: reply.rev };
  }, []);

  const load = useCallback(async () => {
    const result = await asked.current({ op: "profiles" });
    const failed = failure(result);
    if (failed) return setError(failed);
    const list = profilesOf((result as { Ok: unknown }).Ok).map(petOf);
    const read = await Promise.all(list.map((p) => readPet(p.handle)));
    setPets(list.map((pet, i) => {
      const r = read[i];
      return { pet, fields: r && "fields" in r ? r.fields : null };
    }));
  }, [readPet]);

  useEffect(() => {
    if (live && supported) void load();
  }, [live, supported, load]);
  useEffect(() => {
    if (createNow) setMaking(true);
  }, [createNow]);

  if (!supported) {
    return (
      <div className="pets-page">
        <div className="pets">
          <h1>Pets</h1>
          <p className="muted">Update perch on this server to make and edit pets here.</p>
        </div>
      </div>
    );
  }

  async function edit(pet: Pet) {
    setError(null);
    const read = await readPet(pet.handle);
    if ("error" in read) return setError(read.error);
    setOpen({ create: false, form: formOf(pet.handle, read.fields), rev: read.rev, pet });
  }

  const taken = (pets ?? []).map((p) => p.pet.handle);
  function start(form: ProfileForm) {
    setMaking(false);
    setOpen({ create: true, form });
  }

  if (open) {
    return (
      <div className="pets-page">
        <div className="pets">
          <PetEditor
            key={open.create ? "new" : `${open.form.handle}:${open.rev}`}
            open={open}
            live={live}
            request={request}
            accounts={accounts}
            threads={open.create ? [] : threadsOf(open.form.handle)}
            openThread={openThread}
            onClose={() => setOpen(null)}
            onSaved={async (handle) => {
              changed();
              await load();
              const read = await readPet(handle);
              if ("fields" in read) {
                const listed = profilesOf(((await asked.current({ op: "profiles" })) as { Ok?: unknown }).Ok ?? null).map(petOf);
                const pet = listed.find((p) => p.handle === handle) ?? petOf({ handle, name: read.fields.name });
                setOpen({ create: false, form: formOf(handle, read.fields), rev: read.rev, pet });
              } else setOpen(null);
            }}
            onDeleted={async () => {
              setOpen(null);
              changed();
              await load();
            }}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="pets-page">
      <div className="pets">
        <header className="pets-head">
          <h1>Pets</h1>
          <span className="pets-note">Pets run on Claude or Codex</span>
          <span className="spacer" />
          <Button variant="primary" disabled={!live} onClick={() => setMaking((m) => !m)} aria-expanded={making}>
            <Icon name="plus" />
            New pet
          </Button>
        </header>
        <p className="muted pets-lead">
          Helpers you bring into a thread. Each pet is its own Claude or Codex session with its own instructions, model and tools.
          Start a line with @handle to ask one; a pet that starts its reply with another's @handle hands over.
        </p>
        <SentenceBar taken={taken} live={live} onPick={start} />
        {making && <Maker taken={taken} live={live} onPick={start} />}
        {!pets && !error && <Loading>Loading pets…</Loading>}
        {pets?.length === 0 && !making && (
          <EmptyState
            title="No pets yet"
            action={
              <Button disabled={!live} onClick={() => setMaking(true)}>
                Make your first pet
              </Button>
            }
          >
            An owl reviews, a woodpecker tests, a magpie looks for security holes.
          </EmptyState>
        )}
        {pets && pets.length > 0 && (
          <div className="pets-grid">
            {pets.map(({ pet, fields }) => (
              <PetCard
                key={pet.handle}
                pet={pet}
                fields={fields}
                threads={threadsOf(pet.handle)}
                openThread={openThread}
                onEdit={() => void edit(pet)}
                live={live}
              />
            ))}
          </div>
        )}
        {error && (
          <div className="remote-error dismissable" role="alert">
            <span>{visible(error)}</span>
            <Dismiss onClick={() => setError(null)} />
          </div>
        )}
      </div>
    </div>
  );
}

function PetCard({
  pet,
  fields,
  threads,
  openThread,
  onEdit,
  live,
}: {
  pet: Pet;
  fields: ProfileFields | null;
  threads: PetThread[];
  openThread(pane: number): void;
  onEdit(): void;
  live: boolean;
}) {
  const mood = threads.some((t) => t.mood === "need") ? "need" : threads.some((t) => t.mood === "work" || t.mood === "hot") ? "work" : "sleep";
  const about = fields ? firstSentence(fields.instructions) : "";
  const provider = pet.provider ?? fields?.provider ?? "claude";
  return (
    <Card className={`pet-card${mood === "need" ? " is-need" : ""}`} aria-label={`Pet ${pet.handle}`}>
      <div className="pet-card-head">
        <span className="pet-card-bird">
          <PetSprite bird={pet.bird} mood={mood} scale={3} picture={pet.picture ? { handle: pet.handle, tag: pet.picture } : null} label={pet.name} />
        </span>
        <span className="pet-card-name">
          <b>{visible(pet.name)}</b>
          <span className="faint mono">@{visible(pet.handle)}</span>
        </span>
      </div>
      {(pet.role || about) && (
        <p className="pet-card-about">
          {pet.role && <b>{visible(pet.role)}. </b>}
          {visible(about)}
        </p>
      )}
      <dl className="pet-facts">
        <dt>Runs on</dt>
        <dd className="pet-provider">
          <ProviderMark provider={provider} /> {providerName(provider)}
        </dd>
        <dt>Model</dt>
        <dd className="mono">{fields?.model ? visible(fields.model) : "default"}</dd>
        <dt>May</dt>
        <dd>{provider === "codex" ? "As its thread" : fields ? visible(mayLabel(fields.tools)) : "unknown"}</dd>
        <dt>Now</dt>
        <dd className={mood === "need" ? "pet-now need" : "pet-now"}>{nowLine(threads)}</dd>
      </dl>
      <div className="pet-card-foot">
        <span className="pet-threads">
          {threads.length === 0 && <span className="faint">In no thread</span>}
          {threads.map((t) => (
            <Chip key={t.pane} size="small" className="pet-thread" onClick={() => openThread(t.pane)} title={`Open ${visible(t.title)}`}>
              {visible(t.title)}
            </Chip>
          ))}
        </span>
        <Button size="small" variant="quiet" disabled={!live} onClick={onEdit}>
          Edit
        </Button>
      </div>
    </Card>
  );
}

/** The first sentence of a pet's instructions, for its card. */
function firstSentence(text: string): string {
  const line = text.trim().split(/\n/)[0] ?? "";
  const end = line.search(/[.!?](\s|$)/);
  const sentence = end < 0 ? line : line.slice(0, end + 1);
  return sentence.length > 120 ? `${sentence.slice(0, 117)}...` : sentence;
}

function nowLine(threads: PetThread[]): string {
  if (!threads.length) return "Asleep";
  const need = threads.filter((t) => t.mood === "need").length;
  if (need) return `Needs you in ${need} ${need === 1 ? "thread" : "threads"}`;
  const busy = threads.filter((t) => t.mood === "work" || t.mood === "hot").length;
  if (busy) return `Working in ${busy} of ${threads.length} ${threads.length === 1 ? "thread" : "threads"}`;
  return `Asleep in ${threads.length} ${threads.length === 1 ? "thread" : "threads"}`;
}

/** "Describe a new pet": one sentence, read by `petFromSentence`. */
function SentenceBar({ taken, live, onPick }: { taken: string[]; live: boolean; onPick(form: ProfileForm): void }) {
  const [sentence, setSentence] = useState("");
  const parsed = sentence.trim() ? petFromSentence(sentence) : null;
  const hint = !sentence.trim()
    ? null
    : parsed
      ? `${BIRD_ROLES[parsed.bird]}, ${parsed.bird}${parsed.model ? `, ${parsed.model}` : ""}${parsed.readOnly ? ", reads only" : ""}`
      : "Name a bird or a job: review, test, security, docs, research, quick.";
  return (
    <form
      className="pets-sentence"
      onSubmit={(e) => {
        e.preventDefault();
        if (!parsed) return;
        const form = templateForm(parsed.bird, taken);
        setSentence("");
        onPick({
          ...form,
          role: parsed.role,
          model: parsed.model,
          limit: parsed.readOnly || form.limit,
          tools: parsed.readOnly ? READ_ONLY_TOOLS.join(", ") : form.tools,
        });
      }}
    >
      <Icon name="plus" />
      <Input
        bare
        className="pets-sentence-in"
        aria-label="Describe a new pet"
        value={sentence}
        maxLength={200}
        placeholder="Describe a new pet: a reviewer that checks diffs, opus, read only"
        onChange={(e) => setSentence(e.target.value)}
      />
      {hint && (
        <span className={parsed ? "pets-sentence-hint" : "pets-sentence-hint faint"} role="status">
          {hint}
        </span>
      )}
      <Button type="submit" size="small" disabled={!live || !parsed}>
        Create
      </Button>
    </form>
  );
}

/** Making a pet: from a bird's template or a blank form. */
function Maker({ taken, live, onPick }: { taken: string[]; live: boolean; onPick(form: ProfileForm): void }) {
  return (
    <Card className="pets-maker" aria-label="New pet">
      <span className="set-t">Start from a bird</span>
      <div className="pets-templates">
        {BIRD_KINDS.map((bird) => (
          <RowButton key={bird} size="large" className="pet-template" disabled={!live} onClick={() => onPick(templateForm(bird, taken))}>
            <PetSprite bird={bird} mood="work" scale={2} still />
            <b>{BIRD_ROLES[bird]}</b>
            <span className="faint">{bird}</span>
          </RowButton>
        ))}
        <RowButton size="large" className="pet-template blank" disabled={!live} onClick={() => onPick({ ...emptyForm })}>
          <Icon name="plus" />
          <b>Blank</b>
          <span className="faint">your own</span>
        </RowButton>
      </div>
    </Card>
  );
}

/** What the "May" choice means for a Claude pet. */
function mayHint(may: May): string {
  if (may === "ask") return "Any tool; it asks you first, as every thread does.";
  return may === "pick" ? "Only these Claude tools, and no MCP servers." : "Read, Grep and Glob: it looks, it changes nothing.";
}

/** A Codex pet has no tool list: it works as a Codex thread of its thread. */
const CODEX_MAY =
  "Like a Codex thread of the thread it works in: that thread's mode and approvals, never more. Codex can't enforce a tool list; use Claude for one.";

const MAY_OPTIONS: { value: May; label: string }[] = [
  { value: "read", label: "Reads only" },
  { value: "ask", label: "Asks first" },
  { value: "pick", label: "Pick tools" },
];

function PetEditor({
  open,
  live,
  request,
  accounts,
  threads,
  openThread,
  onClose,
  onSaved,
  onDeleted,
}: {
  open: Open;
  live: boolean;
  request: Ask;
  accounts: Account[];
  threads: PetThread[];
  openThread(pane: number): void;
  onClose(): void;
  onSaved(handle: string): Promise<void>;
  onDeleted(): Promise<void>;
}) {
  const create = open.create;
  const [form, setForm] = useState(open.form);
  const [typed, setTyped] = useState(!create || open.form.handle !== "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => first.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, []);
  // A pet runs on the first account of its provider: the picker offers
  // each pet provider's, and a model of the other's moves the pet there.
  const offered = petAccounts(accounts);
  const account = offered.find((a) => a.provider === form.provider);
  const codex = form.provider === "codex";
  const set = (change: Partial<ProfileForm>) => setForm((f) => ({ ...f, ...change }));
  const ready = HANDLE.test(form.handle) && form.name.trim() !== "" && form.instructions.trim() !== "";
  const may: May = form.limit ? mayOf(toolList(form.tools)) : "ask";
  const shown = birdOf({ handle: form.handle || "pet", name: form.name, role: form.role, bird: form.bird });
  const pet = create ? null : open.pet;

  async function save() {
    if (!ready || busy) return;
    setBusy(true);
    const failed = failure(
      await request({
        op: "profile_save",
        handle: form.handle,
        profile: fieldsOf(form),
        create,
        rev: create ? undefined : open.rev,
      }),
    );
    setBusy(false);
    setError(failed);
    if (!failed) await onSaved(form.handle);
  }

  async function setPicture(file: File | null) {
    if (create) return;
    setBusy(true);
    setError(null);
    try {
      const data = file ? await squarePng(file) : null;
      const failed = failure(await request({ op: "profile_picture_set", handle: form.handle, rev: open.rev, data }));
      setError(failed);
      if (!failed) await onSaved(form.handle);
    } catch (e) {
      setError(e instanceof PictureError ? e.message : "That file is not a picture perch can read. Use a PNG, WebP or JPEG.");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (create) return;
    setBusy(true);
    const failed = failure(await request({ op: "profile_delete", handle: form.handle, rev: open.rev }));
    setBusy(false);
    if (failed) return setError(failed);
    await onDeleted();
  }

  return (
    <Card
      as="form"
      className="pet-editor"
      aria-label={create ? "New pet" : `Edit pet ${open.form.handle}`}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <header className="pet-editor-head">
        <Button variant="quiet" size="small" onClick={onClose}>
          <Icon name="back" />
          Pets
        </Button>
      </header>
      <div className="pet-editor-top">
        <span className="pet-editor-bird">
          <PetSprite bird={shown} mood="work" scale={4} plain picture={pet?.picture ? { handle: pet.handle, tag: pet.picture } : null} />
        </span>
        <span className="pet-editor-name">
          <h1>{create ? "New pet" : visible(form.name || open.form.name)}</h1>
          {!create && <span className="faint mono">@{visible(open.form.handle)}</span>}
          <span className="pets-note pet-provider" aria-label={`Runs on ${providerName(form.provider)}`}>
            <ProviderMark provider={form.provider} /> Runs on {providerName(form.provider)}
          </span>
        </span>
      </div>
      <div className="pet-editor-cols">
        <div className="prov-form">
          <Field label="Name">
            <Input
              ref={first}
              value={form.name}
              maxLength={80}
              placeholder="e.g. Hoot"
              onChange={(e) => set({ name: e.target.value, ...(typed ? {} : { handle: handleFrom(e.target.value) }) })}
            />
          </Field>
          <Field label="Handle" hint={create ? "Start a line with @handle to ask this pet." : "A pet keeps its handle."}>
            <Input
              className="mono"
              value={form.handle}
              maxLength={48}
              readOnly={!create}
              placeholder="hoot"
              spellCheck={false}
              autoCapitalize="none"
              onChange={(e) => {
                setTyped(true);
                set({ handle: e.target.value.toLowerCase() });
              }}
            />
          </Field>
          <Field label="Role" hint="A few words: what it is for.">
            <Input value={form.role} maxLength={40} placeholder="Reviewer" onChange={(e) => set({ role: e.target.value })} />
          </Field>
          <Field label="Model" hint={`Default: the default ${providerName(form.provider)} model. A model from the other list moves the pet there.`}>
            <ModelPicker
              noEffort
              below
              accounts={offered}
              preset={account?.preset ?? null}
              provider={form.provider}
              choice={petModelChoice(form.model)}
              onPick={async (choice, picked) => {
                set(petPick(form, choice, picked));
                return null;
              }}
            />
          </Field>
          {codex ? (
            <Field label="May" hint={form.limit ? `${CODEX_MAY} Saving removes this pet's tool list.` : CODEX_MAY}>
              <span className="muted">As its thread</span>
            </Field>
          ) : (
          <Field label="May" group hint={mayHint(may)}>
            <Segmented
              label="What this pet may do"
              value={may}
              options={MAY_OPTIONS}
              onChange={(v) =>
                set(
                  v === "ask"
                    ? { limit: false }
                    : v === "read"
                      ? { limit: true, tools: READ_ONLY_TOOLS.join(", ") }
                      : { limit: true, tools: may === "read" ? form.tools : form.tools || READ_ONLY_TOOLS.join(", ") },
                )
              }
            />
            {may === "pick" && (
              <Input
                className="mono"
                aria-label="Tools"
                value={form.tools}
                placeholder="Read, Grep, Glob, Edit (empty: none)"
                spellCheck={false}
                onChange={(e) => set({ tools: e.target.value })}
              />
            )}
          </Field>
          )}
          <Field label="Instructions">
            <Textarea rows={6} value={form.instructions} placeholder="Who this pet is and how it works." onChange={(e) => set({ instructions: e.target.value })} />
          </Field>
        </div>
        <div className="pet-editor-side">
          <Field label="Bird" group hint={form.bird ? undefined : `None picked: perch shows the ${shown}, chosen by role and name.`}>
            <div className="pet-birds" role="radiogroup" aria-label="Bird">
              {BIRD_KINDS.map((bird: BirdKind) => (
                <RowButton
                  key={bird}
                  role="radio"
                  aria-checked={shown === bird}
                  aria-label={bird}
                  title={bird}
                  selected={shown === bird}
                  className="pet-bird-pick"
                  onClick={() => set({ bird })}
                >
                  <PetSprite bird={bird} mood="work" scale={2} still />
                </RowButton>
              ))}
            </div>
          </Field>
          <Field
            label="Picture"
            group
            hint={create ? "Add a picture after the pet is made." : "A PNG, WebP or JPEG up to 1 MB, cut to a square. It shows instead of the bird."}
          >
            <span className="pet-pic-acts">
              <Button size="small" disabled={!live || create || busy} onClick={() => picker.current?.click()}>
                {pet?.picture ? "Change picture" : "Upload picture"}
              </Button>
              {pet?.picture && (
                <Button size="small" variant="quiet" disabled={!live || busy} onClick={() => void setPicture(null)}>
                  Use the bird
                </Button>
              )}
              <Input
                bare
                ref={picker}
                type="file"
                accept="image/png,image/webp,image/jpeg"
                hidden
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0] ?? null;
                  e.currentTarget.value = "";
                  if (file) void setPicture(file);
                }}
              />
            </span>
          </Field>
          {!create && (
            <Field label="In threads now" group>
              <span className="pet-threads">
                {threads.length === 0 && <span className="faint small">none</span>}
                {threads.map((t) => (
                  <Chip key={t.pane} size="small" className="pet-thread" onClick={() => openThread(t.pane)}>
                    {visible(t.title)}
                  </Chip>
                ))}
              </span>
            </Field>
          )}
        </div>
      </div>
      {!create && <p className="faint small">Open threads take changes at their pet's next start. A shorter tool list applies at once.</p>}
      <div className="mcp-actions">
        <Button type="submit" variant="primary" disabled={!live || !ready || busy}>
          {create ? "Make pet" : "Save"}
        </Button>
        <Button variant="quiet" onClick={onClose}>
          Cancel
        </Button>
        <span className="spacer" />
        {!create &&
          (removing ? (
            <>
              <Button variant="danger" disabled={!live || busy} onClick={() => void remove()}>
                Delete @{visible(form.handle)}
              </Button>
              <Button variant="quiet" onClick={() => setRemoving(false)}>
                Keep
              </Button>
            </>
          ) : (
            <Button variant="quiet" disabled={!live} onClick={() => setRemoving(true)}>
              Delete
            </Button>
          ))}
      </div>
      {form.handle !== "" && !HANDLE.test(form.handle) && <ErrorText>A handle starts with a letter and uses a-z, 0-9 and -.</ErrorText>}
      {error && (
        <div className="remote-error dismissable" role="alert">
          <span>{visible(error)}</span>
          <Dismiss onClick={() => setError(null)} />
        </div>
      )}
    </Card>
  );
}

const PICTURE_TYPES = ["image/png", "image/webp", "image/jpeg"];
const MAX_PICTURE = 1 << 20;

class PictureError extends Error {}

/** `file` cut to its middle square and drawn at most 256 px wide, as a
 * base64 PNG: what the daemon stores. */
async function squarePng(file: File): Promise<string> {
  if (!PICTURE_TYPES.includes(file.type)) throw new PictureError("A picture is a PNG, WebP or JPEG.");
  if (file.size > MAX_PICTURE) throw new PictureError("A picture is at most 1 MB.");
  const image = await createImageBitmap(file);
  const side = Math.min(image.width, image.height);
  const out = Math.max(16, Math.min(256, side));
  const canvas = document.createElement("canvas");
  canvas.width = out;
  canvas.height = out;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, out, out);
  image.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("no png");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}
