// Settings, Profiles (#120): the personas a thread can mention. The daemon
// writes each one to a private file and checks every field.

import { useCallback, useEffect, useRef, useState } from "react";

import { Dismiss } from "./dismiss";
import { type Profile, profilesOf } from "./mentions";
import { emptyForm, fieldsFrom, fieldsOf, formOf, HANDLE, handleFrom, type ProfileForm } from "./profiles";
import type { ReplyResult, Request } from "./protocol";
import { Avatar } from "./rooms";
import { Button, Card, Checkbox, Input, Textarea, ErrorText, Loading } from "./ui";
import { visible } from "./visible";

type Ask = (req: Request) => Promise<ReplyResult>;

function failure(result: ReplyResult): string | null {
  if ("Err" in result) return result.Err;
  const value = result.Ok as { ok?: boolean; error?: string };
  return value?.ok === true ? null : (value?.error ?? "perch did not answer");
}

/** The form open in the section: a new profile, or the one being edited. */
type Open = { create: true; form: ProfileForm } | { create: false; form: ProfileForm; rev: string };
type Confirmation = { handle: string; rev: string };

export function ProfilesSettings({
  request,
  live,
  supported,
  createNow,
}: {
  request: Ask;
  live: boolean;
  supported: boolean;
  /** Opened to make a profile (Rooms +, "New profile" in the composer). */
  createNow: boolean;
}) {
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  const [open, setOpen] = useState<Open | null>(createNow ? { create: true, form: emptyForm } : null);
  const [removing, setRemoving] = useState<Confirmation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const asked = useRef(request);
  asked.current = request;
  const load = useCallback(async () => {
    const result = await asked.current({ op: "profiles" });
    const failed = failure(result);
    if (failed) return setError(failed);
    setProfiles(profilesOf((result as { Ok: unknown }).Ok));
  }, []);
  useEffect(() => {
    if (live && supported) void load();
  }, [live, supported, load]);

  if (!supported) return <p className="muted small">Update perch on this server to edit profiles here.</p>;

  async function readProfile(handle: string) {
    setError(null);
    const result = await asked.current({ op: "profile_get", handle });
    const failed = failure(result);
    const reply = failed ? null : (result as { Ok: { rev?: string } }).Ok;
    const fields = fieldsFrom(reply);
    if (!fields || typeof reply?.rev !== "string") {
      setError(failed ?? "perch did not return this profile");
      return null;
    }
    return { fields, rev: reply.rev };
  }

  async function edit(handle: string) {
    const profile = await readProfile(handle);
    if (profile) setOpen({ create: false, form: formOf(handle, profile.fields), rev: profile.rev });
  }

  async function confirmRemove(handle: string) {
    const profile = await readProfile(handle);
    if (profile) setRemoving({ handle, rev: profile.rev });
  }

  async function remove({ handle, rev }: Confirmation) {
    const failed = failure(await asked.current({ op: "profile_delete", handle, rev }));
    setError(failed);
    setRemoving(null);
    if (!failed && open?.form.handle === handle) setOpen(null);
    await load();
  }

  return (
    <div className="prov">
      <p className="muted small">
        A profile is a named Claude persona. Start a line with @handle in a thread to bring it into
        the room. Profiles on other providers come later.
      </p>
      {!profiles && !error && <Loading>Loading profiles…</Loading>}
      {profiles?.length === 0 && <p className="faint small">No profiles yet.</p>}
      {profiles?.map((p) => (
        <Card key={p.handle} className="prov-card" aria-label={`Profile ${p.handle}`}>
          <div className="prov-head">
            <Avatar profile={p} />
            <span className="prov-title">
              <b>{visible(p.name)}</b>
              <span className="faint mono">@{p.handle}</span>
            </span>
            {removing?.handle === p.handle ? (
              <>
                <Button disabled={!live} onClick={() => void remove(removing)}>
                  Delete @{p.handle}
                </Button>
                <Button variant="quiet" onClick={() => setRemoving(null)}>
                  Keep
                </Button>
              </>
            ) : (
              <>
                <Button disabled={!live} onClick={() => void edit(p.handle)}>
                  Edit
                </Button>
                <Button variant="quiet" disabled={!live} onClick={() => void confirmRemove(p.handle)}>
                  Delete
                </Button>
              </>
            )}
          </div>
          {removing?.handle === p.handle && (
            <p className="muted small">Its open sessions run until they stop and then do not start again.</p>
          )}
        </Card>
      ))}
      {open ? (
        <Editor
          key={open.create ? "new" : `${open.form.handle}:${open.rev}`}
          create={open.create}
          initial={open.form}
          live={live}
          onCancel={() => setOpen(null)}
          onSave={async (form) => {
            const handle = form.handle;
            const failed = failure(
              await asked.current({
                op: "profile_save",
                handle,
                profile: fieldsOf(form),
                create: open.create,
                rev: open.create ? undefined : open.rev,
              }),
            );
            if (!failed) {
              setOpen(null);
              setError(null);
              await load();
            }
            return failed;
          }}
        />
      ) : (
        <div>
          <Button disabled={!live} onClick={() => setOpen({ create: true, form: emptyForm })}>
            New profile
          </Button>
        </div>
      )}
      {error && (
        <div className="remote-error dismissable" role="alert">
          <span>{visible(error)}</span>
          <Dismiss onClick={() => setError(null)} />
        </div>
      )}
    </div>
  );
}

