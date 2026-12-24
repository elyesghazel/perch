// Model and reasoning effort per thread (#77): what each provider offers,
// and the last choice per provider, remembered in this browser. The daemon
// checks both again; these lists only feed the pickers.

import type { CatalogModel, Presets } from "./protocol";

export interface ModelChoice {
  /** null: the provider's (or preset's) default model. */
  model: string | null;
  /** null: the provider's default effort. */
  effort: string | null;
}

/** The levels each provider takes, as the daemon checks them. */
const EFFORTS: Record<string, string[]> = {
  claude: ["low", "medium", "high", "xhigh", "max"],
  codex: ["minimal", "low", "medium", "high", "xhigh"],
};

const own = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key);

export function effortOptions(provider: string): string[] {
  return own(EFFORTS, provider) ? EFFORTS[provider] : [];
}

/** A model id the daemon accepts: letters, digits and . _ - [ ], at most
 * 100, not starting with -. */
export function validModel(model: string): boolean {
  return /^[A-Za-z0-9._\-[\]]{1,100}$/.test(model) && !model.startsWith("-");
}

/** `choice` with anything the provider doesn't take dropped. */
export function cleanChoice(provider: string, choice: Partial<ModelChoice> | null | undefined): ModelChoice {
  const model = typeof choice?.model === "string" && validModel(choice.model) ? choice.model : null;
  const effort =
    typeof choice?.effort === "string" && effortOptions(provider).includes(choice.effort) ? choice.effort : null;
  return { model, effort };
}

/** Short text for a chip: "Default", "opus", "opus · high". */
export function choiceLabel(choice: ModelChoice): string {
  const model = choice.model ?? "Default";
  return choice.effort ? `${model} · ${choice.effort}` : model;
}

// Accounts and model names (#174). The names come from the daemon: what each
// provider reported, or the daemon's own fallback table until it has. Nothing
// here invents a name: an id perch can't name shows as itself.

/** One agent preset: a provider account the picker offers. */
export interface Account {
  preset: string;
  provider: string;
  /** `#rrggbb`, or null. */
  color: string | null;
  /** The preset's own default model. */
  model: string | null;
  /** Extra model ids set in the Providers tab. */
  extra: string[];
  models: CatalogModel[];
  /** The daemon had no list from the provider: its fallback table. */
  fallback: boolean;
}

export const COLOR = /^#[0-9a-fA-F]{6}$/;

const BRANDS: Record<string, string> = { claude: "Claude", codex: "Codex", acp: "OpenCode" };

export function brandName(provider: string): string {
  return own(BRANDS, provider) ? BRANDS[provider] : provider;
}

/** The part of a preset's name that tells it from its provider ("work" of
 * `claude-work`); empty for the provider's default preset (`claude-agent`,
 * `opencode-agent`), which goes by the provider's name alone. */
function presetOwn(provider: string, preset: string): string {
  const names = [provider, brandName(provider).toLowerCase()];
  const prefix = names.find((n) => preset.toLowerCase().startsWith(`${n}-`));
  const own = prefix ? preset.slice(prefix.length + 1) : preset;
  return names.includes(own.toLowerCase()) || own.toLowerCase() === "agent" ? "" : own;
}

/** The part of a preset's name that tells it from its provider ("Work"). */
export function presetLabel(provider: string, preset: string): string {
  const own = presetOwn(provider, preset);
  return own.charAt(0).toUpperCase() + own.slice(1);
}

/** The agent presets of a `presets` reply whose CLI is installed, as
 * accounts. Without one (an older daemon), one account per provider, named
 * by the provider. */
export function accountsOf(presets: Presets | null): Account[] {
  if (!presets) {
    return Object.keys(BRANDS).map((provider) => ({
      preset: "", provider, color: null, model: null, extra: [], models: [], fallback: true,
    }));
  }
  return presets.presets
    .filter((p) => typeof p.agent === "string" && p.agent && p.installed !== false)
    .map((p) => ({
      preset: p.name,
      provider: p.agent!,
      color: typeof p.color === "string" && COLOR.test(p.color) ? p.color : null,
      model: typeof p.model === "string" && validModel(p.model) ? p.model : null,
      extra: Array.isArray(p.models) ? p.models.filter((m) => typeof m === "string" && validModel(m)) : [],
      models: Array.isArray(p.catalog?.models)
        ? p.catalog.models.filter((m) => typeof m?.id === "string" && typeof m.name === "string")
        : [],
      fallback: p.catalog?.source !== "reported",
    }));
}

