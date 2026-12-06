// Settings, Profiles (#120): the personas a thread can mention. The daemon
// writes each one to a private file and checks every field.

import { useCallback, useEffect, useRef, useState } from "react";

import { type Profile, profilesOf } from "./mentions";
import { emptyForm, fieldsFrom, fieldsOf, formOf, HANDLE, handleFrom, type ProfileForm } from "./profiles";
import type { ReplyResult, Request } from "./protocol";
import { Avatar } from "./rooms";
import { visible } from "./visible";

type Ask = (req: Request) => Promise<ReplyResult>;

function failure(result: ReplyResult): string | null {
  if ("Err" in result) return result.Err;
  const value = result.Ok as { ok?: boolean; error?: string };
  return value?.ok === true ? null : (value?.error ?? "perch did not answer");
}

/** The form open in the section: a new profile, or the one being edited. */
type Open = { create: boolean; form: ProfileForm; rev?: string } | null;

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
  const [open, setOpen] = useState<Open>(createNow ? { create: true, form: emptyForm } : null);
  const [removing, setRemoving] = useState<string | null>(null);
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

  async function edit(handle: string) {
    setError(null);
    const result = await asked.current({ op: "profile_get", handle });
    const failed = failure(result);
    const fields = failed ? null : fieldsFrom((result as { Ok: unknown }).Ok);
    if (!fields) return setError(failed ?? "perch did not answer");
    const { rev } = (result as { Ok: { rev?: string } }).Ok;
    setOpen({ create: false, form: formOf(handle, fields), rev });
  }

  async function remove(handle: string) {
    const failed = failure(await asked.current({ op: "profile_delete", handle }));
    setError(failed);
    setRemoving(null);
    if (open?.form.handle === handle) setOpen(null);
    await load();
  }

  return (
    <div className="prov">
      <p className="muted small">
        A profile is a named Claude persona. Start a line with @handle in a thread to bring it into
        the room. Profiles on other providers come later.
      </p>
      {!profiles && !error && <p className="muted small">Loading...</p>}
      {profiles?.length === 0 && <p className="faint small">No profiles yet.</p>}
      {profiles?.map((p) => (
        <section key={p.handle} className="prov-card" aria-label={`Profile ${p.handle}`}>
          <div className="prov-head">
            <Avatar profile={p} />
            <span className="prov-title">
              <b>{visible(p.name)}</b>
              <span className="faint mono">@{p.handle}</span>
            </span>
            {removing === p.handle ? (
              <>
                <button type="button" className="button" disabled={!live} onClick={() => void remove(p.handle)}>
                  Delete @{p.handle}
                </button>
                <button type="button" className="button quiet" onClick={() => setRemoving(null)}>
                  Keep
                </button>
              </>
            ) : (
              <>
                <button type="button" className="button" disabled={!live} onClick={() => void edit(p.handle)}>
                  Edit
                </button>
                <button type="button" className="button quiet" disabled={!live} onClick={() => setRemoving(p.handle)}>
                  Delete
                </button>
              </>
            )}
          </div>
          {removing === p.handle && (
            <p className="muted small">Its open sessions run until they stop and then do not start again.</p>
          )}
        </section>
      ))}
      {open ? (
        <Editor
          key={open.create ? "" : open.form.handle}
          create={open.create}
          initial={open.form}
          live={live}
          onCancel={() => setOpen(null)}
          onSave={async (form) => {
            const handle = form.handle;
            const failed = failure(
              await asked.current({ op: "profile_save", handle, profile: fieldsOf(form), create: open.create, rev: open.rev }),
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
          <button type="button" className="button" disabled={!live} onClick={() => setOpen({ create: true, form: emptyForm })}>
            New profile
          </button>
        </div>
      )}
      {error && (
        <p className="remote-error" role="alert">
          {visible(error)}
        </p>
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
    <form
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
          <input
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
          <input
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
          <input
            value={form.avatar}
            maxLength={16}
            placeholder="a letter or emoji, optional"
            onChange={(e) => set({ avatar: e.target.value })}
          />
        </label>
        <label>
          <span>Model</span>
          <input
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
          <textarea
            rows={5}
            value={form.instructions}
            placeholder="Who this agent is and how it works."
            onChange={(e) => set({ instructions: e.target.value })}
          />
        </label>
        <label>
          <span>Memory</span>
          <textarea
            rows={3}
            value={form.memory}
            placeholder="optional: facts it should always know"
            onChange={(e) => set({ memory: e.target.value })}
          />
        </label>
      </div>
      <label className="prov-toggle">
        <input type="checkbox" checked={form.limit} onChange={(e) => set({ limit: e.target.checked })} />
        <span>Limit tools (no MCP servers then)</span>
      </label>
      {form.limit && (
        <div className="prov-form">
          <label>
            <span>Tools</span>
            <input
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
          Open sessions of this profile take the change at their next start, but never gain tools: a
          wider list applies to new threads. Saving rewrites the file without its comments.
        </p>
      )}
      <div className="mcp-actions">
        <button type="submit" className="button primary" disabled={!live || !ready || busy}>
          {create ? "Create profile" : "Save"}
        </button>
        <button type="button" className="button quiet" onClick={onCancel}>
          Cancel
        </button>
      </div>
      {form.handle !== "" && !HANDLE.test(form.handle) && (
        <p className="remote-error">A handle starts with a letter and uses a-z, 0-9 and -.</p>
      )}
      {error && (
        <p className="remote-error" role="alert">
          {visible(error)}
        </p>
      )}
    </form>
  );
}