function Editor({
  create,
  initial,
  live,
  onSave,
  onCancel,
}: {
  create: boolean;
  initial: ProfileForm;
  live: boolean;
  onSave(form: ProfileForm): Promise<string | null>;
  onCancel(): void;
}) {
  const [form, setForm] = useState(initial);
  // The handle follows the name until it is typed itself.
  const [typed, setTyped] = useState(!create);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLFormElement>(null);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // After the dialog has taken its own focus and scrolled to the section.
    const frame = requestAnimationFrame(() => {
      first.current?.focus({ preventScroll: true });
      box.current?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const set = (change: Partial<ProfileForm>) => setForm((f) => ({ ...f, ...change }));
  const ready = HANDLE.test(form.handle) && form.name.trim() !== "" && form.instructions.trim() !== "";
  return (
    <Card
      as="form"
      ref={box}
      className="prov-card profile-form"
      aria-label={create ? "New profile" : `Edit profile ${initial.handle}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready || busy) return;
        setBusy(true);
        void onSave(form).then((failed) => {
          setBusy(false);
          setError(failed);
        });
      }}
    >
      <span className="set-t">{create ? "New profile" : `Edit @${initial.handle}`}</span>
      <div className="prov-form">
        <label>
          <span>Name</span>
          <Input
            ref={first}
            value={form.name}
            maxLength={80}
            placeholder="e.g. Reviewer"
            onChange={(e) =>
              set({ name: e.target.value, ...(typed ? {} : { handle: handleFrom(e.target.value) }) })
            }
          />
        </label>
        <label>
          <span>Handle</span>
          <Input
            className="mono"
            value={form.handle}
            maxLength={48}
            readOnly={!create}
            placeholder="reviewer"
            spellCheck={false}
            autoCapitalize="none"
            onChange={(e) => {
              setTyped(true);
              set({ handle: e.target.value.toLowerCase() });
            }}
          />
        </label>
        <label>
          <span>Avatar</span>
          <Input
            value={form.avatar}
            maxLength={16}
            placeholder="a letter or emoji, optional"
            onChange={(e) => set({ avatar: e.target.value })}
          />
        </label>
        <label>
          <span>Model</span>
          <Input
            className="mono"
            value={form.model}
            maxLength={100}
            placeholder="empty: the default"
            spellCheck={false}
            autoCapitalize="none"
            onChange={(e) => set({ model: e.target.value })}
          />
        </label>
        <label>
          <span>Instructions</span>
          <Textarea
            rows={5}
            value={form.instructions}
            placeholder="Who this agent is and how it works."
            onChange={(e) => set({ instructions: e.target.value })}
          />
        </label>
        <label>
          <span>Memory</span>
          <Textarea
            rows={3}
            value={form.memory}
            placeholder="optional: facts it should always know"
            onChange={(e) => set({ memory: e.target.value })}
          />
        </label>
      </div>
      <label className="prov-toggle">
        <Checkbox checked={form.limit} onChange={(e) => set({ limit: e.target.checked })} />
        <span>Limit tools (no MCP servers then)</span>
      </label>
      {form.limit && (
        <div className="prov-form">
          <label>
            <span>Tools</span>
            <Input
              className="mono"
              value={form.tools}
              placeholder="Read, Grep, Glob (empty: none)"
              spellCheck={false}
              onChange={(e) => set({ tools: e.target.value })}
            />
          </label>
        </div>
      )}
      {!create && (
        <p className="faint small">
          Open sessions take changes at their next start. Their tool lists can only get shorter.
          A wider list applies to new threads. Saving rewrites the file without its comments.
        </p>
      )}
      <div className="mcp-actions">
        <Button type="submit" variant="primary" disabled={!live || !ready || busy}>
          {create ? "Create profile" : "Save"}
        </Button>
        <Button variant="quiet" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      {form.handle !== "" && !HANDLE.test(form.handle) && (
        <ErrorText>A handle starts with a letter and uses a-z, 0-9 and -.</ErrorText>
      )}
      {error && (
        <div className="remote-error dismissable" role="alert">
          <span>{visible(error)}</span>
          <Dismiss onClick={() => setError(null)} />
        </div>
      )}
    </Card>
  );
}
