// The Providers tab's top cards (#248): Claude and Codex as plain names with
// a state and one main action, worked out from the daemon's `providers`
// reply. Pure, so the tab's wording and choices are tested.

import type { ProviderCard } from "./protocol";

/** The providers perch can install and sign in for, in the order shown. */
export const MAIN_PROVIDERS = ["claude", "codex"] as const;
export type MainProvider = (typeof MAIN_PROVIDERS)[number];

const NAMES: Record<string, string> = { claude: "Claude", codex: "Codex" };

export function providerName(provider: string): string {
  return NAMES[provider] ?? provider;
}

export type CardState = "missing" | "signed-out" | "signed-in" | "unknown" | "off";
export type CardAction = "install" | "sign-in" | "manage";

export interface Summary {
  provider: string;
  name: string;
  /** The account the card's actions apply to. */
  preset: string;
  state: CardState;
  /** "Signed in", "Not installed", ... */
  status: string;
  /** Version and plan, one short line; empty when there is nothing to say. */
  detail: string;
  action: CardAction;
  actionLabel: string;
  /** What to run to install it; perch shows it, it does not run it. */
  installCommand: string | null;
  isDefault: boolean;
}

/** The account a provider's card stands for: the default one, else the first
 * enabled, else the first. */
export function primaryCard(cards: readonly ProviderCard[], provider: string): ProviderCard | null {
  const own = cards.filter((c) => c.provider === provider);
  return own.find((c) => c.enabled && c.default) ?? own.find((c) => c.enabled) ?? own[0] ?? null;
}

export function summarise(cards: readonly ProviderCard[], provider: string): Summary | null {
  const card = primaryCard(cards, provider);
  if (!card) return null;
  const base = {
    provider,
    name: providerName(provider),
    preset: card.preset,
    installCommand: card.install_command ?? null,
    isDefault: cards.some((c) => c.provider === provider && c.default),
  };
  const version = card.version ? `Version ${card.version.replace(/^v/i, "")}` : "";
  if (!card.enabled)
    return { ...base, state: "off", status: "Switched off", detail: "", action: "manage", actionLabel: "Manage" };
  if (card.installed === false)
    return {
      ...base,
      state: "missing",
      status: "Not installed",
      detail: "",
      action: "install",
      actionLabel: "Install",
    };
  if (card.signed_in === false)
    return {
      ...base,
      state: "signed-out",
      status: "Installed, not signed in",
      detail: version,
      action: "sign-in",
      actionLabel: "Sign in",
    };
  if (card.signed_in === true)
    return {
      ...base,
      state: "signed-in",
      status: "Signed in",
      detail: [version, card.plan ? `${card.plan} plan` : ""].filter(Boolean).join(" · "),
      action: "manage",
      actionLabel: "Manage",
    };
  return {
    ...base,
    state: "unknown",
    status: "Installed",
    detail: version,
    action: "manage",
    actionLabel: "Manage",
  };
}

/** The default agent choices: the providers that can start a task here. */
export function defaultChoices(cards: readonly ProviderCard[]): { provider: string; preset: string; label: string }[] {
  return MAIN_PROVIDERS.flatMap((provider) => {
    const card = primaryCard(cards, provider);
    return card && card.enabled && card.installed !== false
      ? [{ provider, preset: card.preset, label: providerName(provider) }]
      : [];
  });
}

/** The provider the daemon's default account belongs to, or null when a plain
 * terminal (or an account this tab doesn't list) is the default. */
export function defaultProvider(cards: readonly ProviderCard[]): string | null {
  const card = cards.find((c) => c.default);
  return card && (MAIN_PROVIDERS as readonly string[]).includes(card.provider) ? card.provider : null;
}

export type LoginState = "none" | "starting" | "waiting" | "done" | "failed" | "cancelled";

export interface LoginView {
  state: LoginState;
  url: string | null;
  code: string | null;
  /** The page shows a code to paste back (Claude). */
  paste: boolean;
  error: string | null;
}

const STATES: readonly string[] = ["none", "starting", "waiting", "done", "failed", "cancelled"];

/** A `provider_login` reply, checked: the page must be https, nothing else
 * is trusted to be a link. */
export function parseLogin(raw: unknown): LoginView | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || r.ok !== true || typeof r.state !== "string" || !STATES.includes(r.state)) return null;
  const url = typeof r.url === "string" && /^https:\/\/[^\s/@:?#]+(:\d+)?([/?#]\S*)?$/.test(r.url) ? r.url : null;
  return {
    state: r.state as LoginState,
    url,
    code: typeof r.code === "string" && r.code.length <= 32 ? r.code : null,
    paste: r.paste === true,
    error: typeof r.error === "string" ? r.error : null,
  };
}

/** Whether polling should go on. */
export function loginOpen(view: LoginView | null): boolean {
  return view !== null && (view.state === "starting" || view.state === "waiting");
}