/** The account's name in the picker: the brand, and the preset's own name
 * when it says more ("Claude · work" for preset `claude-work`). */
export function accountName(account: Pick<Account, "preset" | "provider">): string {
  const brand = brandName(account.provider);
  const suffix = presetOwn(account.provider, account.preset);
  return suffix ? `${brand} · ${suffix}` : brand;
}

/** Whether listed model `m` is model `id` on `account`: by id, by the full
 * id an alias stands for, or, while the account has only the fallback table
 * (no report since the daemon started), a bare Claude alias like "haiku" as
 * the table's model of that family, the newest one (#227). */
export function isModel(account: Pick<Account, "provider" | "fallback"> | undefined, m: CatalogModel, id: string): boolean {
  if (m.id === id || m.resolved === id) return true;
  return (
    !!account?.fallback &&
    account.provider === "claude" &&
    /^[a-z]+$/.test(id) &&
    !m.resolved &&
    m.id.startsWith(`claude-${id}-`)
  );
}

/** The name of model `id` for `account`: what its provider reported (by id
 * or by the full id an alias stands for), else the id itself. */
export function modelName(account: Account | undefined, id: string): string {
  const long = id.endsWith("[1m]");
  const base = long ? id.slice(0, -4) : id;
  const models = account?.models ?? [];
  const found = models.find((m) => m.id === base) ?? models.find((m) => isModel(account, m, base));
  if (!found) return id;
  return long ? `${found.name} (1M)` : found.name;
}

/** What Default means for `account`: its preset's model, else the
 * provider's reported default; null when neither is known. */
export function defaultName(account: Account | undefined): string | null {
  if (!account) return null;
  if (account.model) return modelName(account, account.model);
  const reported = account.models.find((m) => m.default && !account.fallback);
  return reported ? reported.name : null;
}

/** The models the picker lists for `account`: the provider's own (older
 * ones left to "Other model id"), then the preset's extra ids. */
export function listedModels(account: Account): CatalogModel[] {
  // perch doesn't switch an ACP agent's model: it comes from its own config.
  if (account.provider === "acp") return [];
  const out = account.models.filter((m) => !m.more);
  for (const id of [account.model, ...account.extra]) {
    if (id && !out.some((m) => isModel(account, m, id))) out.push({ id, name: modelName(account, id) });
  }
  return out;
}

/** The efforts model `id` takes on `account`: the levels its provider
 * reported for it, within those perch accepts; else all of those. */
export function modelEfforts(account: Account | undefined, provider: string, id: string | null): string[] {
  const all = effortOptions(provider);
  const model =
    id === null
      ? account?.models.find((m) => m.default)
      : account?.models.find((m) => isModel(account, m, id));
  const reported = model?.efforts?.filter((e) => all.includes(e));
  return reported && reported.length ? reported : all;
}

const ACCOUNT_KEY = "perch.account";

/** The account last started from on the home composer. */
export function lastAccount(store: Store | null = storage()): string | null {
  try {
    return store?.getItem(ACCOUNT_KEY) ?? null;
  } catch {
    return null;
  }
}

export function rememberAccount(preset: string, store: Store | null = storage()) {
  try {
    store?.setItem(ACCOUNT_KEY, preset);
  } catch {
    // Not saved; the pick still applies here.
  }
}

const KEY = "perch.models";

export type Store = Pick<Storage, "getItem" | "setItem">;

export function storage(): Store | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readAll(store: Store | null): Record<string, unknown> {
  try {
    const raw = JSON.parse(store?.getItem(KEY) ?? "null");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

/** The last model and effort picked for `provider`, or the defaults. */
export function lastChoice(provider: string, store: Store | null = storage()): ModelChoice {
  const all = readAll(store);
  return cleanChoice(provider, own(all, provider) ? (all[provider] as Partial<ModelChoice>) : null);
}

/** Remember `choice` as the last one for `provider`. */
export function rememberChoice(provider: string, choice: ModelChoice, store: Store | null = storage()) {
  if (!own(EFFORTS, provider)) return;
  const all = readAll(store);
  all[provider] = cleanChoice(provider, choice);
  try {
    store?.setItem(KEY, JSON.stringify(all));
  } catch {
    // Not saved; the choice still applies to this start.
  }
}
