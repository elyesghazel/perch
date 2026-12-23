// Editing agent profiles (#120): the form's fields and the file's.

import type { Account } from "./model-choice";

export interface ProfileFields {
  name: string;
  /** "claude" or "codex"; absent: Claude. */
  provider?: string;
  avatar?: string;
  /** What the pet is for, in a few words. */
  role?: string;
  /** The bird that draws it; absent: perch picks one. */
  bird?: string;
  model?: string;
  instructions: string;
  /** Claude built-in tools the profile is limited to; absent: no limit.
   * Claude only: Codex can't enforce a tool list, so a Codex pet has none. */
  tools?: string[];
  memory?: string;
}

export interface ProfileForm {
  handle: string;
  name: string;
  avatar: string;
  role: string;
  /** Empty: perch picks the bird. */
  bird: string;
  /** The provider the pet runs on. */
  provider: string;
  model: string;
  instructions: string;
  /** Limited to `tools`; an empty list then means no tools at all. */
  limit: boolean;
  tools: string;
  memory: string;
}

export const emptyForm: ProfileForm = {
  handle: "",
  name: "",
  avatar: "",
  role: "",
  bird: "",
  provider: "claude",
  model: "",
  instructions: "",
  limit: false,
  tools: "",
  memory: "",
};

/** What the daemon accepts as a handle. */
export const HANDLE = /^[a-z][a-z0-9-]{0,47}$/;

/** A handle suggested for `name`. */
export function handleFrom(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .slice(0, 48)
    .replace(/-+$/, "");
}

export function toolList(text: string): string[] {
  return text.split(/[\s,]+/).filter(Boolean);
}

export function fieldsOf(form: ProfileForm): ProfileFields {
  return {
    name: form.name.trim(),
    avatar: form.avatar.trim() || undefined,
    role: form.role.trim() || undefined,
    bird: form.bird || undefined,
    // Claude is the default: no line for it.
    provider: form.provider && form.provider !== "claude" ? form.provider : undefined,
    model: form.model.trim() || undefined,
    instructions: form.instructions,
    tools: form.limit && form.provider !== "codex" ? toolList(form.tools) : undefined,
    memory: form.memory.trim() ? form.memory : undefined,
  };
}

export function formOf(handle: string, fields: ProfileFields): ProfileForm {
  return {
    handle,
    name: fields.name,
    avatar: fields.avatar ?? "",
    role: fields.role ?? "",
    bird: fields.bird ?? "",
    provider: fields.provider ?? "claude",
    model: fields.model ?? "",
    instructions: fields.instructions,
    limit: !!fields.tools,
    tools: fields.tools?.join(", ") ?? "",
    memory: fields.memory ?? "",
  };
}

/** The `profile_get` reply, or null when it isn't one. */
export function fieldsFrom(value: unknown): ProfileFields | null {
  const p = (value as { profile?: Record<string, unknown> } | null)?.profile;
  if (typeof p?.name !== "string" || typeof p.instructions !== "string") return null;
  const text = (v: unknown) => (typeof v === "string" ? v : undefined);
  return {
    name: p.name,
    avatar: text(p.avatar),
    role: text(p.role),
    bird: text(p.bird),
    provider: text(p.provider),
    model: text(p.model),
    instructions: p.instructions,
    tools: Array.isArray(p.tools) ? p.tools.filter((t) => typeof t === "string") : undefined,
    memory: text(p.memory),
  };
}

/** A pet's model as the picker's choice: empty is Default (no model), any
 * other value, a custom one too, is kept as it is. */
export function petModelChoice(model: string): { model: string | null; effort: null } {
  const m = model.trim();
  return { model: m === "" ? null : m, effort: null };
}

/** The picker's choice as the form's model: Default is empty (the daemon
 * saves no model), which is the provider's default model. */
export function petModelValue(choice: { model: string | null }): string {
  return choice.model?.trim() ?? "";
}

/** The providers a pet runs on. */
export const PET_PROVIDERS = ["claude", "codex"] as const;

/** The accounts a pet's picker offers: the first of each pet provider,
 * the one the daemon starts a pet with. */
export function petAccounts(accounts: Account[]): Account[] {
  return PET_PROVIDERS.flatMap((p) => accounts.find((a) => a.provider === p) ?? []);
}

/** The form after a pick in the pet's picker: a model of another
 * provider's list moves the pet to that provider. */
export function petPick(
  form: Pick<ProfileForm, "provider" | "model">,
  choice: { model: string | null },
  account: Pick<Account, "provider"> | null,
): Pick<ProfileForm, "provider" | "model"> {
  const provider = account && (PET_PROVIDERS as readonly string[]).includes(account.provider) ? account.provider : form.provider;
  return { provider, model: petModelValue(choice) };
}
