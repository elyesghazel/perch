// The Accounts card on the Usage page (#319): one line per agent account,
// with its default model and how many threads it has open. It was the
// Overview's Agents card.

import { type Account, brandName, defaultName, presetLabel } from "./model-choice.ts";
import type { PaneMeta } from "./protocol";

export interface AccountLine {
  account: Account;
  /** "Claude · Work", or the brand alone for a provider's default preset. */
  title: string;
  /** "Opus 5.5 by default", or null when the account names no model. */
  note: string | null;
  /** Top-level threads on this account that are not archived. */
  open: number;
}

/** The account a thread runs on: its preset, else the provider's only
 * account when the thread names no preset. */
export function accountOf(accounts: Account[], pane: PaneMeta): Account | undefined {
  const agent = pane.agent;
  if (!agent) return undefined;
  return accounts.find((a) => a.provider === agent.provider && a.preset === agent.preset) ??
    (agent.preset ? undefined : accounts.find((a) => a.provider === agent.provider));
}

/** The part of a preset's name that tells it from its provider ("Work"). */
export function accountLabel(account: Account): string {
  return presetLabel(account.provider, account.preset);
}

/** Accounts that are set up, or that a thread uses, in preset order. */
export function accountLines(accounts: Account[], panes: PaneMeta[]): AccountLine[] {
  return accounts
    .filter((a) => a.preset || panes.some((p) => p.agent?.provider === a.provider))
    .map((account) => {
      const label = accountLabel(account);
      const model = defaultName(account);
      return {
        account,
        title: [brandName(account.provider), label].filter(Boolean).join(" · "),
        note: model ? `${model} by default` : null,
        open: panes.filter((p) => accountOf(accounts, p) === account && !p.agent?.archived && p.parent === null).length,
      };
    });
}
